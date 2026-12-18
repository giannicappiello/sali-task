-- Explicit owner opt-in applies to batches created after approval only.
alter table public.commercial_report_settings
  add column as_ready_revision uuid,
  add column as_ready_approved_at timestamptz,
  add column as_ready_policy_hash text,
  add constraint commercial_as_ready_settings_revision check (
    (as_ready_revision is null and as_ready_approved_at is null and as_ready_policy_hash is null)
    or (as_ready_revision is not null and as_ready_approved_at is not null and as_ready_policy_hash is not null and as_ready_policy_hash ~ '^[0-9a-f]{64}$')
  );
alter table public.commercial_report_batches
  add column as_ready_revision uuid,
  add column as_ready_approved_at timestamptz,
  add column as_ready_policy_hash text,
  add column as_ready_routes jsonb,
  add constraint commercial_as_ready_batch_revision check (
    (as_ready_revision is null and as_ready_approved_at is null and as_ready_policy_hash is null and as_ready_routes is null)
    or (as_ready_revision is not null and as_ready_approved_at is not null and as_ready_policy_hash is not null
      and as_ready_policy_hash ~ '^[0-9a-f]{64}$' and as_ready_routes is not null
      and jsonb_typeof(as_ready_routes) = 'array' and jsonb_array_length(as_ready_routes) between 1 and 500)
  );

create function public.commercial_report_freeze_as_ready()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='UPDATE' then
    if old.as_ready_revision is distinct from new.as_ready_revision
      or old.as_ready_approved_at is distinct from new.as_ready_approved_at
      or old.as_ready_policy_hash is distinct from new.as_ready_policy_hash
      or old.as_ready_routes is distinct from new.as_ready_routes
      or (old.as_ready_revision is not null and (
        old.manifest is distinct from new.manifest or old.recipients_hash is distinct from new.recipients_hash
        or old.period is distinct from new.period or old.owner_id is distinct from new.owner_id
        or old.delivery_day is distinct from new.delivery_day or old.policy_hash is distinct from new.policy_hash))
    then raise exception 'Il piano incrementale del lotto è immutabile' using errcode='22023'; end if;
    return new;
  end if;
  if new.as_ready_revision is null then return new; end if;
  if new.status<>'triggering' or not exists(
    select 1 from public.commercial_report_settings s join public.utenti u on u.id=s.owner_id
    join public.ruoli r on r.id=u.ruolo_id
    where s.singleton and s.enabled and s.owner_id=new.owner_id and s.policy_hash=new.policy_hash
      and s.as_ready_revision=new.as_ready_revision and s.as_ready_approved_at=new.as_ready_approved_at and s.as_ready_policy_hash=new.as_ready_policy_hash
      and u.attivo and r.amministratore_workspace
  ) then raise exception 'Conferma incrementale del titolare non valida' using errcode='42501'; end if;
  if exists (
    select 1 from jsonb_to_recordset(new.as_ready_routes)
      as route(delivery_key text,recipient text,subject text,body text,artifact_keys jsonb)
    where coalesce(route.delivery_key,'') !~ '^as-ready:[a-f0-9]{64}$'
      or coalesce(route.recipient,'') !~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+[.][^[:space:]@,;<>]+$'
      or coalesce(route.subject,'') = '' or coalesce(route.body,'')=''
      or jsonb_typeof(route.artifact_keys) is distinct from 'array'
      or jsonb_array_length(route.artifact_keys) <> 1
      or not exists(select 1 from jsonb_array_elements(new.manifest) x where x->>'key'=route.artifact_keys->>0)
  ) or (select count(distinct (route->>'delivery_key')) from jsonb_array_elements(new.as_ready_routes) route)
        <> jsonb_array_length(new.as_ready_routes)
    or (select count(distinct ((route->>'recipient'),(route->'artifact_keys'->>0))) from jsonb_array_elements(new.as_ready_routes) route)
        <> jsonb_array_length(new.as_ready_routes)
  then raise exception 'Destinatari incrementali fuori dal piano' using errcode='22023'; end if;
  -- A manager artifact with no authorized mailbox still belongs to the manifest.
  -- Do not invent a recipient merely to make every artifact have a route.
  return new;
end;
$$;
create trigger commercial_report_freeze_as_ready
before insert or update on public.commercial_report_batches
for each row execute function public.commercial_report_freeze_as_ready();

-- A PDF and its pending envelopes commit together. SMTP is never called here.
create function public.commercial_report_stage_as_ready_uploaded()
returns trigger language plpgsql security invoker set search_path='' as $$
declare b public.commercial_report_batches; expected jsonb;
begin
  select * into b from public.commercial_report_batches where id=new.batch_id and as_ready_revision is not null for no key update;
  if not found then return new; end if;
  if b.status<>'requested' or not exists(
    select 1 from public.commercial_report_settings s join public.utenti u on u.id=s.owner_id
    join public.ruoli r on r.id=u.ruolo_id
    where s.singleton and s.enabled and s.owner_id=b.owner_id and s.policy_hash=b.policy_hash
      and u.attivo and r.amministratore_workspace
  ) then raise exception 'Piano incrementale non attivo' using errcode='42501'; end if;
  select x into expected from jsonb_array_elements(b.manifest) x where x->>'key'=new.artifact_key;
  if expected is null or new.verified is not true or new.period<>b.period
    or new.network is distinct from (expected->>'network') or new.source is distinct from (expected->>'source')
  then raise exception 'PDF fuori dal piano incrementale' using errcode='22023'; end if;
  if exists (
    select 1 from public.commercial_report_emails e where e.batch_id=b.id and not exists(
      select 1 from jsonb_to_recordset(b.as_ready_routes)
      as route(delivery_key text,recipient text,subject text,body text,artifact_keys jsonb)
      where route.delivery_key=e.delivery_key and route.recipient=e.recipient and route.subject=e.subject
        and route.body=e.body and route.artifact_keys=e.artifact_keys
    )
  ) then raise exception 'Esiste già una busta non incrementale per il lotto; invio sospeso' using errcode='22023'; end if;
  insert into public.commercial_report_emails(batch_id,delivery_key,recipient,subject,body,artifact_keys)
  select b.id,route.delivery_key,route.recipient,route.subject,route.body,route.artifact_keys
  from jsonb_to_recordset(b.as_ready_routes) as route(delivery_key text,recipient text,subject text,body text,artifact_keys jsonb)
  where route.artifact_keys=jsonb_build_array(new.artifact_key)
  on conflict(batch_id,delivery_key) do nothing;
  if (select count(*) from public.commercial_report_files f where f.batch_id=b.id and f.verified)
        = jsonb_array_length(b.manifest)
    and (select count(*) from public.commercial_report_emails e where e.batch_id=b.id)
        = jsonb_array_length(b.as_ready_routes)
  then update public.commercial_report_batches set status='queued' where id=b.id and status='requested'; end if;
  return new;
end;
$$;
create trigger commercial_report_stage_as_ready_uploaded after insert on public.commercial_report_files
for each row execute function public.commercial_report_stage_as_ready_uploaded();
revoke all on function public.commercial_report_freeze_as_ready(),public.commercial_report_stage_as_ready_uploaded() from public,anon,authenticated;
grant execute on function public.commercial_report_freeze_as_ready(),public.commercial_report_stage_as_ready_uploaded() to service_role;

-- The existing RPC is still the legacy path; an application rollback cannot
-- accidentally claim a progressive envelope as if it were a legacy bundle.
create or replace function public.commercial_report_claim_email(p_worker text)
returns setof public.commercial_report_emails language sql security invoker set search_path='' as $$
  with candidate as (
    select e.id from public.commercial_report_emails e
    join public.commercial_report_batches b on b.id=e.batch_id
    join public.commercial_report_settings s on s.singleton
    join public.utenti u on u.id=s.owner_id join public.ruoli r on r.id=u.ruolo_id
    where e.status='pending' and b.status='queued' and b.as_ready_revision is null and s.enabled
      and now() >= (((b.period + interval '1 month' + (b.delivery_day-1)*interval '1 day')::date + time '10:00') at time zone 'Europe/Rome')
      and s.owner_id=b.owner_id and s.policy_hash=b.policy_hash and u.attivo and r.amministratore_workspace
    order by b.period,(e.delivery_key='aggregate'),e.id for update of e skip locked limit 1
  )
  update public.commercial_report_emails e set status='uncertain',worker_id=p_worker,lock_token=gen_random_uuid(),claimed_at=now()
  from candidate where e.id=candidate.id returning e.*;
$$;

create function public.commercial_report_claim_as_ready(p_worker text)
returns setof public.commercial_report_emails language sql security invoker set search_path='' as $$
  with candidate as (
    select e.id from public.commercial_report_emails e
    join public.commercial_report_batches b on b.id=e.batch_id
    join public.commercial_report_settings s on s.singleton
    join public.utenti u on u.id=s.owner_id join public.ruoli r on r.id=u.ruolo_id
    where e.status='pending' and b.status in ('requested','queued') and b.as_ready_revision is not null and s.enabled
      and e.delivery_key like 'as-ready:%'
      and now() >= (((b.period + interval '1 month' + (b.delivery_day-1)*interval '1 day')::date + time '10:00') at time zone 'Europe/Rome')
      and s.owner_id=b.owner_id and s.policy_hash=b.policy_hash and u.attivo and r.amministratore_workspace
    order by b.period,e.id for update of e skip locked limit 1
  )
  update public.commercial_report_emails e set status='uncertain',worker_id=p_worker,lock_token=gen_random_uuid(),claimed_at=now()
  from candidate where e.id=candidate.id returning e.*;
$$;
revoke all on function public.commercial_report_claim_as_ready(text) from public,anon,authenticated;
grant execute on function public.commercial_report_claim_as_ready(text) to service_role;

-- Exclude a legacy finalizer under the same row lock; neither mode can be converted.
create or replace function public.commercial_report_queue(p_batch uuid,p_jobs jsonb)
returns void language plpgsql security invoker set search_path='' as $$
declare b public.commercial_report_batches;
begin
  select * into b from public.commercial_report_batches where id=p_batch for update;
  if not found then raise exception 'Lotto non pronto o già accodato'; end if;
  if b.as_ready_revision is not null then raise exception 'Lotto incrementale: busta legacy vietata' using errcode='22023'; end if;
  if b.status='queued' then return; end if;
  if b.status<>'requested' then raise exception 'Lotto non pronto o già accodato'; end if;
  if jsonb_array_length(p_jobs)<1 or jsonb_array_length(p_jobs)>40 then raise exception 'Distribuzione incompleta'; end if;
  if (select count(*) from jsonb_array_elements(p_jobs) j where j->>'delivery_key'='aggregate')<>1 then raise exception 'Email centrale non valida'; end if;
  insert into public.commercial_report_emails(batch_id,delivery_key,recipient,subject,body,artifact_keys)
  select p_batch,j->>'delivery_key',j->>'recipient',j->>'subject',j->>'body',j->'artifact_keys' from jsonb_array_elements(p_jobs) j;
  update public.commercial_report_batches set status='queued' where id=p_batch;
end;
$$;
revoke all on function public.commercial_report_queue(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.commercial_report_queue(uuid,jsonb) to service_role;

-- Reuse the same multipart terminal receipts and existing human resend workflow.
create or replace function public.commercial_report_claim_part(p_email uuid,p_worker text,p_lock uuid,p_part integer,p_total integer,p_hash text,p_keys jsonb)
returns text language plpgsql security invoker set search_path='' as $$
declare e public.commercial_report_emails; current_part public.commercial_report_email_parts;
begin
 select * into e from public.commercial_report_emails where id=p_email for update;
 if not found or e.status<>'uncertain' or e.worker_id is distinct from p_worker or e.lock_token is distinct from p_lock then raise exception 'Tentativo non accessibile'; end if;
 if not exists(select 1 from public.commercial_report_batches b join public.commercial_report_settings s on s.singleton
  join public.utenti u on u.id=s.owner_id join public.ruoli r on r.id=u.ruolo_id
  where b.id=e.batch_id and (b.status='queued' or (b.status='requested' and b.as_ready_revision is not null)) and s.enabled and s.owner_id=b.owner_id and s.policy_hash=b.policy_hash
  and u.attivo and r.amministratore_workspace) then raise exception 'Piano non attivo'; end if;
 if p_total is null or p_part is null or p_hash is null or p_total not between 1 and 40 or p_part not between 0 and p_total-1
  or p_hash !~ '^[a-f0-9]{64}$' or jsonb_typeof(p_keys) is distinct from 'array' or jsonb_array_length(p_keys)=0 or not p_keys<@e.artifact_keys then raise exception 'Parte fuori dal piano'; end if;
 if jsonb_array_length(p_keys)<>(select count(distinct k) from jsonb_array_elements(p_keys) k) then raise exception 'PDF duplicato nella parte'; end if;
 if exists(select 1 from public.commercial_report_email_parts where email_id=e.id and (plan_hash<>p_hash or total<>p_total)) then raise exception 'Piano parti variato'; end if;
 select * into current_part from public.commercial_report_email_parts where email_id=e.id and part=p_part;
 if found then
  if current_part.artifact_keys<>p_keys then raise exception 'Allegati parte variati'; end if;
  if current_part.status='sent' then return 'already_sent'; end if;
  if current_part.status<>'pending' then return 'requires_review'; end if;
 else
  if exists(select 1 from public.commercial_report_email_parts p where p.email_id=e.id and exists(select 1 from jsonb_array_elements(p_keys) k where p.artifact_keys @> jsonb_build_array(k))) then raise exception 'PDF duplicato fra parti'; end if;
  insert into public.commercial_report_email_parts(email_id,part,total,plan_hash,artifact_keys,status,lock_token) values(e.id,p_part,p_total,p_hash,p_keys,'pending',p_lock);
 end if;
 update public.commercial_report_email_parts set status='uncertain',lock_token=p_lock,last_error=null where email_id=e.id and part=p_part;
 return 'claimed';
end;
$$;

create or replace function public.commercial_report_authorize_resend(
 p_actor uuid,p_batch uuid,p_email uuid,p_claimed_at timestamptz,p_request uuid,p_reason text,p_accept_duplicate boolean
) returns boolean language plpgsql security invoker set search_path='' as $$
declare b public.commercial_report_batches; e public.commercial_report_emails;
begin
 select * into b from public.commercial_report_batches where id=p_batch for update;
 if not found or b.owner_id<>p_actor or (b.status<>'queued' and not (b.status='requested' and b.as_ready_revision is not null)) then raise exception 'Lotto non accessibile'; end if;
 if not exists(select 1 from public.commercial_report_settings s join public.utenti u on u.id=s.owner_id join public.ruoli r on r.id=u.ruolo_id
  where s.singleton and s.enabled and s.owner_id=p_actor and s.policy_hash=b.policy_hash and u.attivo and r.amministratore_workspace) then raise exception 'Delega non attiva'; end if;
 if p_accept_duplicate is distinct from true or length(trim(coalesce(p_reason,''))) not between 10 and 1000 or p_request is null then raise exception 'Conferma esplicita del reinvio mancante'; end if;
 if exists(select 1 from public.commercial_report_resend_history where request_id=p_request) then
  if exists(select 1 from public.commercial_report_resend_history where request_id=p_request and email_id=p_email and actor_id=p_actor) then return false; end if;
  raise exception 'Richiesta già utilizzata';
 end if;
 select * into e from public.commercial_report_emails where id=p_email and batch_id=p_batch for update;
 if not found or e.status<>'uncertain' or e.sent_at is not null or e.claimed_at is distinct from p_claimed_at or e.claimed_at is null or e.claimed_at>now()-interval '10 minutes' then raise exception 'Esito variato o tentativo ancora in corso: aggiornare lo stato'; end if;
 insert into public.commercial_report_resend_history(email_id,actor_id,request_id,reason,previous_attempt)
  values(e.id,p_actor,p_request,trim(p_reason),to_jsonb(e)||jsonb_build_object('parts',coalesce((select jsonb_agg(to_jsonb(p)) from public.commercial_report_email_parts p where p.email_id=e.id),'[]'::jsonb)));
 update public.commercial_report_email_parts set status='pending',last_error=null where email_id=e.id and status<>'sent';
 update public.commercial_report_emails set status='pending',worker_id=null,lock_token=null,claimed_at=null,provider_message_id=null,last_error=null where id=e.id;
 return true;
end;
$$;

-- Confirm every frozen route and every verified manifest artifact again at completion.
create or replace function public.commercial_report_finish_batch(p_batch uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
declare target public.commercial_report_batches;
begin
  select * into target from public.commercial_report_batches where id=p_batch for update;
  if not found or target.status not in ('queued','sent') then return false; end if;
  if not exists(select 1 from public.commercial_report_emails where batch_id=p_batch)
    or exists(select 1 from public.commercial_report_emails where batch_id=p_batch and status<>'sent') then return false; end if;
  if target.as_ready_revision is not null and (
    (select count(*) from public.commercial_report_emails where batch_id=p_batch) <> jsonb_array_length(target.as_ready_routes)
    or exists (
      select 1 from jsonb_to_recordset(target.as_ready_routes)
      as route(delivery_key text,recipient text,subject text,body text,artifact_keys jsonb)
      where not exists(
        select 1 from public.commercial_report_emails e where e.batch_id=p_batch and e.delivery_key=route.delivery_key
          and e.recipient=route.recipient and e.subject=route.subject and e.body=route.body
          and e.artifact_keys=route.artifact_keys and e.status='sent' and e.sent_at is not null
      )
    )
    or exists (
      select 1 from jsonb_array_elements(target.manifest) x where not exists(
        select 1 from public.commercial_report_files f where f.batch_id=p_batch and f.artifact_key=(x->>'key')
          and f.verified and f.period=target.period and f.network=(x->>'network') and f.source=(x->>'source')
      )
    )
  ) then return false; end if;
  update public.commercial_report_batches set status='sent' where id=p_batch;
  update public.commercial_report_settings
    set delivery_day=next_delivery_day,next_delivery_day=null,schedule_transition_batch_id=null
    where singleton and owner_id=target.owner_id and policy_hash=target.policy_hash
      and schedule_transition_batch_id=p_batch and next_delivery_day is not null;
  return true;
end;
$$;
revoke all on function public.commercial_report_finish_batch(uuid) from public,anon,authenticated;
grant execute on function public.commercial_report_finish_batch(uuid) to service_role;
