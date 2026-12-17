import { roundCurrency } from "./orderEconomics.js";

export function mexalSnapshotLines(rows, lines) {
  const byId = new Map(lines.filter((line) => line.id).map((line) => [line.id, line]));
  return rows.map((row) => {
    const matches = row.ordine_riga_id ? [] : lines.filter((line) => (
      row.codice_articolo ? line.codice_articolo === row.codice_articolo
        : line.riga_spedizione && line.descrizione === row.descrizione
    ));
    const original = byId.get(row.ordine_riga_id) || (matches.length === 1 ? matches[0] : undefined);
    return {
      ...original,
      codice_articolo: row.codice_articolo,
      descrizione: row.descrizione,
      quantita: row.quantita,
      quantita_documento: row.quantita,
      prezzo_listino: original?.prezzo_listino ?? row.prezzo,
      prezzo_netto_documento: row.prezzo,
      sconto_commerciale: row.sconto ?? original?.sconto_commerciale,
      aliquota_iva: row.dati_mexal?.aliquota_iva ?? original?.aliquota_iva,
    };
  });
}

export function myPharmaPdfLines(order, lines, part) {
  const byId = new Map(lines.map((line) => [line.id, line]));
  const products = part ? part.righe.map((row) => {
    const original = byId.get(row.id);
    if (!original) throw new Error("Impossibile recuperare una riga del documento MyPharma.");
    return {
      ...original,
      quantita: row.quantita,
      quantita_documento: row.quantita,
      ean: row.ean,
      prezzo_netto_documento: row.prezzo_netto,
    };
  }) : lines.filter((line) => !line.riga_spedizione && !line.riga_descrittiva)
    .map((line) => ({
      ...line,
      prezzo_netto_documento: line.prezzo_netto == null ? undefined : roundCurrency(line.prezzo_netto),
    }));

  if (!products.length) throw new Error("Nessuna riga disponibile per il documento MyPharma.");
  const transport = Number(part?.trasporto ?? order.addebito_spedizione ?? 0);
  if (!transport) return products;
  const savedShipping = lines.find((line) => line.riga_spedizione && Number(line.imponibile_riga) === transport);
  if (!savedShipping) throw new Error("Impossibile recuperare le spese di trasporto del documento MyPharma.");
  return [...products, savedShipping];
}
