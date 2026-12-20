begin;
set local lock_timeout='5s';
alter table public.production_cost_configurations
  add column if not exists apply_to_history boolean not null default false;
comment on column public.production_cost_configurations.apply_to_history is
  'Esplicita applicazione della versione a tutte le lavorazioni pregresse, anche con preventivo congelato e senza limite di decorrenza.';
notify pgrst,'reload schema';
commit;
