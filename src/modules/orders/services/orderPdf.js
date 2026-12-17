import { displayDate } from '../../../lib/displayDate.js';
import { SALI_LOGO_DATA_URL } from "./saliLogo.js";
import { jsPDF } from "jspdf";
import { calculateOrderEconomics } from "./orderEconomics.js";
import { mexalSnapshotLines, myPharmaPdfLines } from "./orderDocumentPdfLines.js";

async function composeWorkspacePdf(input) {
  const service = await import("../../../services/companyDocuments.js");
  return service.composeWorkspacePdf(input);
}

// All measurements in this file are millimetres: the document deliberately
// follows the compact, ruled layout used by Mexal printouts rather than the
// application's UI language.
const PAGE = { width: 210, height: 297, left: 7, right: 203, top: 7, bottom: 290 };
// The Workspace reference ends at y=90.  Keep a deliberate gutter before the
// article header so it can never occupy an article-table column.
const ARTICLE = { top: 94, bottom: 210, continuationTop: 29, continuationBottom: 260, header: 6, row: 6.5 };
const COLS = [7, 31, 101, 111, 123, 143, 164, 181, 203];
const PH_COLS = [7, 31, 91, 101, 113, 131, 149, 168, 185, 203];
const RULE = [54, 54, 54];

function number(value) { return Number(value || 0); }
function money(value) { return number(value).toLocaleString("it-IT", { useGrouping: 'always',  minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function quantity(value) { return number(value).toLocaleString("it-IT", { useGrouping: 'always',  maximumFractionDigits: 3 }); }
function valueOrBlank(value) { return value === null || value === undefined || value === "" ? "" : String(value); }
export function isLetterheadNotConfigured(error) {
  const code = String(error?.code || "").trim().toUpperCase();
  const message = String(error?.message || "").toUpperCase();
  return code === "LETTERHEAD_NOT_CONFIGURED" || message.includes("LETTERHEAD_NOT_CONFIGURED");
}
function formatDate(value) {
  if (!value) return "";
  const formatted = displayDate(value);
  return formatted === '—' ? '' : formatted;
}

function vatSummary(lines) {
  return lines.reduce((summary, line) => {
    if (line.iva_non_applicata) return summary;
    if (line.riga_spedizione && line.dettaglio_calcolo?.ripartizione_iva?.length) {
      for (const group of line.dettaglio_calcolo.ripartizione_iva) {
        const rate = number(group.aliquota_iva);
        const current = summary.get(rate) || { imponibile: 0, iva: 0 };
        current.imponibile += number(group.imponibile_riga);
        current.iva += number(group.iva_riga);
        summary.set(rate, current);
      }
      return summary;
    }
    const rate = number(line.aliquota_iva);
    const current = summary.get(rate) || { imponibile: 0, iva: 0 };
    current.imponibile += number(line.imponibile_riga);
    current.iva += number(line.iva_riga);
    summary.set(rate, current);
    return summary;
  }, new Map());
}

export function getMexalDocuments(order = {}) {
  // The document registry is the authoritative source: legacy numero_oc* fields
  // lack both document type context and the actual Mexal series.
  const seen = new Set();
  return (order.mexal_documents || order.documenti_mexal || [])
    .map((document) => ({
      type: String(document.tipo_documento || document.tipo || "").trim().toUpperCase(),
      serie: String(document.serie ?? "").trim(),
      numero: String(document.numero ?? "").trim(),
    }))
    .filter(({ type, serie, numero }) => ["OCM", "OCX", "OCI", "OCT"].includes(type) && serie && numero)
    .filter((document) => {
      const key = `${document.type}:${document.serie}:${document.numero}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export function formatMexalDocumentNumber(document) {
  return `${document.type} ${document.serie ? `${document.serie}/` : ""}${document.numero}`;
}

export function buildOrderPdfModel(order, lines) {
  const totals = calculateOrderEconomics(lines);
  return {
    lines: totals.righe,
    totals,
    totale_merce: totals.righe.filter((line) => !line.riga_spedizione).reduce((sum, line) => sum + number(line.quantita) * number(line.prezzo_listino), 0),
    spese_spedizione: totals.righe.filter((line) => line.riga_spedizione).reduce((sum, line) => sum + number(line.imponibile_riga), 0),
    vat: [...vatSummary(totals.righe).entries()],
    documents: getMexalDocuments(order),
  };
}

const COMPANY_LOGO_DATA_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAASwAAABnAQAAAACS7kLDAAADtElEQVR42u2XsY/jVBDGf+/ZSiyxUoxEscVJa1oKFFGdkFB8/B/o9k/YEqG74wHS1XRQUISOkpKOtwgJyvQ0XpTiunuLIvRysj0Uz3bsOLsJV+8rYin+MjNv5ptvJsjRUy/EaY6eOgclR2FVxO0J1irgBJg+DRafBuOtYZVKwyPewxmUiIeZiIhYVHhwsTAgIjXAlc6RFOAWgCfyaw6Si7sBSEAFa175SIQXLESknImfifiZ1Cx85FSwzJWOJ9PnYFSxAjZzph78HGWImYmB7EIcGrjMyTn3gLPwBawsXKLBWkjhDK0hLYC4BH4EnsI1kAJkRZMODSQO0DXwEkgNL0P0kDoAFBqIPYEqkgCJlaQpUcAO02ugBoiLOu1e+H75ywZXpoB2Zdav+p61HHwG4H2IB6BsPGlA1Q3S5YAqXT4ycoAhLzAA9g6GWAoDQHEfkbq4F9d3wNruuu5S0zXfPezVR74yQ++913qXo/saY/emyOX/dVZ8Eiw98AvdfVhTj8Wob03u9hYI9yYYigG+OhBl2bdWA8ihy/i0H1sC1Afuh8saDmsIpN0kB2DLwKbQp68yIJ2PUbchXsmgnoppJKacioiImzYKHvTHgXKarfrmNH17BDw7UNCo8AAXYtFMpQCiPhnbc97kbb6rqbUHOFC3tehg2bBRtkpBJCOGNKrSngkRYMw+LPG9EoIyZ7tmnexgcTnkXp4GwbibvSVAlvUD3qlER8FekF3AHUxJ12DHWmbE8sSP1dKM0fE9XV8cYHlPLW3bO18yuldPuIomTdfHrpAFr7npXX8f1uXo62w/2j1rqQ3XsyOc7ucoKQDpi0hu92FxGdJUJ8lIo4uBU+2AMo0d+2TV/RwpD/hM+/172R1MCTwDXK7KUffruv/dJ8CN4fmo9robMRjD3MCncGlaBsQlzlGhy7oZf+SWZEl1BudLKCjrgPVs0K/EgLACVkzWrOcw+RtyvBi0mOVWpWCYiTiUSBGJWBARMYAYZiI8ArhiuEd6puHRLEPN2d8tp9YDTN1s2N0n7JZw0m759mveA+wB9gA7BvuYzYplzorNCviNKuWG7T/c5lXMihuqrLX2Gn4Js+oPysesGxsxsDalGTgVgO9QP/AOXBFZ9T3wl1GXaP4E+LebYhlvUt4DqNoRLn1rP6NN77/mT711ZInmcTMQV6h2T+AcBVE7bKJmG1zxLtLMxM9gM1gyX0NwOjUAn4cBtUYyfodv29g+MltDTE6c8cGHrVA/YZLw/mB6Vhn/ASCBreueR1B5AAAAAElFTkSuQmCC";

async function getCompanyLogo() {
  return COMPANY_LOGO_DATA_URL;
}

// Bundle the PH brand so network failures cannot substitute the Progre logo.
async function getAnalysisReportLogo() {
  return SALI_LOGO_DATA_URL;
}

function ruled(doc, x, y, width, height, fill = false) {
  if (fill) { doc.setFillColor(238, 238, 238); doc.rect(x, y, width, height, "F"); }
  doc.setDrawColor(...RULE); doc.setLineWidth(0.18); doc.rect(x, y, width, height);
}
function line(doc, x1, y1, x2, y2) { doc.setDrawColor(...RULE); doc.setLineWidth(0.18); doc.line(x1, y1, x2, y2); }
function small(doc, text, x, y, options = {}) { doc.setFont("helvetica", "bold"); doc.setFontSize(5.8); doc.text(String(text).toUpperCase(), x, y, options); }
function normal(doc, text, x, y, options = {}) { doc.setFont("helvetica", "normal"); doc.setFontSize(7.4); doc.text(valueOrBlank(text), x, y, options); }

// Fits arbitrary values into the usable area of a ruled cell. It starts at the
// preferred size, progressively reduces it, wraps at most maxLines lines, and
// trims only if no readable size can contain the value.
export function fitTextInCell(doc, text, x, y, width, height, {
  align = "left", fontSize = 7.4, minFontSize = 5, maxLines = 2, lineHeight = 1.15,
} = {}) {
  const value = valueOrBlank(text);
  if (!value || width <= 0 || height <= 0) return { lines: [], fontSize };
  let size = fontSize;
  let lines = [];
  const canFit = (candidate) => candidate.length <= maxLines && candidate.length * size * lineHeight * 0.3528 <= height;
  while (size >= minFontSize) {
    doc.setFont("helvetica", "normal"); doc.setFontSize(size);
    lines = doc.splitTextToSize(value, width);
    if (canFit(lines)) break;
    size = Math.round((size - 0.2) * 10) / 10;
  }
  if (!canFit(lines)) {
    doc.setFontSize(size);
    const ellipsis = "…";
    const truncate = (source) => {
      let candidate = source;
      while (candidate && doc.getTextWidth(`${candidate}${ellipsis}`) > width) candidate = candidate.slice(0, -1);
      return `${candidate}${ellipsis}`;
    };
    lines = lines.slice(0, maxLines);
    lines[maxLines - 1] = truncate(lines[maxLines - 1] || value);
  }
  const step = size * lineHeight * 0.3528;
  const startY = y + size * 0.3528;
  doc.setFont("helvetica", "normal"); doc.setFontSize(size);
  lines.forEach((entry, index) => doc.text(entry, x, startY + index * step, { align, maxWidth: width }));
  return { lines, fontSize: size };
}

function cell(doc, x, y, w, h, label, content, options = {}) {
  const paddingLeft = options.paddingLeft ?? 1.4;
  const paddingRight = options.paddingRight ?? 1.4;
  const labelY = options.labelY ?? y + 2.8;
  const valueY = options.valueY ?? y + 4.3;
  const valueHeight = options.valueHeight ?? h - (valueY - y) - 1.2;
  const align = options.align ?? options.text?.align ?? "left";
  const fontSize = options.fontSize ?? 7.0;
  const maxLines = options.maxLines ?? 1;
  ruled(doc, x, y, w, h, options.shaded);
  small(doc, label, x + paddingLeft, labelY);
  const valueX = align === "right" ? x + w - paddingRight : align === "center" ? x + w / 2 : x + paddingLeft;
  return fitTextInCell(doc, content, valueX, valueY, w - paddingLeft - paddingRight, valueHeight, {
    align, fontSize, maxLines, minFontSize: options.minFontSize ?? 5,
  });
}

function drawCompanyHeader(doc, logo, continuation = false, hideCompanyDetails = false) {
  const y = PAGE.top;
  const maxWidth = continuation ? 44 : 72;
  const maxHeight = continuation ? 14 : 22;
  if (logo) {
    const props = doc.getImageProperties(logo);
    const ratio = props.width / props.height;
    let width = maxWidth;
    let height = width / ratio;
    if (height > maxHeight) {
      height = maxHeight;
      width = height * ratio;
    }
    doc.addImage(logo, "PNG", PAGE.left, y + (24 - height) / 2, width, height);
  } else {
    doc.setFont("helvetica", "bold"); doc.setFontSize(18); doc.text("PROGRÉ", PAGE.left + 1, y + 12);
  }
  if (hideCompanyDetails) return;
  const x = continuation ? 78 : 114;
  doc.setFont("helvetica", "bold"); doc.setFontSize(8.5); doc.text("PROGRE’ SRL", x, y + 4);
  doc.setFont("helvetica", "normal"); doc.setFontSize(5.9);
  [
    "Sede Legale: Via A. Omodeo, 91 - 80128 Napoli (NA)",
    "Sede Operativa: Via Campo di Fiume, 10 - 83030 Montefredane (AV)",
    "Tel. 0825 45 84 78 - Email: info@progre.it",
    "P.IVA 05359771218 - SDI: 5RUO82D",
    "Iban IT42 Q 02008 39811 0000 1060 3915",
    "Swift UNCRITM1620",
  ].forEach((text, index) => doc.text(text, x, y + 7.2 + index * 2.65));
  line(doc, PAGE.left, continuation ? 27 : 31, PAGE.right, continuation ? 27 : 31);
}

// Reuse the exact Progre order letterhead for logistics documents.
export function drawProgreOrderHeader(doc, continuation = false) {
  drawCompanyHeader(doc, COMPANY_LOGO_DATA_URL, continuation);
}

function drawPartyBlock(doc, order, model) {
  const y = 32; const left = 7; const mid = 119; const right = 203;
  const purchase = order.party_kind === "supplier";
  cell(doc, left, y, 42, 12, purchase ? "Fornitore - Zona" : "Cliente - Zona", [order.codice_cliente, order.zona].filter(Boolean).join(" - "));
  cell(doc, 49, y, 35, 12, "Partita IVA", order.partita_iva || order.piva);
  cell(doc, 84, y, 35, 12, "Codice fiscale", order.codice_fiscale);
  cell(doc, left, y + 12, 61, 12, "Condizioni pagamento", order.descrizione_pagamento || order.codice_pagamento);
  cell(doc, 68, y + 12, 16, 12, "Valuta", order.valuta || "EUR");
  cell(doc, 84, y + 12, 35, 12, "Documento", purchase ? `Proposta fornitore ${model.document?.type || "PF"}` : model.document ? `Ordine cliente ${model.document.type}` : "Ordine cliente");
  cell(doc, left, y + 24, 56, 12, "Agente", order.agente_nome || "-");
  cell(doc, 63, y + 24, 56, 12, "Numero documento", model.document ? formatMexalDocumentNumber(model.document) : "", { maxLines: 2, fontSize: 7, minFontSize: 5 });
  cell(doc, left, y + 36, 56, 12, "Appoggio bancario", order.appoggio_bancario);
  cell(doc, 63, y + 36, 34, 12, "Data", formatDate(order.data_ordine));
  cell(doc, 97, y + 36, 22, 12, "Pagina", "1", { align: "center" });
  cell(doc, mid, y, right - mid, 24, purchase ? "Spett.le fornitore" : "Spett.le cliente", [order.ragione_sociale_cliente || order.ragione_sociale, order.indirizzo_fatturazione || order.indirizzo, [order.cap, order.comune || order.localita, order.provincia].filter(Boolean).join(" "), order.telefono].filter(Boolean).join("\n"), { maxLines: 4, fontSize: 6.6, valueHeight: 18 });
  cell(doc, mid, y + 24, right - mid, 24, "Destinazione", [order.destinazione || order.indirizzo_spedizione, order.indirizzo_destinazione, [order.cap_destinazione, order.comune_destinazione, order.provincia_destinazione].filter(Boolean).join(" ")].filter(Boolean).join("\n"), { maxLines: 3, fontSize: 6.6, valueHeight: 18 });
  if (order.numero_ordine_visualizzato || order.numero_ordine) cell(doc, mid, y + 48, right - mid, 10, "Riferimento Workspace", order.numero_ordine_visualizzato || order.numero_ordine, { maxLines: 2, fontSize: 6.5 });
}

function drawArticleGrid(doc, top, bottom, { showBarcode = false, showDiscountedUnitPrice = false } = {}) {
  const cols = showDiscountedUnitPrice ? PH_COLS : COLS;
  ruled(doc, PAGE.left, top, PAGE.right - PAGE.left, bottom - top);
  cols.slice(1, -1).forEach((x) => line(doc, x, top, x, bottom));
  line(doc, PAGE.left, top + ARTICLE.header, PAGE.right, top + ARTICLE.header);
  const labels = [showBarcode ? "CODICE / BARCODE" : "ARTICOLO", "DESCRIZIONE", "U.M.", "QTA", "PREZZO"];
  if (showDiscountedUnitPrice) labels.push("PREZZO NETTO");
  labels.push("IMPORTO");
  labels.forEach((label, index) => small(doc, label, cols[index] + 1, top + 4));
  const discountStart = showDiscountedUnitPrice ? 7 : 6;
  small(doc, "SCONTO", (cols[discountStart] + cols[discountStart + 1]) / 2, top + 4, { align: "center" });
  small(doc, "ALI. IVA", cols[discountStart + 2] - 2.2, top + 4, { align: "right" });
}

function discountRows(lineItem) {
  const parts = valueOrBlank(lineItem.sconto_commerciale).split("+").filter(Boolean);
  const commercial = parts.reduce((rows, part, index) => {
    if (index % 2 === 0) rows.push(index ? `+${part}` : part); else rows[rows.length - 1] += `+${part}`;
    return rows;
  }, []);
  const payment = lineItem.dettaglio_calcolo?.escludi_sconto_pagamento ? "" : lineItem.sconto_pagamento || lineItem.sconto_pagamento_percentuale;
  return payment ? [...commercial, valueOrBlank(payment)] : commercial;
}

function drawArticleRow(doc, lineItem, y, { showBarcode = false, showDiscountedUnitPrice = false } = {}) {
  const cols = showDiscountedUnitPrice ? PH_COLS : COLS;
  normal(doc, lineItem.codice_articolo || lineItem.codice || "", cols[0] + 1, y + (showBarcode ? 2.5 : 3.1), { maxWidth: cols[1] - cols[0] - 2 });
  if (showBarcode) normal(doc, lineItem.ean || "", cols[0] + 1, y + 5.4, { maxWidth: cols[1] - cols[0] - 2 });
  fitTextInCell(doc, lineItem.descrizione || lineItem.nome || "", cols[1] + 1, y + 0.35, cols[2] - cols[1] - 3, ARTICLE.row - 0.7, {
    fontSize: 7.4, minFontSize: 6.4, maxLines: 2, lineHeight: 1.05,
  });
  normal(doc, lineItem.unita_misura || "", (cols[2] + cols[3]) / 2, y + 4.5, { align: "center" });
  normal(doc, quantity(lineItem.quantita), cols[4] - 1, y + 4.5, { align: "right" });
  normal(doc, money(lineItem.prezzo_listino), cols[5] - 1, y + 4.5, { align: "right" });
  if (showDiscountedUnitPrice) normal(doc, money(lineItem.prezzo_netto), cols[6] - 1, y + 4.5, { align: "right" });
  const amountEnd = showDiscountedUnitPrice ? 7 : 6;
  normal(doc, money(number(lineItem.quantita) * number(lineItem.prezzo_listino)), cols[amountEnd] - 1, y + 4.5, { align: "right" });

  const discounts = discountRows(lineItem).slice(0, 2);
  discounts.forEach((discount, index) => fitTextInCell(
    doc,
    discount,
    (cols[amountEnd] + cols[amountEnd + 1]) / 2,
    y + (discounts.length > 1 ? 0.2 + index * 2.8 : 1.5),
    cols[amountEnd + 1] - cols[amountEnd] - 3,
    3.1,
    { align: "center", fontSize: 7.1, minFontSize: 5.8, maxLines: 1 },
  ));

  fitTextInCell(
    doc,
    lineItem.riga_spedizione && lineItem.dettaglio_calcolo?.ripartizione_iva?.length > 1 ? "Ripartita" : valueOrBlank(lineItem.aliquota_iva),
    cols[amountEnd + 2] - 2.2,
    y + 2.2,
    cols[amountEnd + 2] - cols[amountEnd + 1] - 4.2,
    3.5,
    { align: "right", fontSize: 7.1, minFontSize: 6, maxLines: 1 },
  );
}

function drawFooter(doc, order, model) {
  const y = ARTICLE.bottom; const totalsX = 156; const totalsW = 47;
  const totalCell = (top, height, label, amount, options = {}) => cell(doc, totalsX, top, totalsW, height, label, amount, {
    shaded: true, align: "right", paddingRight: 2.2, fontSize: 8, ...options,
  });
  cell(doc, 7, y, 55, 10, "Vettore", order.vettore);
  cell(doc, 62, y, 49, 10, "Data e ora trasporto", [formatDate(order.data_trasporto), order.ora_trasporto].filter(Boolean).join(" "));
  cell(doc, 111, y, 45, 10, "Spese di trasporto", model.spese_spedizione ? money(model.spese_spedizione) : order.spese_trasporto ? money(order.spese_trasporto) : "", { align: "right" });
  totalCell(y, 10, "Totale merce", money(model.totale_merce));
  cell(doc, 7, y + 10, 55, 10, "Domicilio vettore", order.domicilio_vettore);
  cell(doc, 62, y + 10, 49, 10, "Sconto merce", order.sconto_merce);
  cell(doc, 111, y + 10, 45, 10, "Merce omaggio", order.merce_omaggio);
  totalCell(y + 10, 10, "Totale imponibile", money(model.totals.totale_imponibile));
  cell(doc, 7, y + 20, 45, 18, "Causale di trasporto", order.causale_trasporto, { maxLines: 2 });
  const vatX = 52; const vatY = y + 20; const vatW = 104; const vatH = 18;
  const vatColumns = [
    { label: "Aliquota", x: vatX, width: 16, align: "center" },
    { label: "Imposta", x: vatX + 16, width: 20, align: "right" },
    { label: "Imponibile", x: vatX + 36, width: 24, align: "right" },
    { label: "Scadenza", x: vatX + 60, width: 22, align: "center" },
    { label: "Importo", x: vatX + 82, width: 22, align: "right" },
  ];
  ruled(doc, vatX, vatY, vatW, vatH);
  vatColumns.slice(1).forEach(({ x }) => line(doc, x, vatY, x, vatY + vatH));
  vatColumns.forEach(({ label, x }) => small(doc, label, x + 1.2, vatY + 2.8));
  model.vat.slice(0, 3).forEach(([rate, vatTotals], index) => {
    const rowY = vatY + 4.2 + index * 3.7;
    const values = [rate, money(vatTotals.iva), money(vatTotals.imponibile), formatDate(order.scadenza), money(vatTotals.imponibile + vatTotals.iva)];
    vatColumns.forEach(({ x, width, align }, valueIndex) => fitTextInCell(doc, values[valueIndex], align === "right" ? x + width - 1.2 : x + width / 2, rowY, width - 2.4, 3, { align, fontSize: 6.2, minFontSize: 5, maxLines: 1 }));
  });
  totalCell(y + 20, 18, "Totale IVA", model.lines.some((line) => line.iva_non_applicata) ? "" : money(model.totals.totale_iva));
  cell(doc, 7, y + 38, 55, 9, "Trasporto a cura del", order.trasporto_a_cura_del);
  cell(doc, 62, y + 38, 49, 9, "Aspetto esteriore dei beni", order.aspetto_esteriore_beni);
  cell(doc, 111, y + 38, 45, 9, "Abbuono", order.abbuono === null || order.abbuono === undefined || order.abbuono === "" ? "" : money(order.abbuono), { align: "right" });
  totalCell(y + 38, 9, "Totale fattura", money(model.totals.totale_documento));
  const omitComments = order.party_kind !== "supplier" && ["prof", "ph"].includes(String(order.modulo_ordini || "prof").trim().toLowerCase());
  cell(doc, 7, y + 47, 78, 11, "Note", omitComments ? "" : order.commenti || order.note_mexal, { maxLines: 2, fontSize: 6.5 });
  cell(doc, 85, y + 47, 14, 11, "Colli", order.colli, { align: "right" });
  cell(doc, 99, y + 47, 14, 11, "Peso", order.peso, { align: "right" });
  cell(doc, 113, y + 47, 14, 11, "Volume", order.volume, { align: "right" });
  cell(doc, 127, y + 47, 14, 11, "Porto", order.porto, { align: "center" });
  cell(doc, 141, y + 47, 15, 11, "Acconto", order.acconto === null || order.acconto === undefined || order.acconto === "" ? "" : money(order.acconto), { align: "right" });
  const due = model.totals.totale_documento - number(order.acconto) - number(order.abbuono);
  totalCell(y + 47, 11, "Totale da pagare", money(due), { fontSize: 7.6 });
  const signY = 268;
  [[7, "Firma vettore"], [72.33, "Firma conducente"], [137.66, "Firma destinatario"]].forEach(([x, label]) => { ruled(doc, x, signY, 65.34, 16); small(doc, label, x + 1.5, signY + 3); });
  doc.setFont("helvetica", "normal"); doc.setFontSize(5.4); doc.text("Informativa privacy disponibile presso la sede aziendale - documento generato da Workspace", 105, 288, { align: "center" });
  line(doc, 7, 290, 203, 290);
}

export async function createOrderPdf(order, lines, { logo = null, document = null, managedLetterhead = false } = {}) {
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const model = { ...buildOrderPdfModel(order, lines), document };
  const isPhOrder = String(order?.modulo_ordini || "").toLowerCase() === "ph";
  const companyLogo = logo === null
    ? isPhOrder
      ? await getAnalysisReportLogo()
      : await getCompanyLogo()
    : logo;
  const rowCapacity = (top, bottom) => Math.floor((bottom - top - ARTICLE.header) / ARTICLE.row);
  const lastContinuationCapacity = rowCapacity(ARTICLE.continuationTop, ARTICLE.bottom);
  const pageRows = [];
  let offset = 0;
  do {
    const top = pageRows.length ? ARTICLE.continuationTop : ARTICLE.top;
    const remaining = model.lines.length - offset;
    // The final page always reserves the full totals/logistics/signatures block.
    const isLastPage = remaining <= rowCapacity(top, ARTICLE.bottom);
    const fullCapacity = rowCapacity(top, ARTICLE.continuationBottom);
    // Balance the final two pages when possible, without adding empty pages.
    const count = isLastPage ? remaining : remaining <= fullCapacity + lastContinuationCapacity
      ? Math.min(fullCapacity, Math.max(Math.ceil(remaining / 2), remaining - lastContinuationCapacity)) : fullCapacity;
    pageRows.push({ top, bottom: isLastPage ? ARTICLE.bottom : ARTICLE.continuationBottom, lines: model.lines.slice(offset, offset + count) });
    offset += count;
  } while (offset < model.lines.length);
  const pages = pageRows.length;
  for (let page = 0; page < pages; page += 1) {
    if (page) doc.addPage();
    const continuation = page > 0;
    if (isPhOrder || !managedLetterhead) drawCompanyHeader(doc, companyLogo, continuation, isPhOrder);
    if (!continuation) drawPartyBlock(doc, order, model);
    const { top: articleTop, bottom: articleBottom, lines: articleLines } = pageRows[page];
    drawArticleGrid(doc, articleTop, articleBottom, { showBarcode: isPhOrder, showDiscountedUnitPrice: isPhOrder });
    articleLines.forEach((lineItem, index) => drawArticleRow(doc, lineItem, articleTop + ARTICLE.header + index * ARTICLE.row, { showBarcode: isPhOrder, showDiscountedUnitPrice: isPhOrder }));
    normal(doc, `${page + 1}/${pages}`, 201, continuation ? 25 : 78, { align: "right" });
    if (page === pages - 1) drawFooter(doc, order, model);
  }
  return doc;
}

function workspaceArchiveName(order) {
  const reference = String(order.numero_ordine_visualizzato || order.numero_ordine || "ordine").trim().replaceAll("/", "-").replace(/[^a-zA-Z0-9_-]+/g, "-");
  return `ordine-${reference || "ordine"}-documenti-mexal.zip`;
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function write16(view, offset, value) { view.setUint16(offset, value, true); }
function write32(view, offset, value) { view.setUint32(offset, value >>> 0, true); }

// ZIP "store" entries need no third-party dependency and are supported by all
// target browsers. PDFs are already compressed internally, so deflating again
// provides negligible benefit while making the download path less reliable.
export function createZipArchive(files) {
  const encoder = new TextEncoder();
  const entries = files.map(({ name, data }) => ({ nameBytes: encoder.encode(name), data: new Uint8Array(data) }));
  const localSize = entries.reduce((size, entry) => size + 30 + entry.nameBytes.length + entry.data.length, 0);
  const centralSize = entries.reduce((size, entry) => size + 46 + entry.nameBytes.length, 0);
  const output = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(output.buffer); let offset = 0;
  entries.forEach((entry) => {
    entry.offset = offset; entry.crc = crc32(entry.data);
    write32(view, offset, 0x04034b50); write16(view, offset + 4, 20); write16(view, offset + 8, 0);
    write32(view, offset + 14, entry.crc); write32(view, offset + 18, entry.data.length); write32(view, offset + 22, entry.data.length);
    write16(view, offset + 26, entry.nameBytes.length); write16(view, offset + 28, 0); offset += 30;
    output.set(entry.nameBytes, offset); offset += entry.nameBytes.length; output.set(entry.data, offset); offset += entry.data.length;
  });
  const centralOffset = offset;
  entries.forEach((entry) => {
    write32(view, offset, 0x02014b50); write16(view, offset + 4, 20); write16(view, offset + 6, 20); write16(view, offset + 10, 0);
    write32(view, offset + 16, entry.crc); write32(view, offset + 20, entry.data.length); write32(view, offset + 24, entry.data.length);
    write16(view, offset + 28, entry.nameBytes.length); write16(view, offset + 30, 0); write16(view, offset + 32, 0); write32(view, offset + 42, entry.offset); offset += 46;
    output.set(entry.nameBytes, offset); offset += entry.nameBytes.length;
  });
  write32(view, offset, 0x06054b50); write16(view, offset + 8, entries.length); write16(view, offset + 10, entries.length);
  write32(view, offset + 12, centralSize); write32(view, offset + 16, centralOffset);
  return output;
}

export async function createMexalDocumentPdfFiles(order, lines, { selectedDocument } = {}) {
  const documents = getMexalDocuments(order);
  const selected = selectedDocument && documents.find((document) => document.type === selectedDocument.tipo_documento
    && document.serie === String(selectedDocument.serie) && document.numero === String(selectedDocument.numero));
  if (selectedDocument && !selected) throw new Error("Documento Mexal non disponibile.");
  if (selected && !selectedDocument.righe?.length && documents.filter(({ type }) => type === selected.type).length > 1) {
    throw new Error("Le righe del documento selezionato non sono disponibili.");
  }
  const targets = selected ? [selected] : documents.length ? documents : [null];
  const shippingDocument = ["OCT", "OCM", "OCX", "OCI"].find((kind) => lines.some((line) => !line.riga_spedizione &&
    (kind === "OCT" ? documents.some((document) => document.type === "OCT") : Number(line[`quantita_${kind.toLowerCase()}`]) > 0)));
  // PH retains its Sali di Ischia heading, including drafts and split Mexal documents.
  const managedCompositionAvailable = String(order?.modulo_ordini || "").toLowerCase() !== "ph" && typeof import.meta.env !== "undefined";
  return Promise.all(targets.map(async (document) => {
    if (!document) {
      const doc = await createOrderPdf(order, lines, { managedLetterhead: managedCompositionAvailable });
      if (!managedCompositionAvailable) return { name: "ordine-bozza.pdf", data: doc.output("arraybuffer"), headingSnapshot: null };
      try {
        const composed = await composeWorkspacePdf({
          pdf: doc.output("arraybuffer"), documentTypeCode: "ORDINE_CLIENTE",
          documentExternalId: `workspace-order:${order.id || order.numero_ordine || "draft"}:draft`,
          brand: order.company_brand || order.brand || "PROGRE", businessArea: "ordini", language: "it",
        });
        return { name: "ordine-bozza.pdf", data: await composed.blob.arrayBuffer(), headingSnapshot: composed.snapshot };
      } catch (error) {
        if (!isLetterheadNotConfigured(error)) throw error;
        const legacy = await createOrderPdf(order, lines);
        return { name: "ordine-bozza.pdf", data: legacy.output("arraybuffer"), headingSnapshot: null };
      }
    }
    const kind = document.type;
    const documentLines = selectedDocument?.righe?.length ? mexalSnapshotLines(selectedDocument.righe, lines) : lines.filter((line) => {
      if (line.riga_spedizione) return kind === shippingDocument;
      if (kind === "OCT") return true;
      return Number(line[`quantita_${kind.toLowerCase()}`]) > 0;
    }).map((line) => {
      const quantity = kind === "OCT" || line.riga_spedizione ? line.quantita : line[`quantita_${kind.toLowerCase()}`];
      return { ...line, quantita: quantity, ...(selected ? { quantita_documento: quantity } : {}) };
    });
    if (selected && !documentLines.length) throw new Error("Nessuna riga disponibile per il documento selezionato.");
    const pdfOrder = selected ? { ...order, spese_trasporto: null } : order;
    const doc = await createOrderPdf(pdfOrder, documentLines, { document, managedLetterhead: managedCompositionAvailable });
    if (!managedCompositionAvailable) return { name: `ordine-${document.type}-${document.serie}-${document.numero}.pdf`, data: doc.output("arraybuffer"), headingSnapshot: null };
    try {
      const composed = await composeWorkspacePdf({
        pdf: doc.output("arraybuffer"), documentTypeCode: "ORDINE_CLIENTE",
        documentExternalId: `workspace-order:${order.id || order.numero_ordine || "unknown"}:${document.type}:${document.serie}:${document.numero}`,
        brand: order.company_brand || order.brand || "PROGRE", businessArea: "ordini", language: "it",
      });
      return { name: `ordine-${document.type}-${document.serie}-${document.numero}.pdf`, data: await composed.blob.arrayBuffer(), headingSnapshot: composed.snapshot };
    } catch (error) {
      if (!isLetterheadNotConfigured(error)) throw error;
      const legacy = await createOrderPdf(pdfOrder, documentLines, { document });
      return { name: `ordine-${document.type}-${document.serie}-${document.numero}.pdf`, data: legacy.output("arraybuffer"), headingSnapshot: null };
    }
  }));
}

export async function downloadOrderPdf(order, lines, { save = saveBlob, selectedDocument } = {}) {
  const files = await createMexalDocumentPdfFiles(order, lines, { selectedDocument });
  if (files.length === 1) {
    save(new Blob([files[0].data], { type: "application/pdf" }), files[0].name);
    return { type: "pdf", files };
  }
  const archiveName = workspaceArchiveName(order);
  save(new Blob([createZipArchive(files)], { type: "application/zip" }), archiveName);
  return { type: "zip", name: archiveName, files };
}

export async function downloadMyPharmaDocumentPdf(order, lines, { type, id, allocation, destination }, { save = saveBlob } = {}) {
  const pdfOrder = {
    ...order,
    spese_trasporto: null,
    ...(destination ? {
      destinazione: destination,
      indirizzo_destinazione: null,
      cap_destinazione: null,
      comune_destinazione: null,
      provincia_destinazione: null,
    } : {}),
  };
  const doc = await createOrderPdf(pdfOrder, myPharmaPdfLines(order, lines, allocation), { document: { type, numero: id } });
  const safeId = String(id).replace(/[^A-Za-z0-9._-]/g, "-");
  save(new Blob([doc.output("arraybuffer")], { type: "application/pdf" }), `ordine-mypharma-${type}-${safeId}.pdf`);
}
