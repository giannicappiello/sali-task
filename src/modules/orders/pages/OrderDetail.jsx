import { displayDate } from '../../../lib/displayDate.js';
import { isOrderQuantityError, showCartonViolations, showOrderQuantityError } from '../services/orderQuantityDialog.js';
import { validateOrderCartons } from '../services/orderCartonRules.js';
import { applyOrderPaymentDiscountPolicy, excludesOrderPaymentDiscount } from "../services/orderPaymentPolicy.js";
import { calculateOrderEconomics } from "../services/orderEconomics.js";
import { applyOrderShipping } from "../services/orderShipping.js";
import { loadOrderWithRecovery } from "../services/orderDetailRecovery.js";
import { canEditOrderDraft } from "../services/orderEditPolicy.js";
import {loadCustomerDirectory,customerDisplayName} from '../services/agentNames';
import {invoicesForMexalDocument} from '../services/orderInvoiceReconciliation';
import OrderStatus from "../components/OrderStatus";
import MyPharmaOrderStatus from "../components/MyPharmaOrderStatus.jsx";
import OrderDocumentDownload from "../components/OrderDocumentDownload.jsx";
import { useEffect, useState } from "react";
import { ArrowLeft, Download, Edit3, OctagonX, RefreshCw, Send, Trash2 } from "lucide-react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { supabase } from "../../../lib/supabaseClient";
import { useAuth } from "../../../contexts/AuthContext";
import { previewMexalOcx } from "../../integrations/services/mexalSyncService";
import useBackNavigation from "../../../hooks/useBackNavigation";
import { useOrdersModule } from "../ordersModuleContext";
import { deleteOrder, downloadOrderPdf, enqueueOrderConfirmationEmail, loadOrderDetail, recoverOrderSync, stopOrderSync, submitOrderToMexal, updateOrder } from "../services/orderFulfillment";
import { getOrderDisplayStatus, hasMexalDocuments } from "../services/orderDisplayStatus";
import { quantitiesForOrderLine } from "../services/availability";
import { buildWritableOrderPayload } from "../services/orderPayload";
import useOrdersAccess from "./useOrdersAccess";
import { isPrivateOrderModule, orderModuleDefinition, orderModuleFilter } from "../services/orderModules";

function money(value) {
  return Number(value || 0).toLocaleString("it-IT", { useGrouping: 'always',  style: "currency", currency: "EUR" });
}

function childStatusClass(document) {
  if (document.stato_operativo === "EVASO") return "evaso";
  if (document.stato_operativo === "APERTO") return "inviato-mexal";
  return "errore";
}

function OcxResidualCheck({ document }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  async function check() {
    setBusy(true);
    setResult("");
    try {
      const response = await previewMexalOcx(document.id);
      if (response?.dry_run !== true) throw new Error("Il servizio non ha confermato la verifica in sola lettura.");
      const row = response.outcomes?.find(item => item.id === document.id);
      if (!row) throw new Error("OCX non presente nel perimetro di verifica.");
      if (row.outcome === "would_refresh") {
        setResult(`Residuo Mexal: ${row.residual_lines} righe, quantità totale ${row.residual_quantity}. Nessuna modifica.`);
      } else if (row.outcome === "would_delete") {
        setResult("Mexal conferma l’assenza del documento. Nessuna eliminazione eseguita.");
      } else {
        setResult(`Residuo non verificato: ${row.message || "risposta non conclusiva"}`);
      }
    } catch (error) {
      setResult(error.message);
    } finally {
      setBusy(false);
    }
  }
  return <div>
    <button type="button" className="orders-secondary" disabled={busy} onClick={check}>
      {busy ? "Verifica residuo in corso…" : "Verifica residuo OCX (sola lettura)"}
    </button>
    <p role="status">{result}</p>
  </div>;
}

export default function OrderDetail() {
  const { moduleCode, basePath } = useOrdersModule();
  const { isAdminUser, profile, permissions } = useAuth();
  const { canWriteOrders } = useOrdersAccess(moduleCode);
  const { orderId } = useParams();
  const privateOrder = isPrivateOrderModule(moduleCode);
  const navigate = useNavigate();
  const goBack = useBackNavigation(`${basePath}/elenco`);
  const [order, setOrder] = useState(null);
  const [lines, setLines] = useState([]);
  const [agentName, setAgentName] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [mexalSendingEnabled, setMexalSendingEnabled] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function load() {
    setLoading(true);
    setError("");
    setOrder(null);
    try {
      const [result, configResult] = await Promise.all([
        loadOrderWithRecovery({
          loadDetail: () => loadOrderDetail(orderId, moduleCode),
          recoverSync: () => recoverOrderSync(orderId),
          moduleCode, canRecover: canWriteOrders,
        }),
        supabase
          .from("ordini_moduli_configurazione")
          .select("invia_automaticamente_mexal,importo_minimo_porto_franco,addebito_spedizione")
          .eq("modulo_ordini", moduleCode)
          .maybeSingle(),
      ]);
      if (configResult.error) throw configResult.error;
      if (result.syncRecoveryError) console.warn("Recupero sincronizzazione ordine non disponibile:", result.syncRecoveryError.message);

      const sendingEnabled = configResult.data?.invia_automaticamente_mexal !== false;
      let loadedOrder = result.order;
      const hasConfirmedQuantities = (result.lines || []).some((line) => privateOrder
        ? Number(line.quantita || 0) > 0
        : Number(line.quantita_ocm || 0) > 0 || Number(line.quantita_ocx || 0) > 0 || Number(line.quantita_oci || 0) > 0);

      const isDraft = String(loadedOrder.stato || "").trim().toLowerCase() === "bozza";
      if (isDraft && excludesOrderPaymentDiscount(moduleCode)) {
        const goods = calculateOrderEconomics(result.lines.map((line) => applyOrderPaymentDiscountPolicy(line, moduleCode)));
        const totals = calculateOrderEconomics(applyOrderShipping(goods.righe, configResult.data || {}, { moduleCode, reservation: loadedOrder.tipo_ordine === "prenotazione" }));
        result.lines = totals.righe;
        loadedOrder = { ...loadedOrder, totale: totals.totale_documento, totale_imponibile: totals.totale_imponibile, totale_iva: totals.totale_iva, totale_documento: totals.totale_documento };
      }
      if (canWriteOrders && moduleCode === "prof" && !isDraft && !sendingEnabled && hasConfirmedQuantities && loadedOrder.stato_sincronizzazione !== "completato") {
        const moduleFilter = orderModuleFilter(moduleCode);
        const { data: closedOrder, error: closeError } = await supabase
          .from("ordini_testate")
          .update({
            stato_sincronizzazione: "completato",
            errore_sincronizzazione: null,
          })
          .eq("id", orderId)
          .or(moduleFilter)
          .select("*")
          .single();
        if (closeError) throw closeError;
        loadedOrder = { ...loadedOrder, ...closedOrder };
      }

      const directory=await loadCustomerDirectory([loadedOrder.codice_cliente]);
      loadedOrder={...loadedOrder,ragione_sociale_cliente:customerDisplayName(loadedOrder,directory.namesByCode)};
      setOrder(loadedOrder);
      setLines(result.lines);
      setAgentName(loadedOrder.agente_nome || "-");
      setMexalSendingEnabled(sendingEnabled);
    } catch (loadError) {
      console.error("Errore caricamento dettaglio ordine:", loadError);
      setError(loadError.message || "Errore caricamento ordine.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(load, 0);
    return () => window.clearTimeout(timer);
  }, [orderId, moduleCode, canWriteOrders]);

  async function sendToMexal() {
    setSending(true);
    setError("");
    setMessage("");
    try {
      const result = await submitOrderToMexal(orderId, moduleCode);
      setMessage(result.skipped ? result.message : privateOrder
        ? `OCT inviato a Mexal: ${result.numero_oct || "-"}`
        : `Ordine inviato a Mexal. OCM: ${result.numero_ocm || "-"} · OCX: ${result.numero_ocx || "-"} · OCI: ${result.numero_oci || "-"}`);
      if (!result.skipped) {
        await load();
      }
    } catch (sendError) {
      setError(sendError.message || "Invio a Mexal non riuscito.");
    } finally {
      setSending(false);
    }
  }

  async function confirmDraft() {
    if (confirming || !isDraft) return;
    if (['prof', 'ph'].includes(moduleCode)) {
      const { data, error: rulesError } = await supabase.from('ordini_regole_cartonaggi').select('*').eq('modulo_ordini', moduleCode).eq('attiva', true);
      if (rulesError) { setError(rulesError.message); return; }
      const violations = validateOrderCartons(lines, data || [], moduleCode);
      if (violations.length) { setError(''); await showCartonViolations(violations); return; }
    }
    if (!await window.workspaceConfirm(privateOrder
      ? "Confermare e inviare questo OCT senza modificarlo?"
      : "Confermare questo ordine PH senza modificarlo?")) return;
    setConfirming(true);
    setError("");
    setMessage("");
    try {
      const reservation = order.tipo_ordine === "prenotazione";
      const confirmedLines = lines.map((line) => ({
        ordine_id: orderId,
        codice_articolo: line.codice_articolo,
        riga_spedizione: line.riga_spedizione === true,
        riga_descrittiva: line.riga_descrittiva === true,
        descrizione: line.descrizione,
        quantita: line.quantita,
        ...(privateOrder || line.riga_spedizione
          ? { quantita_disponibile: 0, quantita_ocm: 0, quantita_ocx: 0, quantita_oci: 0 }
          : quantitiesForOrderLine(line, null, true, { reservation, skipAvailability: true })),
        prezzo_listino: line.prezzo_listino,
        codice_iva_mexal: line.codice_iva_mexal || null,
        aliquota_iva: line.aliquota_iva,
        imponibile_riga: line.imponibile_riga,
        iva_riga: line.iva_riga,
        sconto_percentuale: line.sconto_percentuale,
        sconto_commerciale: line.sconto_commerciale || null,
        sconto_pagamento: line.sconto_pagamento || null,
        origine_prezzo: line.origine_prezzo || null,
        origine_sconto: line.origine_sconto || null,
        regola_prezzo_id: line.regola_prezzo_id || null,
        regola_sconto_id: line.regola_sconto_id || null,
        regola_pagamento_id: line.regola_pagamento_id || null,
        dettaglio_calcolo: line.dettaglio_calcolo || {},
        prezzo_netto: line.prezzo_netto,
        totale_riga: line.totale_riga,
      }));
      await updateOrder(orderId, buildWritableOrderPayload(order), confirmedLines);
      const { error: confirmError } = await supabase.rpc("conferma_ordine_workspace", { p_ordine_id: orderId });
      if (confirmError) throw confirmError;
      try {
        await enqueueOrderConfirmationEmail(orderId, moduleCode);
      } catch (emailError) {
        console.error("Accodamento email conferma ordine non riuscito:", emailError);
      }
      if (moduleCode === "ph") {
        setMessage("Ordine PH confermato.");
      } else {
        const result = await submitOrderToMexal(orderId, moduleCode);
        setMessage(result.skipped
          ? result.message
          : privateOrder
            ? `OCT confermato e inviato a Mexal: ${result.numero_oct || "-"}`
            : `Ordine confermato e inviato a Mexal. OCM: ${result.numero_ocm || "-"} · OCX: ${result.numero_ocx || "-"} · OCI: ${result.numero_oci || "-"}`);
      }
      await load();
    } catch (confirmError) {
      if (isOrderQuantityError(confirmError)) await showOrderQuantityError(confirmError.message);
      else setError(confirmError.message || (moduleCode === "ph" ? "Conferma dell'ordine non riuscita." : "Conferma e invio dell'ordine non riusciti."));
      await load();
    } finally {
      setConfirming(false);
    }
  }

  async function requestStop() {
    if (stopping) return;
    setStopping(true); setError("");
    try { setMessage((await stopOrderSync(orderId, moduleCode)).message); await load(); }
    catch (stopError) { setError(stopError.message || "Impossibile richiedere l'arresto."); }
    finally { setStopping(false); }
  }

  async function removeOrder() {
    if (!canDelete || deleting || !await window.workspaceConfirm("Stai per eliminare definitivamente questo ordine e tutti i collegamenti presenti nel Workspace. I documenti già presenti in Mexal restano invariati. L'operazione non può essere annullata. Continuare?")) return;
    setDeleting(true); setError("");
    try { await deleteOrder(orderId, moduleCode); navigate(`${basePath}/elenco`, { replace: true, state: { message: "Ordine eliminato." } }); }
    catch (deleteError) { setError(deleteError.message || "Impossibile eliminare l'ordine."); }
    finally { setDeleting(false); }
  }

  async function downloadPdf() {
    if (downloadingPdf) return;
    setDownloadingPdf(true);
    setError("");
    try { await downloadOrderPdf(order, lines); }
    catch (pdfError) { setError(pdfError.message || "Impossibile generare il PDF dell'ordine."); }
    finally { setDownloadingPdf(false); }
  }

  if (loading) return <div className="orders-empty">Caricamento ordine...</div>;
  if (!order) return <div className="orders-page"><div className="orders-alert orders-alert-error">{error || "Ordine non trovato."}</div><button className="orders-secondary" type="button" onClick={goBack}><ArrowLeft size={18} /> Torna agli ordini</button></div>;

  const syncStatus = order.stato_sincronizzazione || "non_inviato";
  const displayStatus = getOrderDisplayStatus(order);
  const isClosed = displayStatus.closed;
  const hasMexalDocument = hasMexalDocuments(order);
  const isDraft = String(order.stato || "").trim().toLowerCase() === "bozza";
  const canEdit = canWriteOrders && canEditOrderDraft(order, { hasMexalDocument });
  const canDelete = isAdminUser || (profile?.attivo !== false && permissions.includes("orders.delete"));

  return (
    <div className="orders-page">
      <div className="orders-new-header">
        <button className="orders-secondary" type="button" onClick={goBack}><ArrowLeft size={18} /> Torna agli ordini</button>
        <div><h2>Ordine {order.numero_ordine_visualizzato || order.numero_ordine || order.id}</h2><p>{order.ragione_sociale_cliente || order.codice_cliente}</p></div>
      </div>

      {error && <div className="orders-alert orders-alert-error">{error}</div>}
      {message && <div className="orders-alert orders-alert-success">{message}</div>}

      <section className="orders-panel orders-detail-summary">
        <div><span>Data</span><strong>{displayDate(order.data_ordine)}</strong></div>
        <div><span>Cliente</span><strong>{customerDisplayName(order)}</strong></div>
        <div><span>Agente</span><strong>{agentName || "-"}</strong></div>
        <div><span>Pagamento</span><strong>{order.descrizione_pagamento || order.codice_pagamento || "-"}</strong></div>
        <div><span>Stato</span><OrderStatus order={order} basePath={basePath} /></div>
        {moduleCode !== "ph" && <div><span>Ultimo tentativo</span><strong>{order.ultimo_tentativo_sync ? displayDate(order.ultimo_tentativo_sync, true) : "-"}</strong></div>}
        {moduleCode !== "ph" && (privateOrder ? ["OCT"] : ["OCM", "OCX", "OCI"]).map((kind) => {
          const document = order.mexal_documents?.find((item) => item.tipo_documento === kind);
          const value = document?.numero || order[`numero_${kind.toLowerCase()}`];
          return <div key={kind}><span>{kind}</span><strong>{value ? `${document?.serie || "-"}/${value}` : "-"}</strong></div>;
        })}
        <div><span>Totale imponibile</span><strong>{money(order.totale_imponibile ?? order.totale)}</strong></div>
        <div><span>Totale IVA</span><strong>{lines.some((line) => line.iva_non_applicata) ? null : money(order.totale_iva)}</strong></div>
        <div><span>Totale documento</span><strong>{money(order.totale_documento ?? order.totale)}</strong></div>
      </section>

      {moduleCode === "ph" && !isDraft && <MyPharmaOrderStatus key={orderId} order={order} lines={lines} />}

      {moduleCode !== "ph" && order.mexal_documents?.length > 0 && <section className="orders-panel">
        <h3>Documenti ordine Mexal</h3>
        <p>{privateOrder ? "Il documento OCT contiene tutte le righe confermate nell’ordine Private." : "Ogni documento figlio contiene esclusivamente i prodotti assegnati al proprio tipo OCM, OCX o OCI."}</p>
        <div className="orders-child-documents">
          {order.mexal_documents.map((document) => {
            const invoices = invoicesForMexalDocument(document, order.linked_invoices);
            const canDownload = moduleCode === "prof" && ["OCM", "OCX"].includes(document.tipo_documento);
            return <article className="orders-child-document" key={document.id || document.tipo_documento}>
              <div className="orders-child-document-header">
                <div>
                  <span>{document.modulo || orderModuleDefinition(moduleCode).mexalModule}</span>
                  <h4>Ordine {document.tipo_documento}</h4>
                  <p>{`${document.serie || "-"}/${document.numero || "-"}${document.anno ? ` · ${document.anno}` : ""}`}</p>
                </div>
                <div>
                  {(canDownload || !invoices.length) && <div className="orders-child-document-status">
                    <span className={`orders-status ${childStatusClass(document)}`}>{document.stato_operativo || "APERTO"}</span>
                    {canDownload &&
                      <OrderDocumentDownload type={document.tipo_documento}
                        onDownload={() => downloadOrderPdf(order, lines, { selectedDocument: document })} />}
                  </div>}
                  {invoices.map((invoice) => <Link key={invoice.id} to={`${basePath}/fatture/${invoice.id}`}>
                    {invoice.sigla} {invoice.serie}/{invoice.numero} · {displayDate(invoice.data_documento)}
                  </Link>)}
                  <small>{document.ultimo_sync_mexal ? `Controllato ${displayDate(document.ultimo_sync_mexal, true)}` : "Non ancora controllato"}</small>
                </div>
              </div>
              <div className="orders-table-wrap"><table className="orders-table">
                <thead><tr><th>Codice</th><th>Descrizione</th><th>Quantità</th><th>Prezzo</th><th>Sconto</th></tr></thead>
                <tbody>{(document.righe || []).map((line) => <tr key={line.id || `${document.tipo_documento}-${line.posizione}`}>
                  <td>{line.codice_articolo || "-"}</td>
                  <td>{line.descrizione || "-"}</td>
                  <td>{Number(line.quantita || 0).toLocaleString("it-IT")}</td>
                  <td>{money(line.prezzo)}</td>
                  <td>{line.sconto || "-"}</td>
                </tr>)}</tbody>
              </table></div>
              {isAdminUser && document.modulo === "ORDINIPR" && document.tipo_documento === "OCX" &&
                document.id && document.numero && <OcxResidualCheck document={document} />}
              {!document.righe?.length && <p className="orders-child-document-empty">Nessun prodotto salvato per questo documento.</p>}
            </article>;
          })}
        </div>
      </section>}

      {moduleCode !== "ph" && order.errore_sincronizzazione && <div className="orders-alert orders-alert-error"><strong>Ultimo errore Mexal:</strong> {order.errore_sincronizzazione}</div>}

      <section className="orders-panel">
        <div className="orders-table-wrap">
          <table className="orders-table">
            <thead><tr><th>Codice</th><th>Descrizione</th><th>Q.tà</th>{!privateOrder && <><th>OCM</th><th>OCX</th><th>OCI</th></>}<th>Listino</th><th>Sconto commerciale</th><th>Netto</th><th>Imponibile</th><th>IVA</th><th>Totale</th></tr></thead>
            <tbody>{lines.map((line) => <tr key={line.id}><td>{line.codice_articolo}</td><td>{line.descrizione}</td><td>{line.quantita}</td>{!privateOrder && <><td>{line.quantita_ocm || 0}</td><td>{line.quantita_ocx || 0}</td><td>{line.quantita_oci || 0}</td></>}<td>{money(line.prezzo_listino)}</td><td>{line.sconto_commerciale || "-"}</td><td>{money(line.prezzo_netto)}</td><td>{money(line.imponibile_riga)}</td><td>{line.iva_non_applicata ? null : <>{money(line.iva_riga)} ({line.aliquota_iva || 0}%)</>}</td><td>{money(line.totale_riga)}</td></tr>)}</tbody>
          </table>
        </div>
      </section>

      <div className="orders-detail-actions">
        <button className="orders-secondary orders-download-pdf-mobile" type="button" disabled={downloadingPdf} onClick={downloadPdf}><Download size={18} /> {downloadingPdf ? "Generazione PDF..." : "SCARICA PDF"}</button>
        {canEdit && <button className="orders-secondary" type="button" onClick={() => navigate(`${basePath}/modifica/${orderId}`)}><Edit3 size={18} /> MODIFICA ORDINE</button>}
        {canWriteOrders && ["ph", "private"].includes(moduleCode) && isDraft && canEdit && <button className="orders-primary" type="button" disabled={confirming} onClick={confirmDraft}>{confirming ? <RefreshCw className="spin" size={18} /> : <Send size={18} />}{confirming ? (privateOrder ? "CONFERMA E INVIO..." : "CONFERMA...") : privateOrder ? "CONFERMA E CREA OCT" : "CONFERMA ORDINE"}</button>}
        {canDelete && <button className="orders-danger" type="button" disabled={deleting} onClick={removeOrder}><Trash2 size={18} /> {deleting ? "Eliminazione definitiva..." : "ELIMINA DEFINITIVAMENTE"}</button>}
        {canWriteOrders && moduleCode !== "ph" && syncStatus === "in_corso" && <button className="orders-danger" type="button" disabled={stopping} onClick={requestStop}><OctagonX size={18} /> {stopping ? "Richiesta..." : "ARRESTA INVIO"}</button>}
        {canWriteOrders && moduleCode !== "ph" && (privateOrder || mexalSendingEnabled) && !isClosed && !["in_corso", "arresto_richiesto", "completato"].includes(syncStatus) && !hasMexalDocument && <button className="orders-primary" type="button" disabled={sending} onClick={sendToMexal}>{sending ? <RefreshCw className="spin" size={18} /> : <Send size={18} />}{["errore", "arrestato"].includes(syncStatus) ? "RIPROVA INVIO" : privateOrder ? "CREA E INVIA OCT" : "INVIA A MEXAL"}</button>}
        {moduleCode !== "ph" && syncStatus === "arresto_richiesto" && <span className="orders-sync-inline in_corso">Arresto richiesto: attesa della POST Mexal in corso.</span>}
      </div>
    </div>
  );
}
