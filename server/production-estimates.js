import {readAllRows, readRowsByIds} from './private-orders-workbench.js';
import {readCostCalendar} from './production-cost-calendar.js';
import {readStationHistory, stationHistorySummary} from './production-station-history.js';
import {readFillingHistory, fillingHistorySummary} from './production-filling-history.js';
import {recoverFormulaLinks} from './production-formula-links.js';
import {resolveOctUnitOfMeasure} from './mexal/unit-of-measure.js';
import {fillingPolicyContext} from '../src/features/production-costs/objective-policy.js';
import {buildEstimateRows, latestRealizedProducts} from '../src/features/production-costs/estimates.js';

const code = value => String(value || '').trim().toUpperCase();
export async function readCodeRows(client, table, column, values, fields) {
  const rows = [], codes = [...new Set(values.filter(Boolean))];
  for (let start = 0; start < codes.length; start += 100) rows.push(...await readAllRows(() => client.from(table).select(fields).in(column, codes.slice(start, start + 100)).order(column)));
  return rows;
}
export function estimateScopeAllows(evidence, scope) {
  const customers = (scope.customer_codes || (scope.customer_code ? [scope.customer_code] : [])).map(code);
  if (!customers.length) return scope.mode !== 'cliente';
  return customers.includes(code(evidence.customerCode)) && (evidence.links || []).every(link => customers.includes(code(link.customerCode)));
}
export async function readProductionEstimates(session, {stationReader = readStationHistory, fillingReader = readFillingHistory, calendarReader = readCostCalendar} = {}) {
  const {admin, caller, scope} = session;
  // Internal commercial costing never becomes available to linked customer accounts.
  if (['cliente','customer'].includes(scope.mode) || scope.customer_code || scope.customer_codes?.length || scope.customerCode || scope.customerCodes?.length) throw Object.assign(new Error('Preventivi riservati agli utenti interni.'), {status: 403});
  const [records, configurations, companyCalendar] = await Promise.all([
    readAllRows(() => admin.from('production_cost_records').select('mes_order_id,evidence').order('mes_order_id')),
    readAllRows(() => admin.from('production_cost_configurations').select('*').order('effective_from', {ascending: false}).order('created_at', {ascending: false})),
    calendarReader(admin),
  ]);
  const today = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Europe/Rome'}).format(new Date());
  const current = configurations.find(row => String(row.effective_from).slice(0, 10) <= today);
  const configuration = current ? {...current, settings: {...current.settings, companyCalendar}} : null;
  const evidences = recoverFormulaLinks(records.map(row => row.evidence).filter(e => estimateScopeAllows(e, scope)));
  const realized = latestRealizedProducts(evidences), customers = [...new Set(realized.map(e => e.customerCode))];
  const articleCodes = [...new Set([...realized.map(e => e.articleCode), ...realized.flatMap(e => [
    ...(e.baseline?.materials || []), ...(e.historicalBaseline?.materials || []),
    ...(e.baseline?.packaging || []), ...(e.historicalBaseline?.packaging || []), ...(e.historicalPackaging?.packaging || []),
  ]).map(row => row.code)].filter(Boolean))];
  const settings = configuration?.settings;
  const [articles, headers, names, station, filling] = await Promise.all([
    readCodeRows(admin, 'ordini_prodotti_cache', 'codice_articolo', articleCodes, 'codice_articolo,costo_ultimo,prezzo_listino,unita_misura,sincronizzato_il'),
    readRowsByIds(caller, 'ordini_testate', 'codice_cliente', customers, 'id,codice_cliente,mexal_sigla,mexal_serie,mexal_numero,mexal_anno,data_ordine,stato,mexal_eliminato_il'),
    readCodeRows(admin, 'crm_classified_customers', 'codice_cliente', customers, 'codice_cliente,ragione_sociale'),
    settings?.laborRules?.station?.basis === 'historical_productivity' ? stationReader(admin, {persist: false, settings, companyCalendar}) : null,
    settings?.laborRules?.filling?.basis === 'historical_pieces' ? fillingReader(admin, {persist: false, settings, companyCalendar}) : null,
  ]);
  const eligibleHeaders = headers.filter(h => code(h.mexal_sigla) === 'OC' && Number.isSafeInteger(Number(h.mexal_numero)) && Number(h.mexal_numero) > 0);
  const lines = await readRowsByIds(caller, 'ordini_righe', 'ordine_id', eligibleHeaders.map(h => h.id), 'id,ordine_id,codice_articolo,unita_misura_oct,tipo_unita_misura_mexal,quantita,imponibile_riga,prezzo_netto,mexal_attiva,mexal_ritirata_il,riga_descrittiva,riga_spedizione');
  const articleMap = new Map(articles.map(article => [code(article.codice_articolo), article]));
  const pricedLines = lines.map(line => ({...line, unita_misura_oct: resolveOctUnitOfMeasure({explicitUnit: line.unita_misura_oct, mexalUnitType: line.tipo_unita_misura_mexal, article: articleMap.get(code(line.codice_articolo))}).unit}));
  const customerNames = new Map(names.map(row => [code(row.codice_cliente), row.ragione_sociale]));
  const rows = buildEstimateRows(realized.map(e => ({...e, customerName: customerNames.get(code(e.customerCode)) || e.customerName})), {
    configuration, today, articles: articleMap,
    stationContext: station ? {policy: configuration, history: stationHistorySummary(station)} : null,
    fillingContext: filling ? fillingPolicyContext(configuration, fillingHistorySummary(filling)) : null,
  }, eligibleHeaders, pricedLines);
  return {rows, generatedAt: new Date().toISOString(), configurationDate: current?.effective_from || null,
    valuationSource: 'Distinta e parametri formula dell’ultima produzione realizzata; costi ultimi degli articoli sincronizzati da Mexal e configurazione costi attuale. Nessun consumo consuntivo utilizzato nel preventivo.'};
}
