begin;

-- Honor explicit, non-expired HR screen grants without changing other settings.
do $levels$
declare original text; updated text;
begin
 original:=pg_get_functiondef('public.workspace_screen_level_for_user(uuid,text)'::regprocedure);
 updated:=replace(original,
  'when target_screen=''hr'' then case when workspace_module_enabled_for_user(t.id,''hr'') then ''scrittura'' else ''nessuno'' end',
  $hr$when target_screen='hr' then case
    when not workspace_module_enabled_for_user(t.id,'hr') then 'nessuno'
    when (select decisione from exception)='nega' then 'nessuno'
    when (select decisione from exception)='consenti' then coalesce((select livello_accesso from exception),'lettura')
    else 'scrittura' end$hr$);
 if updated=original then raise exception 'Unexpected HR screen level contract'; end if;
 original:=updated;
 updated:=replace(original,'when s.metadati->>''admin_only''=''true'' then ''nessuno''',
  $grant$when target_screen='impostazioni.hr' and (select decisione from exception)='consenti'
    and workspace_module_enabled_for_user(t.id,'hr') then coalesce((select livello_accesso from exception),'lettura')
   when s.metadati->>'admin_only'='true' then 'nessuno'$grant$);
 if updated=original then raise exception 'Unexpected admin-only screen contract'; end if;
 execute updated;
end $levels$;

-- Default HR writing is employee self-service. HR administration delegates
-- calendar management; existing HR managers retain management at writing level.
create function public.workspace_hr_can_manage(p_actor uuid) returns boolean
language sql stable security definer set search_path=public as $$
 select coalesce(workspace_user_is_admin()
  or workspace_screen_level_for_user(p_actor,'hr')='amministrazione'
  or workspace_screen_level_for_user(p_actor,'impostazioni.hr') in ('scrittura','amministrazione')
  or (workspace_screen_level_for_user(p_actor,'hr') in ('scrittura','amministrazione')
      and exists(select 1 from workspace_hr_members where user_id=p_actor and active and manager)),false)
$$;
revoke all on function public.workspace_hr_can_manage(uuid) from public,anon,authenticated;

create function public.workspace_hr_can_manage_employee(p_actor uuid,p_employee uuid) returns boolean
language sql stable security definer set search_path=public as $$
 select workspace_hr_can_manage(p_actor) and
  (workspace_user_is_admin() or p_actor=p_employee or workspace_hr_reviews_employee(p_actor,p_employee))
$$;
revoke all on function public.workspace_hr_can_manage_employee(uuid,uuid) from public,anon,authenticated;

do $operations$
declare original text; updated text;
begin
 original:=pg_get_functiondef('public.workspace_hr_save_calendar_request(jsonb)'::regprocedure);
 updated:=replace(original,
  'if not workspace_user_is_admin() and not exists(select 1 from workspace_hr_members m where m.user_id=actor and m.active and m.manager) then',
  'if not workspace_hr_can_manage(actor) then');
 if updated=original then raise exception 'Unexpected calendar management guard'; end if;
 execute updated;

 original:=pg_get_functiondef('public.workspace_hr_admin_request(jsonb)'::regprocedure);
 updated:=replace(original,
  'if not workspace_user_is_admin() and not exists(select 1 from workspace_hr_members m where m.user_id=v_actor and m.active and m.manager) then',
  'if not workspace_hr_can_manage(v_actor) then');
 if updated=original then raise exception 'Unexpected absence management guard'; end if;
 updated:=replace(updated,'  if v_target is null or not exists',
  $scope$  if not workspace_hr_can_manage_employee(v_actor,v_target) then
    raise exception 'Non sei responsabile di questo dipendente' using errcode='42501';
  end if;
  if v_target is null or not exists$scope$);
 execute updated;

 original:=pg_get_functiondef('public.workspace_hr_snapshot_clocking_history(date,boolean)'::regprocedure);
 updated:=replace(original,'can_manage:=admin or exists(select 1 from workspace_hr_members where user_id=actor and active and workspace_hr_members.manager);',
  'can_manage:=workspace_hr_can_manage(actor);');
 if updated=original then raise exception 'Unexpected HR snapshot management guard'; end if;
 updated:=replace(updated,'r.user_id<>actor and (admin or workspace_hr_reviews_employee(actor,r.user_id))',
  'r.user_id<>actor and (admin or (workspace_hr_reviews_employee(actor,r.user_id) and (workspace_screen_level_for_user(actor,''hr'') in (''scrittura'',''amministrazione'') or workspace_screen_level_for_user(actor,''impostazioni.hr'') in (''scrittura'',''amministrazione''))))');
 execute updated;

 -- Delegated reports use the already-scoped operational snapshot, without
 -- contracts, payroll, the global user directory or the administrative audit.
 original:=pg_get_functiondef('public.workspace_hr_snapshot(date,boolean)'::regprocedure);
 updated:=replace(original,'result:=public.workspace_hr_snapshot_clocking_history(p_month,p_config);',
 $snapshot$if p_config and not workspace_user_is_admin()
   and workspace_screen_level_for_user(workspace_hr_actor(),'impostazioni.hr') not in ('lettura','scrittura','amministrazione') then
   raise exception 'Rendicontazioni HR non autorizzate' using errcode='42501';
 end if;
 result:=public.workspace_hr_snapshot_clocking_history(p_month,p_config and workspace_user_is_admin());$snapshot$);
 if updated=original then raise exception 'Unexpected HR snapshot wrapper contract'; end if;
 execute updated;

 original:=pg_get_functiondef('public.workspace_hr_operate(text,jsonb)'::regprocedure);
 updated:=replace(original,'manager:=workspace_user_is_admin() or exists(select 1 from workspace_hr_members where user_id=actor and active and workspace_hr_members.manager);',
  'manager:=workspace_hr_can_manage(actor);');
 if updated=original then raise exception 'Unexpected HR operations management guard'; end if;
 updated:=replace(updated,'  if p_action=''request'' then',
 $request$  if p_action='request' then
    if not workspace_user_is_admin() and workspace_screen_level_for_user(actor,'hr') not in ('scrittura','amministrazione') then
      raise exception 'Scrittura HR non autorizzata' using errcode='42501';
    end if;$request$);
 updated:=replace(updated,'    target:=(p_data->>''user_id'')::uuid;',
 $shift$    target:=(p_data->>'user_id')::uuid;
    if not workspace_hr_can_manage_employee(actor,target) then raise exception 'Non sei responsabile di questo dipendente' using errcode='42501'; end if;$shift$);
 updated:=replace(updated,'  elsif p_action=''closure'' then',
 $closure$  elsif p_action='closure' then
    if not workspace_user_is_admin() then raise exception 'Chiusure aziendali riservate agli admin' using errcode='42501'; end if;$closure$);
 updated:=replace(updated,'    if a.user_id=actor then',
 $attendance$    if not workspace_hr_can_manage_employee(actor,a.user_id) then raise exception 'Non sei responsabile di questo dipendente' using errcode='42501'; end if;
    if a.user_id=actor then$attendance$);
 updated:=replace(updated,'  elsif p_action=''review'' then',
 $review$  elsif p_action='review' then
    if not workspace_user_is_admin()
      and workspace_screen_level_for_user(actor,'hr') not in ('scrittura','amministrazione')
      and workspace_screen_level_for_user(actor,'impostazioni.hr') not in ('scrittura','amministrazione') then
      raise exception 'Valutazione HR non autorizzata' using errcode='42501';
    end if;$review$);
 execute updated;

 original:=pg_get_functiondef('public.workspace_hr_actor()'::regprocedure);
 updated:=replace(original,'  return actor;',
 $read$  if not workspace_user_is_admin()
    and workspace_screen_level_for_user(actor,'hr')='nessuno'
    and workspace_screen_level_for_user(actor,'impostazioni.hr')='nessuno' then
    raise exception 'Accesso HR non autorizzato' using errcode='42501';
  end if;
  return actor;$read$);
 if updated=original then raise exception 'Unexpected HR actor guard'; end if;
 execute updated;
end $operations$;

-- Refresh effective screen levels in sessions that are already open.
update public.workspace_access_revision set revision=revision+1 where id;
notify pgrst,'reload schema';
commit;
