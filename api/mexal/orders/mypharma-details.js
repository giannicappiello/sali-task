import { createClient } from "@supabase/supabase-js";
import process from "node:process";
import { verifyUser } from "../../../server/mexal/sync-products.js";
import { readMyPharmaOrders, selectMyPharmaPdf, summarizeMyPharmaOrder } from "../../../server/orders/mypharma-order-details.js";

async function loadVisibleIds(req, orderId) {
  const { SUPABASE_URL, SUPABASE_ANON_KEY, VITE_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, options);
  const user = await verifyUser(req, admin, { allowOrdersUser: true, allowCustomerPrivateOrder: true });
  if (!user || user.customerCode) throw Object.assign(new Error("Accesso Ordini PH non autorizzato."), { status: 403 });
  if (!user.isAdmin) {
    const { data: enabled, error: accessError } = await admin.rpc("workspace_module_enabled_for_user", {
      target_user_id: user.profile.id, target_module: "ordini_ph",
    });
    if (accessError) throw accessError;
    if (enabled !== true) throw Object.assign(new Error("Accesso Ordini PH non autorizzato."), { status: 403 });
  }

  // The caller's JWT keeps the same row-level authorization as the order detail.
  const caller = createClient(SUPABASE_URL, SUPABASE_ANON_KEY || VITE_SUPABASE_ANON_KEY, {
    ...options,
    global: { headers: { Authorization: req.headers.authorization } },
  });
  const { data, error } = await caller.from("ordini_ph_mypharma").select("mypharma_order_id,mypharma_ox_order_id")
    .eq("ordine_id", orderId).maybeSingle();
  if (error) throw error;
  if (!data) throw Object.assign(new Error("Ordine PH non disponibile."), { status: 404 });
  return { OCM: data.mypharma_order_id, OCX: data.mypharma_ox_order_id };
}

export function createMyPharmaDetailsHandler({ loadIds = loadVisibleIds, readOrders = readMyPharmaOrders } = {}) {
  return async function handler(req, res) {
    res.setHeader("Cache-Control", "private, no-store");
    if (req.method !== "POST") return res.status(405).json({ error: "Metodo non consentito." });
    const { orderId, part, document } = req.body || {};
    if (typeof orderId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(orderId)) {
      return res.status(400).json({ error: "Identificativo ordine non valido." });
    }
    if (document && (!["OCM", "OCX"].includes(part) || !["ddt", "invoice"].includes(document.kind)
      || (document.kind === "invoice" && (typeof document.invoiceNumber !== "string" || !document.invoiceNumber.trim()
        || document.invoiceNumber.length > 200)))) {
      return res.status(400).json({ error: "Documento richiesto non valido." });
    }

    try {
      const ids = await loadIds(req, orderId);
      if (document && !ids[part]) return res.status(404).json({ error: "Documento MyPharma non disponibile." });
      const details = await readOrders(document ? { [part]: ids[part] } : ids);
      if (document) {
        if (!details[part]) return res.status(502).json({ error: "Stato MyPharma non disponibile." });
        const url = selectMyPharmaPdf(details[part], document);
        if (!url) return res.status(404).json({ error: "PDF MyPharma non disponibile." });
        return res.status(200).json({ url });
      }
      const summaries = Object.fromEntries(Object.entries(details).map(([key, result]) => [
        key, result ? summarizeMyPharmaOrder(result) : null,
      ]));
      return res.status(200).json({ parts: summaries });
    } catch (error) {
      const status = [401, 403, 404].includes(error.status) ? error.status : 502;
      return res.status(status).json({ error: status === 502 ? "Stato MyPharma non disponibile." : error.message });
    }
  };
}

export default createMyPharmaDetailsHandler();
