const text = value => String(value ?? "").trim();
const positiveId = value => /^\d+$/.test(text(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0;
const yearOf = value => /^(\d{4})(?:\d{4}|-\d\d-\d\d)$/.exec(text(value))?.[1];
const unwrap = value => value?.dati?.documento ?? value?.documento ?? value?.dati ?? value;
const keyOf = ({ series, number, year }) => `OC+${series}+${number}+${year}`;
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const columns = ["id_riga", "tp_riga", "codice_articolo", "descr_articolo", "descr_riga", "quantita", "prezzo", "prezzo_netto", "sconto", "tipo_stato_riga"];

function detailRows(payload) {
  const rows = new Map();
  for (const column of columns) {
    if (!Array.isArray(payload[column])) continue;
    const seen = new Set();
    for (const [position, value] of payload[column]) {
      assert(positiveId(position) && !seen.has(Number(position)), "Righe Mexal ambigue.");
      seen.add(Number(position));
      const row = rows.get(Number(position)) || { posizione: Number(position) };
      row[column] = value;
      rows.set(row.posizione, row);
    }
  }
  assert(Array.isArray(payload.codice_articolo) && Array.isArray(payload.quantita), "Snapshot righe Mexal incompleto.");
  const output = [];
  for (const row of rows.values()) {
    const code = text(row.codice_articolo);
    if (!code && ["", "D", "C", "T"].includes(text(row.tp_riga))) continue;
    const qty = Number(row.quantita);
    assert(code && text(row.quantita) && Number.isFinite(qty) && qty >= 0, "Quantità o articolo Mexal non validi.");
    if (!qty || text(row.tipo_stato_riga).toUpperCase() === "N") continue;
    const price = row.prezzo_netto ?? row.prezzo;
    output.push({
      posizione: row.posizione,
      codice_articolo: code,
      descrizione: text(row.descr_articolo || row.descr_riga) || null,
      quantita: qty,
      prezzo: text(price) && Number.isFinite(Number(price)) ? Number(price) : null,
      sconto: text(row.sconto) || null,
      dati_mexal: { id_riga: row.id_riga ?? null },
    });
  }
  return output.sort((a,b) => a.posizione - b.posizione);
}

async function readOrder(client, ref) {
  const doc = unwrap(await client.getJson("/documenti/ordini-clienti/" + encodeURIComponent(`OC+${ref.series}+${ref.number}`)));
  assert(text(doc?.sigla) === "OC" && Number(doc.serie) === ref.series && Number(doc.numero) === ref.number &&
    yearOf(doc.data_documento) === String(ref.year), "Identità o anno del documento Mexal non corrispondenti.");
  return doc;
}

export async function collectOcxFulfillment({ clientForYear, document, customerCode, isAlreadyInvoicedOcm = async () => false, isMissing = () => false }) {
  assert(document.sigla === "OC" && [document.serie, document.numero, document.anno].every(positiveId) && text(customerCode), "Identità OCX incompleta.");
  const source = { series: Number(document.serie), number: Number(document.numero), year: Number(document.anno) };
  const client = clientForYear(source.year);
  let initial;
  let missing = false;
  try {
    initial = await readOrder(client, source);
  } catch (error) {
    if (!isMissing(error)) throw error;
    missing = true;
  }
  if (!missing) assert(initial.cod_modulo === "X" && text(initial.cod_conto) === text(customerCode), "L'OCX Mexal non corrisponde all'ordine Workspace.");
  const lines = missing ? [] : detailRows(initial);
  assert(missing || lines.length > 0, "OCX senza residuo positivo: verificare la chiusura prima di modificare lo storico.");
  let history;
  try {
    history = (await client.orderHistory(source))?.storia_ordine;
  } catch (error) {
    if (!missing || !isMissing(error)) throw error;
    history = [];
  }
  assert(Array.isArray(history) && (missing || history.length > 0), "Storico ordine Mexal non disponibile.");
  const documents = new Map();
  let sourceSeen = false;
  const examined = new Set();
  for (const row of history) {
    if (text(row.sigla_documento) !== "OC") continue;
    const series = row.serie_documento;
    const number = row.numero_documento;
    const historicYear = row.anno_documento || yearOf(row.data_documento);
    assert(positiveId(series) && positiveId(number), "Identità ordine derivato non valida.");
    if (Number(series) === source.series && Number(number) === source.number &&
        (!historicYear || Number(historicYear) === source.year)) {
      sourceSeen = true;
      continue;
    }
    const year = historicYear || source.year;
    assert(positiveId(year) && /^\d{4}$/.test(text(year)), "Anno ordine derivato non valido.");
    const ref = { series: Number(series), number: Number(number), year: Number(year) };
    const key = keyOf(ref);
    if (examined.has(key)) continue;
    examined.add(key);
    let detail;
    try {
      detail = await readOrder(clientForYear(ref.year), ref);
    } catch (error) {
      // The exact OCM is already represented by a same-order invoice.
      // Keep that reference, never recreate the order or infer dispatch.
      if (isMissing(error) && await isAlreadyInvoicedOcm(ref)) continue;
      throw error;
    }
    if (detail.cod_modulo !== "M") continue;
    assert(text(detail.cod_conto) === text(customerCode), "Cliente OCM derivato non corrispondente.");
    // The exact source-scoped native history provides the relationship; never match by item or date alone.
    const childLines = detailRows(detail);
    assert(childLines.length > 0, "OCM derivato senza righe verificabili.");
    documents.set(key, { ...ref, payload: detail, lines: childLines });
  }
  assert(sourceSeen || (missing && history.length === 0), "Lo storico Mexal non attesta l'OCX di origine.");
  if (missing) {
    try {
      await readOrder(client, source);
    } catch (error) {
      if (isMissing(error)) return { payload: null, lines: [], missing: true, documents: [...documents.values()] };
      throw error;
    }
    throw new Error("L'OCX è ricomparso durante la verifica: nessuna eliminazione.");
  }
  const confirmed = await readOrder(client, source);
  assert(confirmed.cod_modulo === "X" && text(confirmed.cod_conto) === text(customerCode) &&
    JSON.stringify(detailRows(confirmed)) === JSON.stringify(lines), "OCX cambiato durante la lettura; riprovare al prossimo ciclo.");
  return { payload: confirmed, lines, missing: false, documents: [...documents.values()] };
}
