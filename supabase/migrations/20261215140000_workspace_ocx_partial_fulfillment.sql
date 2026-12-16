-- Minimal replay guard; it is not an archived OCX or an order row.
alter table public.ordini_testate add column ocx_rimosso_mexal_il timestamptz;
create or replace function public.avvia_sync_ordine(p_ordine_id uuid, p_sync_token uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.ordini_testate set stato_sincronizzazione='in_corso', sync_token=p_sync_token,
    arresto_sync_richiesto=false, arresto_sync_richiesto_il=null, arresto_sync_richiesto_da=null,
    sincronizzazione_iniziata_il=now(), sincronizzazione_heartbeat_il=now(), ultimo_tentativo_sync=now(), errore_sincronizzazione=null
  where id=p_ordine_id and ocx_rimosso_mexal_il is null
    and stato_sincronizzazione in ('non_inviato','non_avviato','errore','annullato','arrestato');
  return found;
end;
$$;
revoke all on function public.avvia_sync_ordine(uuid,uuid) from public, anon, authenticated;
grant execute on function public.avvia_sync_ordine(uuid,uuid) to service_role;

create or replace function public.workspace_apply_ocx_fulfillment(
  p_source uuid, p_observed_at timestamptz, p_payload jsonb, p_lines jsonb,
  p_reason_code text, p_reason_description text, p_missing boolean default false
) returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  source public.ordini_documenti_mexal%rowtype;
  row_data jsonb;
  customer text;
  parent public.ordini_testate%rowtype;
begin
  select * into source from public.ordini_documenti_mexal where id = p_source for update;
  if not found then return -1; end if;
  if source.tipo_documento <> 'OCX' or source.modulo is distinct from 'ORDINIPR' or source.sigla <> 'OC'
    or source.numero is null or source.serie is null or source.anno is null then
    raise exception 'Sorgente OCX non valida';
  end if;
  if p_observed_at is null or p_observed_at > clock_timestamp() + interval '30 seconds' then
    raise exception 'Data lettura Mexal non valida';
  end if;
  if (source.stato_operativo = 'EVASO' and not p_missing) or greatest(source.verificato_il, source.aggiornato_il) >= p_observed_at then return -1; end if;
  select * into strict parent from public.ordini_testate where id = source.ordine_id for update;
  customer := parent.codice_cliente;
  if customer is null or p_missing is null or jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'Snapshot OCX non valido'; end if;
  if p_missing then
    if p_payload is not null or jsonb_array_length(p_lines) <> 0 or parent.ocx_rimosso_mexal_il is not null
      or parent.stato_sincronizzazione in ('in_corso','arresto_richiesto')
      or (nullif(btrim(parent.numero_ocx),'') is not null and parent.numero_ocx <> source.numero) then
      raise exception 'Rimozione OCX non sicura: sorgente o stato del padre da verificare';
    end if;
  elsif p_payload->>'cod_modulo' is distinct from 'X' or p_payload->>'sigla' is distinct from 'OC'
    or p_payload->>'numero' is distinct from source.numero or (p_payload->>'serie')::integer is distinct from source.serie
    or left(p_payload->>'data_documento',4) is distinct from source.anno::text
    or p_payload->>'cod_conto' is distinct from customer or jsonb_array_length(p_lines) = 0 then
    raise exception 'Snapshot OCX non valido';
  end if;

  if p_missing then
    -- Preserve the minimal native identity used by permanent invoice associations, not the OCX document or its lines.
    perform public.capture_workspace_order_references(source.ordine_id);
    if not exists (select from public.workspace_order_mexal_references r
      where r.ordine_id=source.ordine_id and r.codice_cliente=customer and r.sigla=source.sigla
        and r.serie=source.serie and r.numero=coalesce(nullif(ltrim(btrim(source.numero),'0'),''),'0') and r.anno=source.anno) then
      raise exception 'Riferimento contabile OCX non preservato: eliminazione bloccata';
    end if;
    update public.ordini_testate set numero_ocx=null, ocx_rimosso_mexal_il=p_observed_at where id=source.ordine_id;
    -- The FK cascades just the deleted child's rows. No parent or invoice is deleted.
    delete from public.ordini_documenti_mexal where id=p_source;
  else
    update public.ordini_documenti_mexal set dati_mexal=p_payload, presente_in_mexal=true,
      stato_operativo='APERTO', verificato_il=p_observed_at, ultimo_sync_mexal=p_observed_at, aggiornato_il=p_observed_at, errore=null,
      causale_magazzino_codice=p_reason_code, causale_magazzino_descrizione=p_reason_description where id=p_source;
    for row_data in select value from jsonb_array_elements(p_lines) loop
      if coalesce(btrim(row_data->>'codice_articolo'),'')='' or coalesce((row_data->>'quantita')::numeric,0)<=0 then
        raise exception 'Riga documento non valida';
      end if;
      insert into public.ordini_documenti_mexal_righe
        (documento_mexal_id,ordine_riga_id,posizione,codice_articolo,descrizione,quantita,prezzo,sconto,dati_mexal,aggiornato_il)
      values (p_source,
        (select case when count(*)=1 then (array_agg(r.id))[1] end from public.ordini_righe r
          where r.ordine_id=source.ordine_id and r.codice_articolo=row_data->>'codice_articolo'),
        (row_data->>'posizione')::integer,row_data->>'codice_articolo',row_data->>'descrizione',
        (row_data->>'quantita')::numeric,(row_data->>'prezzo')::numeric,row_data->>'sconto',coalesce(row_data->'dati_mexal','{}'::jsonb),p_observed_at)
      on conflict (documento_mexal_id,posizione) do update set ordine_riga_id=excluded.ordine_riga_id,
        codice_articolo=excluded.codice_articolo,descrizione=excluded.descrizione,quantita=excluded.quantita,
        prezzo=excluded.prezzo,sconto=excluded.sconto,dati_mexal=excluded.dati_mexal,aggiornato_il=excluded.aggiornato_il;
    end loop;
    delete from public.ordini_documenti_mexal_righe r where r.documento_mexal_id=p_source and not exists
      (select from jsonb_array_elements(p_lines) j where (j->>'posizione')::integer=r.posizione);
  end if;
  return 0;
end;
$$;
revoke all on function public.workspace_apply_ocx_fulfillment(uuid,timestamptz,jsonb,jsonb,text,text,boolean) from public, anon, authenticated;
grant execute on function public.workspace_apply_ocx_fulfillment(uuid,timestamptz,jsonb,jsonb,text,text,boolean) to service_role;
