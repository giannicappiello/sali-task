import { useEffect, useState } from "react";
import { supabase } from "../../../lib/supabaseClient.js";
import OrderDocumentDownload from "./OrderDocumentDownload.jsx";
import { downloadMyPharmaDocumentPdf } from "../services/orderPdf.js";
import { enrichOrderLinesWithBarcode } from "../services/orderLineBarcode.js";
import MyPharmaFulfillmentDetails from "./MyPharmaFulfillmentDetails.jsx";
import { requestMyPharmaDetails } from "../services/myPharmaDetails.js";

const labels = {
  in_attesa: "In attesa di invio",
  in_corso: "Invio in corso",
  inviato: "Ordine creato",
  errore: "Invio non avviato",
  da_verificare: "Esito da verificare",
};

export default function MyPharmaOrderStatus({ order, lines }) {
  const [result, setResult] = useState(null);
  const [details, setDetails] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const orderId = order.id;
  const mainId = result?.mypharma_order_id;
  const backorderId = result?.mypharma_ox_order_id;
  const requestKey = JSON.stringify([orderId, mainId, backorderId, refresh]);

  useEffect(() => {
    let active = true;
    let timer;
    async function read() {
      const { data, error } = await supabase.from("ordini_ph_mypharma")
        .select("stato,mypharma_order_id,stato_principale,stato_stralcio,mypharma_ox_order_id,errore,ripartizione_pdf")
        .eq("ordine_id", orderId).maybeSingle();
      if (!active) return;
      setResult(error ? { errore: "Stato di sincronizzazione non disponibile." } : data);
      if (data?.stato === "in_attesa" || data?.stato === "in_corso") timer = window.setTimeout(read, 5000);
    }
    read();
    return () => { active = false; window.clearTimeout(timer); };
  }, [orderId]);

  useEffect(() => {
    if (!mainId && !backorderId) return;
    let active = true;
    requestMyPharmaDetails({ orderId })
      .then(({ parts }) => { if (active) setDetails({ requestKey, parts }); })
      .catch(() => { if (active) setDetails({ requestKey, parts: null }); });
    return () => { active = false; };
  }, [orderId, mainId, backorderId, requestKey]);

  if (!result) return null;
  const parts = [
    { type: "OCM", key: "principale", state: result.stato_principale, id: result.mypharma_order_id },
    { type: "OCX", key: "stralcio", state: result.stato_stralcio, id: result.mypharma_ox_order_id },
  ].filter((part) => part.state || part.id);
  return <section className="orders-panel">
    <div className="orders-child-document-status">
      <h3>Documenti ordine MyPharma</h3>
      {(mainId || backorderId) && <button className="orders-secondary" type="button" disabled={details?.requestKey !== requestKey}
        onClick={() => setRefresh((value) => value + 1)}>Aggiorna stato MyPharma</button>}
    </div>
    <div role="status">
      {result.stato && <strong>{labels[result.stato]}</strong>}
      {result.errore && <p>{result.errore}</p>}
    </div>
    {parts.length > 0 && <div className="orders-child-documents">
      {parts.map(({ type, key, state, id }) => {
        const allocation = result.ripartizione_pdf?.[key];
        const legacySingle = !result.ripartizione_pdf && parts.length === 1 && result.stato === "inviato";
        const status = state === "in_attesa" && result.stato === "da_verificare" ? "Invio sospeso" : labels[state || "inviato"];
        return <article className="orders-child-document" key={key}>
          <div className="orders-child-document-header">
            <div>
              <h4>Ordine {type}{type === "OCX" && " · Stralcio"}</h4>
              {id && <p>{id}</p>}
            </div>
            <div>
              <div className="orders-child-document-status">
                <span className={`orders-status ${id ? "inviato-mexal" : state === "da_verificare" ? "errore" : ""}`}>{status}</span>
                {id && <OrderDocumentDownload type={type}
                  disabledReason={allocation || legacySingle ? undefined : "Ripartizione storica non disponibile."}
                  onDownload={async () => downloadMyPharmaDocumentPdf(
                    order,
                    allocation ? lines : await enrichOrderLinesWithBarcode(supabase, lines),
                    { type, id, allocation, destination: result.ripartizione_pdf?.destinazione },
                  )} />}
              </div>
            </div>
          </div>
          {id && <MyPharmaFulfillmentDetails orderId={orderId} part={type}
            loading={details?.requestKey !== requestKey} details={details?.parts?.[type]} />}
        </article>;
      })}
    </div>}
  </section>;
}
