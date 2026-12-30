import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateRecord,defaultSettings} from '../src/features/production-costs/cost-engine.js';
import {estimateProduct} from '../src/features/production-costs/estimates.js';

const shifts=[{start:'07:30',end:'16:30',days:[1,2,3,4,5],breakMinutes:0}];
const timing={formulaVersionId:1,productionHours:16,calendar:{shifts,closures:[{from:'2026-09-08',to:'2026-09-09'}]},
 operations:[{type:'Production',impiantoId:1,durationMinutes:1080,lotCount:1,operators:1}]};
const work={id:1,machineId:1,phase:'Semilavorato',state:'Terminato',start:'2026-09-07T07:30:00',end:'2026-09-10T16:30:00',goodQuantity:100,personnel:[]};
const evidence={id:1,date:'2026-09-07',unit:'KG',quantity:100,works:[work],plannedTiming:timing,
 baseline:{quantity:100,capturedAt:'2026-09-07',materials:[{code:'MP1',unit:'KG',quantity:100,unitCost:1}],packaging:[]}};
const settings={...defaultSettings(),shifts,laborHourly:37,mixingOperatorsCount:3,machines:[{id:1,washCost:0,gainPerShift:500}]};
const history={calendar:{shifts,closures:[]},mixingOperatorsCount:3,productivity:3,error:null};
const historical={...settings,laborRules:{station:{basis:'historical_productivity'}}};
const context={policy:{settings:historical},history};
const record=(e=evidence,s=historical)=>calculateRecord(e,{settings:s},{},{},'2026-09-11T12:00:00',s===historical?context:null);

test('all STATION forecast costing methods use formula shifts instead of days between planning endpoints',()=>{
 for(const basis of ['shifts','scheduled_hours','historical_productivity']){
  const config={...settings,laborRules:{station:{basis}}};
  const r=calculateRecord(evidence,{settings:config},{},{},'2026-09-11',basis==='historical_productivity'?context:null);
  const p=r.phases[0];
  assert.equal(p.plannedHours,18);
  assert.equal(p.plannedTurns,2);assert.equal(p.plannedStandardShiftHours,16);assert.equal(p.plannedOvertimeHours,0);
  assert.equal(p.actualTurns,4); // Actual occupied shifts still use the economic calendar.
  assert.equal(p.plannedLabor,basis==='historical_productivity'?592:1776);
  assert.equal(p.plannedGain,1000);
 }
});

test('fractional formula turns, phase-minute fallback and multiple lots retain the exact configured basis',()=>{
 for(const [productionHours,phaseMinutes,lotCount,expected] of [[3,0,1,.375],[12,0,2,3],[0,240,3,1.5]]){
  const e=structuredClone(evidence);
  e.plannedTiming={...timing,productionHours,phaseMinutes,operations:[{...timing.operations[0],lotCount}]};
  const p=record(e).phases[0];assert.equal(p.plannedTurns,expected);assert.equal(p.plannedLabor,296*expected);
  assert.equal(p.plannedGain,500*expected);
 }
});

test('several completed works on one machine share formula labor once; actuals keep actual turns',()=>{
 const e={...evidence,works:[work,{...work,id:2,start:'2026-09-11T07:30:00',end:'2026-09-11T16:30:00'}]};
 const r=record(e);
 assert.deepEqual(r.phases.map(p=>p.plannedTurns),[1,1]);assert.equal(r.plannedLabor,592);
 assert.equal(r.actualLabor,1480);
 for(const basis of ['shifts','scheduled_hours'])assert.equal(record(e,{...settings,laborRules:{station:{basis}}}).plannedLabor,1776);
});

test('frozen formula wins over current timing; incomplete formula never becomes a calendar guess',()=>{
 const frozen={...evidence,baseline:{...evidence.baseline,plannedTiming:{...timing,productionHours:8}}};
 assert.equal(record(frozen).phases[0].plannedTurns,1);
 const invalid={...evidence,plannedTiming:{...timing,productionHours:null,phaseMinutes:null}};
 const p=record(invalid).phases[0];assert.equal(p.plannedTurns,null);assert.equal(p.plannedLabor,null);assert.equal(p.actualTurns,4);
});

test('list estimate and common accounting engine charge the same formula turns across different calendars',()=>{
 const r=estimateProduct(evidence,{configuration:{settings:historical},articles:new Map([['MP1',{costo_ultimo:1}]]),stationContext:context,today:'2026-09-07'});
 assert.deepEqual(r.issues,[]);assert.equal(r.detail.phases[0].hours,18);
 assert.equal(r.detail.phases[0].laborTurns,2);assert.equal(r.detail.phases[0].laborPerTurn,296);
 assert.equal(r.detail.labor,592);assert.equal(r.detail.stationMargin,1000);assert.equal(r.detail.total,1692);
});
