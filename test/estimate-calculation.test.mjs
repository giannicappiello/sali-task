import test from 'node:test';
import assert from 'node:assert/strict';
import {validateEstimateInput,calculateEstimateScenario,chooseEstimateStation} from '../src/features/production-costs/estimate-calculation.js';
import {defaultSettings} from '../src/features/production-costs/cost-engine.js';
const resources=[{id:1,code:'ST1',type:'Miscelatore',minimumCapacity:10,maximumCapacity:100,speed:0,minOperators:2,washMinutes:0},
 {id:2,code:'ST2',type:'TurboEmulsore',minimumCapacity:50,maximumCapacity:500,minOperators:2,washMinutes:0},
 {id:3,code:'F1',type:'LineaLiquidi',minimumCapacity:10,maximumCapacity:1000,speed:1000,minOperators:2,washMinutes:0},
 {id:4,code:'AST01',type:'Laboratorio',speed:1000,minOperators:1,washMinutes:0}];
const settings={...defaultSettings(),laborHourly:10,mixingOperatorsCount:2,pieceMargins:{filling:.1,cartoning:.05},laborRules:{station:{basis:'shifts',rounding:0},filling:{basis:'historical_pieces'}},machines:resources.map(m=>({...m,washCost:0,gainPerShift:100}))};
const calendar={shifts:[{days:[0,1,2,3,4,5,6],start:'08:00',end:'16:00',breakMinutes:0}],closures:[]};
const context=()=>({today:'2026-12-21',configuration:{settings},articles:new Map([['MP1',{costo_ultimo:2}],['FL1',{costo_ultimo:.2}]]),calendar,fillingContext:{history:{productivity:1000,packagingOperatorsCount:2}}});
export const scenarioSource=()=>({contractVersion:1,resources:structuredClone(resources),product:{code:'FP1',unit:'KG',description:'Semilavorato',isFinished:false,volumeMl:100,kgPerPiece:.1,packaging:[{code:'FL1',description:'Flacone',unit:'PZ',quantity:1}],fillingIds:[3]},formula:{id:5,revision:2,unit:'KG',productionHours:8,packagingMinutes:0,yieldPercent:100,stationIds:[1,2],materials:[{code:'MP1',percent:100,description:'Materia prova'}]}});
const calculate=(raw,source=scenarioSource(),ctx=context())=>calculateEstimateScenario(validateEstimateInput(raw),source,ctx);

test('prodotto esistente: quantità formula e macchina cambiano col volume, senza usare tempi consuntivi',()=>{
 const source=scenarioSource(),before=structuredClone(source);
 const row=calculate({mode:'existing',articleCode:'FP1',kg:300},source);
 assert.equal(row.selection.station,'ST2');assert.equal(row.selection.lots,1);assert.equal(row.detail.materialCost,600);assert.equal(row.detail.stationMargin,100);assert.equal(row.detail.total,860);assert.equal(row.cost,860/300);assert.deepEqual(source,before);
 const split=calculate({mode:'existing',articleCode:'FP1',kg:1200});assert.equal(split.selection.lots,3);assert.equal(split.selection.kgPerLot,400);assert.equal(split.detail.stationMargin,300);
});
test('nuovo a freddo/a caldo: costo formula per kg e turni per ciascun lotto selezionato',()=>{
 const cold=calculate({mode:'new',kg:200,formulaCost:3,thermal:'cold',turns:2});
 assert.equal(cold.selection.station,'ST1');assert.equal(cold.selection.lots,2);assert.equal(cold.detail.materialCost,600);assert.equal(cold.detail.stationMargin,400);
 const hot=calculate({mode:'new',kg:200,formulaCost:3,thermal:'hot',turns:2});assert.equal(hot.selection.station,'ST2');assert.equal(hot.selection.lots,1);assert.equal(hot.detail.stationMargin,200);
});
test('nuovo finito da FP o costo formula: massa reale, pack e due margini applicati una volta',()=>{
 const base={mode:'new',pieces:1000,gramsPerPiece:100,volumeMl:100,packCost:.4,cartoning:true};
 for(const raw of [{...base,articleCode:'FP1'},{...base,formulaCost:2,thermal:'cold',turns:1}]){
  const row=calculate(raw);assert.equal(row.selection.kg,100);assert.equal(row.detail.materialCost,200);assert.equal(row.detail.packagingCost,400);assert.ok(Math.abs(row.detail.pieceMargin-150)<1e-8);assert.equal(row.detail.labor,320);assert.equal(row.detail.total,1170);assert.equal(row.cost,1.17);
 }
 const noCarton=calculate({...base,articleCode:'FP1',cartoning:false});assert.equal(noCarton.detail.pieceMargin,100);assert.deepEqual(noCarton.detail.margins.map(m=>m.kind),['filling']);
});
test('finito esistente usa distinta e conversione MES; non il prezzo manuale',()=>{
 const source=scenarioSource();source.product.isFinished=true;source.product.unit='PZ';
 const result=calculate({mode:'existing',articleCode:'PF1',pieces:2000},source);assert.equal(result.selection.kg,200);assert.equal(result.detail.packagingCost,400);assert.equal(result.detail.materialCost,400);assert.equal(result.detail.pieceMargin,200);
});
test('validazioni server: esclusione quantità/fonti, dati mancanti, capacità e compatibilità',()=>{
 for(const raw of [{mode:'existing',articleCode:'X',kg:10,pieces:10},{mode:'existing',articleCode:'X'},{mode:'existing',articleCode:'X',pieces:1.5},{mode:'new',articleCode:'FP1',formulaCost:5,kg:10},{mode:'new',formulaCost:5,kg:10,turns:1}])assert.throws(()=>validateEstimateInput(raw));
 assert.throws(()=>chooseEstimateStation(resources,5,[1,2]),/Nessuna STATION/);
 const source=scenarioSource();source.formula.materials[0].percent=50;assert.throws(()=>calculate({mode:'existing',articleCode:'FP1',kg:100},source),/Percentuali/);
 const missing=context();missing.articles.clear();assert.throws(()=>calculate({mode:'existing',articleCode:'FP1',kg:100},scenarioSource(),missing),/non elaborabile/);
 assert.throws(()=>calculate({mode:'new',kg:100,formulaCost:1,thermal:'hot',turns:1},{...scenarioSource(),resources:resources.filter(m=>m.id!==2)}),/Nessuna STATION/);
});
test('calendario HR supporta festività e orari reali anche nel preventivo simulato',()=>{
 const ctx=context();ctx.calendar={companyCalendar:{versions:[{effectiveFrom:'2000-01-01',week:{1:[['08:00','16:00']],2:[['08:00','16:00']],3:[['08:00','16:00']],4:[['08:00','16:00']],5:[['08:00','16:00']],6:[],7:[]}}],exceptions:[],closures:[]},shifts:settings.shifts};
 const row=calculate({mode:'new',kg:100,formulaCost:2,thermal:'cold',turns:1},scenarioSource(),ctx);assert.equal(row.detail.stationMargin,100);assert.equal(row.detail.labor,160);
 ctx.calendar.companyCalendar.versions[0].week[1]=[['07:30','16:30']];
 const fullShift=calculate({mode:'new',kg:100,formulaCost:2,thermal:'cold',turns:1},scenarioSource(),ctx);assert.equal(fullShift.detail.phases[0].hours,9);assert.equal(fullShift.detail.phases[0].laborTurns,1);assert.equal(fullShift.detail.labor,160);
});
test('divisione in lotti dei prodotti finiti conserva pezzi interi entro capacità',()=>{
 const rows=[{id:1,type:'Miscelatore',minimumCapacity:0,maximumCapacity:1.9}];
 const chosen=chooseEstimateStation(rows,3,[1],3,1);assert.equal(chosen.lots,3);
 assert.throws(()=>chooseEstimateStation([{...rows[0],minimumCapacity:1.1}],3,[1],3,1),/Nessuna STATION/);
});
