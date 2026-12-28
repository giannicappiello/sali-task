import OrderDocumentDownload from "./OrderDocumentDownload.jsx";
import { requestMyPharmaDetails } from "../services/myPharmaDetails.js";

const statuses = {
  to_work: "Da lavorare",
  picked: "Prelevato",
  packaged: "Imballato",
  canceled: "Annullato",
};

async function openPdf(orderId, part, document) {
  const tab = window.open("about:blank", "_blank");
  if (!tab) throw new Error("Consenti l’apertura di nuove schede per scaricare il PDF.");
  tab.opener = null;
  try {
    const { url } = await requestMyPharmaDetails({ orderId, part, document });
    tab.location.replace(url);
  } catch (error) {
    tab.close();
    throw error;
  }
}

export default function MyPharmaFulfillmentDetails({ orderId, part, details, loading }) {
  if (loading) return <p className="orders-child-document-empty" role="status">Aggiornamento stato MyPharma…</p>;
  if (!details) return <p className="orders-child-document-empty" role="status">Stato MyPharma non disponibile.</p>;
  const { status, products, shipment, ddt, invoices } = details;
  const shipmentFields = shipment && [
    ["Riferimento", shipment.code], ["Stato", shipment.status], ["Corriere", shipment.carrier],
    ["Colli", shipment.packages], ["Pedane", shipment.pallets],
  ].filter(([, value]) => value !== "");

  return <>
    <div className="orders-mypharma-fulfillment">
      <p><strong>Stato MyPharma</strong> <span className={`orders-status ${status === "canceled" ? "errore" : status === "packaged" ? "evaso" : "in_corso"}`}>{statuses[status] || status || "Non disponibile"}</span></p>
      {shipmentFields?.length > 0 && <div>
        <strong>Spedizione</strong>
        <dl>{shipmentFields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      </div>}
      {(ddt?.downloadable || invoices.some((invoice) => invoice.downloadable)) && <div className="orders-child-document-status">
        {ddt?.downloadable && <OrderDocumentDownload type={`DDT ${part}`} label="Scarica DDT" busyLabel="Apertura PDF…"
          onDownload={() => openPdf(orderId, part, { kind: "ddt" })} />}
        {invoices.filter((invoice) => invoice.downloadable).map((invoice, index) => <OrderDocumentDownload
          key={`${invoice.number}-${index}`} type={`fattura ${invoice.number} ${part}`} label={`Scarica fattura ${invoice.number}`} busyLabel="Apertura PDF…"
          onDownload={() => openPdf(orderId, part, { kind: "invoice", invoiceNumber: invoice.number })} />)}
      </div>}
    </div>
    {products.length > 0 && <div className="orders-table-wrap">
      <table className="orders-table" aria-label={`Quantità MyPharma ${part}`}>
        <thead><tr><th>Codice</th><th>Articolo</th><th>Quantità richiesta</th><th>Quantità evasa</th></tr></thead>
        <tbody>{products.map((product, index) => <tr key={`${product.code}-${index}`}>
          <td>{product.code || "—"}</td><td>{product.description || "—"}</td>
          <td>{product.requested || "—"}</td><td>{product.fulfilled || "—"}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </>;
}
