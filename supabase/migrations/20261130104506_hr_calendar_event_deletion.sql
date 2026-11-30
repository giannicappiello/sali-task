begin;

-- A manager can edit an existing personal overtime event as well. The edit
-- withdraws the previous approval and requires another review, never self-approval.
do $edit$
declare original text; updated text;
begin
 original:=pg_get_functiondef('public.workspace_hr_save_calendar_request(jsonb)'::regprocedure);
 updated:=replace(original,
 $old$  if target=actor and previous.status='approved' and (kind='overtime' or previous.kind='overtime') then
   raise exception 'Il tuo straordinario approvato deve essere modificato da un altro responsabile';
  end if;
$old$,'');
 if updated=original then raise exception 'Unexpected personal overtime editing guard'; end if;
 original:=updated;
 updated:=replace(original,
 $old$  update workspace_hr_requests r set kind=p_data->>'kind', starts_at=starts, ends_at=ends, note=v_note,
   reviewed_by=case when r.status='approved' then actor else r.reviewed_by end,
   reviewed_at=case when r.status='approved' then now() else r.reviewed_at end$old$,
 $new$  update workspace_hr_requests r set kind=p_data->>'kind', starts_at=starts, ends_at=ends, note=v_note,
   status=case when target=actor and ((p_data->>'kind')='overtime' or previous.kind='overtime') then 'pending' else r.status end,
   reviewed_by=case when target=actor and ((p_data->>'kind')='overtime' or previous.kind='overtime') then null when r.status='approved' then actor else r.reviewed_by end,
   reviewed_at=case when target=actor and ((p_data->>'kind')='overtime' or previous.kind='overtime') then null when r.status='approved' then now() else r.reviewed_at end,
   review_note=case when target=actor and ((p_data->>'kind')='overtime' or previous.kind='overtime') then null else r.review_note end$new$);
 if updated=original then raise exception 'Unexpected calendar update contract'; end if;
 execute updated;
end $edit$;

-- Remove an event from calendars/calculations while retaining its original
-- request, approvals and a complete before/after audit trail.
create function public.workspace_hr_delete_calendar_request(p_data jsonb)
returns jsonb language plpgsql security definer set search_path=public as $delete$
declare
 actor uuid:=workspace_hr_actor();
 target uuid:=(p_data->>'user_id')::uuid;
 request_id uuid:=(p_data->>'id')::uuid;
 key uuid:=(p_data->>'request_key')::uuid;
 reason text:=btrim(coalesce(p_data->>'note',''));
 previous public.workspace_hr_requests;
 saved public.workspace_hr_requests;
 replay jsonb; result jsonb;
begin
 if not workspace_hr_can_manage(actor) then raise exception 'Gestione HR non autorizzata' using errcode='42501'; end if;
 if target is null or request_id is null or key is null then raise exception 'Identificativi eliminazione obbligatori'; end if;
 if not workspace_hr_can_manage_employee(actor,target) then raise exception 'Non sei responsabile di questo dipendente' using errcode='42501'; end if;
 if not exists(select 1 from workspace_hr_members m join utenti u on u.id=m.user_id where m.user_id=target and m.active and u.attivo is not false) then raise exception 'Dipendente non attivo'; end if;
 if reason='' or length(reason)>2000 then raise exception 'Inserisci una motivazione (massimo 2000 caratteri)'; end if;
 perform pg_advisory_xact_lock(hashtextextended('hr-calendar-delete-key:'||actor||':'||key,0));
 perform pg_advisory_xact_lock(hashtextextended('hr:'||target,0));
 select details into replay from workspace_hr_audit where actor_id=actor and action='calendar_request.delete' and details->>'request_key'=key::text limit 1;
 if found then
  if replay->'payload' is distinct from (p_data-'request_key') then raise exception 'Identificativo eliminazione già utilizzato con dati diversi'; end if;
  return replay->'result';
 end if;
 select * into previous from workspace_hr_requests where id=request_id and user_id=target for update;
 if not found or previous.status not in ('approved','pending') or previous.kind not in ('leave','permission','illness','pregnancy','overtime') then
  raise exception 'Evento non eliminabile o già eliminato. Aggiorna il prospetto';
 end if;
 if jsonb_typeof(p_data->'expected') is distinct from 'object'
  or p_data->'expected'->>'kind' is distinct from previous.kind
  or (p_data->'expected'->>'starts_at')::timestamptz is distinct from previous.starts_at
  or (p_data->'expected'->>'ends_at')::timestamptz is distinct from previous.ends_at
  or p_data->'expected'->>'note' is distinct from previous.note
  or p_data->'expected'->>'status' is distinct from previous.status then
  raise exception 'Evento modificato da un altro utente. Aggiorna il prospetto prima di eliminarlo';
 end if;
 update workspace_hr_requests set status='cancelled' where id=request_id returning * into saved;
 result:=jsonb_build_object('id',saved.id,'status',saved.status,'deleted',true);
 insert into workspace_hr_audit(actor_id,action,target_id,details) values(actor,'calendar_request.delete',saved.id,
  jsonb_build_object('request_key',key,'payload',p_data-'request_key','reason',reason,'before',to_jsonb(previous),'after',to_jsonb(saved),'result',result));
 return result;
end $delete$;
revoke all on function public.workspace_hr_delete_calendar_request(jsonb) from public,anon;
grant execute on function public.workspace_hr_delete_calendar_request(jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
