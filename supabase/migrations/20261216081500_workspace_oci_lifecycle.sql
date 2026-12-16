-- Preserve the removed OCI reference and its documented successor, not the expired OCI rows.
alter table public.ordini_testate
  add column oci_rimosso_mexal_il timestamptz,
  add column oci_documento_successivo jsonb;

create function public.workspace_apply_oci_fulfillment(
  p_source uuid, p_expected_type text, p_observed_at timestamptz, p_payload jsonb, p_lines jsonb,
  p_reason_code text, p_reason_description text, p_successor jsonb
) returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  source public.ordini_documenti_mexal%rowtype;
  parent public.ordini_testate%rowtype;
  row_data jsonb;
  customer text;
begin
  if p_expected_type is null or p_expected_type not in ('OCX','OCI') then
    raise exception 'Tipo sorgente OCI non ammesso';
  end if;
  select * into source from public.ordini_documenti_mexal where id=p_source for update;
  if not found or source.tipo_documento <> p_expected_type then return -1; end if;
  if source.modulo is distinct from 'ORDINIPR' or source.sigla is distinct from 'OC'
    or source.numero is null or source.serie is null or source.anno is null then raise exception 'Sorgente OCI non valida'; end if;
  if p_observed_at is null or p_observed_at > clock_timestamp()+interval '30 seconds' then raise exception 'Data lettura Mexal non valida'; end if;
  if greatest(source.verificato_il,source.aggiornato_il) >= p_observed_at then return -1; end if;
  select * into strict parent from public.ordini_testate where id=source.ordine_id for update;
  customer := parent.codice_cliente;
  if customer is null or parent.modulo_ordini <> 'prof' or parent.oci_rimosso_mexal_il is not null
     or parent.stato_sincronizzazione in ('in_corso','arresto_richiesto') then raise exception 'Ordine padre non idoneo'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'Righe OCI non valide'; end if;

  if p_successor is not null then
    if p_expected_type <> 'OCI' or p_payload is not null or jsonb_array_length(p_lines) <> 0 or
       p_successor->>'sigla' is null or p_successor->>'sigla' not in ('BC','FT') or
       coalesce(p_successor->>'serie','') !~ '^[1-9][0-9]{0,8}$' or
       coalesce(p_successor->>'numero','') !~ '^[1-9][0-9]{0,9}$' or
       coalesce(p_successor->>'anno','') !~ '^[0-9]{4}$' or
       (p_successor->>'anno')::int < source.anno or
       coalesce(p_successor->>'source','') not in ('mexal_native_history','invoice_workspace_verified') or
       (nullif(btrim(parent.numero_oci),'') is not null and parent.numero_oci <> source.numero) then
      raise exception 'Assenza OCI senza documento successivo verificato';
    end if;
    perform public.capture_workspace_order_references(source.ordine_id);
    if not exists (select from public.workspace_order_mexal_references r
      where r.ordine_id=source.ordine_id and r.codice_cliente=customer and r.sigla=source.sigla
        and r.serie=source.serie and r.numero=coalesce(nullif(ltrim(btrim(source.numero),'0'),''),'0') and r.anno=source.anno) then
      raise exception 'Riferimento contabile OCI non preservato: eliminazione bloccata';
    end if;
    update public.ordini_testate set numero_oci=null,oci_rimosso_mexal_il=p_observed_at,
      oci_documento_successivo=p_successor where id=source.ordine_id;
    delete from public.ordini_documenti_mexal where id=p_source;
    return 0;
  end if;

  if source.stato_operativo = 'EVASO' then return -1; end if;
  if p_payload->>'cod_modulo' is distinct from 'I' or p_payload->>'sigla' is distinct from 'OC'
    or (p_payload->>'numero')::bigint is distinct from source.numero::bigint
    or (p_payload->>'serie')::integer is distinct from source.serie
    or left(p_payload->>'data_documento',4) is distinct from source.anno::text
    or p_payload->>'cod_conto' is distinct from customer or jsonb_array_length(p_lines)=0 then
    raise exception 'Snapshot OCI non valido';
  end if;
  if p_expected_type='OCX' then
    if parent.numero_ocx is distinct from source.numero or nullif(btrim(parent.numero_oci),'') is not null
      or exists(select from public.ordini_documenti_mexal where ordine_id=source.ordine_id and tipo_documento='OCI') then
      raise exception 'Riclassificazione OCI ambigua: nessuna modifica';
    end if;
  elsif nullif(btrim(parent.numero_oci),'') is not null and parent.numero_oci <> source.numero then
    raise exception 'Numero OCI del padre non corrispondente';
  end if;
  update public.ordini_documenti_mexal set tipo_documento='OCI', cod_modulo='I', dati_mexal=p_payload,
    stato_operativo='APERTO', presente_in_mexal=true, verificato_il=p_observed_at, ultimo_sync_mexal=p_observed_at,
    aggiornato_il=p_observed_at, errore=null, causale_magazzino_codice=p_reason_code,
    causale_magazzino_descrizione=p_reason_description where id=p_source;
  if p_expected_type='OCX' then
    update public.ordini_testate set numero_ocx=null,numero_oci=source.numero where id=source.ordine_id;
  end if;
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
  return 0;
end;
$$;
revoke all on function public.workspace_apply_oci_fulfillment(uuid,text,timestamptz,jsonb,jsonb,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.workspace_apply_oci_fulfillment(uuid,text,timestamptz,jsonb,jsonb,text,text,jsonb) to service_role;

create or replace function public.avvia_sync_ordine(p_ordine_id uuid, p_sync_token uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.ordini_testate set stato_sincronizzazione='in_corso', sync_token=p_sync_token,
    arresto_sync_richiesto=false, arresto_sync_richiesto_il=null, arresto_sync_richiesto_da=null,
    sincronizzazione_iniziata_il=now(), sincronizzazione_heartbeat_il=now(), ultimo_tentativo_sync=now(), errore_sincronizzazione=null
  where id=p_ordine_id and ocx_rimosso_mexal_il is null and oci_rimosso_mexal_il is null
    and stato_sincronizzazione in ('non_inviato','non_avviato','errore','annullato','arrestato');
  return found;
end;
$$;
revoke all on function public.avvia_sync_ordine(uuid,uuid) from public, anon, authenticated;
grant execute on function public.avvia_sync_ordine(uuid,uuid) to service_role;

