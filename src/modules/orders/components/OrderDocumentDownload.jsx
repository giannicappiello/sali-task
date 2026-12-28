import { useState } from "react";
import { Download } from "lucide-react";

export default function OrderDocumentDownload({ type, onDownload, disabledReason, label = "Scarica", busyLabel = "Generazione PDF…" }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function download() {
    setBusy(true);
    setError("");
    try {
      await onDownload();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Impossibile scaricare il PDF.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="orders-child-document-download">
    <button className="orders-secondary" type="button" disabled={busy || Boolean(disabledReason)}
      aria-label={`Scarica PDF ${type}`} onClick={download}>
      <Download size={16} aria-hidden="true" /> {busy ? busyLabel : label}
    </button>
    {error && <small role="alert">{error}</small>}
    {disabledReason && <small>{disabledReason}</small>}
  </div>;
}
