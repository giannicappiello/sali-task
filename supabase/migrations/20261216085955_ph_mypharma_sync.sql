begin;
set local lock_timeout = '5s';

alter table public.ordini_moduli_configurazione
  add column sincronizza_mypharma boolean not null default false,
  add constraint ordini_mypharma_solo_ph check (not sincronizza_mypharma or modulo_ordini = 'ph');

create table public.ordini_ph_mypharma (
  ordine_id uuid primary key references public.ordini_testate(id) on delete cascade,
  stato text not null default 'in_attesa' check (stato in ('in_attesa', 'in_corso', 'inviato', 'errore', 'da_verificare')),
  mypharma_order_id text unique,
  errore text,
  accodato_il timestamptz not null default now(),
  avviato_il timestamptz,
  completato_il timestamptz
);
create index ordini_ph_mypharma_pending on public.ordini_ph_mypharma (accodato_il, ordine_id)
  where stato = 'in_attesa';
create unique index ordini_ph_mypharma_single_active on public.ordini_ph_mypharma (stato)
  where stato = 'in_corso';
alter table public.ordini_ph_mypharma enable row level security;
revoke all on public.ordini_ph_mypharma from public, anon, authenticated;
grant select on public.ordini_ph_mypharma to authenticated;
grant all on public.ordini_ph_mypharma to service_role;
create policy ordini_ph_mypharma_visible_parent on public.ordini_ph_mypharma
  for select to authenticated using (
    exists (select 1 from public.ordini_testate o where o.id = ordini_ph_mypharma.ordine_id and o.modulo_ordini = 'ph')
  );

create function public.ordini_ph_enqueue_mypharma() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.ordini_moduli_configurazione
    where modulo_ordini = 'ph' and sincronizza_mypharma
  ) then return new; end if;

  if auth.role() is distinct from 'service_role' and not coalesce((
    public.workspace_internal_user() and public.crm_has_module_level('ordini_ph', 'scrittura') and
    (public.workspace_team_agent_visible(new.codice_agente_mexal)
      or public.workspace_direct_order_customer_writable(new.codice_cliente, 'ph'))
  ), false) then
    raise insufficient_privilege using message = 'Conferma e sincronizzazione Ordini PH non autorizzate.';
  end if;

  insert into public.ordini_ph_mypharma (ordine_id) values (new.id)
    on conflict (ordine_id) do nothing;
  return new;
end;
$$;
revoke execute on function public.ordini_ph_enqueue_mypharma() from public, anon, authenticated;

create trigger ordini_ph_enqueue_mypharma
after update of stato, confermato_at on public.ordini_testate
for each row when (
  new.modulo_ordini = 'ph' and old.stato = 'bozza' and new.stato = 'aperto'
  and new.confermato_at is not null and new.versione_conferma > old.versione_conferma
)
execute function public.ordini_ph_enqueue_mypharma();

create function public.ordini_ph_claim_mypharma() returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  next_order uuid;
begin
  -- The MyPharma login token is associated with one account. Serialize logins and sends.
  if not pg_catalog.pg_try_advisory_xact_lock(1621948931) then return null; end if;
  update public.ordini_ph_mypharma
  set stato = 'da_verificare', completato_il = now(),
      errore = 'Invio interrotto. Verifica l’ordine in MyPharma prima di ritentare.'
  where stato = 'in_corso' and avviato_il < now() - interval '20 minutes';

  if exists (select 1 from public.ordini_ph_mypharma where stato = 'in_corso')
    or not exists (
      select 1 from public.ordini_moduli_configurazione
      where modulo_ordini = 'ph' and sincronizza_mypharma
    ) then return null; end if;

  select ordine_id into next_order from public.ordini_ph_mypharma
  where stato = 'in_attesa' order by accodato_il, ordine_id limit 1 for update;
  if next_order is not null then
    update public.ordini_ph_mypharma set stato = 'in_corso', avviato_il = now()
    where ordine_id = next_order;
  end if;
  return next_order;
end;
$$;
revoke execute on function public.ordini_ph_claim_mypharma() from public, anon, authenticated;
grant execute on function public.ordini_ph_claim_mypharma() to service_role;
notify pgrst, 'reload schema';
commit;
