import { productionStatus } from '../../lib/productionStatus.js';
import { displayDateFormatter } from '../../lib/displayLocale.js';
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Ban, CheckCircle2, ChevronRight, Factory, RefreshCw, Search, Send, ShieldAlert, X } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import CommercialBatchProgress from "./CommercialBatchProgress";
import CommercialOrdersScreen from "./CommercialOrdersScreen";
import RdpPriorityLink from "./RdpPriorityLink";
import { recoverConfirmation, requiresConfirmationRecovery } from "./rdp-confirmation-recovery.js";
import { requestProgremesWorkspaceWindow } from "../ProgreMes/progremesWindow";
import { workbenchMatchesTab, bomComponentStatusLabel, confirmedProductionOrder, diagnosticCanBeArchived, diagnosticIsManageable, productionOrderProgremesPath, workbenchRowSearchText } from "./rdp-workbench-state.js";

const AUTOMATIC_RDP_CONFIRMATION_REASON = "Conferma operativa RdP da Workspace";

const TABS = [
  ["evaluation", "OCT da valutare"], ["rdp", "RdP"], ["confirmed", "Confermate / attesa OP"], ["scheduling", "Da pianificare"],
  ["planned", "Pianificati"], ["production", "In Lavorazione"],
  ["completed", "Completati / evasi"], ["blocked", "Bloccati"], ["purchasing", "Fabbisogni acquisto"],
  ["history", "Storico RdP"], ["mes-orders", "Ordini produzione MES"], ["planning", "Planning"],
];

async function callWorkbench(accessToken, action, extra = {}, { signal } = {}) {
  const response = await fetch("/api/mexal/automation", { signal, method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.success === false) throw Object.assign(new Error(payload.error || "Operazione Workbench non riuscita."), { code: payload.code || ([502, 503, 504].includes(response.status) ? `PROGREMES_HTTP_${response.status}` : undefined) });
  return payload;
}

function formatDate(value, withTime = false) {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return String(value);
  return displayDateFormatter(withTime ? { dateStyle: "short", timeStyle: "short" } : { dateStyle: "short" }).format(parsed);
}

function badge(value, tone = "neutral") { return <span className={`rdp-badge rdp-${tone}`}>{value || "—"}</span>; }
function blocking(rows = []) { return rows.some((row) => ["Blocking", "Critical"].includes(row.severity) && row.status !== "Resolved"); }

function Diagnostics({ rows, onOpen }) {
  if (!rows?.length) return badge("Nessun alert", "green");
  return <div className="rdp-inline-diagnostics">{rows.slice(0, 3).map((row) => <button type="button" key={row.diagnosticId} className={`rdp-alert-${String(row.severity).toLowerCase()}`} onClick={() => onOpen(row)}><AlertTriangle size={14} />{row.errorCode}</button>)}</div>;
}

export function BackgroundSyncStatus({ refresh }) {
  if (!refresh) return null;
  const running = ["leased", "running"].includes(refresh.status);
  const failed = refresh.status === "failed";
  const progress = refresh.last_result?.progress;
  const labels = { queued: refresh.lane === "manual_priority" ? "OCT in attesa · corsia prioritaria" : "OCT in coda automatica · Aggiorna avvia la corsia prioritaria", retry: "OCT in attesa di ripresa", leased: "OCT in elaborazione", running: "OCT in elaborazione", completed: "OCT aggiornati da Mexal", failed: "Sincronizzazione OCT non riuscita", cancelled: "Sincronizzazione OCT annullata", idle: "Nessuna sincronizzazione OCT" };
  return <div className={`rdp-background-sync ${failed ? "rdp-background-sync-failed" : refresh.status === "completed" ? "rdp-background-sync-complete" : ""}`} role={failed ? "alert" : "status"}>
    {failed ? <AlertTriangle size={16}/> : refresh.status === "completed" ? <CheckCircle2 size={16}/> : <RefreshCw className={running ? "rdp-spin" : ""} size={16}/>}
    <div><span>{labels[refresh.status] || "Stato OCT non disponibile"}</span>
      {running && progress && <small>{progress.phase} · {progress.processed}{progress.total != null ? ` / ${progress.total}` : ""}</small>}
      {failed && refresh.last_error && <small>{refresh.last_error}</small>}
      {refresh.status === "completed" && refresh.last_result?.imported != null && <small>OCT acquisiti: {refresh.last_result.imported}{Number(refresh.last_result.anomaly_count) > 0 ? ` · Segnalazioni da verificare: ${refresh.last_result.anomaly_count}` : ""}</small>}
      <small>Ultimo aggiornamento riuscito: {refresh.lastSuccessAt ? formatDate(refresh.lastSuccessAt, true) : "non disponibile"}</small>
    </div>
  </div>;
}

function formatQuantity(value) {
  return new Intl.NumberFormat("it-IT", { useGrouping: 'always',  minimumFractionDigits: 3, maximumFractionDigits: 3 }).format(Number(value) || 0);
}

function rdpProgressiveLabel(value) {
  const progressive = Number(value);
  return Number.isSafeInteger(progressive) && progressive > 0
    ? `RDP${progressive}`
    : null;
}

function rdpLabel(request) { return rdpProgressiveLabel(request?.rdp_number) || "RdP"; }

export function OctOrderCard({ row, selectable, selected, onToggle, onOpen, onDiagnostic, loadBatches, privateDashboard = false }) {
  const status = row.stage === "history" ? "Annullata" : row.stage === "production" ? "In Lavorazione" : productionStatus(row.status || (row.ready ? "—" : "BLOCCATO"));
  const completedLabel = (label, completionDate) => privateDashboard && /^(completato|chiuso)$/i.test(label || "")
    ? completionDate ? `Completato il ${formatDate(completionDate)}` : "Completato (data non disponibile)" : label;
  const isRed = !row.ready && row.stage !== "history";
  const tone = row.stage === "history" ? "neutral" : (row.ready ? "green" : "red");
  const rowRdpLabel = rdpProgressiveLabel(row.rdpNumber);
  return <article className={`rdp-oct-card ${!row.ready && row.stage !== "history" ? "blocked" : ""}`}>
    <header className="rdp-oct-card-header">
      <div className="rdp-oct-identity"><div className="rdp-oct-reference"><strong>{row.label}</strong>{rowRdpLabel && <span className="rdp-oct-rdp">{rowRdpLabel}</span>}</div><span>{row.customer}</span><small className="rdp-oct-meta">Ordine: {formatDate(row.orderDate)} · Consegna: {formatDate(row.deliveryDate)} · Ultimazione pianificata: {row.plannedCompletionDate ? formatDate(row.plannedCompletionDate, true) : "Da pianificare"} · Revisione sorgente: {formatDate(row.sourceTimestamp, true)}</small></div>
      <div className="rdp-oct-actions">
        {badge(completedLabel(status, row.completionDate), tone)}
        {selectable && <label className="rdp-oct-select"><input type="checkbox" checked={selected} disabled={!row.ready} onChange={onToggle}/><span>{selected ? "Selezionato" : "Seleziona per RdP"}</span></label>}
        {(!privateDashboard || isRed) && <button type="button" className="rdp-open-card" onClick={onOpen}>Apri dettaglio<ChevronRight size={16}/></button>}
      </div>
    </header>
    <div className="rdp-oct-lines" role="table" aria-label={`Righe ${row.label}`}>
      <div className="rdp-oct-line rdp-oct-line-head" role="row"><span>Articolo</span><span>Ordinato</span><span>Evaso</span><span>Residuo</span><span>Consegna</span><span>Ultimazione prevista</span><span>Produzione</span></div>
      {(row.lines || []).map((line) => <div className="rdp-oct-line" role="row" key={line.id}>
        <span><strong>{line.articleCode}</strong><small>{line.description}</small></span>
        <span>{formatQuantity(line.orderedQuantity)} {line.unit}</span>
        <span>{formatQuantity(line.fulfilledQuantity)} {line.unit}</span>
        <span>{formatQuantity(line.residualQuantity)} {line.unit}</span>
        <span>{formatDate(line.deliveryDate)}</span>
        <span>{row.plannedCompletionDate ? formatDate(row.plannedCompletionDate, true) : "Da pianificare"}</span>
        <span>{badge(completedLabel(line.productionStatus, line.completionDate), row.ready ? "neutral" : "red")}</span>
      </div>)}
      {!row.lines?.length && <div className="rdp-oct-line-empty">{row.stage === "history" ? "Righe conservate nello storico della RdP." : "Nessuna riga produttiva attiva disponibile per questo OCT."}</div>}
    </div>
    {loadBatches && row.productionOrders?.length > 0 && <CommercialBatchProgress orders={row.productionOrders} load={loadBatches}/>}
    <footer><Diagnostics rows={row.diagnostics} onOpen={onDiagnostic}/></footer>
  </article>;
}

function PurchasingPanel({ data, loading, busy, canManage, onReload, onCreate }) {
  const [suppliers, setSuppliers] = useState({});
  if (loading) return <div className="production-loading">Caricamento fabbisogni e preventivi…</div>;
  const requirements = data?.requirements || [];
  const documents = data?.documents || [];
  const supplierOptions = data?.suppliers || [];
  const documentAction = (document) => {
    const line = document.lines?.[0];
    if (!line) return;
    if (document.document_type === "RFQ") {
      const number = window.prompt("Numero del preventivo ricevuto:", "");
      if (number === null) return;
      const unitPrice = window.prompt("Prezzo unitario del preventivo:", "0");
      if (unitPrice === null) return;
      onCreate({ documentType: "QUOTE", parentDocumentId: document.id, supplierExternalRef: document.supplier_external_ref,
        supplierName: document.supplier_name, documentNumber: number, currency: "EUR",
        lines: [{ requirementId: line.requirement_id, quantity: line.quantity, unitPrice }] });
    } else if (document.document_type === "QUOTE") {
      const number = window.prompt("Numero ordine fornitore:", "");
      if (number === null) return;
      onCreate({ documentType: "SUPPLIER_ORDER", parentDocumentId: document.id,
        supplierExternalRef: document.supplier_external_ref, supplierName: document.supplier_name,
        documentNumber: number, currency: document.currency || "EUR",
        lines: document.lines.map((item) => ({ requirementId: item.requirement_id, quantity: item.quantity,
          unitPrice: item.unit_price, expectedAt: item.expected_at })) });
    }
  };
  return <section className="rdp-purchasing" aria-label="Fabbisogni acquisto Workspace V4">
    <header><div><h2>Fabbisogni e preventivi</h2><p>Quantità calcolate da Workspace sui dati certificati MES. Nessun documento viene inviato automaticamente a Mexal.</p></div><button type="button" className="secondary-action" onClick={onReload} disabled={busy}><RefreshCw size={16}/>Aggiorna</button></header>
    <div className="rdp-purchase-grid">
      {requirements.map((requirement) => <article key={requirement.id}>
        <span className="rdp-eyebrow">{requirement.status}</span><h3>{requirement.article_code}</h3><p>{requirement.description || "Materia prima"}</p>
        <strong>{formatQuantity(requirement.required_quantity)} {requirement.unit_of_measure}</strong><small>Necessario entro {formatDate(requirement.required_at)}</small>
        {requirement.status === "OPEN" && <div className="rdp-purchase-actions"><select value={suppliers[requirement.id] || ""} onChange={(event) => setSuppliers((current) => ({ ...current, [requirement.id]: event.target.value }))}><option value="">Seleziona fornitore…</option>{supplierOptions.map((supplier) => <option key={supplier.codiceMexal || supplier.id} value={supplier.codiceMexal}>{supplier.ragioneSociale} · {supplier.codiceMexal}</option>)}</select><button type="button" className="primary-action" disabled={!canManage || busy || !suppliers[requirement.id]} onClick={() => { const code = suppliers[requirement.id]; const supplier = supplierOptions.find((item) => item.codiceMexal === code); onCreate({ documentType: "RFQ", supplierExternalRef: code, supplierName: supplier?.ragioneSociale, lines: [{ requirementId: requirement.id, quantity: requirement.required_quantity }] }); }}>Richiedi preventivo</button></div>}
      </article>)}
      {!requirements.length && <div className="rdp-empty">Nessun fabbisogno di acquisto aperto.</div>}
    </div>
    <h2>Documenti acquisto</h2>
    <div className="rdp-purchase-documents">{documents.map((document) => <article key={document.id}><div><span className="rdp-eyebrow">{document.document_type}</span><strong>{document.document_number || `Documento ${document.id}`}</strong><small>{document.supplier_name || document.supplier_external_ref} · {formatDate(document.created_at, true)}</small></div>{["RFQ", "QUOTE"].includes(document.document_type) && <button type="button" className="secondary-action" disabled={!canManage || busy} onClick={() => documentAction(document)}>{document.document_type === "RFQ" ? "Registra preventivo" : "Genera ordine fornitore"}</button>}</article>)}</div>
    {!canManage && <p className="rdp-diagnostic-readonly">Permesso purchases.manage richiesto per creare preventivi e ordini.</p>}
  </section>;
}

function AnalysisGrid({ analysis, proposal }) {
  const source = analysis || proposal || {};
  const fields = [
    ["RequestedQuantity", ["requestedQuantity", "requested"]], ["PhysicalQuantity", ["physicalQuantity", "physical"]], ["CommittedQuantity", ["committedQuantity", "committed"]],
    ["FreeQuantity", ["freeQuantity", "free"]], ["IncomingQuantity", ["incomingQuantity", "incoming"]], ["ExpectedIncomingDate", ["expectedIncomingDate"]],
    ["MissingQuantity", ["missingQuantity", "missing"]], ["ProducibleQuantity", ["producibleQuantity", "producible"]], ["PlannableQuantity", ["plannableQuantity", "plannable"]],
    ["MaterialCovered", ["materialCovered"]], ["MaterialStatus", ["materialStatusNote"]], ["BlockCode", ["blockCode"]],
  ];
  return <div className="rdp-analysis-grid">{fields.map(([label, keys]) => { const value = keys.map((key) => source[key]).find((item) => item !== undefined && item !== null && item !== ""); return <div key={label}><span>{label}</span><strong>{typeof value === "boolean" ? (value ? "Sì" : "No") : value ?? "—"}</strong></div>; })}</div>;
}

function FinishedBomDetails({ bom }) {
  return <section className="rdp-bom-detail">
    <header><div><h3>Distinta base articolo finito</h3><p>Revisione {bom.revision} · origine Mexal</p></div><span>{bom.components.length} componenti</span></header>
    <div className="rdp-bom-components">{bom.components.map((component) => {
      const formula = component.componentKind === "FORMULA_COMPONENT";
      return <article key={component.id || `${component.lineNumber}:${component.articleCode}`}>
        <span className="rdp-bom-position">{component.lineNumber ?? "—"}</span>
        <span><strong>{component.articleCode}</strong><small>{component.description || (formula ? "Formula ProgreMES" : "Componente diretto")}</small></span>
        <span><strong>{formatQuantity(component.requiredQuantity)} {component.unitOfMeasure === "MES_MANAGED" ? "UDM MES" : component.unitOfMeasure}</strong><small>{formula ? "Formula FP" : "Componente diretto"}</small></span>
        {badge(bomComponentStatusLabel(component.status), formula ? "neutral" : "green")}
      </article>;
    })}</div>
  </section>;
}

function V3Panel({ readOnly = false, v3, canDecide, busy, onPreview, onConfirm, confirmationStatus, confirmationCode }) {
  if (!v3) return null;
  const preview = v3.preview;
  const recovering = requiresConfirmationRecovery(preview, confirmationCode);
  const confirmEnabled = v3.flags?.["workspacemes.v4.confirm"] === true;
  return <section className="rdp-decisions rdp-v3-panel">
    {confirmationStatus && <p role="status" aria-live="polite">{confirmationStatus}</p>}
    {!readOnly && <button type="button" className="primary-action rdp-v3-recalculate" onClick={onPreview} disabled={busy || recovering || !v3.flags?.["workspacemes.v4.preview"]}>{preview?.snapshot?.capacityOnly ? "AGGIORNA RDP" : "RICALCOLA RDP"}</button>}
    {preview && <>
      <p>Verifica RdP <strong>{preview.status}</strong> · {preview.snapshot?.capacityOnly ? "articolo, quantità, unità di misura e consegna. Formule, fabbisogni e giacenze si verificano nella pianificazione." : "esito ricevuto da MES; i dettagli verificati sono riportati qui sotto."}</p>
      {preview.snapshot?.appendsCommercialLines && <p role="status">Le nuove righe entrano nella stessa RdP come previsioni da confermare nel piano. Gli OP esistenti conservano quantità, date, lotti e documenti.</p>}
      {preview.snapshot?.appendsCommercialLines && <ul>{(preview.snapshot?.demands || []).map(row => <li key={row.workspaceLineId}>{row.finishedArticleCode} · {formatQuantity(row.quantity)} {row.unitOfMeasure}</li>)}</ul>}
      {!!preview.snapshot?.commercialDemand?.excludedCommercialOrders?.length && <p role="status">Ordini cancellati esclusi dalla nuova anteprima dopo riconciliazione MES: {preview.snapshot.commercialDemand.excludedCommercialOrders.map(order => [order.sigla, order.serie, order.numero].join("/")).join(", ")}. Gli altri ordini restano inclusi. Questo ricalcolo non modifica lavorazioni o documenti esistenti.</p>}
      <div className="rdp-analysis-grid">{(v3.components || []).map((row) => <div key={row.id}>
        <span>{row.source} · PROGREMES</span>
        <strong>{preview.snapshot?.capacityOnly ? row.article_code : `${row.article_code} · ${formatQuantity(row.gross_requirement)} ${row.unit_of_measure}`}</strong>
        {!preview.snapshot?.capacityOnly && <small>Fisico {formatQuantity(row.physical_stock)} · impegnato {formatQuantity(row.committed_quantity)} · netto {formatQuantity(row.net_stock)} · arrivi {formatQuantity(row.future_supply_quantity)} · scoperto {formatQuantity(row.shortage_quantity)}</small>}
        {row.available_at && <small>Disponibilità prevista {formatDate(row.available_at, true)}</small>}
        {row.block_code && <small className="rdp-alert-blocking">{row.block_code === "FINISHED_BULK_CONVERSION_MISSING" && row.description ? row.description : `${row.block_code}${row.description && row.description !== row.article_code ? ` · ${row.description}` : ""}`}</small>}
      </div>)}</div>
      {!!v3.requirements?.length && <p>Fabbisogni acquisto automatici: {v3.requirements.length}. Gli impegni produttivi sono gestiti esclusivamente da ProgreMES.</p>}
      {preview.status === "READY" && !v3.saga && canDecide && <>
        <button type="button" className="primary-action rdp-v3-recalculate" onClick={onConfirm} disabled={busy || !confirmEnabled}><Factory size={16}/>{busy ? "Verifica conferma…" : recovering ? "Recupera conferma" : preview.snapshot?.appendsCommercialLines ? "Aggiungi righe conservando gli OP" : preview.snapshot?.updatesExistingProduction ? "Aggiorna OP e piano" : "Conferma RdP"}</button>
        {!confirmEnabled && <small className="rdp-v3-gate-warning" role="status">Conferma produttiva non abilitata: verificare i gate Workspace e ProgreMES nel Centro Diagnostico.</small>}
      </>}
      {preview.status === "BLOCKED" && !v3.saga && <small className="rdp-v3-gate-warning" role="alert">Correggere i dati della richiesta indicati e aggiornare la RdP. Formule e materiali vengono verificati nella pianificazione; gli OP si generano con Conferma piano.</small>}
    </>}
  </section>;
}

function RdpFailureDialog({ failure, onClose }) {
  if (!failure) return null;
  const confirmationFailure = failure.phase === "confirm";
  const stalePreview = failure.code === "STALE_V4_PREVIEW";
  const blockedPreview = failure.code === "V4_PREVIEW_BLOCKED" || failure.code === "FINISHED_BULK_CONVERSION_MISSING";
  const schedulingFailure = confirmationFailure && ["FORMULA_MISSING", "BOM_MISSING", "FORMULA_UOM_MISMATCH", "FINISHED_BULK_CONVERSION_MISSING"].includes(failure.code);
  const pending = failure.code === "V4_CONFIRM_PENDING" || failure.code === "V4_RECOVERY_REQUIRES_MES_UPDATE";
  const eyebrow = schedulingFailure ? "Pianificazione da completare" : pending ? "Recupero conferma" : stalePreview ? "Anteprima non più valida" : blockedPreview ? "Anteprima bloccata" : confirmationFailure ? "Conferma conclusa con errore" : "Elaborazione conclusa con errore";
  const title = schedulingFailure ? "Dati produttivi da completare" : pending ? "Conferma ancora in verifica" : stalePreview ? "RdP da ricalcolare" : blockedPreview ? "Blocchi tecnici da risolvere" : confirmationFailure ? "Operazione non completata" : "RdP non andata a buon fine";
  const revisionFailure = String(failure.code || "").startsWith("V5_REVISION_");
  const safetyMessage = revisionFailure ? "L’OP esistente è conservato. Segui l’indicazione sopra, poi aggiorna RdP e riprova Aggiorna OP e piano." : schedulingFailure ? "La RdP è conservata e non è stato creato alcun OP. Correggere il dato indicato, poi riprovare Conferma RdP per pianificare." : pending ? "Conservare questa RdP. Dopo il ripristino del collegamento o l’aggiornamento MES, riaprire il dettaglio e premere Recupera conferma." : stalePreview
    ? "Non è stato creato alcun ordine di produzione. Chiudere questo messaggio e premere RICALCOLA RDP, quindi verificare la nuova anteprima."
    : blockedPreview
      ? "Non è stato creato alcun ordine di produzione. Correggere i blocchi tecnici indicati nell’anteprima e ricalcolare la RdP."
    : confirmationFailure
      ? "Non ripetere la conferma e non ricalcolare la RdP: verificare il codice indicato e lo stato della conferma in ProgreMES."
      : "Non è stata eseguita alcuna decisione produttiva. Correggere il problema indicato e premere nuovamente RICALCOLA RDP.";
  return <div className="rdp-dialog-backdrop" role="presentation" onMouseDown={onClose}><section className="rdp-dialog rdp-error-dialog" role="alertdialog" aria-modal="true" aria-labelledby="rdp-error-title" onMouseDown={(event) => event.stopPropagation()}>
    <header><div><span className="rdp-eyebrow">{eyebrow}</span><h2 id="rdp-error-title">{title}</h2></div><button type="button" onClick={onClose} aria-label="Chiudi errore RdP"><X/></button></header>
    <div className="rdp-error-summary"><AlertTriangle/><div><strong>Errore: {failure.code || "V4_PREVIEW_FAILED"}</strong><p>{failure.message || "L’elaborazione della RdP non è stata completata."}</p></div></div>
    <p className="rdp-error-safety">{safetyMessage}</p>
    <div className="rdp-dialog-actions"><button type="button" className="primary-action" onClick={onClose}>Ho capito</button></div>
  </section></div>;
}

export function DiagnosticActionDialog({ diagnostic, busy, canManage, onClose, onApply }) {
  const [reason, setReason] = useState("");
  const [confirmArchive, setConfirmArchive] = useState(false);
  if (!diagnostic) return null;
  const manageable = diagnosticIsManageable(diagnostic);
  const archivable = diagnosticCanBeArchived(diagnostic);
  const source = String(diagnostic.sourceSystem || "WorkspaceMES");
  return <div className="rdp-diagnostic-backdrop" role="presentation" onMouseDown={onClose}><section className="rdp-diagnostic-dialog" role="dialog" aria-modal="true" aria-label={`Risoluzione errore ${diagnostic.errorCode}`} onMouseDown={(event) => event.stopPropagation()}>
    <header><div><span className="rdp-eyebrow">Intervento sullo specifico errore</span><h2>{diagnostic.errorCode || "Errore WorkspaceMES"}</h2><p>Origine {source}{diagnostic.phase ? ` · Fase ${diagnostic.phase}` : ""}</p></div><button type="button" className="rdp-icon-button" onClick={onClose} disabled={busy} aria-label="Chiudi azione errore"><X/></button></header>
    <div className={`rdp-diagnostic-severity rdp-alert-${String(diagnostic.severity || "info").toLowerCase()}`}><AlertTriangle/><div><strong>{diagnostic.title || diagnostic.errorCode}</strong><p>{diagnostic.description || "Nessun dettaglio disponibile."}</p></div></div>
    <section className="rdp-required-action"><span>Azione richiesta</span><strong>{diagnostic.actionRequired || "Verificare la causa indicata e aggiornare lo stato solo dopo la correzione effettiva."}</strong></section>
    <dl className="rdp-diagnostic-meta"><div><dt>Entità</dt><dd>{diagnostic.entityType || "—"} {diagnostic.entityId || ""}</dd></div><div><dt>Articolo</dt><dd>{diagnostic.articleCode || "—"}</dd></div><div><dt>Stato</dt><dd>{diagnostic.status || "Open"}</dd></div><div><dt>Occorrenze</dt><dd>{diagnostic.occurrenceCount ?? "—"}</dd></div></dl>
    {canManage && archivable ? <>
      <label className="rdp-diagnostic-reason"><span>Nota operativa</span><textarea rows={3} maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Descrivi l’intervento eseguito; obbligatoria per eliminare dallo stato operativo." disabled={busy}/></label>
      {confirmArchive ? <div className="rdp-diagnostic-confirm"><p>La diagnostica resterà nello storico con audit completo.</p><div><button type="button" className="secondary-action" onClick={() => setConfirmArchive(false)} disabled={busy}>Indietro</button><button type="button" className="rdp-cancel-action" onClick={() => onApply(diagnostic, "archive", reason.trim())} disabled={busy || !reason.trim()}>{busy ? "Aggiornamento…" : "Conferma elimina"}</button></div></div> : <div className="rdp-diagnostic-actions">{manageable && <><button type="button" className="secondary-action" onClick={() => onApply(diagnostic, "acknowledge", reason.trim())} disabled={busy}>Prendi in carico</button><button type="button" className="primary-action" onClick={() => onApply(diagnostic, "resolve", reason.trim())} disabled={busy}>{busy ? "Aggiornamento…" : "Segna come risolto"}</button></>}<button type="button" className="rdp-diagnostic-archive" onClick={() => setConfirmArchive(true)} disabled={busy}>Elimina dallo stato operativo</button></div>}
    </> : <p className="rdp-diagnostic-readonly">{archivable ? "Permesso diagnostics.manage richiesto per intervenire." : "La diagnostica è già eliminata dalla vista operativa e conservata nello storico."}</p>}
  </section></div>;
}

export function DetailPanel({ readOnly = false, detail, onClose, onDiagnostics, canDecide, canCancel, onDecision, onCancel, onV3Preview, onV3Confirm, busy, confirmationStatus, confirmationCode }) {
  const hasV3Preview = Boolean(detail?.v3?.preview);
  const outcomeLine = detail?.lines?.find((line) => !line.descriptive && !line.finishedBom?.components?.length && !hasV3Preview && (blocking(line.diagnostics) || /BLOCKED|TO_RESOLVE/.test(String(line.mesStatus || line.mappingStatus || "").toUpperCase())));
  const [openLine, setOpenLine] = useState(outcomeLine?.id || detail?.lines?.[0]?.id || null);
  if (!detail) return null;
  return <div className="rdp-detail-backdrop" role="presentation" onMouseDown={onClose}><section className="rdp-detail" role="dialog" aria-modal="true" aria-label="Dettaglio RdP e OCT" onMouseDown={(event) => event.stopPropagation()}>
    <header><div><span className="rdp-eyebrow">Lineage commerciale e produttivo</span><h2>{detail.request ? rdpLabel(detail.request) : detail.orders.map((item) => item.label).join(", ")}</h2><p>{detail.orders.map((item) => `${item.label} · ${item.customer || "cliente non disponibile"}`).join(" | ")}</p></div><button type="button" className="rdp-icon-button" onClick={onClose} aria-label="Chiudi dettaglio"><X /></button></header>
    {detail.request && <div className="rdp-request-meta"><span>Stato {badge(productionStatus(detail.request.workspace_status || detail.request.stato), detail.request.stage === "blocked" ? "red" : "blue")}</span><span>Creata {formatDate(detail.request.created_at, true)}</span><span>Tentativi {detail.request.attempt_count ?? 0}</span><span>Contratto V4</span>{!readOnly && detail.cancellation?.allowed && <button type="button" className="rdp-cancel-action" onClick={() => onCancel()} disabled={busy || !canCancel}><Ban size={16}/>Annulla RdP</button>}{!readOnly && detail.cancellation?.allowed && !canCancel && <small>Permesso rdp.cancel richiesto.</small>}</div>}
    {detail.request?.last_error_code && <div className="rdp-revision-alert"><AlertTriangle/><div><strong>ULTIMO INVIO NON RIUSCITO · {detail.request.last_error_code}</strong><p>La RdP è conservata senza duplicazioni. Consultare il Centro Diagnostico prima di un nuovo tentativo.</p></div></div>}
    {detail.revision?.modified && <div className="rdp-revision-alert"><AlertTriangle/><div><strong>OCT MODIFICATO IN MEXAL</strong><p>Aggiunte {detail.revision.added.length} · rimosse {detail.revision.removed.length} · quantità/UDM modificate {detail.revision.changed.length} · consegna {detail.revision.deliveryChanged ? "modificata" : "invariata"}.</p><small>Aggiorna RdP per acquisire i nuovi dati, poi aggiorna l’OP esistente e tutte le fasi non avviate.</small></div></div>}
    {!readOnly && canDecide ? <RdpPriorityLink to={`/revisione-priorita-produzione?order=${encodeURIComponent(detail.request ? rdpLabel(detail.request) : detail.orders[0]?.label || "")}`}/> : null}
    <div className="rdp-line-list">{detail.lines.map((line) => { const hasFinishedBom = Boolean(line.finishedBom?.components?.length); return <article key={line.id} className={line.descriptive ? "rdp-line descriptive" : "rdp-line"}>
      <button type="button" className="rdp-line-summary" onClick={() => setOpenLine(openLine === line.id ? null : line.id)}>
        <span className="rdp-position">{line.position ?? "—"}</span><span><strong>{line.descriptive ? "Riga descrittiva" : line.articleCode}</strong><small>{line.description || "—"}</small></span>
        <span>{line.descriptive ? <><strong>Non produttiva</strong><small>Nessuna quantità da elaborare</small></> : <><strong>{line.quantity ?? "—"} {line.octUom || ""}</strong><small>UDM produzione {line.productionUom || "da risolvere"}</small></>}</span>
        {line.descriptive ? badge("OK · NON PRODUTTIVA", "green") : hasFinishedBom ? badge(hasV3Preview ? "V4 · DISTINTA MES" : "DISTINTA DISPONIBILE", "green") : badge(line.mesStatus || line.mappingStatus, blocking(line.diagnostics) ? "red" : "neutral")}<ChevronRight size={18} />
      </button>
      {openLine === line.id && <div className="rdp-line-body">
        {line.forecastCancelled && <p role="status">Previsione annullata per questa riga. Le altre lavorazioni della RdP e i documenti sono conservati.</p>}
        {!readOnly && canCancel && !line.descriptive && line.forecastCancellationAvailable && <button type="button" className="rdp-cancel-action" disabled={busy} onClick={() => onCancel(line)}>Verifica annullamento previsione · {line.articleCode}</button>}
        <div className="rdp-commercial"><h3>Dati commerciali OCT</h3><dl><div><dt>Posizione Mexal</dt><dd>{line.position ?? "—"}</dd></div><div><dt>Quantità completa</dt><dd>{line.descriptive ? "Non applicabile" : `${line.quantity ?? "—"} ${line.octUom || ""}`}</dd></div><div><dt>ProductionUom</dt><dd>{line.descriptive ? "Non applicabile" : line.productionUom || "da risolvere in MES"}</dd></div><div><dt>Conversione</dt><dd>{line.descriptive ? "Non applicabile" : line.conversion ? `${line.conversion.factor} · ${line.conversion.source}` : "Nessuna"}</dd></div></dl></div>
        {line.descriptive ? <div className="rdp-descriptive-ok"><CheckCircle2/><div><strong>Riga esclusa correttamente</strong><p>Testo informativo Mexal: non richiede mapping, UDM, analisi MES o lavorazione produttiva.</p></div></div> : hasV3Preview ? <div className="rdp-descriptive-ok"><CheckCircle2/><div><strong>Verifica RdP</strong><p>{detail.v3.preview.snapshot?.capacityOnly ? "Richiesta acquisita senza calcolare formule, fabbisogni o giacenze. Le verifiche produttive avvengono nella pianificazione." : "Esito della richiesta ricevuto da MES. Consultare i dettagli e gli eventuali blocchi riportati qui sotto."}</p></div></div> : hasFinishedBom ? <FinishedBomDetails bom={line.finishedBom} /> : <><div className="rdp-mes"><h3>Analisi produttiva MES</h3><AnalysisGrid analysis={line.mesAnalysis} proposal={line.proposal} /></div><Diagnostics rows={line.diagnostics} onOpen={onDiagnostics} /></>}
      </div>}
    </article>; })}</div>
    {detail.request && !readOnly && canDecide && detail.lines.some((line) => line.proposal && !line.proposal.confirmation_external_id) && <section className="rdp-decisions"><h3>Decisioni operatore disponibili</h3><p>Il backend attuale espone la pianificazione completa. Le altre decisioni saranno mostrate solo quando disponibili nel contratto MES.</p>{detail.lines.filter((line) => line.proposal && !line.proposal.confirmation_external_id).map((line) => <button type="button" className="primary-action" key={line.proposal.id} onClick={() => onDecision(line)}><Factory size={16}/>Pianificazione completa · {line.articleCode}</button>)}</section>}
    {detail.request && <V3Panel readOnly={readOnly} v3={detail.v3} canDecide={!readOnly && canDecide} busy={busy} onPreview={onV3Preview} onConfirm={onV3Confirm} confirmationStatus={confirmationStatus} confirmationCode={confirmationCode}/>}
  </section></div>;
}

function workbenchRows(payload) { return [...(payload.items || []), ...(payload.history || [])]; }

function CancelRequestDialog({ request, busy, onClose, onConfirm, onPreview }) {
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [check, setCheck] = useState({ requestId: null, preview: null, error: "" });
  const [retry, setRetry] = useState(0);
  const requestId = request ? `${request.id}:${request.cancelLine?.id || "all"}` : null;
  useEffect(() => {
    if (!requestId) return;
    let active = true;
    onPreview(request.id, request.cancelLine?.id).then(preview => { if (active) setCheck({ requestId, preview, error: "" }); })
      .catch(error => { if (active) setCheck({ requestId, preview: null, error: error.message }); });
    return () => { active = false; };
  }, [requestId, request, onPreview, retry]);
  if (!request) return null;
  const preview = check.requestId === requestId ? check.preview : null;
  const previewError = check.requestId === requestId ? check.error : "";
  const validReason = reason.trim().length >= 5;
  return <div className="rdp-dialog-backdrop" role="presentation"><section className="rdp-dialog rdp-cancel-dialog" role="dialog" aria-modal="true" aria-label="Conferma annullamento residuo">
    <header><div><span className="rdp-eyebrow">Annullamento controllato</span><h2>{request.cancelLine ? "Annulla singola previsione" : "Annulla residuo RdP"}</h2></div><button type="button" onClick={onClose} disabled={busy} aria-label="Chiudi"><X/></button></header>
    <div className="rdp-cancel-warning"><ShieldAlert/><div><strong>{rdpLabel(request)}</strong>{request.cancelLine ? <p><strong>Solo {request.cancelLine.articleCode} · {request.cancelLine.quantity} {request.cancelLine.octUom}</strong> · {request.ordersLabel}. Le altre righe, gli OP e tutti i documenti restano conservati.</p> : <p>Verranno annullate solo le previsioni e le lavorazioni non avviate, liberando i relativi impegni. Le produzioni concluse restano nello storico con quantità, lotti, consumi, approvazioni e documenti SL/CL.</p>}<p>L’OCT in Mexal resta invariato. Il residuo potrà essere selezionato nuovamente per una futura RdP. Gli acquisti già documentati restano conservati e vanno verificati separatamente.</p></div></div>
    {!preview && !previewError && <p role="status">Verifica delle lavorazioni e dei documenti in MES…</p>}
    {previewError && <p role="alert">{previewError}</p>}
    {preview && <div aria-label="Esito verifica residuo">
      <p><strong>Da annullare:</strong> {preview.cancelledForecasts?.length ? preview.cancelledForecasts.map(row => `${row.octReference} · ${row.articleCode} · ${row.quantity} ${row.unit}`).join(", ") : preview.cancelledOrders.length ? preview.cancelledOrders.map(row => `${row.number} (OP ${row.id})`).join(", ") : "Nessun OP; eventuali previsioni non avviate."}</p>
      <p><strong>Da conservare:</strong> {preview.preservedOrders.length ? preview.preservedOrders.map(row => `${row.number} (OP ${row.id}) — invariata, documenti conservati`).join(", ") : "Nessuna produzione conclusa rilevata."}</p>
      {preview.blocks.map((block, index) => <p role="alert" key={index}>{block}</p>)}
    </div>}
    <button type="button" className="secondary-action" disabled={busy} onClick={() => { setConfirmed(false); setCheck({ requestId: null, preview: null, error: "" }); setRetry(value => value + 1); }}>Aggiorna verifica</button>
    <label className="rdp-cancel-reason"><span>Motivo obbligatorio</span><textarea value={reason} onChange={(event) => setReason(event.target.value)} minLength={5} maxLength={1000} rows={4} placeholder="Indica il motivo dell’annullamento…" required/></label>
    <label className="rdp-cancel-confirm"><input type="checkbox" checked={confirmed} disabled={busy || !preview?.allowed} onChange={(event) => setConfirmed(event.target.checked)}/><span>Confermo di annullare il residuo indicato e conservare le produzioni concluse e tutti i documenti.</span></label>
    <div className="rdp-dialog-actions"><button type="button" className="secondary-action" onClick={onClose} disabled={busy}>Torna indietro</button><button type="button" className="rdp-cancel-action" onClick={async () => { try { await onConfirm(reason.trim(), preview.previews); } catch (error) { setConfirmed(false); setCheck({ requestId, preview: null, error: error.message }); } }} disabled={busy || !validReason || !confirmed || !preview?.allowed}>{busy ? "Annullamento…" : "Conferma annullamento"}</button></div>
  </section></div>;
}

function PreviewDialog({ preview, busy, sendEnabled, onCancel, onConfirm }) {
  if (!preview) return null;
  return <div className="rdp-dialog-backdrop" role="presentation"><section className="rdp-dialog" role="dialog" aria-modal="true" aria-label="Anteprima RdP">
    <header><div><span className="rdp-eyebrow">Conferma controllata</span><h2>Anteprima RdP multi-OCT</h2></div><button type="button" onClick={onCancel} disabled={busy}><X /></button></header>
    <dl className="rdp-preview-summary"><div><dt>OCT</dt><dd>{preview.demand.orderCount}</dd></div><div><dt>Righe produttive</dt><dd>{preview.demand.itemCount}</dd></div><div><dt>Snapshot</dt><dd>#{preview.snapshot.id}</dd></div><div><dt>Stato</dt><dd>{preview.status}</dd></div></dl>
    <div className="rdp-preview-items">{preview.demand.orders.map((order) => <article key={order.orderId}><strong>{order.sigla}/{order.serie}/{order.numero}</strong><span>Revisione {order.commercialRevision}</span><span>Consegna {formatDate(order.requestedDeliveryDate)}</span></article>)}</div>
    {!sendEnabled && <div className="rdp-gate-off" role="alert"><ShieldAlert/><div><strong>Invio RdP Production non disponibile</strong><p>Uno o più gate WorkspaceMES/ProgreMES sono OFF. Verificare il Centro Diagnostico.</p></div></div>}
    <div className="rdp-dialog-actions rdp-preview-actions"><button type="button" className="secondary-action" onClick={onCancel} disabled={busy}>Annulla</button><button type="button" className="primary-action rdp-create-action" onClick={onConfirm} disabled={busy || !sendEnabled}>{busy ? <><RefreshCw className="rdp-spin" size={17}/>Invio in corso…</> : <><Send size={17}/>Crea RdP</>}</button></div>
  </section></div>;
}

export default function RdpWorkbench({ commercial = false, compact = false, initialTab = "", onNavigate, onReturnToPlan }) {
  const navigate = useNavigate();
  const { session, hasPermission, dataScope } = useAuth();
  const accessToken = session?.access_token;
  const customerScoped = Boolean(dataScope?.customerCode || dataScope?.customerCodes?.length);
  const availableTabs = compact ? TABS.filter(([code]) => !["mes-orders", "planning"].includes(code)) : commercial ? [["all", "Tutti gli ordini"], ...TABS.filter(([code]) => !["purchasing", "mes-orders", "planning"].includes(code))] : customerScoped ? TABS.filter(([code]) => !["purchasing", "mes-orders", "planning"].includes(code)) : TABS;
  const canCreate = !customerScoped && hasPermission?.("rdp.create");
  const canDecide = !customerScoped && hasPermission?.("rdp.decide");
  const canCancel = !customerScoped && hasPermission?.("rdp.cancel");
  const canManageDiagnostics = !customerScoped && hasPermission?.("diagnostics.manage");
  const canManagePurchases = !customerScoped && hasPermission?.("purchases.manage");
  const [data, setData] = useState([]); const [tab, setTab] = useState(availableTabs.some(([code]) => code === initialTab) ? initialTab : commercial ? "all" : "evaluation"); const [selected, setSelected] = useState([]);
  const [filters, setFilters] = useState({ search: "", ready: "" }); const [detail, setDetail] = useState(null);
  const [preview, setPreview] = useState(null); const [busy, setBusy] = useState(false); const [loading, setLoading] = useState(true); const [error, setError] = useState(""); const [result, setResult] = useState(null);
  const [cancelTarget, setCancelTarget] = useState(null);
  const previewCancellation = useCallback((requestId, workspaceLineId) => callWorkbench(accessToken, "progremes_production_cancel_preview", {
    requestId, ...(workspaceLineId ? { workspaceLineId } : {}),
  }), [accessToken]);
  const [diagnosticTarget, setDiagnosticTarget] = useState(null);
  const [rdpFailure, setRdpFailure] = useState(null);
  const [confirmationStatus, setConfirmationStatus] = useState("");
  const [confirmationCode, setConfirmationCode] = useState("");
  const [productionGates, setProductionGates] = useState(null);
  const [octRefresh, setOctRefresh] = useState(null);
  const [octEnqueueing, setOctEnqueueing] = useState(false);
  const [purchasing, setPurchasing] = useState({ requirements: [], documents: [], suppliers: [] });
  const [purchaseLoading, setPurchaseLoading] = useState(false);
  const refreshGeneration = useRef(0);
  const sendEnabled = productionGates?.previewOn === true;
  const octRefreshRunning = octEnqueueing || ["leased", "running"].includes(octRefresh?.status) || (octRefresh?.lane === "manual_priority" && ["queued", "retry"].includes(octRefresh?.status));

  async function load() { setLoading(true); setError(""); try { const payload = await callWorkbench(accessToken, "progremes_workbench_list", { workspaceScreen: commercial ? "workspace.production.progress" : undefined }); setData(workbenchRows(payload)); setProductionGates(payload.productionGates || null); } catch (e) { setProductionGates(null); setError(e.message); } finally { setLoading(false); } }
  useEffect(() => {
    if (!accessToken) return undefined;
    let active = true;
    const generation = ++refreshGeneration.current;
    async function initialize() {
      setLoading(true);
      setError("");
      try {
        const initial = await callWorkbench(accessToken, "progremes_workbench_list", { workspaceScreen: commercial ? "workspace.production.progress" : undefined });
        if (active && generation === refreshGeneration.current) {
          setData(workbenchRows(initial));
          setProductionGates(initial.productionGates || null);
        }
        if (!customerScoped) {
          try {
            const status = await callWorkbench(accessToken, "progremes_oct_refresh_status");
            if (active && generation === refreshGeneration.current) setOctRefresh(status.refresh);
          } catch (statusError) {
            if (active) setError(`Verifica stato OCT: ${statusError.message}`);
          }
        }
      } catch (loadError) {
        if (active && generation === refreshGeneration.current) {
          setProductionGates(null);
          setError(loadError.message);
        }
      } finally {
        if (active && generation === refreshGeneration.current) setLoading(false);
      }
    }
    initialize();
    return () => { active = false; refreshGeneration.current += 1; };
  }, [accessToken, customerScoped, commercial]);

  const octJobId = octRefresh?.jobId;
  const octStatus = octRefresh?.status;
  useEffect(() => {
    if (!accessToken || !octJobId || !["queued", "leased", "running", "retry"].includes(octStatus)) return undefined;
    let active = true;
    let timer;
    async function poll() {
      try {
        const payload = await callWorkbench(accessToken, "progremes_oct_refresh_status", { jobId: octJobId });
        if (!active) return;
        if (payload.refresh?.status === "completed") {
          const refreshed = await callWorkbench(accessToken, "progremes_workbench_list", { workspaceScreen: commercial ? "workspace.production.progress" : undefined });
          if (active) { setData(workbenchRows(refreshed)); setProductionGates(refreshed.productionGates || null); }
        }
        if (active) setOctRefresh(payload.refresh);
      } catch (e) { if (active) setError(`Verifica stato OCT: ${e.message}`); }
      if (active) timer = window.setTimeout(poll, 5000);
    }
    timer = window.setTimeout(poll, 5000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [accessToken, octJobId, octStatus, commercial]);

  async function loadPurchasing() {
    if (!accessToken) return;
    setPurchaseLoading(true); setError("");
    try { setPurchasing(await callWorkbench(accessToken, "workspacemes_v4_purchasing_list")); }
    catch (e) { setError(e.message); }
    finally { setPurchaseLoading(false); }
  }

  async function createPurchaseDocument(input) {
    if (!canManagePurchases || busy) return;
    setBusy(true); setError("");
    try { await callWorkbench(accessToken, "workspacemes_v4_purchase_document_create", input); await loadPurchasing(); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  async function refreshOctOrders() {
    if (!accessToken || loading || octRefreshRunning) return;
    const generation = ++refreshGeneration.current;
    setError("");
    setOctEnqueueing(true);
    try {
      const payload = await callWorkbench(accessToken, "progremes_oct_refresh");
      const jobId = Number(payload.refresh?.jobId);
      if (!Number.isSafeInteger(jobId)) throw new Error("Il servizio OCT non ha restituito un job valido.");
      if (generation === refreshGeneration.current) setOctRefresh((previous) => ({ ...previous, ...payload.refresh, jobId, status: payload.refresh?.status || "queued" }));
    } catch (refreshError) {
      if (generation === refreshGeneration.current) {
        setOctRefresh({ status: "failed", last_error: refreshError.message });
        setError(refreshError.message);
      }
    } finally { if (generation === refreshGeneration.current) setOctEnqueueing(false); }
  }
  const visible = useMemo(() => data.filter((row) => {
    if (!workbenchMatchesTab(row, tab)) return false;
    const haystack = workbenchRowSearchText(row);
    if (filters.search && !haystack.includes(filters.search.toLocaleLowerCase("it-IT").trim())) return false;
    if (filters.ready === "ready" && !row.ready) return false;
    if (filters.ready === "blocked" && row.ready) return false;
    return true;
  }), [data, tab, filters]);
  const selectedRows = data.filter((row) => selected.includes(row.id));
  const selectionBlocked = selectedRows.length !== selected.length || selectedRows.some((row) => !row.ready || blocking(row.diagnostics) || (commercial && row.stage !== "evaluation"));

  function toggle(row) { setSelected((current) => current.includes(row.id) ? current.filter((id) => id !== row.id) : [...current, row.id]); setPreview(null); setResult(null); }
  async function openDetail(row) { if (commercial && customerScoped) return; setConfirmationStatus(""); setConfirmationCode(""); setError(""); try { const loaded = await callWorkbench(accessToken, "progremes_workbench_detail", { workspaceScreen: commercial ? "workspace.production.progress" : undefined, orderId: row.orderId || row.id, requestId: row.requestId }); setDetail(loaded); if (!commercial && canDecide && loaded.v3?.preview?.status === "READY" && loaded.v3.preview.snapshot?.confirmationRecovery && !loaded.v3.preview.snapshot.confirmationRecovery.rejected && !loaded.v3.preview.snapshot.confirmationRecovery.reconciliationRequired && !loaded.v3.saga) await confirmDecision({ kind: "v4", preview: loaded.v3.preview, request: loaded.request }); } catch (e) { setError(e.message); } }
  async function createPreview() { if (!canCreate || !sendEnabled || !selected.length || selectionBlocked || busy) return; setBusy(true); setError(""); try { setPreview(await callWorkbench(accessToken, "workspacemes_v4_precheck", { orderIds: selected })); } catch (e) { setError(e.message); } finally { setBusy(false); } }
  async function sendRequest() { if (!sendEnabled || !preview || busy) return; setBusy(true); setError(""); setRdpFailure(null); try { const response = await callWorkbench(accessToken, "workspacemes_v4_request", { orderIds: selected, snapshotId: preview.snapshot.id }); if (!response.requestId) throw new Error("Workspace non ha restituito il riferimento RdP V4."); setPreview(null); setSelected([]); await load(); const outcome = await callWorkbench(accessToken, "progremes_workbench_detail", { workspaceScreen: commercial ? "workspace.production.progress" : undefined, requestId: response.requestId }); setResult({ ...response, rdpNumber: outcome.request?.rdp_number }); setDetail(outcome); if (response.previewError) { const failure = { code: response.previewError.code || "V4_PREVIEW_FAILED", message: response.previewError.message }; setError(`RdP V4 creata ma non elaborata: ${failure.message}`); setRdpFailure(failure); } } catch (e) { const message = e.code === "DEMAND_CHANGED" ? "L’OCT è cambiato dopo l’anteprima: ripetere il precheck." : e.code === "RDP_IDEMPOTENCY_CONFLICT" ? "La selezione appartiene a una precedente generazione RdP. Aggiorna la schermata e crea una nuova anteprima." : e.message; setError(message); setRdpFailure({ code: e.code || "V4_REQUEST_FAILED", message }); } finally { setBusy(false); } }
  async function createV3Preview() { if (!detail?.request?.id || busy) return; setBusy(true); setError(""); setRdpFailure(null); try { await callWorkbench(accessToken, "workspacemes_v4_preview", { requestId: detail.request.id }); const refreshedDetail = await callWorkbench(accessToken, "progremes_workbench_detail", { workspaceScreen: commercial ? "workspace.production.progress" : undefined, requestId: detail.request.id }); setDetail(refreshedDetail); } catch (e) { setError(e.message); setRdpFailure({ code: e.code || "V4_PREVIEW_FAILED", message: e.message }); } finally { setBusy(false); } }
  async function confirmDecision(decision) { if ((!decision?.proposal?.id && decision?.kind !== "v4") || busy) return; setConfirmationCode(""); setConfirmationStatus("Invio della conferma al MES. Attendi la risposta; non ripetere la conferma."); setBusy(true); setError(""); setRdpFailure(null); try { const response = decision.kind === "v4" ? await recoverConfirmation(({ signal }) => callWorkbench(accessToken, "workspacemes_v4_confirm", { previewId: decision.preview.id, reason: AUTOMATIC_RDP_CONFIRMATION_REASON }, { signal }), { onPending: ({ attempt, attempts, message }) => setConfirmationStatus(`Verifica esito MES · tentativo ${attempt}/${attempts}. ${message}`) }) : await callWorkbench(accessToken, "progremes_production_confirm", { proposalId: decision.proposal.id }); const productionOrder = decision.kind === "v4" ? response.mes?.productionOrders?.[0] : confirmedProductionOrder(response); const forecastOnly = response.mes?.status === "FORECAST" && response.mes?.productionCreated === false; if (!productionOrder && !forecastOnly) throw new Error("ProgreMES ha confermato la decisione senza restituire l’OP generato."); const rdpNumber = decision.request?.rdp_number || detail?.request?.rdp_number; setResult({ kind: forecastOnly ? "forecast" : "production_order", status: response.workspaceStatus || response.status || response.mes?.status || "Confirmed", externalId: decision.request?.external_id || detail?.request?.external_id, rdpNumber, productionOrder, commercialExtended: response.mes?.status === "EXTENDED", productionUpdated: response.mes?.productionUpdated === true, revisionWarning: response.mes?.productionUpdated && response.mes?.shortagesCreated > 0 ? response.mes.message : null }); setError(""); setDetail(null); setPreview(null); setSelected([]); setTab(forecastOnly ? "confirmed" : "scheduling"); await load(); } catch (e) { setError(e.message); setConfirmationCode(e.code || "V4_CONFIRM_FAILED"); setConfirmationStatus(e.message); if (e.code !== "V4_CONFIRM_PENDING") setRdpFailure({ phase: "confirm", code: e.code || "V4_CONFIRM_FAILED", message: e.message }); } finally { setBusy(false); } }
  async function cancelRequest(reason, previews) {
    if (!cancelTarget?.id || !canCancel || busy) return;
    setBusy(true); setError("");
    try {
      const response = await callWorkbench(accessToken, "progremes_production_cancel", { requestId: cancelTarget.id, reason, previews, ...(cancelTarget.cancelLine ? { workspaceLineId: cancelTarget.cancelLine.id } : {}) });
      const rdpNumber = cancelTarget.rdp_number ?? detail?.request?.rdp_number;
      setCancelTarget(null);
      setDetail(null);
      setTab("evaluation");
      setSelected([]);
      setResult({ ...response, kind: "cancelled", rdpNumber });
      await load();
    } catch (e) { setError(e.message); throw e; }
    finally { setBusy(false); }
  }
  function openDiagnostic(row) { setDiagnosticTarget(row); }
  async function applyDiagnosticAction(row, diagnosticAction, reason) {
    if (!canManageDiagnostics || busy) return;
    setBusy(true); setError("");
    try {
      await callWorkbench(accessToken, "progremes_diagnostic_action", { diagnosticId: row.diagnosticId, diagnosticAction, reason });
      const requestId = detail?.request?.id;
      if (requestId) setDetail(await callWorkbench(accessToken, "progremes_workbench_detail", { workspaceScreen: commercial ? "workspace.production.progress" : undefined, requestId }));
      await load();
      setDiagnosticTarget(null);
    } catch (actionError) { setError(actionError.message); }
    finally { setBusy(false); }
  }

  if (commercial) return <div className="production-page rdp-commercial-screen">
    <CommercialOrdersScreen data={data} stage={tab} onStage={setTab} loading={loading} busy={busy}
      onReload={load} onSync={refreshOctOrders} syncRunning={octRefreshRunning} customerScoped={customerScoped}
      syncStatus={octRefresh ? <BackgroundSyncStatus refresh={octRefresh}/> : null}
      selected={selected} onToggle={toggle} onClearSelection={() => { setSelected([]); setPreview(null); }}
      canCreate={canCreate} sendEnabled={sendEnabled} selectionBlocked={selectionBlocked} onPreview={createPreview}
      onOpen={openDetail} onDiagnostic={openDiagnostic} onBack={() => navigate("/produzione")}
      loadBatches={(row, productionOrderId) => callWorkbench(accessToken, "progremes_workbench_detail", { workspaceScreen: commercial ? "workspace.production.progress" : undefined, orderId: row.orderId || row.id, requestId: row.requestId, productionOrderId })}>
    {error && <div className="production-message" role="alert"><span>{error}</span><button type="button" onClick={() => setError("")}><X size={16}/>Chiudi</button></div>}
    {result?.warnings?.map((warning) => <div className="production-message" role="alert" key={warning}>{warning}</div>)}
    {result && <div className="rdp-success"><CheckCircle2/><div><strong>{result.kind === "cancelled" ? (result.scope === "forecastLine" ? "Singola previsione annullata; altre lavorazioni e documenti conservati" : result.preservedOrders?.length ? "Residuo annullato; produzioni concluse e documenti conservati" : "RdP annullata logicamente") : result.kind === "forecast" ? "RdP confermata: previsione di capacità creata, senza OP, impegni o lotti." : result.kind === "production_order" ? (result.commercialExtended ? "Nuove righe aggiunte alla RdP; OP esistenti e documenti conservati. Conferma le nuove previsioni dal piano." : result.productionUpdated ? "OP aggiornato, fasi e impegni aggiornati." : "RdP andata a buon fine, OP generato.") : "RdP ricevuta da ProgreMES"}</strong>{result.revisionWarning && <p role="status">{result.revisionWarning}</p>}<p>{result.kind === "production_order" ? `${result.productionOrder?.number || result.productionOrder?.id ? `OP ${result.productionOrder.number || result.productionOrder.id} · ` : ""}pronto per la gestione in MES.` : `${result.rdpNumber ? `RDP${result.rdpNumber}` : "RdP"} · Stato ${result.kind === "cancelled" ? (result.scope === "forecastLine" ? "Previsione della sola riga annullata" : "Annullata") : result.status || "Received"}`}</p>{result.kind === "forecast" && <button type="button" className="rdp-forecast-action" onClick={() => compact ? onReturnToPlan?.() : requestProgremesWorkspaceWindow("/produzione/progremes.PlanningProduction")}><span>Apri previsione e conferma piano</span><ChevronRight size={18} aria-hidden="true" /></button>}{result.kind === "production_order" && <button type="button" onClick={() => compact ? onReturnToPlan?.() : requestProgremesWorkspaceWindow(productionOrderProgremesPath(result))}>{compact ? "Torna al piano aggiornato" : "Apri OP in nuova finestra Workspace"}</button>}</div></div>}
    </CommercialOrdersScreen>
    <DetailPanel key={detail?.request?.id || detail?.orders?.map((order) => order.id).join(":") || "none"} detail={commercial && customerScoped ? null : detail} onClose={() => setDetail(null)} onDiagnostics={openDiagnostic} canDecide={canDecide} canCancel={canCancel} onDecision={confirmDecision} onCancel={line => setCancelTarget({ ...detail.request, cancelLine: line || null, ordersLabel: line ? detail.orders.find(order => order.id === line.orderId)?.label : null })} onV3Preview={createV3Preview} onV3Confirm={() => confirmDecision({ kind: "v4", preview: detail.v3.preview, request: detail.request })} busy={busy} confirmationStatus={confirmationStatus} confirmationCode={confirmationCode}/>
    <DiagnosticActionDialog key={diagnosticTarget?.diagnosticId || "none"} diagnostic={diagnosticTarget} busy={busy} canManage={canManageDiagnostics} onClose={() => setDiagnosticTarget(null)} onApply={applyDiagnosticAction}/>
    <PreviewDialog preview={preview} busy={busy} sendEnabled={sendEnabled} onCancel={() => setPreview(null)} onConfirm={sendRequest}/>
    <CancelRequestDialog key={cancelTarget ? `${cancelTarget.id}:${cancelTarget.cancelLine?.id || "all"}` : "no-cancellation"} onPreview={previewCancellation} request={cancelTarget} busy={busy} onClose={() => setCancelTarget(null)} onConfirm={cancelRequest}/>
    <RdpFailureDialog failure={rdpFailure} onClose={() => setRdpFailure(null)}/>
  </div>;

  return <div className="production-page rdp-workbench">
    {((!customerScoped && canDecide) || octRefresh) && <div className="rdp-top-actions">
      {!customerScoped && canDecide ? <RdpPriorityLink/> : null}
      <BackgroundSyncStatus refresh={octRefresh}/>
    </div>}
    <header className="rdp-header"><div><span className="rdp-eyebrow">WorkspaceMES</span><h1>{commercial ? "Ordini e avanzamento" : "RdP Workbench"}</h1><p>{customerScoped ? "Consultazione delle sole richieste e degli OCT associati al cliente." : "Gestione OCT, richieste di produzione, analisi MES e decisioni operative."}</p></div><div className="rdp-header-controls"><nav className="rdp-tabs" aria-label="Stati Workbench">{availableTabs.map(([code,label]) => <button type="button" key={code} className={tab === code ? "active" : ""} onClick={() => { if (code === "purchasing") (onNavigate || navigate)("/produzione/fabbisogni-acquisto"); else if (code === "mes-orders") requestProgremesWorkspaceWindow("/produzione/progremes.Ordini.Produzione"); else if (code === "planning") requestProgremesWorkspaceWindow("/produzione/progremes.Planning"); else setTab(code); }}>{label}{!["purchasing", "mes-orders", "planning"].includes(code) && <span>{data.filter((row) => workbenchMatchesTab(row, code)).length}</span>}</button>)}</nav></div></header>
    {tab !== "purchasing" && <section className={`rdp-toolbar ${tab === "evaluation" ? "rdp-toolbar-evaluation" : ""}`}><label className="rdp-quick-search"><Search size={17}/><input value={filters.search} onChange={(e) => setFilters({ ...filters, search: e.target.value })} placeholder="Cerca OCT, cliente, prodotto, stato…"/></label><select value={filters.ready} onChange={(e) => setFilters({ ...filters, ready: e.target.value })}><option value="">Pronti e bloccati</option><option value="ready">Solo pronti</option><option value="blocked">Solo bloccati</option></select>{!customerScoped && <button type="button" className="secondary-action rdp-toolbar-refresh" onClick={refreshOctOrders} disabled={loading || octRefreshRunning}><RefreshCw className={loading || octRefreshRunning ? "rdp-spin" : ""} size={17}/>Aggiorna</button>}{tab === "evaluation" && !customerScoped && <div className="rdp-selection-bar"><span><strong>{selected.length}</strong> OCT selezionati</span><button type="button" className="primary-action rdp-preview-action" onClick={createPreview} disabled={!canCreate || !sendEnabled || !selected.length || selectionBlocked || busy}>{busy ? "Verifica…" : "Verifica e crea anteprima"}</button>{!canCreate && <small>Permesso rdp.create richiesto.</small>}{!sendEnabled && <small>Invio RdP Production non disponibile: verificare i gate nel Centro Diagnostico.</small>}{selectionBlocked && <small>Rimuovere gli OCT bloccati prima di creare la RdP.</small>}</div>}</section>}
    {error && <div className="production-message" role="alert"><span>{error}</span><button type="button" onClick={() => setError("")}><X size={16}/>Chiudi</button></div>}
    {result?.warnings?.map((warning) => <div className="production-message" role="alert" key={warning}>{warning}</div>)}
    {result && <div className="rdp-success"><CheckCircle2/><div><strong>{result.kind === "cancelled" ? (result.scope === "forecastLine" ? "Singola previsione annullata; altre lavorazioni e documenti conservati" : result.preservedOrders?.length ? "Residuo annullato; produzioni concluse e documenti conservati" : "RdP annullata logicamente") : result.kind === "forecast" ? "RdP confermata: previsione di capacità creata, senza OP, impegni o lotti." : result.kind === "production_order" ? (result.commercialExtended ? "Nuove righe aggiunte alla RdP; OP esistenti e documenti conservati. Conferma le nuove previsioni dal piano." : result.productionUpdated ? "OP aggiornato, fasi e impegni aggiornati." : "RdP andata a buon fine, OP generato.") : "RdP ricevuta da ProgreMES"}</strong>{result.revisionWarning && <p role="status">{result.revisionWarning}</p>}<p>{result.kind === "production_order" ? `${result.productionOrder?.number || result.productionOrder?.id ? `OP ${result.productionOrder.number || result.productionOrder.id} · ` : ""}pronto per la gestione in MES.` : `${result.rdpNumber ? `RDP${result.rdpNumber}` : "RdP"} · Stato ${result.kind === "cancelled" ? (result.scope === "forecastLine" ? "Previsione della sola riga annullata" : "Annullata") : result.status || "Received"}`}</p>{result.kind === "forecast" && <button type="button" className="rdp-forecast-action" onClick={() => compact ? onReturnToPlan?.() : requestProgremesWorkspaceWindow("/produzione/progremes.PlanningProduction")}><span>Apri previsione e conferma piano</span><ChevronRight size={18} aria-hidden="true" /></button>}{result.kind === "production_order" && <button type="button" onClick={() => compact ? onReturnToPlan?.() : requestProgremesWorkspaceWindow(productionOrderProgremesPath(result))}>{compact ? "Torna al piano aggiornato" : "Apri OP in nuova finestra Workspace"}</button>}</div></div>}
    {tab === "purchasing" ? <PurchasingPanel data={purchasing} loading={purchaseLoading} busy={busy} canManage={canManagePurchases} onReload={loadPurchasing} onCreate={createPurchaseDocument}/> : <section className="rdp-oct-scroll" role="region" aria-label="Elenco OCT e RdP" tabIndex={0}>{loading ? <div className="production-loading">Caricamento OCT e RdP…</div> : <div className="rdp-oct-cards">{visible.map((row) => <OctOrderCard key={row.id} row={row} selectable={tab === "evaluation"} selected={selected.includes(row.id)} onToggle={() => toggle(row)} onOpen={() => openDetail(row)} onDiagnostic={openDiagnostic} loadBatches={commercial || compact ? (productionOrderId) => callWorkbench(accessToken, "progremes_workbench_detail", { workspaceScreen: commercial ? "workspace.production.progress" : undefined, orderId: row.orderId || row.id, requestId: row.requestId, productionOrderId }) : undefined}/>) }{!visible.length && <div className="rdp-empty">Nessun elemento per i filtri e lo stato selezionati.</div>}</div>}</section>}
    <DetailPanel key={detail?.request?.id || detail?.orders?.map((order) => order.id).join(":") || "none"} detail={commercial && customerScoped ? null : detail} onClose={() => setDetail(null)} onDiagnostics={openDiagnostic} canDecide={canDecide} canCancel={canCancel} onDecision={confirmDecision} onCancel={line => setCancelTarget({ ...detail.request, cancelLine: line || null, ordersLabel: line ? detail.orders.find(order => order.id === line.orderId)?.label : null })} onV3Preview={createV3Preview} onV3Confirm={() => confirmDecision({ kind: "v4", preview: detail.v3.preview, request: detail.request })} busy={busy} confirmationStatus={confirmationStatus} confirmationCode={confirmationCode}/>
    <DiagnosticActionDialog key={diagnosticTarget?.diagnosticId || "none"} diagnostic={diagnosticTarget} busy={busy} canManage={canManageDiagnostics} onClose={() => setDiagnosticTarget(null)} onApply={applyDiagnosticAction}/>
    <PreviewDialog preview={preview} busy={busy} sendEnabled={sendEnabled} onCancel={() => setPreview(null)} onConfirm={sendRequest}/>
    <CancelRequestDialog key={cancelTarget ? `${cancelTarget.id}:${cancelTarget.cancelLine?.id || "all"}` : "no-cancellation"} onPreview={previewCancellation} request={cancelTarget} busy={busy} onClose={() => setCancelTarget(null)} onConfirm={cancelRequest}/>
    <RdpFailureDialog failure={rdpFailure} onClose={() => setRdpFailure(null)}/>
  </div>;
}
