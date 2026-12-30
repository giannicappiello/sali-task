import test from 'node:test';
import assert from 'node:assert/strict';
import { amazonOrderDate, buildAmazonCox, verifyAmazonCox, emitAmazonCox, synchronizeAmazonCox, AMAZON_CUSTOMER_CODE, createdCoxReference, reconcileAmazonCox } from './amazon-cox.js';
import { sameFirstDecimal } from '../../shared/moneyFirstDecimal.js';

const order = { id:'order1', external_id:'123-1234567-1234567', marketplace:'IT', stato:'SHIPPED', currency:'EUR', ordered_at:'2026-10-19T08:00:00Z', fulfilled_at:'2026-10-21T22:30:00Z', gross_revenue:29.8, net_revenue:24.43 };
const customer = { codice:AMAZON_CUSTOMER_CODE, ragione_sociale:'Cliente AMAZON', cod_pagamento:4 };
const lines = [{ external_sku:'AMZ1', quantity:2, line_revenue:29.8 }];
const mappings = [{ external_sku:'AMZ1', marketplace:'IT', status:'matched', codice_mexal:'IT0060' }];
const articles = new Map([['IT0060',{ codice:'IT0060', alq_iva:'22,0' }]]);
const payload = () => buildAmazonCox(order,lines,mappings,articles,customer);
const actual = () => ({ ...payload(), numero:123, tot_documento:[[1,29.8]], tot_iva:[[1,5.37]] });

test('COX has Amazon customer, warehouse 4 and actual shipment date in Italian calendar', () => {
  const p=payload();
  assert.equal(p.sigla,'CO');assert.equal(p.cod_modulo,'X');assert.equal(p.cod_conto,AMAZON_CUSTOMER_CODE);
  assert.equal(p.id_magazzino,4);assert.deepEqual(p.id_mag_da_riga,[[1,4]]);
  assert.equal(p.data_documento,'20261022');assert.equal(p.nota[0][1],order.external_id);
  assert.deepEqual(p.prezzo,[[1,14.9]]);assert.deepEqual(p.quantita,[[1,2]]);
  assert.equal(amazonOrderDate('2026-01-01T23:30:00Z'),'20260102');
  assert.equal(amazonOrderDate('2026-06-30T22:30:00Z'),'20260701');
});
test('unshipped and partly shipped orders, unknown mappings and provisional totals cannot be exported', () => {
  for(const stato of ['UNSHIPPED','PARTIALLY_SHIPPED','CANCELED','pending','UNKNOWN']) assert.throws(()=>buildAmazonCox({...order,stato},lines,mappings,articles,customer),/spediti/);
  assert.throws(()=>buildAmazonCox({...order,fulfilled_at:null},lines,mappings,articles,customer),/Data effettiva/);
  assert.throws(()=>buildAmazonCox(order,lines,[],articles,customer),/associazione/);
  assert.throws(()=>buildAmazonCox(order,[{...lines[0],line_revenue:null}],mappings,articles,customer),/definitivo/);
  assert.throws(()=>buildAmazonCox({...order,gross_revenue:35},lines,mappings,articles,customer),/Totale righe/);
  assert.throws(()=>buildAmazonCox({...order,currency:'USD'},lines,mappings,articles,customer),/Valuta/);
  assert.throws(()=>buildAmazonCox({...order,net_revenue:null},lines,mappings,articles,customer),/IVA definitivo/);
  assert.throws(()=>buildAmazonCox(order,lines,mappings,articles,{...customer,ragione_sociale:'Altro'}),/anagrafica/i);
});
test('readback checks customer, original date, warehouse, lines, reference, gross total and VAT', () => {
  assert.deepEqual(verifyAmazonCox(actual(),payload(),order),{year:'2026',series:1,number:123,date:'20261022'});
  for(const mutation of [{id_magazzino:5},{cod_modulo:'M'},{data_documento:'20261023'},{tot_documento:[[1,30]]},{tot_iva:[[1,5.40]]},{nota:[[1,'Altro ordine']]},{id_mag_da_riga:[[1,5]]},{quantita:[[1,1]]}]) assert.throws(()=>verifyAmazonCox({...actual(),...mutation},payload(),order));
});

test('money policy matches website: ignore second decimal but reject crossing a tenth',()=>{
  for(const [a,b] of [[6203,6204],[6200,6209],[6209,6200],[0,9]]) assert.equal(sameFirstDecimal(a,b),true);
  for(const [a,b] of [[6209,6210],[6199,6200],[-1,0],[NaN,0],[Infinity,0],[1.5,1],[null,0]]) assert.equal(sameFirstDecimal(a,b),false);
  const result=verifyAmazonCox({...actual(),tot_iva:[[1,5.38]]},payload(),order);
  assert.equal(result.moneyVerification.taxDifferenceCents,1);
  assert.equal(result.moneyVerification.policy,'first_decimal');
  assert.equal(Object.hasOwn(verifyAmazonCox(actual(),payload(),order),'moneyVerification'),false);
  assert.throws(()=>verifyAmazonCox({...actual(),tot_documento:[[1,29.79]]},payload(),order),/prima cifra/);
  assert.throws(()=>verifyAmazonCox({...actual(),tot_iva:[[1,null]]},payload(),order),/prima cifra/);
});
test('lot-managed articles defer allocation to explicit FIFO preflight',()=>{
  const p=buildAmazonCox(order,lines,mappings,new Map([['IT0060',{...articles.get('IT0060'),cod_tp_lotto:'aj',gest_rich_lotto:'S'}]]),customer);
  assert.deepEqual(p.id_lotto,[]);assert.deepEqual(p.qta_lotto,[]);assert.deepEqual(p.id_mag_da_riga,[[1,4]]);
});

test('France uses verified Italian article VAT without changing Amazon gross proceeds or inventing source tax',()=>{
 const fr={...order,marketplace:'A13V1IB3VIYZZH',gross_revenue:15.99,net_revenue:13.32};
 const p=buildAmazonCox(fr,[{...lines[0],quantity:1,line_revenue:15.99}],mappings.map(m=>({...m,marketplace:fr.marketplace})),articles,customer);
 const a={...p,numero:123,tot_documento:[[1,15.99]],tot_iva:[[1,2.88]]};
 const result=verifyAmazonCox(a,p,fr);assert.equal(result.taxTreatment.amazonTaxCents,267);assert.equal(result.taxTreatment.documentTaxCents,288);assert.equal(result.moneyVerification.totalDifferenceCents,0);
 assert.equal(fr.net_revenue,13.32);assert.deepEqual(p.cod_iva,[[1,'22,0']]);
 assert.throws(()=>verifyAmazonCox({...a,cod_iva:[[1,'20']]},p,fr),/cod_iva/);
 assert.throws(()=>verifyAmazonCox({...a,tot_iva:[[1,2.67]]},p,fr),/IVA italiana/);
 assert.throws(()=>verifyAmazonCox({...a,tot_documento:[[1,16.10]]},p,fr),/tolleranza/);
 assert.throws(()=>verifyAmazonCox({...a,tot_iva:[[1,null]]},p,fr),/IVA italiana/);
});

test('a confirmed 22% decision applies only to its order and preserves original Amazon amounts',()=>{
 const imported={...order,external_id:'404-6087740-1254746',marketplace:'APJ6JRA9NG5V4',gross_revenue:31.35,net_revenue:25.91};
 const sourceLines=[{...lines[0],line_revenue:31.35}];
 const mapping=mappings.map(m=>({...m,marketplace:imported.marketplace}));
 const before=buildAmazonCox(imported,sourceLines,mapping,articles,customer);
 const actualBefore={...before,numero:123,tot_documento:[[1,31.35]],tot_iva:[[1,5.65]]};
 assert.throws(()=>verifyAmazonCox(actualBefore,before,imported),/prima cifra/);
 const confirmed={...imported,raw_summary:{cox_vat_policy:{model:'ITALIAN_ARTICLE_VAT',vat_code:'22',source:'user_confirmed',amazon_order_id:imported.external_id}}};
 const p=buildAmazonCox(confirmed,sourceLines,mapping,articles,customer);
 const result=verifyAmazonCox({...p,numero:123,tot_documento:[[1,31.35]],tot_iva:[[1,5.65]]},p,confirmed);
 assert.deepEqual(p.cod_iva,[[1,'22,0']]);assert.equal(p.prezzo[0][1],15.675);
 assert.equal(result.taxTreatment.amazonTaxCents,544);assert.equal(result.taxTreatment.documentTaxCents,565);assert.equal(result.taxTreatment.amazonOrderId,imported.external_id);assert.equal(result.taxTreatment.source,'user_confirmed');
 assert.equal(confirmed.net_revenue,25.91);assert.equal(result.moneyVerification.totalDifferenceCents,0);
 assert.throws(()=>verifyAmazonCox({...actualBefore,cod_iva:[[1,'21']]},p,confirmed),/cod_iva/);
 assert.throws(()=>verifyAmazonCox({...actualBefore,tot_iva:[[1,5.44]]},p,confirmed),/IVA italiana/);
 assert.throws(()=>verifyAmazonCox({...actualBefore,tot_documento:[[1,31.40]]},p,confirmed),/prima cifra/);
 assert.throws(()=>verifyAmazonCox({...actualBefore,tot_iva:[[1,5.70]]},p,confirmed),/prima cifra/);
 for(const change of [{amazon_order_id:'123-1234567-1234567'},{source:'amazon_tax'},{vat_code:'21'}]){
  const invalid={...confirmed,raw_summary:{cox_vat_policy:{...confirmed.raw_summary.cox_vat_policy,...change}}};
  assert.throws(()=>buildAmazonCox(invalid,sourceLines,mapping,articles,customer),/Conferma IVA italiana/);
 }
});

function fixture({timeout=false,existing=false,claimed=true,failPreflight=false,wrongTotals=false,deliveryStatus="reconciliation_required"}={}) {
  const calls=[];let created=0;
  const db={
    async rpc(name,args){calls.push({name,args});return {data:name==='crm_claim_amazon_cox_service'?(claimed?'token':null):null};},
    from(name){return {async single(){return {data:{token:'token',status:deliveryStatus}};},select(){return this;},eq(){return this;},order(){return this;},in(){return this;},limit(){return Promise.resolve({data:name==='crm_external_order_lines'?lines:failPreflight?[]:mappings});}};},
  };
  const mexal={
    async getJson(path){if(path.startsWith('/clienti'))return customer;if(path.startsWith('/articoli'))return articles.get('IT0060');return actual();},
    async calculateDocument(){return {tot_imponibile:wrongTotals?1:24.43,tot_imposta:5.37};},
    async postJson(path,p){if(path.includes('/ricerca'))return {dati:existing||created?[{...actual(),nota:p.filtri.find(f=>f.campo==='nota').valore}]:[]};created++;if(timeout)throw new Error('Timeout');return {numero:123,serie:1};},
  };
  return {db,calls,mexal,get created(){return created;}};
}
test('new COX saves its verified reference; existing COX is linked without POST',async()=>{
  for(const existing of [false,true]){
    const f=fixture({existing});const r=await emitAmazonCox({db:f.db,connection:{id:'conn'},order,clientForYear:y=>{assert.equal(y,'2026');return f.mexal;}});
    assert.equal(r.status,'emitted');assert.equal(f.created,existing?0:1);
    assert.equal(f.calls.at(-1).args.p_reference.number,123);
  }
});

test('a refund COX with the same order number cannot shadow or duplicate the sale',async()=>{
 const f=fixture({existing:true}),original=f.mexal.postJson;
 f.mexal.postJson=async(path,p)=>{
  if(path.includes('/ricerca'))return {dati:[{...actual(),nota:[[1,order.external_id]]},{...actual(),numero:999,nota:[[1,order.external_id+' RESO:abcdef']]}]};
  return original(path,p);
 };
 const result=await emitAmazonCox({db:f.db,connection:{id:'conn'},order,clientForYear:()=>f.mexal});
 assert.equal(result.status,'emitted');assert.equal(result.reference.number,123);assert.equal(f.created,0);
});

test('rounding passes preflight and readback with an audit, real VAT differences block before POST',async()=>{
  const roundedOrder={...order,gross_revenue:44.56,net_revenue:36.53};
  const f=fixture();
  const roundedLines=[{external_sku:'AMZ1',quantity:1,line_revenue:44.56}];
  const baseFrom=f.db.from;
  f.db.from=name=>name==='crm_external_order_lines'?{select(){return this;},eq(){return this;},order(){return this;},limit:async()=>({data:roundedLines})}:baseFrom(name);
  const doc=buildAmazonCox(roundedOrder,roundedLines,mappings,articles,customer);
  const get=f.mexal.getJson;
  f.mexal.getJson=async path=>path.includes('/CO+')?{...doc,numero:123,tot_documento:[[1,44.56]],tot_iva:[[1,8.04]]}:get(path);
  f.mexal.calculateDocument=async()=>({tot_imponibile:36.52,tot_imposta:8.04});
  const r=await emitAmazonCox({db:f.db,connection:{id:'conn'},order:roundedOrder,clientForYear:()=>f.mexal});
  assert.equal(r.status,'emitted');assert.equal(f.created,1);assert.equal(r.reference.moneyVerification.taxDifferenceCents,1);
  assert.equal(f.calls.at(-1).args.p_reference.moneyVerification.sourceTaxCents,803);
  assert.deepEqual(doc.prezzo,[[1,44.56]]);
  const blocked=fixture();
  blocked.mexal.calculateDocument=async()=>({tot_imponibile:10.82,tot_imposta:2.38});
  const bad=await emitAmazonCox({db:blocked.db,connection:{id:'conn'},order,clientForYear:()=>blocked.mexal});
  assert.equal(bad.status,'blocked');assert.equal(blocked.created,0);
});

test('N41 exports net proceeds, excludes Amazon collected tax and verifies the fiscal code on readback',async()=>{
  const mpf={...order,gross_revenue:13.2,net_revenue:12.21,raw_summary:{tax_collection:{model:'MARKETPLACE_FACILITATOR',vat_code:'N41',source:'user_confirmed'}}};
  const mpfLines=[{external_sku:'AMZ1',quantity:1,line_revenue:13.2}];
  const doc=buildAmazonCox(mpf,mpfLines,mappings,articles,customer);
  assert.deepEqual(doc.prezzo,[[1,12.21]]);assert.deepEqual(doc.cod_iva,[[1,'N41']]);assert.equal(doc.acconto_pagato,12.21);
  const readback={...doc,numero:99,tot_documento:[[1,12.21]],tot_iva:[[1,0]]};
  const ref=verifyAmazonCox(readback,doc,mpf);
  assert.equal(ref.taxTreatment.amazonCollectedTaxCents,99);assert.equal(ref.taxTreatment.documentTotalCents,1221);
  assert.throws(()=>verifyAmazonCox({...readback,cod_iva:[[1,'22']]},doc,mpf),/cod_iva/);
  assert.throws(()=>verifyAmazonCox({...readback,tot_documento:[[1,13.2]]},doc,mpf),/prima cifra/);
  assert.equal(verifyAmazonCox({...readback,cod_iva:[[1,'N41,0']],tot_iva:[]},doc,mpf).taxTreatment.documentTotalCents,1221);
  assert.throws(()=>verifyAmazonCox({...readback,cod_iva:[[1,'N410']],tot_iva:[]},doc,mpf),/cod_iva/);
  assert.throws(()=>verifyAmazonCox({...actual(),tot_iva:[]},payload(),order),/prima cifra/);
});
test('timeout is persisted as reconciliation required, and an existing claim is never retried',async()=>{
  const f=fixture({timeout:true});const r=await emitAmazonCox({db:f.db,connection:{id:'conn'},order,clientForYear:()=>f.mexal});
  assert.equal(r.status,'reconciliation_required');assert.equal(f.created,1);assert.equal(f.calls.at(-1).args.p_status,'reconciliation_required');
  const locked=fixture({claimed:false});assert.equal((await emitAmazonCox({db:locked.db,connection:{id:'conn'},order,clientForYear:()=>{throw new Error('Must not connect');}})).status,'skipped');
});
test('missing mappings and wrong preventive totals block all document writes',async()=>{
  for(const opts of [{failPreflight:true},{wrongTotals:true}]){
    const f=fixture(opts);const r=await emitAmazonCox({db:f.db,connection:{id:'conn'},order,clientForYear:()=>f.mexal});
    assert.equal(r.status,'blocked');assert.equal(f.created,0);
  }
});
test('cutoff is mandatory and old orders are skipped while scan advances',async()=>{
  await assert.rejects(synchronizeAmazonCox({db:{},connection:{}}),/data iniziale/);
  let updated;
  const db={from(){return {select(){return this;},eq(){return this;},ilike(){return this;},in(){return this;},order(){return this;},gt(){return this;},gte(){return this;},not(){return this;},limit(){return Promise.resolve({data:[{...order,id:'1',fulfilled_at:'2026-10-20T10:00:00Z'},{...order,id:'2',fulfilled_at:'2026-10-19T10:00:00Z'},{...order,id:'3'}]});},update(v){updated=v;return this;},then(resolve){return Promise.resolve({data:null}).then(resolve);}};}};
  const result=await synchronizeAmazonCox({db,connection:{id:'conn',amazon_cox_from:'2026-10-21',amazon_cox_state:{phase:'emit'}}});
  assert.equal(result.hasMore,true);assert.deepEqual(updated.amazon_cox_state,{active:true,phase:'emit',after:'2'});assert.equal(result.results.length,0);
});

test('COX reference supports body arrays and HTTP Location, rejects unrelated document keys',()=>{
 assert.deepEqual(createdCoxReference({dati:[{numero:2719,serie:1}]}),{number:2719,series:1});
 assert.deepEqual(createdCoxReference({mexalHttpResponse:{headers:{location:'/webapi/risorse/documenti/movimenti-magazzino/CO%2B1%2B2719%2B501.02156'}}}),{number:2719,series:1});
 assert.equal(createdCoxReference({mexalHttpResponse:{headers:{location:'/documenti/movimenti-magazzino/OC+1+2719+501.02156'}}}),null);
});
test('uncertain COX is recovered by verified readback without any document creation',async()=>{
 const f=fixture({existing:true});
 const result=await reconcileAmazonCox({db:f.db,connection:{id:'conn'},order,clientForYear:()=>f.mexal});
 assert.equal(result.status,'emitted');assert.equal(result.reference.number,123);assert.equal(f.created,0);
 assert.equal(f.calls.at(-1).args.p_status,'emitted');
});
test('missing or different uncertain documents stay unresolved and cannot be re-emitted',async()=>{
 for(const existing of [false,true]) {
  const f=fixture({existing});
  if(existing){const get=f.mexal.getJson;f.mexal.getJson=async path=>path.includes('/CO+')?{...actual(),tot_documento:[[1,999]]}:get(path);}
  const result=await reconcileAmazonCox({db:f.db,connection:{id:'conn'},order,clientForYear:()=>f.mexal});
  assert.equal(result.status,'reconciliation_required');assert.equal(f.created,0);assert.equal(f.calls.length,0);
 }
 const f=fixture({deliveryStatus:'processing'});
 assert.equal((await reconcileAmazonCox({db:f.db,connection:{id:'conn'},order,clientForYear:()=>{throw new Error('Do not read active document');}})).status,'skipped');
});

test('recovery phase advances its own cursor then emission starts separately',async()=>{
 let saved,queried;
 const db={from(){ const q={select(){return q;},eq(field,value){if(field==='cox_status') queried=value;return q;},order(){return q;},gt(){return q;},ilike(){return q;},in(){return q;},gte(){return q;},not(){return q;},limit(){return Promise.resolve({data:[]});},update(value){saved=value;return q;},then(resolve){return Promise.resolve({data:null}).then(resolve);}};return q;}};
 const result=await synchronizeAmazonCox({db,connection:{id:'conn',amazon_cox_from:'2026-10-21'}});
 assert.equal(queried,'reconciliation_required');assert.equal(result.hasMore,true);
 assert.deepEqual(saved.amazon_cox_state,{active:true,phase:'emit'});
 const emitted=await synchronizeAmazonCox({db,connection:{id:'conn',amazon_cox_from:'2026-10-21',amazon_cox_state:{phase:'emit'}}});
 assert.equal(emitted.hasMore,false);assert.deepEqual(saved.amazon_cox_state,{});
});
test('legacy COX notes remain verifiable after the new number-first format',()=>{
 assert.equal(verifyAmazonCox({...actual(),nota:[[1,'Ordine Amazon '+order.external_id]]},payload(),order).number,123);
});
