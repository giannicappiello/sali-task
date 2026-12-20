import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateRecord,defaultSettings,validateSettings} from '../src/features/production-costs/cost-engine.js';
import {displayRecord,costRows} from '../src/features/production-costs/cost-display.js';
import {privateProductionRecord} from '../src/features/production-costs/private-report.js';
import {applyCostProposal} from '../src/features/production-costs/cost-proposals.js';

const settings=()=>({...defaultSettings(),laborHourly:10,mixingOperatorsCount:2,pieceMargins:{filling:.05,cartoning:.03},machines:[{id:1,type:'Miscelatore',gainPerShift:600,washCost:0},{id:2,type:'LineaVasi',washCost:0},{id:3,type:'Astucciatrice',washCost:0}],laborRules:{filling:{basis:'historical_pieces'}}});
const w=(id,phase,machineId,goodQuantity=900)=>({id,phase,machineId,goodQuantity,unit:phase==='Semilavorato'?'KG':'PZ',state:'Terminato',start:'2026-09-07T08:00:00',end:'2026-09-08T16:00:00',personnel:[]});
const fillingHistory={productivity:1000,packagingOperatorsCount:2,error:null};
const bulk=()=>({id:1,date:'2026-09-07',unit:'KG',quantity:100,baseline:{plannedTiming:{formulaVersionId:1,productionHours:16,operations:[{type:'Production',impiantoId:1,lotCount:1,durationMinutes:960}]}},works:[w(1,'Semilavorato',1,100)]});
const calc=(e,s=settings())=>calculateRecord(e,{settings:s},{},{},undefined,null,{history:fillingHistory});

test('STATION 600 per shift uses two formula shifts and three actual shifts, with separate totals',()=>{
 const e=bulk();e.works[0].end='2026-09-09T16:00:00';
 const before=structuredClone(e),r=calc(e),shown=displayRecord(r);
 assert.equal(r.plannedObjectivePerTurn,600);assert.equal(r.formulaPlannedTurns,2);
 assert.equal(r.plannedObjective,1200);assert.equal(r.actualObjective,1800);
 assert.equal(shown.plannedWithObjective-shown.plannedTotal,1200);
 assert.equal(shown.actualWithObjective-shown.actualTotal,1800);
 assert.equal(costRows(r).find(x=>x.name==='Margine obiettivo STATION').a,1800);
 assert.equal(privateProductionRecord(r).comparisonTotal,shown.actualWithObjective);
 assert.deepEqual(e,before);
});

test('split STATION works do not multiply formula objective; missing formula and open actual stay unknown',()=>{
 const e=bulk();e.works=[{...e.works[0],end:'2026-09-07T16:00:00'},{...e.works[0],id:2,start:'2026-09-08T08:00:00'}];
 const r=calc(e);assert.equal(r.plannedObjective,1200);assert.equal(r.actualObjective,1200);
 const missing=calc({...bulk(),baseline:null});assert.equal(missing.plannedObjective,null);assert.equal(missing.actualObjective,1200);
 const open=bulk();open.works[0].end=null;open.works[0].state='InProduzione';
 assert.equal(calc(open).actualObjective,null);
});

function filling(cartoning=true){
 const works=[w(2,'Confezionamento',2)];if(cartoning)works.push(w(3,'Astucciatura',3,850));
 return {id:2,date:'2026-09-07',unit:'PZ',quantity:1000,baseline:{quantity:1000,materials:[],packaging:[],operations:[{type:'Packaging',impiantoId:2,start:'2026-09-07T08:00:00',end:'2026-09-07T16:00:00',operators:2},...(cartoning?[{type:'Cartoning',impiantoId:3,start:'2026-09-08T08:00:00',end:'2026-09-08T16:00:00',operators:2}]:[])]},works};
}
test('filling plus cartoning uses one average and both margins on planned or final good pieces',()=>{
 const r=calc(filling()),shown=displayRecord(r);
 assert.equal(r.fillingUnitLabor,.16);assert.equal(r.plannedLabor,160);assert.equal(r.actualLabor,136);
 assert.equal(r.plannedPieceMargin,80);assert.equal(r.actualPieceMargin,68);
 assert.equal(r.plannedLabor+r.plannedPieceMargin,240);assert.equal(r.actualLabor+r.actualPieceMargin,204);
 assert.equal(r.phases[1].actualLabor,0);assert.equal(r.phases[1].actualPieceMargin,0);
 assert.equal(shown.actualWithObjective,shown.actualTotal+68);
 assert.equal(privateProductionRecord(r).comparisonTotal,shown.actualWithObjective);
});
test('filling alone excludes cartoning margin and unavailable final pieces cannot create a consuntivo',()=>{
 const r=calc(filling(false));assert.equal(r.plannedPieceMargin,50);assert.equal(r.actualPieceMargin,45);assert.equal(r.actualLabor,144);
 const e=filling();e.works[1].goodQuantity=null;
 assert.equal(calc(e).actualPieceMargin,null);assert.equal(calc(e).actualLabor,null);
 assert.equal(displayRecord(calc(e)).actualWithObjective,null);
});
test('negative and blank configured piece margins are rejected; zero is valid and proposals preserve them',()=>{
 for(const value of [-1,'',NaN,null])assert.throws(()=>validateSettings({...settings(),pieceMargins:{filling:value,cartoning:0}}),/margini/i);
 assert.equal(validateSettings({...settings(),pieceMargins:{filling:0,cartoning:0}}).pieceMargins.filling,0);
 const s=applyCostProposal(settings(),{machines:[{id:1,gainPerShift:750}],pieceMargins:{filling:.2,cartoning:.1}});
 assert.equal(s.machines[0].gainPerShift,750);assert.deepEqual(s.pieceMargins,{filling:.2,cartoning:.1});
});
