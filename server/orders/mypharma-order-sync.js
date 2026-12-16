import process from "node:process";
import { enrichOrderLinesWithBarcode } from "../../src/modules/orders/services/orderLineBarcode.js";

const api = "https://api.mypharma.it";
const jobs = "ordini_ph_mypharma";

function normalize(value) {
  return String(value ?? "").normalize("NFD").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function asCents(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) throw new Error("Importo MyPharma non valido.");
  return Math.round((amount + Number.EPSILON) * 100);
}

const money = (cents) => (cents / 100).toFixed(2).replace(".", ",");

export function resolveMyPharmaAddress(order, addresses) {
  const target = order.destinazione_mexal || {};
  const complete = [target.indirizzo, target.cap, target.localita, target.provincia].every(Boolean);
  const matches = (addresses || []).filter((address) => {
    const street = normalize([address.address, address.num_civico].join(" "));
    if (!street || !address.cap || !address.city || !address.provincia) return false;
    return complete
      ? street === normalize(target.indirizzo) && normalize(address.cap) === normalize(target.cap)
        && normalize(address.city) === normalize(target.localita) && normalize(address.provincia) === normalize(target.provincia)
      : normalize([address.address, address.num_civico, address.cap, address.city, address.provincia].join(" "))
        === normalize(order.indirizzo_spedizione);
  });
  if (matches.length !== 1 || !Number.isSafeInteger(Number(matches[0].address_id)) || Number(matches[0].address_id) <= 0) {
    throw new Error("Indirizzo di consegna senza corrispondenza univoca in MyPharma.");
  }
  return Number(matches[0].address_id);
}

export function buildMyPharmaOrder(order, lines) {
  const reference = String(order.numero_ordine_visualizzato || order.id).trim();
  const date = String(order.data_ordine || "");
  const confirmedAt = new Date(order.confermato_at);
  if (!reference || reference.length > 100 || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+confirmedAt)) {
    throw new Error("Data o riferimento ordine non valido per MyPharma.");
  }
  const time = new Intl.DateTimeFormat("it-IT", {
    timeZone: "Europe/Rome", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(confirmedAt);
  let total = asCents(order.addebito_spedizione ?? 0);
  const products = lines.filter((line) => !line.riga_spedizione && !line.riga_descrittiva).map((line) => {
    const barcode = String(line.ean ?? "").trim();
    const quantity = Number(line.quantita);
    if (!/^(?:\d{8}|\d{12,14})$/.test(barcode)) throw new Error(`Barcode mancante o non valido per l’articolo ${line.codice_articolo || "senza codice"}.`);
    if (line.prezzo_netto == null || !Number.isFinite(quantity) || quantity <= 0) {
      throw new Error("Prezzo netto o quantità mancante nelle righe MyPharma.");
    }
    const unitPrice = asCents(line.prezzo_netto);
    total += Math.round(unitPrice * quantity);
    return { product_code: barcode, product_price: money(unitPrice), ordered_quantity: quantity };
  });
  if (!products.length || order.totale_imponibile == null || total !== asCents(order.totale_imponibile)) {
    throw new Error("Le righe MyPharma non riproducono l’imponibile confermato in Workspace.");
  }
  return {
    prodotti: products,
    spese_trasporto: money(asCents(order.addebito_spedizione ?? 0)),
    order_number: reference,
    order_date: `${date} ${time}`,
    order_note: String(order.commenti || ""),
  };
}

async function post(path, body, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(api + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new Error("Connessione a MyPharma non riuscita.");
  }
  if (!response.ok) throw new Error(`MyPharma ha risposto con HTTP ${response.status}.`);
  try {
    return await response.json();
  } catch {
    throw new Error("Risposta MyPharma non valida.");
  }
}

async function prepareOrder(db, orderId, fetchImpl, env) {
  const [{ data: order, error: orderError }, { data: lines, error: lineError }] = await Promise.all([
    db.from("ordini_testate")
      .select("id,modulo_ordini,stato,confermato_at,data_ordine,numero_ordine_visualizzato,partita_iva,codice_cliente,destinazione_mexal,indirizzo_spedizione,totale_imponibile,addebito_spedizione,commenti")
      .eq("id", orderId).single(),
    db.from("ordini_righe").select("codice_articolo,ean,quantita,prezzo_netto,riga_spedizione,riga_descrittiva")
      .eq("ordine_id", orderId).order("mexal_posizione").order("id"),
  ]);
  if (orderError || lineError) throw new Error("Impossibile leggere l’ordine confermato in Workspace.");
  if (order.modulo_ordini !== "ph" || order.stato !== "aperto" || !order.confermato_at) {
    throw new Error("L’ordine PH non risulta più aperto e confermato.");
  }
  let vat = normalize(order.partita_iva);
  if (!vat) {
    const { data, error } = await db.from("ordini_clienti_cache").select("partita_iva").eq("codice_cliente", order.codice_cliente).maybeSingle();
    if (error) throw new Error("Impossibile leggere l’anagrafica cliente in Workspace.");
    vat = normalize(data?.partita_iva);
  }
  vat = vat.replace(/^IT/, "");
  if (!vat) throw new Error("Partita IVA mancante nell’anagrafica Workspace.");
  const enriched = await enrichOrderLinesWithBarcode(db, lines);
  const payload = buildMyPharmaOrder(order, enriched);
  if (!env.MYPHARMA_USERNAME?.trim() || !env.MYPHARMA_PASSWORD) throw new Error("Credenziali MyPharma non configurate.");
  const login = await post("/user/logIn", { user: env.MYPHARMA_USERNAME.trim(), password: env.MYPHARMA_PASSWORD }, fetchImpl);
  if (typeof login.token !== "string" || !login.token.trim()) throw new Error("Autenticazione MyPharma non riuscita.");
  const lookup = await post("/external/viewClient", { token: login.token, client_partita_iva: vat }, fetchImpl);
  const id = Number(lookup.cliente?.client_id);
  if (lookup.status !== "OK" || normalize(lookup.cliente?.client_partita_iva).replace(/^IT/, "") !== vat
    || !Number.isSafeInteger(id) || id <= 0) {
    throw new Error(lookup.error === "client_non_autorizzato"
      ? "Cliente MyPharma non autorizzato per questo account."
      : "Cliente MyPharma non trovato per partita IVA.");
  }
  return { ...payload, token: login.token, id_client: id, id_address: resolveMyPharmaAddress(order, lookup.indirizzi) };
}

function diagnostic(result) {
  const error = String(result?.error || "");
  const unknownCode = error.match(/^product_code_non_esistente\s+([0-9]{8,14})$/);
  if (unknownCode) return `Barcode ${unknownCode[1]} assente in MyPharma. Verifica l’ordine prima di ritentare.`;
  if (error.includes('Struttura "prodotti" errata')) return "MyPharma ha rifiutato la struttura delle righe. Verifica l’ordine prima di ritentare.";
  if (error.includes("Errore inserimento ordine")) return "MyPharma ha segnalato un errore di salvataggio. Verifica se esiste la testata prima di ritentare.";
  return "MyPharma non ha confermato la creazione. Verifica l’ordine prima di ritentare.";
}

async function processOrder(db, orderId, fetchImpl, env) {
  let payload;
  try {
    payload = await prepareOrder(db, orderId, fetchImpl, env);
  } catch (error) {
    return {
      stato: "errore",
      errore: error instanceof Error ? error.message : "Impossibile preparare l’invio MyPharma.",
    };
  }
  let result;
  try {
    result = await post("/external/createOrder", payload, fetchImpl);
  } catch {
    return { stato: "da_verificare", errore: "Risposta MyPharma non disponibile. Verifica l’ordine prima di ritentare." };
  }
  const externalId = String(result?.order_id ?? "");
  if (result?.status === "OK" && /^[A-Za-z0-9._/-]{1,100}$/.test(externalId)) {
    return { stato: "inviato", mypharma_order_id: externalId };
  }
  return { stato: "da_verificare", errore: diagnostic(result) };
}

export async function runMyPharmaOrderQueue(db, { fetchImpl = globalThis.fetch, env = process.env, limit = 8 } = {}) {
  let processed = 0;
  while (processed < limit) {
    const { data: orderId, error: claimError } = await db.rpc("ordini_ph_claim_mypharma");
    if (claimError) throw claimError;
    if (!orderId) break;
    const result = await processOrder(db, orderId, fetchImpl, env);
    const { data, error } = await db.from(jobs)
      .update({ ...result, completato_il: new Date().toISOString() })
      .eq("ordine_id", orderId).eq("stato", "in_corso").select("ordine_id").single();
    if (error || !data) throw error || new Error("Esito MyPharma non registrato.");
    processed++;
  }
  return processed;
}
