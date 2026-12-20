import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateRecord,defaultSettings,validateSettings} from '../src/features/production-costs/cost-engine.js';
import {displayRecord,costRows} from '../src/features/production-costs/cost-display.js';
import {privateProductionRecord} from '../src/features/production-costs/private-report.js';
import {applyCostProposal} from '../src/features/production-costs/cost-proposals.js';
import {fillingPolicyContext,cartoningRequirement} from '../src/features/production-costs/objective-policy.js';
import {pieceMarginSummary,pieceMarginInformation} from '../src/features/production-costs/piece-margin-info.js';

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
test('RDP449 packaging carton applies both margins without a separate MES cartoning phase',()=>{
 const e=filling(false);e.orderNumber='RDP449';e.quantity=5000;e.baseline.quantity=5000;e.works[0].goodQuantity=4985;
 e.baseline.packaging=[{code:'AS0313',description:'Astuccio Cliadent Collutorio 0,15',unit:'PZ',quantity:5000,unitCost:.1}];
 const s={...settings(),pieceMargins:{filling:.1,cartoning:.1}},r=calc(e,s);
 assert.equal(r.hasCartoning,true);assert.equal(r.cartoningEvidence.source,'packaging');assert.deepEqual(r.cartoningEvidence.materialCodes,['AS0313']);
 assert.equal(r.phases.some(p=>p.phase==='Astucciatura'),false);
 assert.equal(r.plannedPieceMargin,1000);assert.equal(r.actualPieceMargin,997);
 assert.equal(r.phases[0].actualLaborPieces,4985);assert.ok(r.actualLabor>0);
 assert.equal(privateProductionRecord(r).pieceMargins.actualAmount,997);
 assert.match(pieceMarginInformation(pieceMarginSummary(r)).join(' '),/AS0313.*integrata nel confezionamento/);
});

test('recovered packaging and issued cartons are recognized, but unrelated or zero packing and code prefixes are not',()=>{
 const carton={code:'AS0313',description:'Astuccio Cliadent',unit:'PZ',quantity:5000};
 const recovered=filling(false);recovered.historicalPackaging={packaging:[carton]};
 assert.equal(calc(recovered).hasCartoning,true);
 const issued=filling(false);issued.historicalProductConsumption=[{...carton,kind:'Packaging',consumedAt:'2026-09-08',currentUnitCost:.1}];
 assert.equal(calc(issued).hasCartoning,true);
 for(const row of [{...carton,quantity:0},{...carton,description:'Imballo esterno'},{...carton,description:'Senza astuccio'},{...carton,description:'Etichetta',code:'AS9999'}]){
  assert.equal(cartoningRequirement({packaging:[row]}).required,false);
 }
});

test('an explicitly planned separate cartoning phase still requires its own final good quantity',()=>{
 const e=filling();e.works=e.works.filter(p=>p.phase!=='Astucciatura');
 e.baseline.packaging=[{code:'AS0313',description:'Astuccio',unit:'PZ',quantity:1000}];
 const r=calc(e);assert.equal(r.hasCartoning,true);assert.equal(r.cartoningEvidence.separatePhase,true);
 assert.equal(r.actualPieceMargin,null);assert.equal(r.actualLabor,null);
});
test('active FILLING policy transmits configured margins to both standard and private reports',()=>{
 const old={...settings(),pieceMargins:{filling:0,cartoning:0}};
 const active={...settings(),pieceMargins:{filling:.07,cartoning:.03}};
 const context=fillingPolicyContext({id:'current',effective_from:'2026-09-01',settings:active},fillingHistory);
 const before=structuredClone(active);
 const r=calculateRecord(filling(),{settings:old},{},{},undefined,null,context);
 assert.deepEqual(r.pieceMarginRates,{filling:.07,cartoning:.03});
 assert.equal(r.plannedPieceMargin,100);assert.equal(r.actualPieceMargin,85);
 const publicRow=privateProductionRecord(r),summary=pieceMarginSummary(r);
 assert.deepEqual(publicRow.pieceMargins,summary);
 assert.equal(publicRow.pieceMargins.configuredQuantity,1000);assert.equal(publicRow.pieceMargins.goodQuantity,850);
 assert.equal(publicRow.comparisonTotal,displayRecord(r).actualWithObjective);
 assert.equal(JSON.stringify(publicRow).includes('laborHourly'),false);
 assert.equal(JSON.stringify(publicRow).includes('personnel'),false);
 const info=pieceMarginInformation(summary).join(' ');
 assert.match(info,/1\.000 pezzi previsti/);assert.match(info,/850 pezzi buoni finali/);
 assert.match(costRows(r).find(row=>row.name==='Margini riempimento / astucciatura').info,/85,00/);
 assert.deepEqual(active,before);
});
test('a partial legacy policy context does not erase the selected configuration margins',()=>{
 const r=calculateRecord(filling(),{settings:settings()},{},{},undefined,null,{policy:{settings:{laborHourly:10,laborRules:settings().laborRules}},history:fillingHistory});
 assert.equal(r.plannedPieceMargin,80);assert.equal(r.actualPieceMargin,68);
});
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
