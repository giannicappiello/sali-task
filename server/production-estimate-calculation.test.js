import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateProductionEstimate} from './production-estimate-calculation.js';
import {handleProductionCosts} from './production-costs.js';
import {createProgremesClient,buildProgremesUrl} from './progremes-readonly-client.js';
import {defaultSettings} from '../src/features/production-costs/cost-engine.js';
const calendar={versions:[{effectiveFrom:'2000-01-01',week:Object.fromEntries([1,2,3,4,5,6,7].map(day=>[day,[['08:00','16:00']]]))}],exceptions:[],closures:[]};
test('endpoint autorizzato per Preventivi, input e ambiti verificati prima del MES',async()=>{
 let screen;await assert.rejects(handleProductionCosts({}, {operation:'calculate-estimate',input:{mode:'existing'}},{sessionFactory:async(_req,s,write)=>{screen=s;assert.equal(write,false);return {scope:{mode:'tutti'}};}}),/quantità/);
 assert.equal(screen,'produzione.preventivi');
 await assert.rejects(calculateProductionEstimate({scope:{mode:'cliente'}},{},{sourceReader:()=>assert.fail('Nessuna lettura')}),{status:403});
});
test('calcolo server legge dati correnti e non chiama insert, upsert, simulazioni persistite o planning',async()=>{
 const settings={...defaultSettings(),laborHourly:10,mixingOperatorsCount:2,machines:[{id:1,type:'Miscelatore',washCost:0,gainPerShift:100}]};
 const admin={from:table=>{assert.equal(table,'production_cost_configurations');const q={select:()=>q,order:()=>q,range:async()=>({data:[{id:'current',effective_from:'2000-01-01',settings}]})};return q;}};
 let code;
 const result=await calculateProductionEstimate({admin,scope:{mode:'tutti'}},{mode:'new',kg:100,formulaCost:2,turns:1,thermal:'cold'},
  {calendarReader:async()=>calendar,sourceReader:async articleCode=>{code=articleCode;return {contractVersion:1,resources:[{id:1,code:'ST1',type:'Miscelatore',minimumCapacity:0,maximumCapacity:500,washMinutes:0,minOperators:2}],formula:null,product:null};}});
 assert.equal(code,'');assert.equal(result.row.detail.total,460);assert.equal(result.row.cost,4.6);assert.equal(result.row.selection.station,'ST1');
});
test('contratto MES dedicato conserva input e risposte necessari senza esporre campi extra',async()=>{
 const url=buildProgremesUrl('production-estimate-source',{articleCode:'FP&1'},'https://mes.example/api/workspace/v1/');assert.equal(url.searchParams.get('articleCode'),'FP&1');
 const payload={contractVersion:1,resources:[],product:null,formula:null,generatedAt:'2026-12-21',extra:'not exposed'};
 const client=createProgremesClient({baseUrl:'https://mes.example/api/workspace/v1/',secret:'test-only',fetchFn:async(_url,options)=>{assert.equal(options.method,'GET');return new Response(JSON.stringify(payload));}});
 const response=await client.request('production-estimate-source');assert.equal(response.contractVersion,1);assert.equal('extra' in response,false);
});
