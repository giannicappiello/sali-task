import { useState } from "react";
import { supabase } from "../../lib/supabaseClient";

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

async function request(ids, dryRun, expected, kind) {
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error || !session?.access_token) throw new Error("Sessione Workspace non disponibile.");
  const response = await fetch("/api/mexal/automation", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify({ action: "run_now", syncType: "orders", ocxBatch: { ids, dryRun, kind, ...(expected ? { expected } : {}) } }),
  });
  const reply = await response.json();
  if (!response.ok) throw new Error(typeof reply.error === "string" ? reply.error : `Richiesta non riuscita (${response.status}).`);
  if (dryRun ? reply.dry_run !== true : !Number.isInteger(reply.sync_run_id)) {
    throw new Error("Il servizio non ha restituito un esito verificabile.");
  }
  return reply;
}

export default function MexalOcxBatches() {
  const [kind, setKind] = useState("OCX");
  const [input, setInput] = useState("");
  const [rows, setRows] = useState([]);
  const [runs, setRuns] = useState([]);
  const [mode, setMode] = useState("");
  const [status, setStatus] = useState("");
  const [completedModes, setCompletedModes] = useState([]);
  const ids = [...new Set(input.toLowerCase().trim().split(/[\s,;]+/).filter(Boolean))];
  const valid = ids.length > 0 && ids.length <= 500 && ids.every(id => UUID.test(id));
  const present = rows.filter(row => row.outcome === "would_refresh");
  const convert = rows.filter(row => row.outcome === "would_convert");
  const missing = rows.filter(row => row.outcome === "would_delete");

  async function loadAll() {
    if (mode) return;
    setMode("load");
    setRows([]);
    setRuns([]);
    setCompletedModes([]);
    setStatus("");
    try {
      const { data, count, error } = await supabase.from("ordini_documenti_mexal")
        .select("id", { count: "exact" })
        .eq("tipo_documento", kind === "OCI" ? "OCI" : "OCX").eq("modulo", "ORDINIPR").not("numero", "is", null)
        .order("id").limit(501);
      if (error) throw error;
      if (!data || count !== data.length || count > 500) throw new Error("Perimetro incompleto o superiore a 500 documenti. Usare lotti espliciti.");
      setInput(data.map(row => row.id).join("\n"));
      setStatus(`Caricati ${count} documenti visibili, nessuna modifica.`);
    } catch (error) {
      setInput("");
      setStatus(error.message);
    } finally { setMode(""); }
  }

  async function preview() {
    if (!valid || mode) return;
    setMode("preview");
    setRows([]);
    setRuns([]);
    setCompletedModes([]);
    try {
      for (let i = 0; i < ids.length; i += 2) {
        setStatus(`Verifica in corso: ${i} / ${ids.length}`);
        const pair = ids.slice(i, i + 2);
        const result = await request(pair, true, undefined, kind);
        const listed = new Map((result.outcomes || []).map(row => [row.id, row]));
        setRows(old => [...old, ...pair.map(id => listed.get(id) || { id, outcome: "unverified", message: "Non trovato nel perimetro OCX." })]);
      }
      setStatus("Verifica completata senza modifiche.");
    } catch (error) {
      setStatus(`Verifica interrotta. Nessuna modifica: ${error.message}`);
    } finally { setMode(""); }
  }

  async function apply(expected, candidates) {
    if (mode || !candidates.length || completedModes.includes(expected)) return;
    const label = expected === "would_convert" ? "riclassificare in OCI" : expected === "would_delete" ? "eliminare i documenti verificati assenti" : "aggiornare il residuo verificato";
    if (!window.confirm(`Confermi di ${label} per ${candidates.length} documenti? Mexal verrà riletto prima di ogni modifica.`)) return;
    setMode(expected);
    setCompletedModes(old => [...old, expected]);
    try {
      for (let i = 0; i < candidates.length; i += 2) {
        setStatus(`Allineamento in corso: ${i} / ${candidates.length}`);
        const pair = candidates.slice(i, i + 2).map(row => row.id);
        const result = await request(pair, false, expected, kind);
        setRuns(old => [...old, { mode: expected, ids: pair, run: result.sync_run_id, aggiornati: result.aperti, eliminati: (result.ocx_eliminati || 0) + (result.oci_eliminati || 0), riclassificati: result.oci_riclassificati, errori: result.failed, superati: result.superati, esclusi: result.skipped_ids, interrotto: result.cancelled }]);
        if (result.cancelled) throw new Error("Esecuzione interrotta dal server.");
      }
      setStatus("Esecuzione terminata. Verificare i conteggi e gli eventuali errori prima di riprendere.");
    } catch (error) {
      setStatus(`Allineamento interrotto: ${error.message} Controllare le esecuzioni registrate prima di riprovare.`);
    } finally { setMode(""); }
  }

  return <section className="panel settings-panel">
    <div className="panel-header"><h3>Allineamento controllato OCX</h3></div>
    <p>Legge gli OCX indicati, due alla volta. Non crea OCM e non rimuove ordini padre o fatture.</p>
    <label>Operazione OCX e OCI<select value={kind} disabled={Boolean(mode)} onChange={event => {
      setKind(event.target.value); setInput(""); setRows([]); setRuns([]); setCompletedModes([]); setStatus("");
    }}><option value="OCX">Allinea OCX</option><option value="OCI">Allinea OCI</option><option value="OCX_TO_OCI">Riclassifica OCX come OCI</option></select></label>
    <label>UUID documenti OCX<textarea rows={3} value={input} disabled={Boolean(mode)} onChange={event => {
      setInput(event.target.value); setRows([]); setRuns([]); setCompletedModes([]); setStatus("");
    }} /></label>
    <button type="button" className="secondary-action" disabled={Boolean(mode) || kind === "OCX_TO_OCI"} onClick={loadAll}>Carica tutti i documenti del tipo scelto</button>
    <button type="button" className="secondary-action" disabled={!valid || Boolean(mode)} onClick={preview}>Verifica lotto OCX senza modifiche</button>
    <p role="status">{status}</p>
    {rows.length > 0 && <>
      <p>Verificati: {rows.length} / {ids.length}. Presenti: {present.length}. Assenti: {missing.length}. Da riclassificare: {convert.length}. Non verificati: {rows.length - present.length - missing.length - convert.length}.</p>
      <button type="button" className="secondary-action" onClick={() => apply("would_refresh", present)} disabled={Boolean(mode) || !present.length || completedModes.includes("would_refresh")}>Aggiorna solo i residui verificati</button>
      <button type="button" className="secondary-action" onClick={() => apply("would_delete", missing)} disabled={Boolean(mode) || !missing.length || completedModes.includes("would_delete")}>Elimina solo i documenti confermati assenti</button>
      {kind === "OCX_TO_OCI" && <button type="button" className="secondary-action" onClick={() => apply("would_convert", convert)} disabled={Boolean(mode) || !convert.length || completedModes.includes("would_convert")}>Riclassifica i documenti verificati in OCI</button>}
      <details><summary>Esiti della verifica</summary><pre>{JSON.stringify(rows, null, 2)}</pre></details>
    </>}
    {runs.length > 0 && <details open><summary>Esiti degli allineamenti</summary><pre>{JSON.stringify(runs, null, 2)}</pre></details>}
  </section>;
}
