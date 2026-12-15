import {loadCommissionParticularities} from '../../server/mexal/commission-particularities.js';
import { createClient } from "@supabase/supabase-js";
import process from "node:process";
import { buildMexalClient, verifyUser } from "../../server/mexal/sync-products.js";
import { DEFAULT_MEXAL_ORDER_DATE_FORMAT, ORDER_DOCUMENTS, buildMexalOrderDocument, classifyOrderLines, classifyPrivateOrderLines, reconciliationFailure } from "../../server/mexal/order-documents.js";
import { calculateCommissions } from "../../server/mexal/commission-engine.js";
import { enqueueOrderConfirmationEmails } from "../../server/orders/order-email-queue.js";
import { prepareOrderVat } from "../../server/mexal/order-vat.js";

function env(name) { return String(process.env[name] ?? "").trim(); }
function required(name) { const value = env(name); if (!value) throw new Error(`Variabile Vercel mancante: ${name}`); return value; }
function text(value) { return String(value ?? "").trim(); }
function normalizeCustomerCode(value) { return text(value).toUpperCase(); }
function supabaseAdmin() { return createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false, autoRefreshToken: false } }); }
export function documentOptions(config, kind) {
  const key = kind.toLowerCase();
  const privateOct = kind === "OCT";
  return {
    serie: config?.[`serie_${key}`] || (privateOct ? null : 1),
    magazzino: config?.id_magazzino || 5,
    notaFormat: env("MEXAL_ORDER_NOTA_FORMAT") || "typed-array",
    dateFormat: env("MEXAL_ORDER_DATE_FORMAT") || DEFAULT_MEXAL_ORDER_DATE_FORMAT,
    moduleCode: privateOct ? env("MEXAL_OCT_MODULE_CODE") : ORDER_DOCUMENTS[kind]?.moduleCode,
  };
}

export function extractDocumentReference(result) {
  const document = result?.documento || result?.dati?.documento || result?.dati || result || {};
  const directNumber = text(document.numero || document.numero_documento || result?.numero || result?.numero_documento);
  const directSeries = text(document.serie || document.serie_documento || result?.serie || result?.serie_documento);
  if (directNumber) return { numero: directNumber, serie: directSeries || null };

  // Mexal can return the created resource rather than a document object, e.g.
  // "OC+1+123" (also embedded at the end of a resource URL).  `risorsa` is
  // not itself a document number, so it must be parsed before persistence.
  const resource = text(document.risorsa || document.resource || result?.risorsa || result?.resource || result?.location);
  const match = /(?:^|\/)(?:OC\+)?([^+/]+)\+([^/?#]+)(?:[/?#]|$)/i.exec(resource);
  if (match) return { serie: text(match[1]) || null, numero: text(match[2]) || null };

  // Successful POSTs can return an empty JSON object and identify the created
  // document only through the HTTP Location header. postJson preserves that
  // response as non-enumerable metadata, so legacy JSON consumers are unchanged.
  const headers = result?.mexalHttpResponse?.headers || {};
  const location = text(headers.location || headers.Location);
  const locationMatch = /(?:^|\/)(?:OC\+)?([^+/]+)\+([^/?#]+)(?:[/?#]|$)/i.exec(location);
  return locationMatch ? { serie: text(locationMatch[1]) || null, numero: text(locationMatch[2]) || null } : { serie: null, numero: null };
}
function token() { return crypto.randomUUID(); }
function diagnosticHeaders(headers) {
  return Object.fromEntries(Object.entries(headers || {}).map(([name, value]) => [name, /^authorization$/i.test(name) ? "[REDACTED]" : value]));
}
function parseDiagnosticBody(body) {
  if (body === null || body === undefined || body === "") return null;
  if (typeof body !== "string") return body;
  try { return JSON.parse(body); } catch { return body; }
}
function safeDiagnostic(diagnostic) {
  return {
    phase: diagnostic.phase,
    url: diagnostic.url,
    method: diagnostic.method,
    status: diagnostic.status,
    headers: diagnostic.headers ? diagnosticHeaders(diagnostic.headers) : undefined,
    body: parseDiagnosticBody(diagnostic.body),
    error: diagnostic.error,
    recordedAt: new Date().toISOString(),
  };
}
function logMexalOrderDiagnostic({ orderId, kind, diagnostic }) {
  const entry = {
    event: "mexal_order_document_http",
    orderId,
    documentType: kind,
    ...safeDiagnostic(diagnostic),
  };
  if (diagnostic.phase === "request" && entry.body && typeof entry.body === "object") {
    entry.dateFields = Object.fromEntries(Object.entries(entry.body).filter(([key]) => /data|date/i.test(key)));
  }
  console.info("Mexal order document HTTP diagnostic", entry);
}
function lineDiagnostic(lines) {
  return (lines || []).map((line, index) => ({
    row: index + 1,
    codice_articolo: line.codice_articolo,
    quantita_documento: line.quantita_documento,
    prezzo_listino: line.prezzo_listino,
    prezzo_netto: line.prezzo_netto,
    sconto_commerciale: line.sconto_commerciale,
    codice_iva_mexal: line.codice_iva_mexal,
    aliquota_iva: line.aliquota_iva,
    unita_misura: line.unita_misura,
    id_mag_riga: line.id_mag_riga,
  }));
}
async function stopRequested(admin, orderId, syncToken) {
  const { data, error } = await admin.from("ordini_testate").select("arresto_sync_richiesto,stato_sincronizzazione,sync_token").eq("id", orderId).single();
  if (error) throw error;
  return data.sync_token !== syncToken || data.arresto_sync_richiesto || data.stato_sincronizzazione === "arresto_richiesto";
}
async function heartbeat(admin, orderId, syncToken) {
  await admin.from("ordini_testate").update({ sincronizzazione_heartbeat_il: new Date().toISOString() }).eq("id", orderId).eq("sync_token", syncToken);
}
function workspaceModule(order) {
  const moduleCode = String(order?.modulo_ordini || "prof").toLowerCase();
  if (moduleCode === "private") return "ORDINIPRIVATE";
  return moduleCode === "ph" ? "ORDINIPH" : "ORDINIPR";
}
async function saveDocumentLines(admin, documentId, lines) {
  const rows = (lines || []).map((line, index) => ({
    documento_mexal_id: documentId,
    ordine_riga_id: line.id || null,
    posizione: index + 1,
    codice_articolo: line.codice_articolo || null,
    descrizione: line.descrizione || null,
    quantita: Number(line.quantita_documento || 0),
    prezzo: line.prezzo_netto ?? line.prezzo_listino ?? null,
    sconto: text(line.sconto_commerciale ?? line.sconto_percentuale) || null,
    dati_mexal: { aliquota_iva: line.aliquota_iva ?? null, provvigione_percentuale: line.provvigione_percentuale ?? null },
    aggiornato_il: new Date().toISOString(),
  }));
  if (rows.length) {
    const { error } = await admin.from("ordini_documenti_mexal_righe").upsert(rows, { onConflict: "documento_mexal_id,posizione" });
    if (error) throw error;
  }
  let staleRows = admin.from("ordini_documenti_mexal_righe").delete().eq("documento_mexal_id", documentId);
  staleRows = rows.length ? staleRows.gt("posizione", rows.length) : staleRows;
  const { error: staleRowsError } = await staleRows;
  if (staleRowsError) throw staleRowsError;
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Metodo non consentito." });
  const admin = supabaseAdmin(); let orderId = null; let runId = null; let syncToken = null;
  try {
    const authorization = await verifyUser(req, admin, { allowOrdersUser: true, allowCustomerPrivateOrder: true });
    orderId = text(req.body?.orderId); if (!orderId) return res.status(400).json({ error: "orderId obbligatorio." });
    const [{ data: order, error: orderError }, { data: lines, error: linesError }] = await Promise.all([admin.from("ordini_testate").select("*").eq("id", orderId).single(), admin.from("ordini_righe").select("*").eq("ordine_id", orderId).order("mexal_posizione", { ascending: true, nullsFirst: false }).order("id", { ascending: true })]);
    if (orderError) throw orderError; if (linesError) throw linesError; if (!lines?.length) throw new Error("Ordine senza righe.");
    if (authorization?.customerCode && (
      String(order.modulo_ordini || "").toLowerCase() !== "private"
      || !(authorization.customerCodes || [authorization.customerCode]).some((code) => normalizeCustomerCode(order.codice_cliente) === normalizeCustomerCode(code))
    )) {
      return res.status(403).json({ error: "Il cliente può inviare soltanto i propri ordini OCT Private." });
    }
    const requestedModule = text(req.body?.moduleCode);
    if (order.ocx_rimosso_mexal_il) {
      return res.status(409).json({ error: "OCX non più presente in Mexal: non è possibile reinviare questo ordine.",
        code: "MEXAL_OCX_REMOVED_OUTBOUND_FORBIDDEN" });
    }
    if (order?.origine === "mexal_oct") {
      return res.status(409).json({ error: "Un OCT importato da Mexal non può essere reinviato a Mexal.",
        code: "MEXAL_OCT_OUTBOUND_FORBIDDEN" });
    }
    if (requestedModule && requestedModule !== (order.modulo_ordini || "prof")) return res.status(404).json({ error: "Ordine non trovato nel modulo selezionato." });
    if (String(order.modulo_ordini || "prof").toLowerCase() === "ph") {
      return res.status(200).json({ success: true, skipped: true, message: "Gli Ordini PH non prevedono invio o riconciliazione con Mexal." });
    }
    const { data: existingDocuments, error: existingDocumentsError } = await admin.from("ordini_documenti_mexal")
      .select("tipo_documento,numero").eq("ordine_id", orderId);
    if (existingDocumentsError) throw existingDocumentsError;
    const [{ data: customer, error: customerError }, { data: products, error: productsError }, { data: rules, error: rulesError }, {data:particularities,error:particularitiesError}] = await Promise.all([
      admin.from("ordini_clienti_cache").select("*").eq("codice_cliente", order.codice_cliente).maybeSingle(),
      admin.from("ordini_prodotti_cache").select("*").in("codice_articolo", lines.filter((line) => !line.riga_spedizione && line.codice_articolo).map((line) => line.codice_articolo)),
      admin.from("mexal_regole_provvigioni").select("*").eq("attiva", true),
      loadCommissionParticularities(admin),
    ]);
    if (customerError) throw customerError; if (productsError) throw productsError; if (rulesError) throw rulesError; if(particularitiesError) throw particularitiesError;
    const commissionedLines = calculateCommissions({ order, customer, lines, products, rules, particularities, preserveExisting: (existingDocuments || []).some(document => text(document.numero)) || ["OCM", "OCX", "OCI", "OCT"].some(kind => text(order[`numero_${kind.toLowerCase()}`])) });
    const commissionUpdates = commissionedLines
      .filter((line) => line.provvigione_percentuale !== null && line.provvigione_percentuale !== undefined && Number.isFinite(Number(line.provvigione_percentuale)))
      .map((line) => ({ id: line.id, provvigione_percentuale: line.provvigione_percentuale, provvigione_regola_id: line.provvigione_regola_id, provvigione_dettaglio_calcolo: line.provvigione_dettaglio_calcolo, provvigione_calcolata_il: new Date().toISOString() }));
    if (commissionUpdates.length) {
      const { error: commissionSaveError } = await admin.rpc("salva_provvigioni_ordine", { p_ordine_id: orderId, p_aggiornamenti: commissionUpdates });
      if (commissionSaveError) throw commissionSaveError;
    }
    lines.splice(0, lines.length, ...commissionedLines);
    const privateOrder = String(order.modulo_ordini || "prof").toLowerCase() === "private";
    const classified = privateOrder ? classifyPrivateOrderLines(lines) : classifyOrderLines(lines, { reservation: order.tipo_ordine === "prenotazione" });
    console.info("Mexal order processing", { orderId, module: order.modulo_ordini || "prof", lines: Object.fromEntries(Object.entries(classified).map(([kind, rows]) => [kind, lineDiagnostic(rows)])) });
    const requiredKinds = Object.keys(classified).filter((kind) => classified[kind].length);
    const allowedKinds = privateOrder ? ["OCT"] : ["OCM", "OCX", "OCI"];
    const forbiddenKinds = requiredKinds.filter((kind) => !allowedKinds.includes(kind));
    if (forbiddenKinds.length) {
      throw new Error(`Contratto documentale non valido per ${privateOrder ? "OrdiniPrivate" : "OrdiniPR/PH"}: ${forbiddenKinds.join(", ")}.`);
    }
    const done = new Set(requiredKinds.filter((kind) => text(order[`numero_${kind.toLowerCase()}`])));
    syncToken = token();
    const { data: started, error: startError } = await admin.rpc("avvia_sync_ordine", { p_ordine_id: orderId, p_sync_token: syncToken });
    if (startError) throw startError;
    if (!started) return res.status(409).json({ error: "È già presente una sincronizzazione attiva o lo stato non consente l'invio." });
    const { data: run, error: runError } = await admin.from("mexal_sync_runs").insert({ sync_type: "orders", status: "running", metadata: { source: "submit-order", order_id: orderId } }).select("id").single(); if (runError) throw runError; runId = run.id;
    const { data: baseDocumentConfig, error: configError } = await admin.from("ordini_configurazione_documenti").select("serie_ocm,serie_ocx,serie_oci,id_magazzino,id_causale_vendita_diretta").eq("id", 1).maybeSingle();
    const { data: moduleConfig, error: moduleConfigError } = await admin
      .from("ordini_moduli_configurazione")
      .select("serie_documento,invia_email_agente,invia_email_cliente,invia_email_responsabile,backoffice_1_email,backoffice_2_email,email_cliente_oggetto_template,email_cliente_corpo_template,email_agente_oggetto_template,email_agente_corpo_template,email_backoffice_oggetto_template,email_backoffice_corpo_template")
      .eq("modulo_ordini", order.modulo_ordini || "prof")
      .maybeSingle();
    if (configError || moduleConfigError) throw configError || moduleConfigError;
    const documentConfig = { ...(baseDocumentConfig || {}) };
    if (privateOrder) {
      if (!moduleConfig?.serie_documento) throw new Error("Configurazione OrdiniPrivate incompleta: selezionare la serie OCT.");
      if (!env("MEXAL_OCT_MODULE_CODE")) throw new Error("Variabile Vercel mancante: MEXAL_OCT_MODULE_CODE");
      documentConfig.serie_oct = moduleConfig.serie_documento;
    } else if (moduleConfig?.serie_documento) {
      documentConfig.serie_ocm = moduleConfig.serie_documento;
      documentConfig.serie_ocx = moduleConfig.serie_documento;
      documentConfig.serie_oci = moduleConfig.serie_documento;
    }
    const mexal = buildMexalClient(); const documents = []; const failures = [];
    for (const document of existingDocuments || []) {
      if (text(document.numero)) done.add(document.tipo_documento);
    }
    const pendingDocuments = Object.fromEntries(Object.entries(classified).filter(([kind]) => !done.has(kind)));
    const vat = await prepareOrderVat(pendingDocuments, mexal, { customer });
    if (vat.updates.length) {
      const { error: vatSaveError } = await admin.rpc("salva_iva_ordine_in_sync", {
        p_ordine_id: orderId, p_sync_token: syncToken, p_aggiornamenti: vat.updates,
      });
      if (vatSaveError) throw vatSaveError;
    }
    Object.assign(classified, vat.documents);
    for (const kind of requiredKinds) {
      if (await stopRequested(admin, orderId, syncToken)) break;
      await heartbeat(admin, orderId, syncToken);
      const { data: savedDocument, error: savedDocumentError } = await admin.from("ordini_documenti_mexal").select("*").eq("ordine_id", orderId).eq("tipo_documento", kind).eq("chiave_evasione", "").maybeSingle();
      if (savedDocumentError) throw savedDocumentError;
      const options = documentOptions(documentConfig, kind);
      const existingDocument = savedDocument?.numero ? savedDocument : done.has(kind) ? { numero: order[`numero_${kind.toLowerCase()}`], serie: options.serie, cod_modulo: options.moduleCode, tentativi: 0 } : null;
      if (savedDocument?.numero || done.has(kind)) {
        try {
          const reconciled = await mexal.getJson(`/documenti/ordini-clienti/OC+${encodeURIComponent(existingDocument.serie)}+${encodeURIComponent(existingDocument.numero)}`);
          const outcome = reconciliationFailure(null, existingDocument.cod_modulo, reconciled);
          if (outcome) throw Object.assign(new Error(`Riconciliazione ${kind}: ${outcome.errore}`), { reconciliationState: outcome.stato });
          const { data: reconciledDocument, error: reconciledSaveError } = await admin.from("ordini_documenti_mexal").upsert({ ordine_id: orderId, tipo_documento: kind, chiave_evasione: "", modulo: workspaceModule(order), anno: new Date(order.data_ordine || Date.now()).getFullYear(), stato: "reconciled", stato_operativo: "APERTO", presente_in_mexal: true, sigla: "OC", serie: existingDocument.serie, numero: existingDocument.numero, cod_modulo: existingDocument.cod_modulo, verificato_il: new Date().toISOString(), ultimo_sync_mexal: new Date().toISOString(), errore: null, aggiornato_il: new Date().toISOString() }, { onConflict: "ordine_id,tipo_documento,chiave_evasione" }).select("id").single();
          if (reconciledSaveError) throw reconciledSaveError;
          await saveDocumentLines(admin, reconciledDocument.id, classified[kind]);
          documents.push({ kind, numero: existingDocument.numero, reconciled: true }); continue;
        } catch (error) { const outcome = error.reconciliationState ? { stato: error.reconciliationState, errore: error.message } : reconciliationFailure(error, existingDocument.cod_modulo); failures.push({ kind, error: outcome?.errore || error.message }); await admin.from("ordini_documenti_mexal").upsert({ ordine_id: orderId, tipo_documento: kind, chiave_evasione: "", stato: outcome?.stato || "temporary_error", sigla: "OC", serie: existingDocument.serie, numero: existingDocument.numero, cod_modulo: existingDocument.cod_modulo, tentativi: Number(existingDocument.tentativi || 0) + 1, errore: outcome?.errore || error.message, aggiornato_il: new Date().toISOString() }, { onConflict: "ordine_id,tipo_documento,chiave_evasione" }); continue; }
      }
      const payload = buildMexalOrderDocument(order, kind, classified[kind], documentOptions(documentConfig, kind));
      const startedAt = new Date().toISOString();
      const diagnostics = [];
      const onDiagnostic = (diagnostic) => { diagnostics.push(safeDiagnostic(diagnostic)); logMexalOrderDiagnostic({ orderId, kind, diagnostic }); };
      const sourceLines = lineDiagnostic(classified[kind]);
      console.info("Mexal order payload ready", { orderId, kind, payload, sourceLines });
      try {
        const result = await mexal.postJson("/documenti/ordini-clienti", payload, { onDiagnostic });
        const reference = extractDocumentReference(result); const numero = reference.numero; const options = documentOptions(documentConfig, kind);
        if (!numero) {
          const error = new Error("Documento creato da Mexal ma numero documento non identificato.");
          error.mexalResult = result;
          throw error;
        }
        documents.push({ kind, numero });
        const { data: createdDocument, error: createdSaveError } = await admin.from("ordini_documenti_mexal").upsert({ ordine_id: orderId, tipo_documento: kind, chiave_evasione: "", modulo: workspaceModule(order), anno: new Date(order.data_ordine || Date.now()).getFullYear(), stato: "created", stato_operativo: "APERTO", presente_in_mexal: true, sigla: "OC", serie: reference.serie || options.serie, numero, cod_modulo: options.moduleCode, tentativi: Number(savedDocument?.tentativi || 0) + 1, errore: null, risposta: { result, diagnostics }, creato_il: new Date().toISOString(), ultimo_sync_mexal: new Date().toISOString(), aggiornato_il: new Date().toISOString() }, { onConflict: "ordine_id,tipo_documento,chiave_evasione" }).select("id").single();
        if (createdSaveError) throw createdSaveError;
        await saveDocumentLines(admin, createdDocument.id, classified[kind]);
        await admin.from("ordini_sync_mexal_log").insert({ ordine_id: orderId, tipo_documento: kind, stato: "successo", payload, risposta: { result, diagnostics, sourceLines }, iniziato_il: startedAt, completato_il: new Date().toISOString() });
        await heartbeat(admin, orderId, syncToken);
      } catch (error) {
        const mexalResponse = error?.mexalResponse ? { status: error.mexalResponse.status, headers: diagnosticHeaders(error.mexalResponse.headers), body: parseDiagnosticBody(error.mexalResponse.body) } : null;
        const diagnosticRecord = { diagnostics, mexalResponse, mexalResult: error?.mexalResult || null, sourceLines };
        failures.push({ kind, error: error.message });
        console.error("Mexal order document failed", { orderId, kind, error: error.message, payload, ...diagnosticRecord });
        const options = documentOptions(documentConfig, kind);
        await admin.from("ordini_documenti_mexal").upsert({ ordine_id: orderId, tipo_documento: kind, chiave_evasione: "", modulo: workspaceModule(order), anno: new Date(order.data_ordine || Date.now()).getFullYear(), stato: "failed", stato_operativo: "ERRORE", sigla: "OC", serie: options.serie, cod_modulo: options.moduleCode, tentativi: Number(savedDocument?.tentativi || 0) + 1, errore: error.message, risposta: diagnosticRecord, aggiornato_il: new Date().toISOString() }, { onConflict: "ordine_id,tipo_documento,chiave_evasione" });
        await admin.from("ordini_sync_mexal_log").insert({ ordine_id: orderId, tipo_documento: kind, stato: "errore", payload, risposta: diagnosticRecord, errore: error.message, iniziato_il: startedAt, completato_il: new Date().toISOString() });
      }
    }
    const updatedNumbers = Object.fromEntries(documents.map(({ kind, numero }) => [`numero_${kind.toLowerCase()}`, numero || order[`numero_${kind.toLowerCase()}`] || null]));
    const stopped = await stopRequested(admin, orderId, syncToken);
    const completed = failures.length === 0 && !stopped;
    const { data: finalizedOrder, error: finalizeOrderError } = await admin.from("ordini_testate").update({ stato_sincronizzazione: stopped ? "arrestato" : completed ? "completato" : "errore", sincronizzato_mexal_il: completed ? new Date().toISOString() : null, errore_sincronizzazione: stopped ? "Sincronizzazione arrestata; eventuali documenti già ricevuti da Mexal sono stati conservati." : failures.map((item) => `${item.kind}: ${item.error}`).join(" | ") || null, sync_token: null, ...updatedNumbers }).eq("id", orderId).eq("sync_token", syncToken).select("id").maybeSingle();
    if (finalizeOrderError) throw finalizeOrderError;
    if (!finalizedOrder) throw new Error("Aggiornamento finale della sincronizzazione ordine non applicato: sync_token non corrispondente.");
    await admin.from("mexal_sync_runs").update({ status: completed ? "completed" : "completed_with_errors", completed_at: new Date().toISOString(), processed: 1, updated: documents.length, failed: failures.length, metadata: { source: "submit-order", order_id: orderId, documents, failures } }).eq("id", runId);
    console.info("Mexal order documents completed", { orderId, documents: documents.map(({ kind, numero }) => ({ kind, numero })), failures: failures.map(({ kind }) => kind) });
    if (stopped) return res.status(200).json({ stopped: true, documents, ...updatedNumbers });
    if (!completed) return res.status(502).json({ error: "Uno o più documenti Mexal non sono stati creati.", documents, failures });
    try {
      const emailQueue = await enqueueOrderConfirmationEmails({
        supabase: admin,
        order: { ...order, ...updatedNumbers, stato_sincronizzazione: "completato" },
        customer,
        moduleConfig,
        documents,
        releaseExisting: true,
      });
      console.info("Order confirmation emails queued", { orderId, ...emailQueue });
      return res.status(200).json({ success: true, documents, emailQueue, ...updatedNumbers });
    } catch (emailQueueError) {
      console.error("Order confirmation email queue failed", { orderId, error: emailQueueError?.message });
      return res.status(200).json({
        success: true,
        warning: "Documenti Mexal creati, ma accodamento email non riuscito.",
        emailQueueError: emailQueueError?.message || "Errore accodamento email.",
        documents,
        ...updatedNumbers,
      });
    }
  } catch (error) {
    if (runId) await admin.from("mexal_sync_runs").update({ status: "failed", completed_at: new Date().toISOString(), processed: orderId ? 1 : 0, failed: 1, error_message: text(error?.message).slice(0, 500) }).eq("id", runId);
    if (orderId) await admin.from("ordini_testate").update({ stato_sincronizzazione: "errore", errore_sincronizzazione: error.message, ultimo_tentativo_sync: new Date().toISOString(), sincronizzato_mexal_il: null, sync_token: null }).eq("id", orderId).eq("sync_token", syncToken || "00000000-0000-0000-0000-000000000000");
    console.error("Mexal order processing failed", { orderId, error: error?.message }); return res.status(error.status || 500).json({ error: error.message || "Errore sincronizzazione ordine." });
  }
}
