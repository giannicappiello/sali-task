begin;

create or replace function public.logistics_booking_save(p_data jsonb,p_actor uuid default null) returns jsonb
language plpgsql security invoker set search_path=public as $$
declare
 cfg public.logistics_calendar_settings%rowtype;
 b public.logistics_bookings%rowtype; previous public.logistics_bookings%rowtype;
 rid uuid:=(p_data->>'request_id')::uuid; bid uuid:=nullif(p_data->>'id','')::uuid;
 d date:=(p_data->>'day')::date; t time:=(p_data->>'slot')::time;
 st text:=coalesce(p_data->>'status','confirmed'); k text:=p_data->>'kind';
 title text; description text; task uuid;
begin
 select * into strict cfg from public.logistics_calendar_settings where id for share;
 if p_actor is null then
  if not cfg.public_enabled or bid is not null or k not in ('delivery','pickup') or st<>'confirmed' then raise exception 'FORBIDDEN';end if;
 else
  if not exists(select 1 from public.utenti where id=p_actor and attivo is not false)
    or public.workspace_screen_permission_for_user(p_actor,'logistics.calendar.write','logistica.calendario') is distinct from true then raise exception 'FORBIDDEN';end if;
 end if;
 if bid is null then
  select * into b from public.logistics_bookings where request_id=rid;
  if found then
   if b.day<>d or b.slot<>t or b.carrier<>btrim(p_data->>'carrier') or b.reference<>btrim(p_data->>'reference') or b.kind<>k or b.contact_name<>btrim(p_data->>'contact_name') or b.email<>coalesce(p_data->>'email','') or b.phone<>coalesce(p_data->>'phone','') then raise exception 'REQUEST_CONFLICT';end if;
   return to_jsonb(b);
  end if;
 else
  select * into strict previous from public.logistics_bookings where id=bid for update;
  if previous.version<>(p_data->>'version')::integer or not(p_data ? 'version') then raise exception 'VERSION_CONFLICT';end if;
  if previous.kind='blocked' and k<>'blocked' then raise exception 'INVALID_BOOKING';end if;
 end if;
 if st<>'cancelled' and (bid is null or d<>previous.day or t<>previous.slot) and (d<(now() at time zone 'Europe/Rome')::date or d>(now() at time zone 'Europe/Rome')::date+180 or (d+t) at time zone 'Europe/Rome'<=now()) then raise exception 'PAST_SLOT';end if;
 if k<>'blocked' and coalesce(nullif(btrim(p_data->>'phone'),''),nullif(btrim(p_data->>'email'),'')) is null then raise exception 'CONTACT_REQUIRED';end if;
 if bid is null then
  insert into public.logistics_bookings(request_id,day,slot,kind,carrier,contact_name,reference,phone,email,notes,status,created_by,updated_by)
  values(rid,d,t,k,btrim(p_data->>'carrier'),btrim(p_data->>'contact_name'),btrim(p_data->>'reference'),coalesce(p_data->>'phone',''),coalesce(p_data->>'email',''),coalesce(p_data->>'notes',''),st,p_actor,p_actor) returning * into b;
 else
  update public.logistics_bookings set day=d,slot=t,kind=k,carrier=btrim(p_data->>'carrier'),contact_name=btrim(p_data->>'contact_name'),reference=btrim(p_data->>'reference'),phone=coalesce(p_data->>'phone',''),email=coalesce(p_data->>'email',''),notes=coalesce(p_data->>'notes',''),status=st,version=version+1,updated_by=p_actor,updated_at=now() where id=bid returning * into b;
 end if;
 if b.kind<>'blocked' then
  title:=case when b.status='cancelled' then '[Annullato] ' else '' end||case when b.kind='delivery' then 'Consegna' else 'Ritiro' end||' '||to_char(b.day,'DD/MM/YYYY')||' '||to_char(b.slot,'HH24:MI')||' — '||b.carrier;
  description:='Cliente/fornitore: '||b.reference||E'\nReferente: '||b.contact_name||E'\nTelefono: '||b.phone||E'\nEmail: '||b.email||E'\nNote: '||b.notes||E'\nCalendario: /logistica/calendario-carico-scarico?data='||b.day;
  if b.task_id is null then
   insert into public.v4_fasi_progetto(titolo,descrizione,reparto_id,assegnato_a,deadline,stato,priorita,source_type,source_id,creato_da,modificato_da)
   values(title,description,cfg.department_id,cfg.manager_id,b.day,case when b.status='cancelled' then 'annullata' when b.status='completed' then 'evaso' else 'da_evadere' end,'media','logistics_booking',b.id,p_actor,p_actor) returning id into task;
   insert into public.v4_fase_reparti(fase_id,reparto_id) values(task,cfg.department_id);
   update public.logistics_bookings set task_id=task where id=b.id returning * into b;
  else
   update public.v4_fasi_progetto set titolo=title,descrizione=description,deadline=b.day,stato=case when b.status='cancelled' then 'annullata' when b.status='completed' then 'evaso' else 'da_evadere' end,completato_at=case when b.status='completed' then now() else null end,modificato_da=p_actor,updated_at=now() where id=b.task_id;
  end if;
  -- notifiche.task_id references legacy tasks, not v4_fasi_progetto.
  -- Keep the Workspace task in metadata and use the calendar URL for navigation.
  -- Existing notification trigger also queues push delivery according to preferences.
  insert into public.notifiche(utente_id,titolo,messaggio,tipo,evento,url,metadata)
  values(cfg.manager_id,case when bid is null then 'Nuova prenotazione carico/scarico' else 'Appuntamento carico/scarico aggiornato' end,title||' · '||b.reference,'sistema','logistics_booking','/logistica/calendario-carico-scarico?data='||b.day,jsonb_build_object('booking_id',b.id,'status',b.status,'workspace_task_id',b.task_id));
 end if;
 insert into public.logistics_booking_events(booking_id,actor,operation,before_data,after_data)
 values(b.id,p_actor,case when bid is null then 'create' else 'update' end,case when bid is not null then to_jsonb(previous) else null end,to_jsonb(b));
 return to_jsonb(b);
end $$;
revoke all on function public.logistics_booking_save(jsonb,uuid) from public,anon,authenticated;
grant execute on function public.logistics_booking_save(jsonb,uuid) to service_role;
notify pgrst,'reload schema';
commit;
