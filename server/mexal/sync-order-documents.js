import { createClient } from "@supabase/supabase-js";
import { buildMexalClient, verifyUser } from "./sync-products.js";
import { collectOcxFulfillment } from "./reconcile-ocx-fulfillment.js";
import {
  normalizeWarehouseReasonCode,
  warehouseReasonDescription,
} from "../../shared/mexalWarehouseReasons.js";

function required(name) { const value = String(globalThis.process?.env?.[name] || "").trim(); if (!value) throw new Error(`Variabile Vercel mancante: ${name}`); return value; }
function adminClient() { return createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false, autoRefreshToken: false } }); }
function referencePath(document) { return `/documenti/ordini-clienti/${encodeURIComponent(document.sigla || "OC")}+${encodeURIComponent(document.serie)}+${encodeURIComponent(document.numero)}`; }
function text(value) { return String(value ?? "").trim(); }
function matrixFirst(value) { return Array.isArray(value) && Array.isArray(value[0]) ? value[0][value[0].length - 1] : value; }
function warehouseReason(detail) {
  const code = normalizeWarehouseReasonCode(matrixFirst(detail?.id_causale ?? detail?.codice_causale ?? detail?.cod_causale ?? detail?.causale));
  const apiDescription = text(matrixFirst(detail?.descr_causale ?? detail?.descrizione_causale ?? detail?.causale_descrizione ?? detail?.desc_causale));
  return {
    causale_magazzino_codice: code || null,
    causale_magazzino_descrizione: warehouseReasonDescription(code, apiDescription) || null,
  };
}
function errorResponseText(error) {
  const body = error?.mexalResponse?.body;
  if (body === undefined || body === null) return "";
  if (typeof body === "string") return body;
  try { return JSON.stringify(body); } catch { return String(body); }
}
export function isMissingMexalDocument(error) {
  const status = Number(error?.status || error?.mexalResponse?.status);
  const details = `${String(error?.message || "")} ${errorResponseText(error)}`;
  return status === 404 || status === 410 || /\b(404|410|1004)\b|non trovat[oa]|not found|risorsa specificata non.*trovat/i.test(details);
}
export function isConfirmedMexalAbsence(error) {
  const status = Number(error?.status || error?.mexalResponse?.status);
  const message = String(error?.message || "");
  if ([401,403,429].includes(status) || /intestatario diverso|autorizz|permission|forbidden|timeout|ambig|terminale/i.test(message)) return false;
  return status === 404 || status === 410 || /Documento.+non trovato\s*\]?\s*$/i.test(message);
}
export function isOrderFullyMissingFromMexal(documents = []) {
  const persisted = documents.filter((document) => String(document?.numero || "").trim());
  return persisted.length > 0 && persisted.every((document) =>
    document.stato_operativo === "ANNULLATO" || document.presente_in_mexal === false
  );
}

async function hasExactInvoiceForOcm(supabase, orderId, customerCode, ref) {
  const { data: child, error: childError } = await supabase.from("ordini_documenti_mexal")
    .select("id").eq("ordine_id", orderId).eq("tipo_documento", "OCM").eq("modulo", "ORDINIPR")
    .eq("sigla", "OC").eq("serie", ref.series).eq("numero", String(ref.number)).eq("anno", ref.year).maybeSingle();
  if (childError) throw childError;
  if (!child) return false;
  const { data: links, error: linkError } = await supabase.from("workspace_order_invoice_associations")
    .select("fattura_id").eq("ordine_id", orderId).eq("source", "document").eq("sigla_ordine", "OC")
    .eq("serie_ordine", ref.series).eq("numero_ordine", String(ref.number)).eq("anno_ordine", ref.year);
  if (linkError) throw linkError;
  const ids = [...new Set((links || []).map(({ fattura_id }) => fattura_id).filter(Boolean))];
  if (!ids.length) return false;
  const { data: valid, error: invoiceError } = await supabase.from("mexal_fatture_vendita")
    .select("id").in("id", ids).eq("codice_cliente", customerCode).eq("sigla", "FT").limit(1);
  if (invoiceError) throw invoiceError;
  return Boolean(valid?.length);
}

async function runStatus(supabase, runId) {
  const { data, error } = await supabase.from("mexal_sync_runs").select("status").eq("id", runId).maybeSingle();
  if (error) throw error;
  return data?.status || null;
}

async function updateMissingParentOrders(supabase, orderIds) {
  const ids = [...new Set((orderIds || []).filter(Boolean))];
  if (!ids.length) return 0;
  const { data, error } = await supabase
    .from("ordini_documenti_mexal")
    .select("ordine_id,numero,stato_operativo,presente_in_mexal")
    .in("ordine_id", ids)
    .not("numero", "is", null);
  if (error) throw error;
  const grouped = (data || []).reduce((map, document) => {
    const current = map.get(document.ordine_id) || [];
    current.push(document);
    map.set(document.ordine_id, current);
    return map;
  }, new Map());
  const missingOrderIds = ids.filter((orderId) => isOrderFullyMissingFromMexal(grouped.get(orderId) || []));
  if (!missingOrderIds.length) return 0;
  const { error: updateError } = await supabase
    .from("ordini_testate")
    .update({ stato_sincronizzazione: "annullato", sincronizzato_mexal_il: null })
    .in("id", missingOrderIds);
  if (updateError) throw updateError;
  return missingOrderIds.length;
}

// Compatibility for older callers: order history has no expiry.
export async function purgeEvictedOrderDocuments() {
  return { eliminati: 0, ordiniph: 0, ordinipr: 0, conservazione_permanente: true };
}

const ORDER_DOCUMENT_COLUMNS = "id,ordine_id,tipo_documento,modulo,sigla,serie,numero,anno,stato_operativo";
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function parseOcxBatch(input) {
  if (!input || !Array.isArray(input.ids) || input.ids.length < 1 || input.ids.length > 10
    || input.ids.some((id) => typeof id !== "string" || !UUID.test(id)) || typeof input.dryRun !== "boolean") {
    throw Object.assign(new Error("Indicare da 1 a 10 UUID OCX e dryRun true o false."), { status: 400 });
  }
  return { ids: [...new Set(input.ids.map((id) => id.toLowerCase()))], dryRun: input.dryRun };
}

async function evidenceForOcx(supabase, document, clientForYear) {
  const { data: parent, error: parentError } = await supabase.from("ordini_testate")
    .select("codice_cliente").eq("id", document.ordine_id).single();
  if (parentError) throw parentError;
  return collectOcxFulfillment({
    document, customerCode: parent?.codice_cliente, clientForYear,
    isMissing: isConfirmedMexalAbsence,
    isAlreadyInvoicedOcm: (ref) => hasExactInvoiceForOcm(supabase, document.ordine_id, parent.codice_cliente, ref),
  });
}

async function previewOcxBatch({ supabase, documents, clientForYear, skipped }) {
  const outcomes = [];
  for (const document of documents) {
    try {
      const evidence = await evidenceForOcx(supabase, document, clientForYear);
      outcomes.push({ id: document.id, serie: document.serie, numero: document.numero,
        outcome: evidence.missing ? "would_delete" : "would_refresh",
        residual_lines: evidence.lines.length, ocm_references: evidence.documents.map(d => ({ serie: d.series, numero: d.number, anno: d.year })) });
    } catch (error) {
      outcomes.push({ id: document.id, serie: document.serie, numero: document.numero, outcome: "unverified",
        message: String(error.message || "Errore Mexal").slice(0, 300) });
    }
  }
  return { dry_run: true, processed: documents.length, skipped_ids: skipped, outcomes };
}

export async function syncOrderDocuments({ supabase, mexal, clientForYear = () => mexal, origin = "manual", reconcilePartialOcx = false, ocxBatch = null }) {
  const batch = ocxBatch && parseOcxBatch(ocxBatch);
  if (batch && !batch.dryRun && !reconcilePartialOcx) {
    throw Object.assign(new Error("Scrittura OCX non abilitata. Usare il collaudo in sola lettura."), { status: 409 });
  }
  let query = supabase.from("ordini_documenti_mexal").select(ORDER_DOCUMENT_COLUMNS).not("numero", "is", null);
  if (batch) query = query.eq("tipo_documento", "OCX").eq("modulo", "ORDINIPR").in("id", batch.ids);
  else query = query.neq("stato_operativo", "EVASO").neq("modulo", "ORDINIPH");
  const { data, error } = await query;
  if (error) throw error;
  const documents = data || [];
  const skipped = batch ? batch.ids.filter(id => !documents.some(document => document.id === id)) : [];
  if (batch?.dryRun) return previewOcxBatch({ supabase, documents, clientForYear, skipped });
  const { data: run, error: runError } = await supabase.from("mexal_sync_runs").insert({ sync_type: "orders", status: "running", metadata: { source: origin, document_count: documents?.length || 0 } }).select("id").single();
  if (runError) throw runError;
  let open = 0; let derivedOcms = 0; let superseded = 0; let missingFromMexal = 0; let removedOcx = 0; let failed = 0; let cancelled = false; const errors = [];
  for (const document of documents || []) {
    if (await runStatus(supabase, run.id) !== "running") {
      cancelled = true;
      break;
    }
    const now = new Date().toISOString();
    const reconcileOcx = reconcilePartialOcx && document.tipo_documento === "OCX" && document.modulo === "ORDINIPR";
    try {
      if (reconcileOcx) {
        const evidence = await evidenceForOcx(supabase, document, clientForYear);
        if (await runStatus(supabase, run.id) !== "running") { cancelled = true; break; }
        const reason = warehouseReason(evidence.payload);
        const { data: imported, error: applyError } = await supabase.rpc("workspace_apply_ocx_fulfillment", {
          p_source: document.id, p_observed_at: now, p_payload: evidence.payload,
          p_lines: evidence.lines, p_documents: evidence.documents,
          p_reason_code: reason.causale_magazzino_codice, p_reason_description: reason.causale_magazzino_descrizione, p_missing: evidence.missing,
        });
        if (applyError) throw applyError;
        if (imported === -1) superseded += 1;
        else { if (evidence.missing) removedOcx += 1; else open += 1; derivedOcms += imported; }
        continue;
      }
      const detail = await mexal.getJson(referencePath(document));
      const requestedFields = document.tipo_documento === "OCX"
        ? { ...warehouseReason(detail), dati_mexal: detail }
        : {};
      const { error: updateError } = await supabase.from("ordini_documenti_mexal").update({ stato_operativo: "APERTO", presente_in_mexal: true, ultimo_sync_mexal: now, verificato_il: now, errore: null, aggiornato_il: now, ...requestedFields }).eq("id", document.id);
      if (updateError) throw updateError; open += 1;
    } catch (syncError) {
      if (reconcileOcx) {
        // Preserve the current snapshot when either the exact source or its history cannot be verified.
        failed += 1; errors.push({ id: document.id, message: syncError.message });
        continue;
      }
      if (isMissingMexalDocument(syncError)) {
        const { error: updateError } = await supabase.from("ordini_documenti_mexal").update({ stato_operativo: "ANNULLATO", presente_in_mexal: false, evaso_il: null, ultimo_sync_mexal: now, verificato_il: now, errore: null, aggiornato_il: now }).eq("id", document.id);
        if (updateError) throw updateError; missingFromMexal += 1;
      } else {
        failed += 1; errors.push({ id: document.id, message: syncError.message });
        await supabase.from("ordini_documenti_mexal").update({ stato_operativo: "ERRORE", ultimo_sync_mexal: now, errore: String(syncError.message || "Errore Mexal").slice(0, 500), aggiornato_il: now }).eq("id", document.id);
      }
    }
  }
  const parentOrdersMissingFromMexal = batch ? 0 : await updateMissingParentOrders(supabase, (documents || []).map((document) => document.ordine_id));
  cancelled = cancelled || await runStatus(supabase, run.id) !== "running";
  const cleanup = { eliminati: 0, conservazione_permanente: true };
  const processed = open + missingFromMexal + removedOcx + failed + superseded;
  if (!cancelled) {
    const status = failed ? "completed_with_errors" : "completed";
    await supabase.from("mexal_sync_runs").update({ status, completed_at: new Date().toISOString(), processed, updated: open + missingFromMexal + removedOcx, failed, error_message: errors[0]?.message || null, metadata: { source: origin, aperti: open, assenti_mexal: missingFromMexal, ordini_assenti_mexal: parentOrdersMissingFromMexal, ocm_riconciliati: derivedOcms, ocx_eliminati: removedOcx, superati: superseded, cleanup, errors } }).eq("id", run.id).eq("status", "running");
  }
  return { sync_run_id: run.id, ...(batch ? { skipped_ids: skipped } : {}), processed, aperti: open, assenti_mexal: missingFromMexal, ordini_assenti_mexal: parentOrdersMissingFromMexal, ocm_riconciliati: derivedOcms, ocx_eliminati: removedOcx, superati: superseded, failed, cleanup, cancelled };
}

export default async function handler(req, res) {
  const supabase = adminClient();
  try {
    const requestedBatch = req.body?.ocxBatch;
    const batch = requestedBatch == null ? null : parseOcxBatch(requestedBatch);
    if (batch && req.method !== "POST") return res.status(405).json({ error: "Metodo non consentito." });
    const authorization = await verifyUser(req, supabase, { allowOrdersUser: !batch });
    if (batch && authorization?.isAdmin !== true) return res.status(403).json({ error: "Per il lotto OCX serve un amministratore Workspace." });
    const mexal = buildMexalClient(batch ? { timeoutMs: 12000 } : {});
    const clients = new Map([[Number(mexal.anno), mexal]]);
    const clientForYear = (year) => {
      if (!clients.has(year)) clients.set(year, buildMexalClient(batch ? { year, timeoutMs: 12000 } : { year }));
      return clients.get(year);
    };
    return res.status(200).json(await syncOrderDocuments({ supabase, mexal, clientForYear, origin: batch ? "ocx_batch" : req.body?.origin || "manual", ocxBatch: batch, reconcilePartialOcx: globalThis.process?.env?.MEXAL_OCX_PARTIAL_SYNC_ENABLED === "true" }));
  } catch (error) { return res.status(error.status || 500).json({ error: error.message || "Sincronizzazione documenti ordine non riuscita." }); }
}
