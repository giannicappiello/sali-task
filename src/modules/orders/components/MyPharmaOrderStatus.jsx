import { useEffect, useState } from "react";
import { supabase } from "../../../lib/supabaseClient.js";

const labels = {
  in_attesa: "In attesa di invio",
  in_corso: "Invio in corso",
  inviato: "Ordine creato",
  errore: "Invio non avviato",
  da_verificare: "Esito da verificare",
};

export default function MyPharmaOrderStatus({ orderId }) {
  const [result, setResult] = useState(null);

  useEffect(() => {
    let active = true;
    let timer;
    async function read() {
      const { data, error } = await supabase.from("ordini_ph_mypharma")
        .select("stato,mypharma_order_id,stato_principale,stato_stralcio,mypharma_ox_order_id,errore")
        .eq("ordine_id", orderId).maybeSingle();
      if (!active) return;
      setResult(error ? { errore: "Stato di sincronizzazione non disponibile." } : data);
      if (data?.stato === "in_attesa" || data?.stato === "in_corso") timer = window.setTimeout(read, 5000);
    }
    read();
    return () => { active = false; window.clearTimeout(timer); };
  }, [orderId]);

  if (!result) return null;
  const parts = [
    { title: "Ordine principale", state: result.stato_principale, id: result.mypharma_order_id },
    { title: "Stralcio OX", state: result.stato_stralcio, id: result.mypharma_ox_order_id },
  ].filter((part) => part.state);
  return <div role="status">
    <span>MYPharma</span>
    {result.stato && <strong>{labels[result.stato]}{!parts.length && result.mypharma_order_id && ` · ${result.mypharma_order_id}`}</strong>}
    {parts.map(({ title, state, id }) => <span key={title}>
      {title} · {id || (state === "in_attesa" && result.stato === "da_verificare" ? "Invio sospeso" : labels[state])}
    </span>)}
    {result.errore && <span>{result.errore}</span>}
  </div>;
}
