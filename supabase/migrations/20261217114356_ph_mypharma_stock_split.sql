begin;
set local lock_timeout = '5s';

alter table public.ordini_ph_mypharma
  add column stato_principale text check (stato_principale in ('in_attesa', 'in_corso', 'inviato', 'da_verificare')),
  add column stato_stralcio text check (stato_stralcio in ('in_attesa', 'in_corso', 'inviato', 'da_verificare')),
  add column mypharma_ox_order_id text unique,
  add constraint ordini_ph_mypharma_principale_confermato
    check (stato_principale is distinct from 'inviato' or mypharma_order_id is not null),
  add constraint ordini_ph_mypharma_stralcio_confermato
    check (stato_stralcio is distinct from 'inviato' or mypharma_ox_order_id is not null),
  add constraint ordini_ph_mypharma_ordini_distinti
    check (mypharma_order_id <> mypharma_ox_order_id);

create or replace function public.ordini_ph_claim_mypharma() returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  next_order uuid;
begin
  if not pg_catalog.pg_try_advisory_xact_lock(1621948931) then return null; end if;

  update public.ordini_ph_mypharma
  set stato = 'inviato', completato_il = now(), errore = null
  where stato = 'in_corso' and avviato_il < now() - interval '20 minutes'
    and (stato_principale = 'inviato' or stato_stralcio = 'inviato')
    and coalesce(stato_principale, 'inviato') = 'inviato'
    and coalesce(stato_stralcio, 'inviato') = 'inviato';

  update public.ordini_ph_mypharma
  set stato = 'da_verificare', completato_il = now(),
      stato_principale = case when stato_principale = 'in_corso' then 'da_verificare' else stato_principale end,
      stato_stralcio = case when stato_stralcio = 'in_corso' then 'da_verificare' else stato_stralcio end,
      errore = coalesce(errore, 'Invio interrotto. Verifica l’ordine in MyPharma prima di ritentare.')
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
