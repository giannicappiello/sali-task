import { loginMyPharma, postMyPharma } from "./mypharma-client.js";

const text = (value) => typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
const list = (value) => Array.isArray(value) ? value.filter((row) => row && typeof row === "object") : [];

function pdfUrl(value) {
  try {
    const url = new URL(text(value));
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {
    return null;
  }
  return null;
}

export function summarizeMyPharmaOrder(result) {
  const shipment = result.spedizione;
  const ddt = result.ddt;
  return {
    status: text(result.ordine.status),
    products: list(result.prodotti).map((row) => ({
      code: text(row.product_code),
      description: text(row.product_description),
      requested: text(row.quantity_requested),
      fulfilled: text(row.quantity_fulfilled),
    })),
    shipment: shipment && typeof shipment === "object" ? {
      code: text(shipment.asn_code),
      status: text(shipment.status_ship),
      packages: text(shipment.num_colli),
      pallets: text(shipment.num_pedane),
      carrier: text(shipment.carrier_name),
    } : null,
    ddt: ddt && typeof ddt === "object" ? {
      number: text(ddt.ddt_id), date: text(ddt.data_ddt), downloadable: Boolean(pdfUrl(ddt.pdf_url)),
    } : null,
    invoices: list(result.fatture).map((invoice) => ({
      number: text(invoice.number_document),
      downloadable: Boolean(text(invoice.number_document) && pdfUrl(invoice.pdf_url)),
    })),
  };
}

export function selectMyPharmaPdf(result, { kind, invoiceNumber }) {
  const invoice = kind === "invoice" && list(result.fatture).find((row) => text(row.number_document) === invoiceNumber);
  return pdfUrl(kind === "ddt" ? result.ddt?.pdf_url : invoice?.pdf_url);
}

export async function readMyPharmaOrders(idsByPart, { env, fetchImpl } = {}) {
  const parts = Object.entries(idsByPart).filter(([, id]) => id);
  if (!parts.length) return {};
  const token = await loginMyPharma(env, fetchImpl);
  const results = await Promise.all(parts.map(async ([part, order_id]) => {
    try {
      const result = await postMyPharma("/external/returnOrder", { token, order_id }, fetchImpl);
      if (result?.status === "OK" && text(result.ordine?.id) === order_id) return [part, result];
    } catch {
      return [part, null];
    }
    return [part, null];
  }));
  return Object.fromEntries(results);
}
