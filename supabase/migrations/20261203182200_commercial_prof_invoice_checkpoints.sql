-- Private Professional invoice checkpoints. Source is the caller-scoped CRM RPC;
-- the service role only receives its minimal, already-authorized result.
create table public.commercial_report_prof_invoice_pages (
  batch_id uuid not null references public.commercial_report_batches(id) on delete cascade,
  artifact_key text not null check (artifact_key = 'group:prof'),
  agent_code text not null check (agent_code ~ '^602[.][0-9]{5}$'),
  product_code text not null check (length(product_code) between 1 and 100 and product_code = btrim(product_code)),
  stream text not null check (stream in ('month', 'year_to_date', 'previous_year_to_date')),
  page_offset integer not null check (page_offset between 0 and 100000 and page_offset % 50 = 0),
  next_offset integer check (next_offset = page_offset + 50),
  canonical_payload text not null check (octet_length(canonical_payload) <= 524288),
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  primary key (batch_id, artifact_key, agent_code, product_code, stream, page_offset)
);
create table public.commercial_report_prof_invoice_line_keys (
  batch_id uuid not null,
  artifact_key text not null,
  agent_code text not null,
  product_code text not null,
  stream text not null,
  page_offset integer not null,
  line_sha256 text not null check (line_sha256 ~ '^[0-9a-f]{64}$'),
  primary key (batch_id, artifact_key, agent_code, product_code, stream, line_sha256),
  foreign key (batch_id, artifact_key, agent_code, product_code, stream, page_offset)
    references public.commercial_report_prof_invoice_pages (batch_id, artifact_key, agent_code, product_code, stream, page_offset) on delete cascade
);
alter table public.commercial_report_prof_invoice_pages enable row level security;
alter table public.commercial_report_prof_invoice_line_keys enable row level security;
revoke all on public.commercial_report_prof_invoice_pages, public.commercial_report_prof_invoice_line_keys
  from public, anon, authenticated, service_role;
grant select, insert on public.commercial_report_prof_invoice_pages to service_role;
grant insert on public.commercial_report_prof_invoice_line_keys to service_role;

create function public.commercial_report_commit_prof_invoice_page(
  p_owner uuid, p_batch uuid, p_artifact text, p_agent text, p_product text, p_stream text,
  p_offset integer, p_next integer, p_canonical text, p_sha256 text
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  batch_period date;
  window_from date;
  window_to date;
  data jsonb;
  prev_next integer;
  prior_digest text;
begin
  if p_artifact is distinct from 'group:prof'
    or p_stream is null or p_stream not in ('month','year_to_date','previous_year_to_date')
    or p_offset is null or p_offset not between 0 and 100000 or p_offset % 50 <> 0
    or (p_next is not null and p_next <> p_offset + 50)
    or p_product is null or length(p_product) not between 1 and 100 or p_product <> btrim(p_product)
    or p_canonical is null or octet_length(p_canonical) > 524288
    or p_sha256 is null or p_sha256 <> encode(sha256(convert_to(p_canonical,'UTF8')),'hex')
  then
    raise exception using errcode = '22023', message = 'Invalid invoice checkpoint scope or hash';
  end if;

  select b.period into batch_period
  from public.commercial_report_batches b
  join public.commercial_report_settings s on s.singleton and s.enabled
    and s.owner_id = b.owner_id and s.policy_hash = b.policy_hash
  join public.utenti u on u.id = b.owner_id and u.attivo is true
  join public.ruoli r on r.id = u.ruolo_id and r.amministratore_workspace is true
  where b.id = p_batch and b.owner_id = p_owner and b.status = 'requested'
    and exists (
      select 1 from jsonb_array_elements(b.manifest) target
      where target->>'key' = p_artifact and target->>'kind' = 'group'
        and target->>'network' = 'prof' and target->>'source' = 'fatture'
        and target->'agentCodes' @> jsonb_build_array(p_agent)
    ) and exists (
      select 1 from jsonb_array_elements(b.manifest) target
      where target->>'key' = p_agent and target->>'kind' = 'agent'
        and target->>'network' = 'prof' and target->>'source' = 'fatture'
        and target->'agentCodes' = jsonb_build_array(p_agent)
    )
  for share of b, s;

  if not found then
    raise exception using errcode = '42501', message = 'Professional report batch not authorized';
  end if;
  if p_stream = 'previous_year_to_date' and extract(month from batch_period) = 1 then
    raise exception using errcode = '22023', message = 'January has no prior year-to-date window';
  end if;
  window_from := case when p_stream = 'month' then batch_period else date_trunc('year',batch_period)::date end;
  window_to := case when p_stream = 'previous_year_to_date' then batch_period - 1
    else (batch_period + interval '1 month')::date - 1 end;
  data := p_canonical::jsonb;
  if not data @> jsonb_build_object('schema',1,'batchId',p_batch::text,'artifactKey',p_artifact,
    'period',to_char(batch_period,'YYYY-MM-DD'),'agentCode',p_agent,'productCode',p_product,
    'stream',p_stream,'from',to_char(window_from,'YYYY-MM-DD'),'to',to_char(window_to,'YYYY-MM-DD'),
    'source','fatture','offset',p_offset,'nextOffset',p_next)
    or jsonb_typeof(data->'rows') is distinct from 'array'
  then
    raise exception using errcode = '22023', message = 'Invoice checkpoint payload does not match scope';
  end if;
  if jsonb_array_length(data->'rows') > 50 or (p_next is not null and jsonb_array_length(data->'rows') <> 50)
    or exists (
      select 1 from jsonb_array_elements(data->'rows') x
      where x->>'product_code' is distinct from p_product
        or coalesce(x->>'line_id','') !~ '^invoice:.+'
        or coalesce(x->>'document_date','') not between to_char(window_from,'YYYY-MM-DD') and to_char(window_to,'YYYY-MM-DD')
        or jsonb_typeof(x) is distinct from 'object'
        or (x - array['line_id','document_id','document_number','document_date','document_status',
          'customer_code','product_code','quantity','unit','net_amount','line_position']) <> '{}'::jsonb
    )
  then
    raise exception using errcode = '22023', message = 'Invalid invoice rows';
  end if;

  if not exists (
    select 1 from public.commercial_report_product_pages p
    where p.batch_id = p_batch and p.artifact_key = p_agent and p.stream = p_stream
      and p.payload @> jsonb_build_object('source','fatture','from',to_char(window_from,'YYYY-MM-DD'),
        'to',to_char(window_to,'YYYY-MM-DD'),'agent',jsonb_build_object('code',p_agent),
        'rows',jsonb_build_array(jsonb_build_object('code',p_product)))
  ) then
    raise exception using errcode = '22023', message = 'No authorized product-page proof';
  end if;

  -- Serialize writers only for this exact report/agent/product/window. Locks on
  -- batch/settings above also prevent persisting a page after disabling the plan.
  perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
    p_batch,p_artifact,p_agent,p_product,p_stream)::text,0));
  select content_sha256 into prior_digest from public.commercial_report_prof_invoice_pages p
  where p.batch_id = p_batch and p.artifact_key = p_artifact and p.agent_code = p_agent
    and p.product_code = p_product and p.stream = p_stream and p.page_offset = p_offset;
  if found then
    if prior_digest is distinct from p_sha256 then
      raise exception using errcode = '22023', message = 'Data changed at existing invoice checkpoint';
    end if;
    return false;
  end if;

  if p_offset > 0 then
    select next_offset into prev_next from public.commercial_report_prof_invoice_pages p
    where p.batch_id = p_batch and p.artifact_key = p_artifact and p.agent_code = p_agent
      and p.product_code = p_product and p.stream = p_stream and p.page_offset = p_offset - 50;
    if prev_next is distinct from p_offset then
      raise exception using errcode = '22023', message = 'Invoice checkpoint page not contiguous';
    end if;
  end if;

  insert into public.commercial_report_prof_invoice_pages (
    batch_id,artifact_key,agent_code,product_code,stream,page_offset,next_offset,canonical_payload,content_sha256
  ) values (p_batch,p_artifact,p_agent,p_product,p_stream,p_offset,p_next,p_canonical,p_sha256);
  -- Repeated line IDs across pages are an integrity error, not a row to skip.
  -- Uniqueness failure rolls back the page and the keys together.
  insert into public.commercial_report_prof_invoice_line_keys (
    batch_id,artifact_key,agent_code,product_code,stream,page_offset,line_sha256
  ) select p_batch,p_artifact,p_agent,p_product,p_stream,p_offset,
    encode(sha256(convert_to(x->>'line_id','UTF8')),'hex') from jsonb_array_elements(data->'rows') x;
  return true;
end;
$$;
revoke all on function public.commercial_report_commit_prof_invoice_page(uuid, uuid, text, text, text, text, integer, integer, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.commercial_report_commit_prof_invoice_page(uuid, uuid, text, text, text, text, integer, integer, text, text)
  to service_role;
