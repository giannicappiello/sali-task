import test from 'node:test';
import assert from 'node:assert/strict';
import {handleProductionCosts} from './production-costs.js';
import {defaultSettings} from '../src/features/production-costs/cost-engine.js';
import {historicalCostConfiguration} from '../src/features/production-costs/history.js';
import {availableCosts} from '../src/features/production-costs/available-costs.js';
const calendar={versions:[{effectiveFrom:'2000-01-01',week:Object.fromEntries([1,2,3,4,5,6,7].map(day=>[day,[['08:00','16:00']]]))}],exceptions:[],closures:[]};
const settings=target=>({...defaultSettings(),laborHourly:10,mixingOperatorsCount:2,pieceMargins:{filling:target/1000,cartoning:0},machines:[{id:1,type:'Miscelatore',washCost:0,gainPerShift:target},{id:2,washCost:0}]});
const work=(id,phase)=>({id,machineId:id,phase,state:'Terminato',unit:id===1?'KG':'PZ',start:'2020-01-06T08:00:00',end:'2020-01-06T16:00:00',goodQuantity:id===1?100:1000,personnel:[{start:'2020-01-06T08:00:00',end:'2020-01-06T16:00:00'},{start:'2020-01-06T08:00:00',end:'2020-01-06T16:00:00'}]});
const evidence=()=>({id:1,articleCode:'PF1',unit:'PZ',quantity:1000,customerCode:'C1',date:'2020-01-06',works:[work(1,'Semilavorato'),work(2,'Confezionamento')],
 baseline:{capturedAt:'2020-01-05',quantity:1000,bulkQuantity:100,materials:[{code:'MP1',quantity:100,unitCost:2}],packaging:[{code:'FL1',quantity:1000,unitCost:.2}],plannedTiming:{formulaVersionId:1,productionHours:8,calendar:{shifts:[{days:[1,2,3,4,5,6,0],start:'08:00',end:'16:00'}],closures:[]},operations:[{type:'Production',impiantoId:1,lotCount:1,durationMinutes:480},{type:'Packaging',impiantoId:2,lotCount:1,durationMinutes:480,operators:2}]}},
 bulkSl:[{document:'SL1',materials:[{code:'MP1',quantity:100,unitCost:2,kind:'Raw'}]}],productSl:[{document:'SL2',materials:[{code:'BULK',quantity:100,unitCost:999,kind:'Bulk'},{code:'FL1',quantity:1000,unitCost:.2,kind:'Packaging'}]}]});
function database(tables){return {rpc:async name=>({data:name==='workspace_company_calendar_data'?calendar:null}),from(table){let rows=[...(tables[table]||[])],inserted;
 const q={select:()=>q,order:()=>q,in:(column,values)=>{rows=rows.filter(row=>values.includes(row[column]));return q;},eq:(column,value)=>{rows=rows.filter(row=>row[column]===value);return q;},
 range:async(a,b)=>({data:rows.slice(a,b+1)}),insert:value=>{inserted=(Array.isArray(value)?value:[value]).map(row=>({...row,id:row.id||'new',created_at:'2026-12-20T12:00:00Z'}));(tables[table]??=[]).push(...inserted);return q;},
 single:async()=>({data:inserted?.[0]||rows[0]||null}),then:(resolve,reject)=>Promise.resolve({data:inserted||rows}).then(resolve,reject)};return q;}};}
const old={id:'old',effective_from:'2019-01-01',created_at:'2019-01-01T00:00:00Z',settings:settings(100)};
const current={id:'new',effective_from:'2050-01-01',created_at:'2026-12-20T12:00:00Z',settings:settings(200),apply_to_history:true};
test('flag memorizzato e applicato anche a copie congelate e anteriori alla decorrenza',async()=>{
 const frozen=evidence(),original=structuredClone(frozen),tables={production_cost_configurations:[],production_cost_records:[{mes_order_id:1,evidence:frozen},{mes_order_id:2,evidence:{date:'2010-01-01'}}]};
 const db=database(tables),result=await handleProductionCosts({}, {operation:'save-configuration',settings:settings(200),effectiveFrom:'2050-01-01',applyToHistory:true},{sessionFactory:async()=>({admin:db,caller:db,profile:{id:'U'},scope:{mode:'tutti'}})});
 assert.equal(result.configuration.apply_to_history,true);assert.equal(tables.production_cost_adjustments.length,2);
 assert.deepEqual(tables.production_cost_adjustments.map(row=>row.mes_order_id),[1,2]);assert.deepEqual(frozen,original);
});
test('rivalutazione identica in Consuntivi e Private, senza alterare snapshot o prezzi originali',async()=>{
 const source=evidence(),before=structuredClone(source),tables={production_cost_records:[{mes_order_id:1,configuration_id:'old',evidence:source}],production_cost_configurations:[current,old],production_cost_adjustments:[{id:'washes',mes_order_id:1,details:{washes:[{productionId:1,count:0,minutes:0},{productionId:2,count:0,minutes:0}]}}]};
 const sessionFactory=async()=>{const db=database(structuredClone(tables));return {admin:db,caller:db,profile:{id:'U'},scope:{mode:'tutti'}};};
 const standard=(await handleProductionCosts({}, {operation:'list'},{sessionFactory})).records[0];
 const privateRow=(await handleProductionCosts({}, {operation:'private-list'},{sessionFactory})).records[0];
 assert.equal(standard.configuration.id,'new');assert.equal(standard.actualObjective,200);assert.equal(standard.actualPieceMargin,200);
 assert.equal(privateRow.pieceMargins.actualAmount,200);assert.equal(privateRow.comparisonTotal,availableCosts(standard).values.actualWithObjective);
 assert.equal(standard.actualMaterialCost,200);assert.deepEqual(source,before);
});
test('versioni pregresse, audit esistenti, nuovi import storici e future lavorazioni',()=>{
 const frozen=evidence();
 assert.equal(historicalCostConfiguration(frozen,[old,current]).id,'new');
 assert.equal(historicalCostConfiguration(frozen,[old,{...current,apply_to_history:false}]),null);
 assert.equal(historicalCostConfiguration(frozen,[old,{...current,apply_to_history:false}],[{details:{configurationId:'new'}}]).id,'new');
 const imported={...frozen,baseline:{...frozen.baseline,capturedAt:'2027-01-01'}};
 assert.equal(historicalCostConfiguration(imported,[old,current]).id,'new');
 assert.equal(historicalCostConfiguration({date:'2027-01-01',works:[]},[old,current]),null);
});
