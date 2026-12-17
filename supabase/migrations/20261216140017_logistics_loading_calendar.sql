begin;
set local lock_timeout='5s';

-- Independent module and both screens remain managed by the standard catalog.
insert into public.workspace_moduli(codice,nome,descrizione,tipo,area,aree,percorso,provider,sempre_disponibile,assegnabile_reparto,configurabile_ruolo,mostra_menu,attivo,ordine,icona)
values('calendario_logistica','Calendario carico/scarico','Prenotazioni corrieri e appuntamenti di magazzino.','modulo','logistica',array['logistica'],'/logistica/calendario-carico-scarico','workspace',false,true,true,true,true,67,'calendar')
on conflict(codice) do nothing;
insert into public.workspace_schermate(codice,nome,descrizione,provider,percorso,chiave_componente,protetta,attiva,ordine,area,aree,icona,metadati) values
('logistica.calendario','Calendario carico/scarico','Calendario giornaliero e settimanale, appuntamenti e configurazione.','workspace','/logistica/calendario-carico-scarico','logistics-calendar',false,true,67,'logistica',array['logistica'],'calendar','{"required_permissions":["logistics.calendar.read","logistics.calendar.write","logistics.calendar.configure"],"independent_access":true}'),
('logistica.prenotazione_pubblica','Prenotazione corrieri','Pagina pubblica: espone soltanto disponibilità e conferma della propria prenotazione.','workspace','/prenota-carico-scarico','logistics-public-booking',false,true,68,'logistica',array['logistica'],'truck','{"public":true}')
on conflict(codice) do nothing;
insert into public.workspace_moduli_schermate(modulo_codice,schermata_codice,ordine,predefinita,visibile_menu) values
('calendario_logistica','logistica.calendario',10,true,true),('calendario_logistica','logistica.prenotazione_pubblica',20,false,false) on conflict do nothing;
insert into public.workspace_menu_moduli(voce_codice,modulo_codice,ordine) values('logistica','calendario_logistica',30) on conflict do nothing;
insert into public.permessi(codice,descrizione,modulo) values
('logistics.calendar.read','Consulta il calendario carico/scarico','calendario_logistica'),
('logistics.calendar.write','Aggiunge, modifica e annulla appuntamenti di magazzino','calendario_logistica'),
('logistics.calendar.configure','Configura il calendario e il responsabile delle notifiche','calendario_logistica') on conflict do nothing;
insert into public.notifiche_regole(codice,nome,descrizione,gruppo,anticipo_minuti)
values('logistics_booking','Prenotazione carico/scarico','Avvisa il responsabile di magazzino di nuove prenotazioni e variazioni.','Logistica','{}') on conflict do nothing;
insert into public.reparti_moduli(reparto_id,modulo) select id,'calendario_logistica' from public.reparti where lower(btrim(nome)) in ('magazzino','logistica') and attivo is not false on conflict do nothing;
insert into public.ruoli_moduli(ruolo_id,modulo,livello_accesso)
select distinct u.ruolo_id,'calendario_logistica',coalesce(rm.livello_accesso,'scrittura')
from public.utenti u join public.utenti_reparti ur on ur.utente_id=u.id join public.reparti d on d.id=ur.reparto_id
left join public.ruoli_moduli rm on rm.ruolo_id=u.ruolo_id and rm.modulo='magazzino'
where lower(btrim(d.nome)) in ('magazzino','logistica') and u.attivo is not false and u.ruolo_id is not null on conflict do nothing;

create table public.logistics_calendar_settings (
 id boolean primary key default true check(id),
 department_id uuid not null references public.reparti(id),
 manager_id uuid not null references public.utenti(id),
 public_enabled boolean not null default true,
 location text not null default 'Magazzino Progrè — Avellino' check(length(location) between 1 and 300),
 updated_at timestamptz not null default now()
);
insert into public.logistics_calendar_settings(id,department_id,manager_id)
select true,d.id,u.id from public.reparti d cross join public.utenti u
where lower(btrim(d.nome))='magazzino' and lower(btrim(u.nome))='paolo' and lower(btrim(u.cognome))='casaburo' and u.attivo is not false;
do $$ begin if not exists(select 1 from public.logistics_calendar_settings) then raise exception 'Configurare reparto Magazzino e responsabile Paolo Casaburo';end if;end $$;

create table public.logistics_bookings (
 id uuid primary key default gen_random_uuid(), request_id uuid not null unique,
 day date not null check(extract(isodow from day) between 1 and 5),
 slot time not null check(slot>=time '08:00' and slot<time '16:00' and extract(minute from slot) in (0,30) and extract(second from slot)=0),
 kind text not null check(kind in ('delivery','pickup','blocked')),
 carrier text not null check(length(carrier) between 1 and 160),
 contact_name text not null check(length(contact_name) between 1 and 160),
 reference text not null check(length(reference) between 1 and 240),
 phone text not null default '' check(length(phone)<=60),
 email text not null default '' check(length(email)<=254),
 notes text not null default '' check(length(notes)<=2000),
 status text not null default 'confirmed' check(status in ('confirmed','cancelled','completed')),
 version integer not null default 1, task_id uuid references public.v4_fasi_progetto(id),
 created_by uuid references public.utenti(id), updated_by uuid references public.utenti(id),
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create unique index logistics_bookings_occupied_slot on public.logistics_bookings(day,slot) where status<>'cancelled';
create index logistics_bookings_calendar on public.logistics_bookings(day,status);
create table public.logistics_booking_events (
 id bigint generated always as identity primary key, booking_id uuid not null references public.logistics_bookings(id),
 actor uuid references public.utenti(id), operation text not null, before_data jsonb, after_data jsonb not null,
 created_at timestamptz not null default now()
);
create table public.logistics_booking_rate (
 key text not null, bucket timestamptz not null, requests integer not null, primary key(key,bucket)
);
-- All access is mediated by the server; no anonymous table reads or direct RPC writes.
alter table public.logistics_calendar_settings enable row level security;
alter table public.logistics_bookings enable row level security;
alter table public.logistics_booking_events enable row level security;
alter table public.logistics_booking_rate enable row level security;
revoke all on public.logistics_calendar_settings,public.logistics_bookings,public.logistics_booking_events,public.logistics_booking_rate from anon,authenticated;
grant all on public.logistics_calendar_settings,public.logistics_bookings,public.logistics_booking_events,public.logistics_booking_rate to service_role;
grant usage,select on sequence public.logistics_booking_events_id_seq to service_role;

create function public.logistics_calendar_rate(p_key text,p_limit integer,p_minutes integer) returns boolean
language plpgsql security invoker set search_path=public as $$
declare n integer; b timestamptz;
begin
 b:=to_timestamp(floor(extract(epoch from now())/(p_minutes*60))*(p_minutes*60));
 insert into public.logistics_booking_rate(key,bucket,requests) values(p_key,b,1)
 on conflict(key,bucket) do update set requests=logistics_booking_rate.requests+1 returning requests into n;
 delete from public.logistics_booking_rate where bucket<now()-interval '2 days';
 return n<=p_limit;
end $$;
revoke all on function public.logistics_calendar_rate(text,integer,integer) from public,anon,authenticated;
grant execute on function public.logistics_calendar_rate(text,integer,integer) to service_role;

create function public.logistics_booking_save(p_data jsonb,p_actor uuid default null) returns jsonb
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
  -- Existing notification trigger also queues push delivery according to preferences.
  insert into public.notifiche(utente_id,titolo,messaggio,tipo,evento,url,task_id,metadata)
  values(cfg.manager_id,case when bid is null then 'Nuova prenotazione carico/scarico' else 'Appuntamento carico/scarico aggiornato' end,title||' · '||b.reference,'sistema','logistics_booking','/logistica/calendario-carico-scarico?data='||b.day,b.task_id,jsonb_build_object('booking_id',b.id,'status',b.status));
 end if;
 insert into public.logistics_booking_events(booking_id,actor,operation,before_data,after_data)
 values(b.id,p_actor,case when bid is null then 'create' else 'update' end,case when bid is not null then to_jsonb(previous) else null end,to_jsonb(b));
 return to_jsonb(b);
end $$;
revoke all on function public.logistics_booking_save(jsonb,uuid) from public,anon,authenticated;
grant execute on function public.logistics_booking_save(jsonb,uuid) to service_role;
notify pgrst,'reload schema';
commit;
