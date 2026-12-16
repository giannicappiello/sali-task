const text = value => String(value ?? "").trim();
const yearOf = value => /^(\d{4})(?:\d{4}|-\d\d-\d\d)$/.exec(text(value))?.[1];
const unwrap = value => value?.dati?.documento ?? value?.documento ?? value?.dati ?? value;
const natural = value => /^\d+$/.test(text(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0;
const matrix = value => new Map((Array.isArray(value) ? value : []).filter(Array.isArray).map(row => [text(row[0]), row[1]]));

export function isExactOciSuccessor(payload, ref, customer, target) {
  const d = unwrap(payload);
  if (!["BC", "FT"].includes(target.sigla) || !natural(target.serie) || !natural(target.numero) || !d ||
    text(d.sigla) !== target.sigla || Number(d.serie) !== Number(target.serie) ||
    Number(d.numero) !== Number(target.numero) || text(d.cod_conto) !== text(customer) ||
    yearOf(d.data_documento) !== String(target.anno)) return false;
  const signs = matrix(d.sigla_ordine), series = matrix(d.serie_ordine), dates = matrix(d.data_ordine);
  return [...matrix(d.numero_ordine)].some(([pos, n]) =>
    text(signs.get(pos)) === "OC" && Number(series.get(pos)) === Number(ref.serie) &&
    Number(n) === Number(ref.numero) && yearOf(dates.get(pos)) === String(ref.anno));
}

export async function exactOciSuccessor({ supabase, clientForYear, document, customer }) {
  const identity = { sigla: "OC", serie: Number(document.serie), numero: String(Number(document.numero)), anno: Number(document.anno) };
  const { data: indexed, error } = await supabase.from("workspace_invoice_reference_index")
    .select("fattura_id").eq("codice_cliente", customer).eq("sigla", identity.sigla).eq("serie", identity.serie)
    .eq("numero", identity.numero).eq("anno", identity.anno).limit(10);
  if (error) throw error;
  for (const { fattura_id } of indexed || []) {
    const { data: ft, error: ftError } = await supabase.from("mexal_fatture_vendita")
      .select("sigla,serie,numero,dati_mexal").eq("id", fattura_id).maybeSingle();
    if (ftError) throw ftError;
    const anno = yearOf(unwrap(ft?.dati_mexal)?.data_documento);
    if (ft?.sigla !== "FT" || !anno) continue;
    const target = { sigla:"FT", serie:Number(ft.serie), numero:Number(ft.numero), anno:Number(anno) };
    if (isExactOciSuccessor(ft.dati_mexal, identity, customer, target)) return { ...target, source:"invoice_workspace_verified" };
  }
  const client = clientForYear(identity.anno);
  const historyResponse = await client.orderHistory({ series: identity.serie, number: Number(identity.numero), year: identity.anno });
  const history = historyResponse?.storia_ordine ?? historyResponse?.dati?.storia_ordine;
  if (!Array.isArray(history)) return null;
  const tested = new Set();
  for (const line of history) {
    const target = { sigla:text(line.sigla_documento), serie:Number(line.serie_documento), numero:Number(line.numero_documento),
      anno:Number(yearOf(line.data_documento) ?? line.anno_documento) };
    if (!["BC","FT"].includes(target.sigla) || !natural(target.serie) || !natural(target.numero) || !natural(target.anno) || target.anno < identity.anno) continue;
    const key = [target.sigla,target.serie,target.numero,customer].join("+");
    const lease = `${target.anno}:${key}`;
    if (tested.has(lease)) continue;
    if (tested.size >= 12) break;
    tested.add(lease);
    const raw = await clientForYear(target.anno).getJson("/documenti/movimenti-magazzino/" + encodeURIComponent(key));
    if (isExactOciSuccessor(raw, identity, customer, target)) return { ...target, source:"mexal_native_history" };
  }
  return null;
}
