import test from 'node:test';
import assert from 'node:assert/strict';
import {readProductionEstimates} from './production-estimates.js';
import {handleProductionCosts} from './production-costs.js';

function client(tables, calls) {
  return {rpc: async name => {
    assert.equal(name, 'workspace_company_calendar_data');
    return {data: {versions: [{}], exceptions: [], closures: []}};
  }, from(table) {
    let rows = [...(tables[table] || [])];
    const query = {select: () => query, in: (column, values) => {rows = rows.filter(row => values.includes(row[column])); return query;},
      order: column => {if (['ordini_prodotti_cache','crm_classified_customers'].includes(table)) assert.notEqual(column, 'id'); return query;},
      range: async (start, end) => {calls.push({table,start}); return {data: rows.slice(start,end+1)};}};
    return query;
  }};
}
test('endpoint Preventivi: permesso dedicato, sola lettura, paginazione completa, prezzi caller e nessuno snapshot esposto', async () => {
  const calls = [];
  const records = Array.from({length: 1002}, (_, i) => ({mes_order_id: i + 1, evidence: {id: i + 1, customerCode: 'C1', customerName: 'Alfa', articleCode: `P${i}`, unit: 'KG', quantity: 100,
    works: [{state: 'Terminato', end: '2026-12-01T16:00:00'}], baseline: {quantity:100,materials:[{code:'MP1',quantity:1,unitCost:999}]}}}));
  const admin = client({production_cost_records: records, production_cost_configurations: [{effective_from:'2026-01-01',settings:{laborRules:{}}}],
    ordini_prodotti_cache:[{codice_articolo:'MP1',costo_ultimo:2},{codice_articolo:'P0',unita_misura:'KG',prezzo_listino:99},{codice_articolo:'P1',unita_misura:'KG',prezzo_listino:4.2}],crm_classified_customers:[{codice_cliente:'C1',ragione_sociale:'Nome corrente'}]}, calls);
  const archived = '2026-12-15T10:00:00Z';
  const caller = client({ordini_testate:[{id:'OC1',codice_cliente:'C1',mexal_sigla:'OC',mexal_serie:2,mexal_numero:1,stato:'bozza',data_ordine:'2026-12-10',mexal_eliminato_il:archived}],
    ordini_righe:[{id:'L1',ordine_id:'OC1',codice_articolo:'P0',tipo_unita_misura_mexal:'1',quantita:10,prezzo_netto:3,mexal_attiva:false,mexal_ritirata_il:archived}]}, calls);
  let authorized = false;
  const result = await handleProductionCosts({}, {operation:'estimates'}, {sessionFactory: async (_req, screen, write) => {
    assert.equal(screen,'produzione.preventivi'); assert.equal(write,false); authorized = true;
    return {admin,caller,scope:{mode:'tutti'},profile:{id:'U'}};
  }});
  assert.equal(authorized,true); assert.equal(result.rows.length,1002);
  assert.deepEqual(calls.filter(call=>call.table==='production_cost_records').map(call=>call.start),[0,500,1000]);
  const first = result.rows.find(row=>row.articleCode==='P0');
  assert.equal(first.price,3); assert.equal(first.orderArchived,true); assert.equal(first.customer,'Nome corrente');
  assert.equal(first.priceSource,'oc');
  const catalog=result.rows.find(row=>row.articleCode==='P1');assert.equal(catalog.price,4.2);assert.equal(catalog.priceSource,'article');
  assert.equal(first.cost,null,'tempi mancanti non sono sostituiti dai costi storici o da zero');
  assert.equal('evidence' in first,false); assert.equal('configuration' in result,false);
});
test('permessi cliente negati prima di interrogare i dati', async () => {
  await assert.rejects(readProductionEstimates({scope:{mode:'cliente'}}), {status:403});
});
