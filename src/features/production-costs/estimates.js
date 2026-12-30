import {calculateRecord, number, sumKnown} from './cost-engine.js';
import {materialBaseline, materialCode} from './material-baseline.js';
import {packagingBaseline} from './packaging-evidence.js';
import {conclusionDate} from './summary-totals.js';
import {normalizeTableText, stableSortTableRows} from '../../components/tableColumnControls.js';

const code = materialCode;
export const estimateUnit = value => ['KG','KGS'].includes(code(value)) ? 'KG' : ['PZ','PCS','PEZZI'].includes(code(value)) ? 'PZ' : null;
const identity = (customer, article, unit) => JSON.stringify([code(customer), code(article), unit]);
const complete = e => (e.works || []).some(w => w.state !== 'Annullato') && (e.works || []).filter(w => w.state !== 'Annullato').every(w => w.state === 'Terminato' && w.end);

export function latestRealizedProducts(evidences) {
  const products = new Map();
  for (const e of evidences) {
    const unit = estimateUnit(e.unit);
    if (!unit || !e.customerCode || !e.articleCode || !complete(e)) continue;
    const key = identity(e.customerCode, e.articleCode, unit), previous = products.get(key);
    if (!previous || String(conclusionDate(e.works)).localeCompare(String(conclusionDate(previous.works))) > 0 ||
      conclusionDate(e.works) === conclusionDate(previous.works) && Number(e.id) > Number(previous.id)) products.set(key, e);
  }
  return [...products.values()];
}

export function latestOrderPrices(headers, lines) {
  // Imported, already-issued Mexal orders may retain Workspace's default
  // "bozza" status. A real positive Mexal number establishes the issued OC;
  // local unsent drafts have no such reference and remain excluded.
  const byHeader = new Map(headers.filter(h => code(h.mexal_sigla) === 'OC' && Number.isSafeInteger(Number(h.mexal_numero)) && Number(h.mexal_numero) > 0 &&
    !['ANNULLATO','ANNULLATA','CANCELLED'].includes(code(h.stato))).map(h => [String(h.id), h]));
  const groups = new Map();
  for (const line of lines) {
    const header = byHeader.get(String(line.ordine_id)), unit = estimateUnit(line.unita_misura_oct);
    // Whole-document archival preserves its last issued prices. Individually
    // removed lines must not become eligible again when that OC is archived.
    const retiredWithOrder = header?.mexal_eliminato_il && line.mexal_ritirata_il &&
      Number.isFinite(Date.parse(header.mexal_eliminato_il)) && Date.parse(header.mexal_eliminato_il) === Date.parse(line.mexal_ritirata_il);
    if (!header || !unit || line.mexal_attiva === false && !retiredWithOrder || line.riga_descrittiva || line.riga_spedizione || !(number(line.quantita) > 0)) continue;
    const key = identity(header.codice_cliente, line.codice_articolo, unit);
    const candidate = groups.get(key), stamp = [String(header.data_ordine || ''), Number(header.mexal_anno) || 0, Number(header.mexal_numero), String(header.id)];
    const compare = candidate ? stamp.reduce((result, value, i) => result || (typeof value === 'number' ? value - candidate.stamp[i] : value.localeCompare(candidate.stamp[i])), 0) : 1;
    if (compare < 0) continue;
    const group = compare > 0 ? {stamp, header, lines: []} : candidate;
    group.lines.push(line); groups.set(key, group);
  }
  return new Map([...groups].map(([key, group]) => {
    const quantity = group.lines.reduce((sum, line) => sum + Number(line.quantita), 0);
    const amount = sumKnown(group.lines.map(line => number(line.imponibile_riga) ?? (number(line.prezzo_netto) == null ? null : Number(line.prezzo_netto) * Number(line.quantita))));
    return [key, {price: amount == null ? null : amount / quantity, date: group.header.data_ordine,
      reference: [group.header.mexal_sigla, group.header.mexal_serie, group.header.mexal_numero].join('/'), archived: Boolean(group.header.mexal_eliminato_il)}];
  }));
}

// Revalue formula quantities, never copy actual consumption or historic money.
export function estimateProduct(evidence, {configuration, articles, stationContext = null, fillingContext = null, today}) {
  const baseline = evidence.baseline || evidence.historicalBaseline;
  const quantity = number(baseline?.quantity) ?? number(evidence.quantity);
  const issues = [];
  if (!baseline || !(quantity > 0) || !configuration?.settings) return {cost: null, quantity, issues: ['Distinta, quantità base o configurazione costi non disponibili.']};
  const revalue = rows => rows.map(row => {
    const article = articles.get(code(row.code)), unitCost = number(article?.costo_ultimo);
    if (unitCost === null || unitCost < 0) issues.push(`Costo aggiornato non disponibile: ${row.code}.`);
    return {...row, unitCost: unitCost != null && unitCost >= 0 ? unitCost : null};
  });
  const materials = revalue(materialBaseline(evidence).rows), packaging = revalue(packagingBaseline(evidence).rows);
  const timing = baseline.plannedTiming || evidence.plannedTimingRecovery?.timing || evidence.plannedTiming;
  if (!materials.length) issues.push('Distinta materie prime non disponibile.');
  if (!timing?.operations?.length) issues.push('Tempi preventivi formula non disponibili.');
  const fresh = {...evidence, date: today, works: [], operations: [], bulkSl: [], productSl: [], historicalBaseline: null,
    historicalMaterials: [], historicalPackaging: null, historicalProductConsumption: [], historicalProductSl: [], plannedTimingRecovery: null,
    baseline: {...baseline, quantity, capturedAt: today, materials, packaging, stationObjectives: [], plannedTiming: timing}, plannedTiming: timing};
  const calculated = calculateRecord(fresh, configuration, {}, {}, `${today}T12:00:00`, stationContext, fillingContext);
  const total = sumKnown([calculated.plannedTotal, calculated.plannedObjective, calculated.plannedPieceMargin]);
  if (total == null) issues.push('Costi lavorazioni, lavaggi o margini incompleti: verificare formula e impostazioni.');
  const cost = issues.length || total == null ? null : total / quantity;
  const materialRows = (rows, kind) => rows.map(row => ({code:row.code,description:row.description || '',unit:row.unit || '',quantity:number(row.quantity),unitCost:number(row.unitCost),
    amount:number(row.quantity) === null || Number(row.quantity)<0 || number(row.unitCost) === null ? null : Number(row.quantity)*Number(row.unitCost),kind}));
  const phases = calculated.phases.map(p => ({phase:p.phase,machine:p.machine?.code || p.machine?.name || String(p.machineId),hours:p.plannedHours,
    personHours:p.plannedCostPersonHours,pieces:p.plannedLaborPieces,laborUnitCost:p.laborUnitCost,
    laborTurns:p.phase==='Semilavorato'?p.plannedTurns:null,
    laborPerTurn:p.phase==='Semilavorato'&&p.plannedTurns>0&&p.plannedLabor!=null?p.plannedLabor/p.plannedTurns:null,
    hourlyRate:p.plannedCostPersonHours>0 && p.plannedLabor!=null?p.plannedLabor/p.plannedCostPersonHours:number(configuration.settings.laborHourly),
    laborIncluded:p.laborIncludedInFilling,labor:p.plannedLabor,washes:p.plannedWashes,washRate:number(p.machine?.washCost),wash:p.plannedWash,
    objectiveTurns:p.formulaObjectiveTurns,objectiveRate:p.objectivePerTurn,objective:p.plannedGain}));
  const pieces = sumKnown(phases.filter(p=>p.phase==='Confezionamento').map(p=>p.pieces));
  const margins = phases.some(p=>p.phase==='Confezionamento') ? ['filling',...(calculated.hasCartoning?['cartoning']:[])].map(key=>({kind:key,rate:calculated.pieceMarginRates[key],quantity:pieces,
    amount:pieces==null||calculated.pieceMarginRates[key]==null?null:pieces*calculated.pieceMarginRates[key]})) : [];
  const detail = {materials:[...materialRows(calculated.plannedMaterialRows,'Materie prime'),...materialRows(calculated.plannedPackaging,'Packaging')],phases,margins,
    materialCost:calculated.plannedMaterialCost,packagingCost:calculated.plannedPackagingCost,labor:calculated.plannedLabor,wash:calculated.plannedWash,
    subtotal:calculated.plannedTotal,stationMargin:calculated.plannedObjective,pieceMargin:calculated.plannedPieceMargin,total:cost==null?null:total,
    configurationDate:configuration.effective_from || null,valuationDate:today};
  return {cost, quantity, detail, issues: [...new Set(issues)], formulaRevision: evidence.formulaRevision};
}

export function buildEstimateRows(evidences, context, headers, lines) {
  const prices = latestOrderPrices(headers, lines);
  return latestRealizedProducts(evidences).map(e => {
    const unit = estimateUnit(e.unit), id = identity(e.customerCode, e.articleCode, unit);
    const estimate = estimateProduct(e, context), order = prices.get(id);
    const article = context.articles.get(code(e.articleCode));
    const listedPrice = number(article?.prezzo_listino);
    const catalogPrice = estimateUnit(article?.unita_misura) === unit && listedPrice!=null && listedPrice>=0 ? listedPrice : null;
    const price = order ? order.price : catalogPrice;
    return {id, customerCode: e.customerCode, customer: e.customerName || e.customerCode, articleCode: e.articleCode,
      description: e.articleName || e.description || '', unit, cost: estimate.cost, price,
      difference: estimate.cost == null || price == null ? null : Math.round((price - estimate.cost) * 1e6) / 1e6,
      orderReference: order?.reference || '', orderDate: order?.date || null, orderArchived: order?.archived || false, quantity: estimate.quantity,
      sourceProduction: e.orderNumber, formulaRevision: estimate.formulaRevision, detail:estimate.detail || null, priceSource:order?'oc':catalogPrice!=null?'article':null,
      issues: [...estimate.issues, ...(!order && catalogPrice==null ? ['OC e prezzo anagrafica articolo Mexal non disponibili per questa unità.'] : order && price == null ? ['Prezzo netto dell’ultimo OC non disponibile.'] : [])]};
  });
}

export const estimateColumns = ['customer','articleCode','description','cost','price','difference'];
const display = value => typeof value === 'number' ? `${value.toLocaleString('it-IT', {minimumFractionDigits: 4, maximumFractionDigits: 6})} €` : value ?? 'Non disponibile';
export function filterEstimates(rows, {search = '', customer = '', filters = {}, sort = 'customer', direction = 'asc'} = {}) {
  const words = normalizeTableText(search).split(' ').filter(Boolean);
  const filtered = rows.filter(row => (!customer || row.customerCode === customer) &&
    words.every(word => normalizeTableText([row.customer, row.customerCode, row.articleCode, row.description, row.orderReference, row.orderDate, row.unit, display(row.cost), display(row.price), display(row.difference)].join(' ')).includes(word)) &&
    estimateColumns.every(key => normalizeTableText(key === 'customer' ? `${row.customer} ${row.customerCode}` : key === 'price' ? `${display(row.price)} ${row.orderReference}` : display(row[key])).includes(normalizeTableText(filters[key] || ''))));
  return stableSortTableRows(filtered, row => row[sort], direction);
}
export function estimateProfitability(rows) {
  const comparable = rows.filter(row => row.difference != null);
  const sum = unit => {const items = comparable.filter(row => !unit || row.unit === unit); return items.length ? items.reduce((total, row) => total + row.difference, 0) : rows.some(row => !unit || row.unit === unit) ? null : 0;};
  return {total: sum(), bulk: sum('KG'), finished: sum('PZ'), comparable: comparable.length, excluded: rows.length - comparable.length};
}
