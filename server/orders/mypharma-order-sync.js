import process from "node:process";
import { enrichOrderLinesWithBarcode } from "../../src/modules/orders/services/orderLineBarcode.js";
import { readMyPharmaAvailability, splitMyPharmaOrder } from "./mypharma-stock-split.js";
import { resolveMyPharmaAddress } from "./mypharma-delivery-address.js";
import { enqueueMyPharmaAddressEmail } from "./order-email-queue.js";

const api = "https://api.mypharma.it";
const jobs = "ordini_ph_mypharma";
const partColumns = {
  principale: { state: "stato_principale", orderId: "mypharma_order_id" },
  stralcio: { state: "stato_stralcio", orderId: "mypharma_ox_order_id" },
};
const directCustomerAgentCode = "602.00003";
const legacyAgentNames = {
  // Mexal stores this agent as "Bosco Alessandro" without a separate given name.
  "602.00071": { nome: "Alessandro", cognome: "Bosco" },
};

function normalize(value) {
  return String(value ?? "").normalize("NFD").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function asCents(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) throw new Error("Importo MyPharma non valido.");
  return Math.round((amount + Number.EPSILON) * 100);
}

const money = (cents) => (cents / 100).toFixed(2).replace(".", ",");

export function formatMyPharmaUserAgent({ nome, cognome }) {
  const givenNames = String(nome || "").trim().toLowerCase().split(/\s+/);
  const surnames = String(cognome || "").trim().toLowerCase().split(/\s+/);
  const includesSurname = surnames[0] && surnames.every((word, index) => word === givenNames[index]);
  const firstName = includesSurname ? givenNames[surnames.length] : givenNames[0];
  const initial = firstName?.match(/^\p{L}/u)?.[0];
  return initial && surnames[0] ? initial + surnames.join("") : null;
}

async function loadMyPharmaUserAgent(db, agentCode) {
  const code = String(agentCode || "").trim();
  if (code === directCustomerAgentCode) return "progre";
  if (!code) return null;
  const { data: agent, error } = await db.from("mexal_agenti").select("id,nome,cognome").eq("codice", code).maybeSingle();
  if (error || !agent) throw new Error("Anagrafica agente Workspace non disponibile per l’invio MyPharma.");
  const officialName = formatMyPharmaUserAgent(agent);
  if (officialName) return officialName;

  const results = await Promise.all([
    db.from("utenti").select("nome,cognome").eq("mexal_agente_id", agent.id).not("attivo", "is", false),
    db.from("utenti").select("nome,cognome").eq("codice_agente_mexal", code).not("attivo", "is", false),
  ]);
  if (results.some((result) => result.error)) throw new Error("Profili agente Workspace non disponibili per l’invio MyPharma.");
  const names = new Set(results.flatMap((result) => result.data || []).map(formatMyPharmaUserAgent).filter(Boolean));
  if (names.size === 1) return [...names][0];
  if (names.size === 0 && legacyAgentNames[code]) return formatMyPharmaUserAgent(legacyAgentNames[code]);
  throw new Error(`Nome e cognome dell’agente ${code} mancanti o discordanti. Impossibile determinare l’utente MyPharma.`);
}

function orderProductLines(lines) {
  return lines.filter((line) => !line.riga_spedizione && !line.riga_descrittiva);
}

export function buildMyPharmaOrder(order, lines, userAgent = null) {
  const reference = String(order.numero_ordine_visualizzato || "").trim();
  const date = String(order.data_ordine || "");
  const confirmedAt = new Date(order.confermato_at);
  if (!reference || reference.length > 100 || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+confirmedAt)) {
    throw new Error("Data o riferimento ordine non valido per MyPharma.");
  }
  const time = new Intl.DateTimeFormat("it-IT", {
    timeZone: "Europe/Rome", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(confirmedAt);
  let total = asCents(order.addebito_spedizione ?? 0);
  const products = orderProductLines(lines).map((line) => {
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
    ...(userAgent ? { user_agent: userAgent } : {}),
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

async function prepareOrder(db, orderId, fetchImpl, env, readAvailability) {
  const [{ data: order, error: orderError }, { data: lines, error: lineError }] = await Promise.all([
    db.from("ordini_testate")
      .select("id,modulo_ordini,stato,confermato_at,data_ordine,numero_ordine_visualizzato,versione_conferma,partita_iva,codice_cliente,ragione_sociale_cliente,codice_agente_mexal,destinazione_mexal,indirizzo_spedizione,totale_imponibile,addebito_spedizione,commenti")
      .eq("id", orderId).single(),
    db.from("ordini_righe").select("id,codice_articolo,ean,quantita,prezzo_netto,riga_spedizione,riga_descrittiva")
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
  const [enriched, userAgent] = await Promise.all([
    enrichOrderLinesWithBarcode(db, lines),
    loadMyPharmaUserAgent(db, order.codice_agente_mexal),
  ]);
  const payload = buildMyPharmaOrder(order, enriched, userAgent);
  const productLines = orderProductLines(enriched);
  const codes = productLines.map((line) => String(line.codice_articolo || "").trim().toUpperCase());
  if (codes.some((code) => !code)) throw new Error("Codice articolo Mexal mancante nelle righe MyPharma.");
  if (!env.MYPHARMA_USERNAME?.trim() || !env.MYPHARMA_PASSWORD) throw new Error("Credenziali MyPharma non configurate.");
  const { indexes, ...parts } = splitMyPharmaOrder(payload, codes, await readAvailability(codes));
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
  const { addressId, difference } = resolveMyPharmaAddress(order, lookup.indirizzi, lookup.cliente);
  const credentials = { token: login.token, id_client: id, id_address: addressId };
  const pdfAllocation = {
    destinazione: difference?.myPharmaAddress,
    ...Object.fromEntries(Object.entries(parts).filter(([, part]) => part).map(([key, part]) => [
      key,
      {
        righe: part.prodotti.map((product, index) => ({
          id: productLines[indexes[key][index]].id,
          quantita: product.ordered_quantity,
          ean: product.product_code,
          prezzo_netto: Number(product.product_price.replace(",", ".")),
        })),
        trasporto: Number((part.spese_trasporto || "0").replace(",", ".")),
      },
    ])),
  };
  return { parts, credentials, difference, pdfAllocation, header: order };
}

function diagnostic(result) {
  const error = String(result?.error || "");
  const unknownCode = error.match(/^product_code_non_esistente\s+([0-9]{8,14})$/);
  if (unknownCode) return `Barcode ${unknownCode[1]} assente in MyPharma. Verifica l’ordine prima di ritentare.`;
  if (error.includes('Struttura "prodotti" errata')) return "MyPharma ha rifiutato la struttura delle righe. Verifica l’ordine prima di ritentare.";
  if (error.includes("Errore inserimento ordine")) return "MyPharma ha segnalato un errore di salvataggio. Verifica se esiste la testata prima di ritentare.";
  return "MyPharma non ha confermato la creazione. Verifica l’ordine prima di ritentare.";
}

async function createOrderPart(payload, fetchImpl) {
  let result;
  try {
    result = await post("/external/createOrder", payload, fetchImpl);
  } catch {
    return { stato: "da_verificare", errore: "Risposta MyPharma non disponibile. Verifica l’ordine prima di ritentare." };
  }
  const externalId = String(result?.order_id ?? "");
  if (result?.status === "OK" && /^[A-Za-z0-9._/-]{1,100}$/.test(externalId)) {
    return { stato: "inviato", externalId };
  }
  return { stato: "da_verificare", errore: diagnostic(result) };
}

function updateActiveJob(db, orderId, values) {
  return db.from(jobs).update(values).eq("ordine_id", orderId).eq("stato", "in_corso");
}

async function saveJob(update) {
  const { data, error } = await update.select("ordine_id").single();
  if (error || !data) throw error || new Error("Esito MyPharma non registrato.");
}

async function processOrder(db, orderId, fetchImpl, env, readAvailability, enqueueAddressEmail) {
  let order;
  try {
    order = await prepareOrder(db, orderId, fetchImpl, env, readAvailability);
  } catch (error) {
    return {
      stato: "errore",
      errore: error instanceof Error ? error.message : "Impossibile preparare l’invio MyPharma.",
    };
  }

  await saveJob(updateActiveJob(db, orderId, {
    stato_principale: order.parts.principale ? "in_attesa" : null,
    stato_stralcio: order.parts.stralcio ? "in_attesa" : null,
    ripartizione_pdf: order.pdfAllocation,
  }).is("stato_principale", null).is("stato_stralcio", null).is("mypharma_order_id", null).is("mypharma_ox_order_id", null));

  let noticeError = null;
  if (order.difference) {
    try {
      const notice = await enqueueAddressEmail({ supabase: db, order: order.header, difference: order.difference });
      if (!notice.recipients) noticeError = "Indirizzo MyPharma diverso. Nessun backoffice PH configurato per l’avviso.";
    } catch (error) {
      console.error("MyPharma address notice was not queued", { orderId, code: error?.code || error?.name });
      noticeError = "Indirizzo MyPharma diverso. Avviso al backoffice non accodato.";
    }
    if (noticeError) await saveJob(updateActiveJob(db, orderId, { errore: noticeError }));
  }

  let previousId = null;
  for (const [kind, columns] of Object.entries(partColumns)) {
    const part = order.parts[kind];
    if (!part) continue;

    await saveJob(updateActiveJob(db, orderId, { [columns.state]: "in_corso" }).eq(columns.state, "in_attesa"));
    let result = await createOrderPart({ ...part, ...order.credentials }, fetchImpl);
    if (result.externalId && result.externalId === previousId) {
      result = { stato: "da_verificare", errore: "MyPharma ha restituito lo stesso ID per l’ordine principale e lo stralcio." };
    }
    const error = result.errore
      ? [`${kind === "principale" ? "Ordine principale" : "Stralcio OX"}: ${result.errore}`, noticeError].filter(Boolean).join(" ")
      : null;
    await saveJob(updateActiveJob(db, orderId, {
      [columns.state]: result.stato,
      ...(result.externalId ? { [columns.orderId]: result.externalId } : {}),
      ...(error ? { errore: error } : {}),
    }).eq(columns.state, "in_corso"));

    if (result.stato === "da_verificare") {
      return { stato: result.stato, errore: error };
    }
    previousId = result.externalId;
  }
  return { stato: "inviato" };
}

export async function runMyPharmaOrderQueue(db, {
  fetchImpl = globalThis.fetch, env = process.env, limit = 8, readAvailability = readMyPharmaAvailability,
  enqueueAddressEmail = enqueueMyPharmaAddressEmail,
} = {}) {
  const started = Date.now();
  let processed = 0;
  while (processed < limit && Date.now() - started < 480_000) {
    const { data: orderId, error: claimError } = await db.rpc("ordini_ph_claim_mypharma");
    if (claimError) throw claimError;
    if (!orderId) break;
    const result = await processOrder(db, orderId, fetchImpl, env, readAvailability, enqueueAddressEmail);
    await saveJob(updateActiveJob(db, orderId, { ...result, completato_il: new Date().toISOString() }));
    processed++;
  }
  return processed;
}
