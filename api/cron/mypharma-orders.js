import { createClient } from "@supabase/supabase-js";
import process from "node:process";
import { runMyPharmaOrderQueue } from "../../server/orders/mypharma-order-sync.js";

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ error: "Metodo non consentito." });
  const { VERCEL_ENV, CRON_SECRET, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (VERCEL_ENV !== "production" || !CRON_SECRET || req.headers.authorization !== `Bearer ${CRON_SECRET.trim()}`) {
    return res.status(401).json({ error: "Accesso non autorizzato." });
  }
  try {
    const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const processed = await runMyPharmaOrderQueue(db);
    return res.status(200).json({ processed });
  } catch (error) {
    console.error("MyPharma queue worker failed", error?.code || error?.name);
    return res.status(500).json({ error: "Coda MyPharma non disponibile." });
  }
}
