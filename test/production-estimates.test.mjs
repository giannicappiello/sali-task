import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultSettings} from '../src/features/production-costs/cost-engine.js';
import {estimateProduct, latestRealizedProducts, latestOrderPrices, buildEstimateRows, filterEstimates, estimateProfitability} from '../src/features/production-costs/estimates.js';
import {readProductionEstimates} from '../server/production-estimates.js';

const calendar = {shifts: [{days: [0,1,2,3,4,5,6], start: '08:00', end: '16:00', breakMinutes: 0}], closures: []};
const settings = {...defaultSettings(), shifts: calendar.shifts, laborHourly: 10, mixingOperatorsCount: 2,
  pieceMargins: {filling: .05, cartoning: .03}, laborRules: {filling: {basis: 'historical_pieces'}},
  machines: [{id: 1, type: 'Miscelatore', washCost: 0, gainPerShift: 100}, {id: 2, washCost: 0}, {id: 3, washCost: 0}]};
export const estimateFixture = (finished = false) => ({id: 1, customerCode: 'C1', customerName: 'Cliente Alfa', articleCode: finished ? 'PF1' : 'SL1', articleName: 'Prodotto prova', unit: finished ? 'PZ' : 'KG', quantity: finished ? 1000 : 100,
  works: [{id: 1, phase: 'Semilavorato', machineId: 1, state: 'Terminato', start: '2026-12-01T08:00:00', end: '2026-12-01T16:00:00', goodQuantity: 80}],
  baseline: {quantity: finished ? 1000 : 100, bulkQuantity: 100, materials: [{code: 'MP1', quantity: 100, unit: 'KG', unitCost: 999}],
    packaging: finished ? [{code: 'FL1', quantity: 1000, unitCost: 999}, {code: 'AS1', description: 'Astuccio', unit: 'PZ', quantity: 1000, unitCost: 999}] : [],
    plannedTiming: {calendar, formulaVersionId: 1, productionHours: 8, source: 'Formula', operations: [
      {type: 'Production', impiantoId: 1, lotCount: 1, durationMinutes: 480, operators: 2},
      ...(finished ? [{type: 'Packaging', impiantoId: 2, lotCount: 1, durationMinutes: 480, operators: 2}, {type: 'Cartoning', impiantoId: 3, lotCount: 1, durationMinutes: 480, operators: 2}] : []),
    ]}}, bulkSl: [{materials: [{code: 'MP1', quantity: 90000, unitCost: 90000}]}], productSl: [{materials: [{code: 'SL1', quantity: 99999, unitCost: 99999}]}]});
export const estimateContext = () => ({configuration: {settings}, today: '2026-12-20', articles: new Map([['MP1', {costo_ultimo: 2}], ['FL1', {costo_ultimo: .2}], ['AS1', {costo_ultimo: .1}]]), fillingContext: {history: {productivity: 1000, packagingOperatorsCount: 2}}});

test('preventivo semilavorato: MP aggiornate, manodopera, margine per turno, €/kg previsti', () => {
  const source = estimateFixture(), before = structuredClone(source), result = estimateProduct(source, estimateContext());
  assert.equal(result.cost, 4.6); // (100*2 + 2*8*10 + 100*1) / 100
  assert.deepEqual(result.issues, []); assert.deepEqual(source, before);
});
test('finito: MP e packaging aggiornati, filling medio una volta, entrambi i margini, €/pz previsti', () => {
  const source = estimateFixture(true), result = estimateProduct(source, estimateContext());
  assert.equal(result.cost, 1); // (200 + 300 + 160 + 160 + 100 + 80) / 1000
  assert.deepEqual(result.issues, []);
});

test('dettaglio preventivo riconcilia distinta, fasi, margini e costo unitario senza consumi consuntivi',()=>{
 for(const finished of [false,true]){
  const result=estimateProduct(estimateFixture(finished),estimateContext()),d=result.detail;
  const sum=rows=>rows.reduce((total,row)=>total+row.amount,0);
  assert.equal(sum(d.materials.filter(row=>row.kind==='Materie prime')),d.materialCost);
  assert.equal(sum(d.materials.filter(row=>row.kind==='Packaging')),d.packagingCost);
  assert.equal(d.phases.reduce((total,p)=>total+p.labor,0),d.labor);
  assert.equal(d.phases.reduce((total,p)=>total+p.wash,0),d.wash);
  assert.equal(d.phases.filter(p=>p.phase==='Semilavorato').reduce((total,p)=>total+p.objective,0),d.stationMargin);
  assert.equal(sum(d.margins),d.pieceMargin);
  assert.equal(d.subtotal+d.stationMargin+d.pieceMargin,d.total);
  assert.equal(d.total/result.quantity,result.cost);
  assert.deepEqual(d.materials.map(m=>m.quantity),finished?[100,1000,1000]:[100]);
  assert.deepEqual(d.margins.map(m=>m.kind),finished?['filling','cartoning']:[]);
  assert.equal('works' in d,false);assert.equal('configuration' in d,false);
 }
 const incomplete=estimateContext();incomplete.articles.delete('MP1');
 const missing=estimateProduct(estimateFixture(),incomplete);assert.equal(missing.cost,null);assert.equal(missing.detail.total,null);assert.equal(missing.detail.materials[0].amount,null);
});

test('senza OC usa il prezzo anagrafica Mexal nella stessa unità, mantenendo la precedenza degli OC',()=>{
 const context=estimateContext();context.articles.set('SL1',{unita_misura:'KG',prezzo_listino:8});
 const build=(headers=[],lines=[])=>buildEstimateRows([estimateFixture()],context,headers,lines)[0];
 assert.equal(build().price,8);assert.equal(build().priceSource,'article');assert.equal(build().difference,3.4);
 assert.equal(build([header('1','2026-12-01')],[line('1')]).price,7);
 assert.equal(build([header('1','2026-12-01')],[line('1',{prezzo_netto:0})]).price,0);
 assert.equal(build([header('1','2026-12-01')],[line('1',{prezzo_netto:null})]).price,null);
 context.articles.set('SL1',{unita_misura:'PZ',prezzo_listino:8});assert.equal(build().price,null);
 context.articles.set('SL1',{unita_misura:'KG',prezzo_listino:0});assert.equal(build().price,0);
 for(const price of [null,-1]){context.articles.set('SL1',{unita_misura:'KG',prezzo_listino:price});assert.equal(build().price,null);}
});

test('preventivi ricalcolati con nuovi target e costi correnti anche su formule storiche congelate', () => {
  const context = estimateContext();
  context.configuration = {apply_to_history:false,settings:{...settings,laborHourly:20,
    pieceMargins:{filling:.1,cartoning:.05},machines:settings.machines.map(m=>({...m,gainPerShift:200}))}};
  for (const [finished, expected] of [[false,7.2],[true,1.49]]) {
    const source=estimateFixture(finished);
    source.baseline.stationObjectives=[{machineId:1,gainPerShift:9999}];
    const before=structuredClone(source);
    assert.equal(estimateProduct(source,context).cost,expected);
    assert.deepEqual(source,before);
  }
});
test('prezzi o lavorazioni mancanti non producono un preventivo parziale spacciato per completo', () => {
  const context = estimateContext(); context.articles.delete('MP1');
  assert.equal(estimateProduct(estimateFixture(), context).cost, null);
  const missingLabor = estimateContext(); missingLabor.configuration = {settings: {...settings, laborHourly: null}};
  assert.equal(estimateProduct(estimateFixture(), missingLabor).cost, null);
  const zeroPrice = estimateContext(); zeroPrice.articles.set('MP1', {costo_ultimo: 0});
  assert.equal(estimateProduct(estimateFixture(), zeroPrice).cost, 2.6);
});
test('una riga per cliente/prodotto/unità, solo realizzati e ultima chiusura', () => {
  const old = estimateFixture(), current = {...estimateFixture(), id: 2, works: [{...old.works[0], end: '2026-12-02T16:00:00'}]};
  const other = {...old, customerCode: 'C2'}, open = {...old, articleCode: 'OPEN', works: [{state: 'InProduzione'}]};
  assert.deepEqual(latestRealizedProducts([current, old, other, open]).map(e => [e.customerCode, e.id]), [['C1',2],['C2',1]]);
});
const header = (id, day, extra = {}) => ({id, codice_cliente: 'C1', mexal_sigla: 'OC', mexal_serie: 2, mexal_numero: Number(id), data_ordine: day, stato: 'evaso', ...extra});
const line = (orderId, extra = {}) => ({id: `${orderId}-1`, ordine_id: orderId, codice_articolo: 'SL1', unita_misura_oct: 'KG', quantita: 10, prezzo_netto: 7, ...extra});
test('ultimo OC esatto per cliente e unità, sconti netti, righe ripetute ponderate e bozze senza OC escluse', () => {
  const prices = latestOrderPrices([header('1','2026-12-01'), header('2','2026-12-10'), header('3','2026-12-19',{stato:'bozza',mexal_numero:null}), header('4','2026-12-20',{codice_cliente:'C2'})],
    [line('1'), line('2',{imponibile_riga:50}), line('2',{id:'2-2',quantita:30,imponibile_riga:150}), line('3',{prezzo_netto:99}), line('4',{prezzo_netto:88})]);
  assert.equal(prices.get(JSON.stringify(['C1','SL1','KG'])).price, 5);
  assert.equal(prices.get(JSON.stringify(['C1','SL1','KG'])).reference, 'OC/2/2');
  assert.equal(prices.get(JSON.stringify(['C2','SL1','KG'])).price, 88);
  assert.equal(prices.has(JSON.stringify(['C1','SL1','PZ'])), false);
});
test('OC Mexal emessi importati come bozza: usa l’ultimo numero reale, non esclude il prezzo', () => {
  const prices=latestOrderPrices([
    header('1','2026-07-22',{stato:'bozza',mexal_numero:273}),
    header('2','2026-11-24',{stato:'bozza',mexal_numero:673}),
    header('3','2026-12-20',{stato:'bozza',mexal_numero:null}),
    header('4','2026-12-21',{stato:'bozza',mexal_numero:0}),
    header('5','2026-12-22',{stato:'annullato',mexal_numero:700}),
  ],[line('1',{quantita:4000,prezzo_netto:.66,imponibile_riga:2640}),line('2',{quantita:4000,prezzo_netto:.58,imponibile_riga:2320}),line('3'),line('4'),line('5')]);
  const latest=prices.get(JSON.stringify(['C1','SL1','KG']));
  assert.equal(latest.price,.58);assert.equal(latest.reference,'OC/2/673');
});
test('prezzi OC archiviati conservati; righe rimosse prima dell’archiviazione escluse', () => {
  const archived = '2026-12-05T02:16:39.401260Z';
  const headers = [header('1','2026-08-03',{mexal_eliminato_il:archived,stato:'bozza',mexal_numero:410})];
  const key = JSON.stringify(['C1','SL1','KG']);
  const retained = line('1',{mexal_attiva:false,mexal_ritirata_il:archived,prezzo_netto:1.49});
  const prices = latestOrderPrices(headers,[retained,line('1',{mexal_attiva:false,mexal_ritirata_il:'2026-12-01T00:00:00Z',prezzo_netto:99})]);
  assert.equal(prices.get(key).price,1.49);
  assert.equal(prices.get(key).archived,true);
  assert.equal(latestOrderPrices(headers,[{...retained,mexal_ritirata_il:null}]).size,0);
  assert.equal(latestOrderPrices([{...headers[0],stato:'annullato'}],[retained]).size,0);
});

test('zero è un prezzo; prezzo assente sull’ultimo OC non ripiega su vecchi prezzi', () => {
  const headers = [header('1','2026-12-01'), header('2','2026-12-02')], key = JSON.stringify(['C1','SL1','KG']);
  assert.equal(latestOrderPrices(headers, [line('1'),line('2',{prezzo_netto:null})]).get(key).price, null);
  assert.equal(latestOrderPrices(headers, [line('1'),line('2',{prezzo_netto:0})]).get(key).price, 0);
});
test('filtri globali e per colonna precedono ordinamento e KPI, con null esclusi e negativi inclusi', () => {
  const rows = buildEstimateRows([estimateFixture(), {...estimateFixture(),customerCode:'C2',customerName:'Beta'}], estimateContext(), [header('1','2026-12-01')], [line('1')]);
  assert.equal(rows[0].difference, 2.4);
  assert.equal(estimateProfitability(rows).excluded, 1);
  assert.equal(estimateProfitability(filterEstimates(rows,{customer:'C2'})).total, null);
  assert.equal(estimateProfitability(filterEstimates(rows,{search:'alfa sl1',filters:{price:'7'}})).total, 2.4);
  const ordered = filterEstimates([{...rows[0],cost:10},{...rows[1],cost:2}],{sort:'cost'});
  assert.deepEqual(ordered.map(r=>r.cost), [2,10]);
  assert.equal(estimateProfitability([{unit:'PZ',difference:-3},{unit:'PZ',difference:1},{unit:'KG',difference:2}]).finished,-2);
});
test('gli account cliente non accedono al preventivo interno né con ambito ereditato', async () => {
  for (const scope of [{mode:'cliente'},{mode:'all',customer_codes:['C1']}]) await assert.rejects(readProductionEstimates({scope}), {status:403});
});
