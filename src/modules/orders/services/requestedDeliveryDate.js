export function requestedDeliveryDateInput(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ""));
  return match ? `${match[3]}-${match[2]}-${match[1]}` : "";
}

export function parseRequestedDeliveryDate(value) {
  const input = String(value || "").trim();
  if (!input) return null;
  const match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(input);
  const invalid = () => new Error("Inserisci una data richiesta consegna valida nel formato gg-mm-aaaa.");
  if (!match) throw invalid();
  const [, day, month, year] = match;
  const date = new Date(`${year}-${month}-${day}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.getUTCDate() !== Number(day) || date.getUTCMonth() + 1 !== Number(month) || date.getUTCFullYear() !== Number(year)) throw invalid();
  return `${year}-${month}-${day}`;
}
