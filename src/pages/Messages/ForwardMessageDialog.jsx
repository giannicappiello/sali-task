import { useEffect, useRef, useState } from "react";
import { Forward, Paperclip, X } from "lucide-react";
import { chatUserName } from "./chatDirectory.js";
import { forwardRecipients } from "./messageForward.js";

export function ForwardedMessage({ author, sentAt, text, comment }) {
  return <div className="chat-forwarded-content">
    {comment && <p>{comment}</p>}
    <blockquote>
      <small><Forward size={14} /> Messaggio inoltrato</small>
      <strong>{author || "Utente"}</strong>
      {sentAt && <time dateTime={sentAt}>{new Date(sentAt).toLocaleString("it-IT")}</time>}
      <p>{text}</p>
    </blockquote>
  </div>;
}

export default function ForwardMessageDialog({ message, attachments, conversations, writableIds, users, actor, onClose, onForward }) {
  const dialogRef = useRef(null);
  const busyRef = useRef(false);
  const requestRef = useRef(null);
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState("");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const recipients = forwardRecipients(conversations, writableIds, users, actor, query);
  const selected = forwardRecipients(conversations, writableIds, users, actor).find(item => item.value === target);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (busyRef.current || !selected) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    const key = JSON.stringify([message.id, target, comment.trim()]);
    if (requestRef.current?.key !== key) requestRef.current = { key, id: crypto.randomUUID() };
    try {
      await onForward({
        p_message_id: message.id, p_request_id: requestRef.current.id,
        p_conversation_id: selected.kind === "chat" ? selected.id : null,
        p_recipient_id: selected.kind === "user" ? selected.id : null,
        p_comment: comment.trim() || null,
      }, selected.label);
      onClose();
    } catch (failure) {
      setError(failure.message || "Inoltro non riuscito. Riprova.");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return <dialog ref={dialogRef} className="chat-forward-dialog" aria-labelledby="chat-forward-title"
    onCancel={event => { if (busyRef.current) event.preventDefault(); else onClose(); }}>
    <form onSubmit={submit}>
      <header><h2 id="chat-forward-title">Inoltra messaggio</h2>
        <button type="button" aria-label="Chiudi inoltro" disabled={busy} onClick={onClose}><X size={20} /></button></header>
      <div className="chat-forward-preview" aria-label="Anteprima messaggio inoltrato">
        <ForwardedMessage author={chatUserName(message.utenti)} sentAt={message.created_at} text={message.messaggio} comment={comment.trim()} />
        {attachments.length > 0 && <ul aria-label="Allegati da inoltrare">{attachments.map(file => <li key={file.id}><Paperclip size={14} /> {file.nome_file}</li>)}</ul>}
      </div>
      <label>Cerca destinatario<input autoFocus type="search" value={query} disabled={busy} onChange={event => setQuery(event.target.value)} placeholder="Nome persona o chat" /></label>
      <label>Destinatario<select required size={6} value={recipients.some(item => item.value === target) ? target : ""} disabled={busy}
        onChange={event => setTarget(event.target.value)}>
        <option value="" disabled>Seleziona una persona o una chat</option>
        {[["chat", "Chat e gruppi"], ["user", "Persone"]].map(([kind, label]) => <optgroup key={kind} label={label}>
          {recipients.filter(item => item.kind === kind).map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
        </optgroup>)}
      </select></label>
      {!recipients.length && <p>Nessun destinatario disponibile per questa ricerca.</p>}
      {selected && <p className="chat-forward-destination">Inoltra a: <strong>{selected.label}</strong></p>}
      <label>Commento facoltativo<textarea rows={3} maxLength={4000} value={comment} disabled={busy} onChange={event => setComment(event.target.value)} /></label>
      {error && <p className="messages-error" role="alert">{error}</p>}
      <footer><button type="button" className="secondary-action" disabled={busy} onClick={onClose}>Annulla</button>
        <button type="submit" className="primary-action" disabled={busy || !selected}><Forward size={17} />{busy ? "Inoltro..." : "Inoltra"}</button></footer>
    </form>
  </dialog>;
}
