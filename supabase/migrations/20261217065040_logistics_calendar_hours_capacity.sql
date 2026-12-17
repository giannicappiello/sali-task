begin;
set local lock_timeout='5s';
alter table public.logistics_calendar_settings
 add column opening_time time not null default '08:00',
 add column closing_time time not null default '16:00',
 add column vehicles_per_slot integer not null default 1,
 add constraint logistics_calendar_hours_check check(opening_time<closing_time and extract(minute from opening_time) in (0,30) and extract(second from opening_time)=0 and extract(minute from closing_time) in (0,30) and extract(second from closing_time)=0),
 add constraint logistics_calendar_capacity_check check(vehicles_per_slot between 1 and 50);

drop index public.logistics_bookings_occupied_slot;
create index logistics_bookings_active_slot on public.logistics_bookings(day,slot) where status<>'cancelled';
alter table public.logistics_bookings drop constraint logistics_bookings_slot_check;
alter table public.logistics_bookings add constraint logistics_bookings_half_hour_check check(slot<time '24:00' and extract(minute from slot) in (0,30) and extract(second from slot)=0);

-- Serialize capacity checks for each slot, including writes from the original
-- booking RPC. Settings retain a shared lock until the booking transaction ends.
create function public.logistics_booking_capacity_guard() returns trigger
language plpgsql security invoker set search_path=public as $$
declare cfg public.logistics_calendar_settings%rowtype; occupied integer; blocked boolean;
begin
 if new.status='cancelled' then return new;end if;
 if tg_op='UPDATE' then
  if old.status<>'cancelled' and new.day=old.day and new.slot=old.slot and new.kind=old.kind then return new;end if;
 end if;
 select * into strict cfg from public.logistics_calendar_settings where id for share;
 if new.slot<cfg.opening_time or new.slot>=cfg.closing_time then raise exception 'OUTSIDE_HOURS';end if;
 if (new.day+new.slot) at time zone 'Europe/Rome'<=now() then raise exception 'PAST_SLOT';end if;
 perform pg_advisory_xact_lock(hashtextextended('logistics-slot:'||new.day::text||':'||new.slot::text,0));
 select count(*),coalesce(bool_or(kind='blocked'),false) into occupied,blocked
 from public.logistics_bookings where day=new.day and slot=new.slot and status<>'cancelled' and id<>new.id;
 if blocked or (new.kind='blocked' and occupied>0) or occupied>=cfg.vehicles_per_slot then raise exception 'SLOT_FULL' using errcode='23505';end if;
 return new;
end $$;
revoke all on function public.logistics_booking_capacity_guard() from public,anon,authenticated;
grant execute on function public.logistics_booking_capacity_guard() to service_role;
create trigger logistics_booking_capacity_guard before insert or update of day,slot,status,kind on public.logistics_bookings for each row execute function public.logistics_booking_capacity_guard();

create function public.logistics_calendar_settings_save(p_data jsonb,p_actor uuid) returns jsonb
language plpgsql security invoker set search_path=public as $$
declare cfg public.logistics_calendar_settings%rowtype; op time; cl time; cap integer;
begin
 if p_actor is null or not exists(select 1 from public.utenti where id=p_actor and attivo is not false)
  or public.workspace_screen_permission_for_user(p_actor,'logistics.calendar.configure','logistica.calendario') is distinct from true then raise exception 'FORBIDDEN';end if;
 select * into strict cfg from public.logistics_calendar_settings where id for update;
 op:=(p_data->>'opening_time')::time;cl:=(p_data->>'closing_time')::time;cap:=(p_data->>'vehicles_per_slot')::integer;
 if op is null or cl is null or cap is null or op>=cl or cap not between 1 and 50 then raise exception 'INVALID_SCHEDULE';end if;
 -- Existing bookings are never moved or silently hidden by a configuration edit.
 if exists(select 1 from public.logistics_bookings where status<>'cancelled' and (day+slot) at time zone 'Europe/Rome'>now() and (slot<op or slot>=cl)) then raise exception 'SCHEDULE_BOOKINGS_CONFLICT';end if;
 if exists(select 1 from public.logistics_bookings where status<>'cancelled' and kind<>'blocked' and (day+slot) at time zone 'Europe/Rome'>now() group by day,slot having count(*)>cap) then raise exception 'CAPACITY_BOOKINGS_CONFLICT';end if;
 if not exists(select 1 from public.utenti where id=(p_data->>'manager_id')::uuid and attivo is not false)
  or not exists(select 1 from public.reparti where id=(p_data->>'department_id')::uuid and attivo is not false) then raise exception 'INVALID_SCHEDULE';end if;
 update public.logistics_calendar_settings set opening_time=op,closing_time=cl,vehicles_per_slot=cap,
  manager_id=(p_data->>'manager_id')::uuid,department_id=(p_data->>'department_id')::uuid,
  public_enabled=(p_data->>'public_enabled')::boolean,location=btrim(p_data->>'location'),updated_at=now()
 where id returning * into cfg;
 return to_jsonb(cfg);
end $$;
revoke all on function public.logistics_calendar_settings_save(jsonb,uuid) from public,anon,authenticated;
grant execute on function public.logistics_calendar_settings_save(jsonb,uuid) to service_role;
notify pgrst,'reload schema';
commit;
