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
        .select("stato,mypharma_order_id,errore").eq("ordine_id", orderId).maybeSingle();
      if (!active) return;
      setResult(error ? { errore: "Stato di sincronizzazione non disponibile." } : data);
      if (data?.stato === "in_attesa" || data?.stato === "in_corso") timer = window.setTimeout(read, 5000);
    }
    read();
    return () => { active = false; window.clearTimeout(timer); };
  }, [orderId]);

  if (!result) return null;
  return <div role="status">
    <span>MYPharma</span>
    {result.stato && <strong>{labels[result.stato]}{result.mypharma_order_id && ` · ${result.mypharma_order_id}`}</strong>}
    {result.errore && <span>{result.errore}</span>}
  </div>;
}
