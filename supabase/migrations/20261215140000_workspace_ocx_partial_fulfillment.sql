-- Keep the original per-type slot at ''. Mexal-derived OCMs occupy their own native-reference slot.
alter table public.ordini_documenti_mexal add column chiave_evasione text not null default '';
alter table public.ordini_documenti_mexal drop constraint ordini_documenti_mexal_pkey;
alter table public.ordini_documenti_mexal add constraint ordini_documenti_mexal_pkey
  primary key (ordine_id, tipo_documento, chiave_evasione);
alter table public.ordini_documenti_mexal add constraint ordini_documenti_mexal_chiave_evasione_check
  check (chiave_evasione = '' or (tipo_documento = 'OCM' and modulo = 'ORDINIPR'
    and sigla = 'OC' and serie is not null and numero is not null and anno is not null
    and chiave_evasione = concat_ws('+', sigla, serie, numero, anno)));

create or replace function public.workspace_apply_ocx_fulfillment(
  p_source uuid, p_observed_at timestamptz, p_payload jsonb, p_lines jsonb, p_documents jsonb,
  p_reason_code text, p_reason_description text
) returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  source public.ordini_documenti_mexal%rowtype;
  child public.ordini_documenti_mexal%rowtype;
  target uuid;
  entry jsonb;
  refs jsonb := '[]'::jsonb;
  row_data jsonb;
  doc_lines jsonb;
  doc_payload jsonb;
  customer text;
  series integer;
  num text;
  yr integer;
  imported integer := 0;
begin
  select * into strict source from public.ordini_documenti_mexal where id = p_source for update;
  if source.tipo_documento <> 'OCX' or source.modulo is distinct from 'ORDINIPR' or source.sigla <> 'OC'
    or source.numero is null or source.serie is null or source.anno is null then
    raise exception 'Sorgente OCX non valida';
  end if;
  if p_observed_at is null or p_observed_at > clock_timestamp() + interval '30 seconds' then
    raise exception 'Data lettura Mexal non valida';
  end if;
  if source.stato_operativo = 'EVASO' or greatest(source.verificato_il, source.aggiornato_il) >= p_observed_at then return -1; end if;
  select codice_cliente into strict customer from public.ordini_testate where id = source.ordine_id;
  if customer is null or p_payload->>'cod_modulo' is distinct from 'X' or p_payload->>'sigla' is distinct from 'OC'
    or p_payload->>'numero' is distinct from source.numero or (p_payload->>'serie')::integer is distinct from source.serie
    or left(p_payload->>'data_documento',4) is distinct from source.anno::text
    or p_payload->>'cod_conto' is distinct from customer
    or jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0
    or jsonb_typeof(p_documents) is distinct from 'array' then raise exception 'Snapshot OCX non valido'; end if;

  for entry in select value from jsonb_array_elements(p_documents) loop
    series := (entry->>'series')::integer;
    num := entry->>'number';
    yr := (entry->>'year')::integer;
    doc_payload := entry->'payload';
    doc_lines := entry->'lines';
    if series is null or series < 1 or num is null or num !~ '^[1-9][0-9]*$'
      or yr is null or doc_payload->>'cod_modulo' is distinct from 'M' or doc_payload->>'sigla' is distinct from 'OC'
      or doc_payload->>'numero' is distinct from num or (doc_payload->>'serie')::integer is distinct from series
      or left(doc_payload->>'data_documento',4) is distinct from yr::text
      or doc_payload->>'cod_conto' is distinct from customer
      or jsonb_typeof(doc_lines) is distinct from 'array' or jsonb_array_length(doc_lines) = 0 then
      raise exception 'Snapshot OCM non valido';
    end if;
    select * into child from public.ordini_documenti_mexal
      where sigla='OC' and serie=series and numero=num and anno=yr for update;
    if found then
      if child.ordine_id <> source.ordine_id or child.tipo_documento <> 'OCM' or child.modulo is distinct from source.modulo then
        raise exception 'Riferimento OCM già associato a un altro documento Workspace';
      end if;
      target := child.id;
      if greatest(child.verificato_il, child.aggiornato_il) >= p_observed_at or child.stato_operativo = 'EVASO' then continue; end if;
      update public.ordini_documenti_mexal set dati_mexal=doc_payload, presente_in_mexal=true,
        stato_operativo='APERTO', verificato_il=p_observed_at, ultimo_sync_mexal=p_observed_at, aggiornato_il=p_observed_at, errore=null where id=target;
    else
      insert into public.ordini_documenti_mexal
        (ordine_id,tipo_documento,chiave_evasione,stato,modulo,sigla,serie,numero,anno,cod_modulo,dati_mexal,verificato_il,ultimo_sync_mexal,aggiornato_il)
      values (source.ordine_id,'OCM',concat_ws('+','OC',series,num,yr),'reconciled',source.modulo,'OC',series,num,yr,'M',doc_payload,p_observed_at,p_observed_at,p_observed_at)
      returning id into target;
    end if;
    refs := refs || jsonb_build_array(jsonb_build_object('id', target, 'lines', doc_lines));
    imported := imported + 1;
  end loop;

  update public.ordini_documenti_mexal set dati_mexal=p_payload, presente_in_mexal=true,
    stato_operativo='APERTO', verificato_il=p_observed_at, ultimo_sync_mexal=p_observed_at, aggiornato_il=p_observed_at, errore=null,
    causale_magazzino_codice=p_reason_code, causale_magazzino_descrizione=p_reason_description where id=p_source;
  refs := refs || jsonb_build_array(jsonb_build_object('id', p_source, 'lines', p_lines));

  for entry in select value from jsonb_array_elements(refs) loop
    target := (entry->>'id')::uuid;
    doc_lines := entry->'lines';
    for row_data in select value from jsonb_array_elements(doc_lines) loop
      if coalesce(btrim(row_data->>'codice_articolo'),'')='' or coalesce((row_data->>'quantita')::numeric,0)<=0 then
        raise exception 'Riga documento non valida';
      end if;
      insert into public.ordini_documenti_mexal_righe
        (documento_mexal_id,ordine_riga_id,posizione,codice_articolo,descrizione,quantita,prezzo,sconto,dati_mexal,aggiornato_il)
      values (target,
        (select case when count(*)=1 then (array_agg(r.id))[1] end from public.ordini_righe r
          where r.ordine_id=source.ordine_id and r.codice_articolo=row_data->>'codice_articolo'),
        (row_data->>'posizione')::integer,row_data->>'codice_articolo',row_data->>'descrizione',
        (row_data->>'quantita')::numeric,(row_data->>'prezzo')::numeric,row_data->>'sconto',coalesce(row_data->'dati_mexal','{}'::jsonb),p_observed_at)
      on conflict (documento_mexal_id,posizione) do update set ordine_riga_id=excluded.ordine_riga_id,
        codice_articolo=excluded.codice_articolo,descrizione=excluded.descrizione,quantita=excluded.quantita,
        prezzo=excluded.prezzo,sconto=excluded.sconto,dati_mexal=excluded.dati_mexal,aggiornato_il=excluded.aggiornato_il;
    end loop;
    delete from public.ordini_documenti_mexal_righe r where r.documento_mexal_id=target and not exists
      (select from jsonb_array_elements(doc_lines) j where (j->>'posizione')::integer=r.posizione);
  end loop;
  return imported;
end;
$$;
revoke all on function public.workspace_apply_ocx_fulfillment(uuid,timestamptz,jsonb,jsonb,jsonb,text,text) from public, anon, authenticated;
grant execute on function public.workspace_apply_ocx_fulfillment(uuid,timestamptz,jsonb,jsonb,jsonb,text,text) to service_role;
