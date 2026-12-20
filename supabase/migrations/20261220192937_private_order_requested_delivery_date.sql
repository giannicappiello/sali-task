-- Preserve the existing draft locks, permissions, shipping and line handling.
-- Extend the current function without replacing its safeguards.
do $migration$
declare
  definition text;
  anchor constant text := 'data_ordine = (p_testata->>''data_ordine'')::date,';
  delivery constant text := 'data_consegna = case when modulo_ordini = ''private'' and p_testata ? ''data_consegna'' then nullif(p_testata->>''data_consegna'', '''')::date else data_consegna end,';
begin
  definition := pg_get_functiondef('public.aggiorna_ordine_operativo(uuid,jsonb,jsonb)'::regprocedure);
  if position(delivery in definition) > 0 then return; end if;
  if position(anchor in definition) = 0 then
    raise exception 'Impossibile aggiornare il salvataggio della data consegna: funzione non riconosciuta.';
  end if;
  execute replace(definition, anchor, anchor || E'\n    ' || delivery);
end;
$migration$;
