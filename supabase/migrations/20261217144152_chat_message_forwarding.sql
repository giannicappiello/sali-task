begin;

-- Immutable snapshots: recipients need no access to the source conversation.
create table public.chat_inoltri (
  messaggio_id uuid primary key references public.chat_messaggi(id) on delete cascade,
  autore_originale text not null,
  inviato_originale_il timestamptz not null,
  testo_originale text not null,
  commento text,
  sorgente_id uuid not null,
  inoltrato_da uuid not null references public.utenti(id),
  richiesta_id uuid not null,
  unique(inoltrato_da, richiesta_id)
);
alter table public.chat_inoltri enable row level security;
revoke all on public.chat_inoltri from public, anon, authenticated;
grant select on public.chat_inoltri to authenticated;
create policy chat_forward_read on public.chat_inoltri for select to authenticated
using (not public.club_external_identity() and exists (
  select 1 from public.chat_messaggi m where m.id=messaggio_id
    and (public.chat_user_can_access(m.conversazione_id) or public.workspace_user_is_admin())
));

create function public.chat_forward_message(
  p_message_id uuid, p_request_id uuid, p_conversation_id uuid default null,
  p_recipient_id uuid default null, p_comment text default null
)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  actor uuid; source public.chat_messaggi; destination uuid;
  message_id uuid; author_name text; comment_text text:=nullif(btrim(p_comment),'');
  previous public.chat_inoltri;
begin
  select id into actor from public.utenti
    where auth_user_id=auth.uid() and attivo is not false;
  if actor is null or public.club_external_identity()
    or not public.workspace_module_enabled_for_user(actor,'messaggi') then
    raise exception 'Accesso ai messaggi non autorizzato' using errcode='42501';
  end if;
  if p_request_id is null or p_message_id is null
    or (p_conversation_id is null)=(p_recipient_id is null) then
    raise exception 'Seleziona un destinatario per l''inoltro' using errcode='22023';
  end if;
  if char_length(coalesce(comment_text,''))>4000 then
    raise exception 'Il commento può contenere al massimo 4000 caratteri' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('chat-forward:'||actor::text||':'||p_request_id::text,0));
  select * into previous from public.chat_inoltri
    where inoltrato_da=actor and richiesta_id=p_request_id;
  if found then
    select conversazione_id into destination from public.chat_messaggi where id=previous.messaggio_id;
    if previous.sorgente_id<>p_message_id or previous.commento is distinct from comment_text
      or (p_conversation_id is not null and destination<>p_conversation_id)
      or (p_recipient_id is not null and not exists(select 1 from public.chat_partecipanti
        where conversazione_id=destination and utente_id=p_recipient_id)) then
      raise exception 'Richiesta di inoltro già utilizzata' using errcode='22023';
    end if;
    if not public.chat_can_send(destination) then
      raise exception 'Conversazione non autorizzata' using errcode='42501';
    end if;
    return jsonb_build_object('message_id',previous.messaggio_id,'conversation_id',destination,'replayed',true);
  end if;
  select * into source from public.chat_messaggi where id=p_message_id for share;
  if not found or not (public.chat_user_can_access(source.conversazione_id) or public.workspace_user_is_admin()) then
    raise exception 'Messaggio originale non disponibile' using errcode='42501';
  end if;
  destination:=p_conversation_id;
  if p_recipient_id is not null then destination:=public.chat_create_direct(p_recipient_id); end if;
  perform pg_advisory_xact_lock(hashtextextended('chat-members:'||destination::text,0));
  if not public.chat_can_send(destination) then
    raise exception 'Inoltro non consentito dalle regole di reparto' using errcode='42501';
  end if;
  select coalesce(nullif(btrim(concat_ws(' ',u.nome,u.cognome)),''),'Utente') into author_name
    from public.utenti u where u.id=source.mittente_id;
  author_name:=coalesce(author_name,'Utente');
  insert into public.chat_messaggi(conversazione_id,mittente_id,messaggio)
    values(destination,actor,concat_ws(E'\n\n',comment_text,
      E'↪ Messaggio inoltrato\n'||author_name||E'\n'||source.messaggio)) returning id into message_id;
  insert into public.chat_inoltri(messaggio_id,autore_originale,inviato_originale_il,testo_originale,
    commento,sorgente_id,inoltrato_da,richiesta_id)
    values(message_id,author_name,source.created_at,source.messaggio,comment_text,p_message_id,actor,p_request_id);
  -- Keep independent attachment rows pointing to the existing immutable file.
  -- Deleting a source message removes its rows, not the shared Storage object.
  insert into public.chat_allegati(conversazione_id,messaggio_id,nome_file,file_url,storage_path,tipo_file,dimensione_bytes,caricato_da_id)
    select destination,message_id,a.nome_file,a.file_url,a.storage_path,a.tipo_file,a.dimensione_bytes,actor
      from public.chat_allegati a where a.messaggio_id=p_message_id and a.conversazione_id=source.conversazione_id;
  update public.chat_conversazioni set updated_at=now() where id=destination;
  update public.chat_partecipanti set ultimo_letto_il=now() where conversazione_id=destination and utente_id=actor;
  return jsonb_build_object('message_id',message_id,'conversation_id',destination,'replayed',false);
end;
$$;
revoke all on function public.chat_forward_message(uuid,uuid,uuid,uuid,text) from public, anon;
grant execute on function public.chat_forward_message(uuid,uuid,uuid,uuid,text) to authenticated;
notify pgrst,'reload schema';
commit;
