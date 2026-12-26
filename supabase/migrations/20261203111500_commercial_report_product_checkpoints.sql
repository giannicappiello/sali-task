-- Internal, replayable product aggregates for an already-approved commercial batch.
-- No roles, recipient policies, artifact state, cron or delivery rows are changed.
create table public.commercial_report_product_pages (
  batch_id uuid not null references public.commercial_report_batches(id) on delete cascade,
  artifact_key text not null check (artifact_key ~ '^602[.][0-9]{5}$'),
  stream text not null check (stream in ('month', 'year_to_date', 'previous_year_to_date')),
  page_offset integer not null check (page_offset between 0 and 100000 and page_offset % 50 = 0),
  next_offset integer check (next_offset = page_offset + 50),
  payload jsonb not null check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 524288),
  created_at timestamptz not null default now(),
  primary key (batch_id, artifact_key, stream, page_offset)
);
alter table public.commercial_report_product_pages enable row level security;
revoke all on public.commercial_report_product_pages from PUBLIC, anon, authenticated, service_role;
grant select, insert on public.commercial_report_product_pages to service_role;

-- The backend supplies only the result of the existing personal-RLS aggregate read.
-- The primary key is the idempotency key and preserves the first committed page.
create function public.commercial_report_commit_product_page(
  p_owner uuid, p_batch uuid, p_artifact text, p_stream text, p_offset integer, p_next integer, p_payload jsonb
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  previous_next integer;
  inserted_count integer;
begin
  perform 1
  from public.commercial_report_batches b
  join public.commercial_report_settings s on s.singleton and s.enabled
    and s.owner_id = b.owner_id and s.policy_hash = b.policy_hash
  where b.id = p_batch and b.owner_id = p_owner and b.status = 'requested'
    and exists (
      select 1 from jsonb_array_elements(b.manifest) target
      where target->>'key' = p_artifact and target->>'kind' = 'agent'
    )
  for share of b, s;

  if not found then
    raise exception using errcode = '42501', message = 'Commercial report batch not authorized';
  end if;

  if exists (
    select 1 from public.commercial_report_product_pages p
    where p.batch_id = p_batch and p.artifact_key = p_artifact and p.stream = p_stream and p.page_offset = p_offset
  ) then
    return false;
  end if;

  if p_offset > 0 then
    select next_offset into previous_next
    from public.commercial_report_product_pages p
    where p.batch_id = p_batch and p.artifact_key = p_artifact and p.stream = p_stream and p.page_offset = p_offset - 50;
    if previous_next is distinct from p_offset then
      raise exception using errcode = '22023', message = 'Commercial report product page not contiguous';
    end if;
  end if;

  insert into public.commercial_report_product_pages (batch_id, artifact_key, stream, page_offset, next_offset, payload)
  values (p_batch, p_artifact, p_stream, p_offset, p_next, p_payload)
  on conflict (batch_id, artifact_key, stream, page_offset) do nothing;
  get diagnostics inserted_count = row_count;
  return inserted_count = 1;
end;
$$;
revoke all on function public.commercial_report_commit_product_page(uuid, uuid, text, text, integer, integer, jsonb) from PUBLIC, anon, authenticated, service_role;
grant execute on function public.commercial_report_commit_product_page(uuid, uuid, text, text, integer, integer, jsonb) to service_role;
