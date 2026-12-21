import {estimateProduct} from './estimates.js';
import {number} from './cost-engine.js';
import {cartoningRequirement} from './objective-policy.js';
const fail=message=>{throw Object.assign(new Error(message),{status:400});};
const inputNumber=value=>['number','string'].includes(typeof value)?number(value):null;
const positive=(value,label)=>{const n=inputNumber(value);if(!(n>0)||n>1e8)fail(`${label}: inserire un valore positivo valido.`);return n;};
const nonnegative=(value,label)=>{const n=inputNumber(value);if(n==null||n<0||n>1e8)fail(`${label}: inserire un importo valido, anche zero.`);return n;};
export function validateEstimateInput(raw={}) {
 if(!raw||typeof raw!=='object'||Array.isArray(raw))fail('Dati del preventivo non validi.');
 const mode=raw.mode;if(!['existing','new'].includes(mode))fail('Tipo di preventivo non valido.');
 const articleCode=String(raw.articleCode||'').trim().toUpperCase();if(articleCode.length>30||[...articleCode].some(c=>c.charCodeAt(0)<32))fail('Codice prodotto non valido.');
 const hasKg=raw.kg!==''&&raw.kg!=null,hasPieces=raw.pieces!==''&&raw.pieces!=null;
 if(hasKg===hasPieces)fail('Compilare una sola quantità: kg oppure pezzi.');
 const finished=hasPieces,quantity=positive(finished?raw.pieces:raw.kg,'Quantità');
 if(finished&&!Number.isSafeInteger(quantity))fail('Il numero di pezzi deve essere intero.');
 if(mode==='existing'&&!articleCode)fail('Indicare il codice prodotto.');
 const manual=mode==='new'&&!articleCode;
 if(mode==='new'&&articleCode&&raw.formulaCost!==''&&raw.formulaCost!=null)fail('Indicare un FP oppure il costo formula, non entrambi.');
 const input={mode,articleCode,finished,quantity,manual};
 if(manual){input.formulaCost=nonnegative(raw.formulaCost,'Costo formula €/kg');if(!['hot','cold'].includes(raw.thermal))fail('Indicare lavorazione a caldo o a freddo.');input.thermal=raw.thermal;input.turns=positive(raw.turns,'Turni semilavorato per lotto');if(input.turns>100)fail('Numero di turni eccessivo.');}
 if(mode==='new'&&finished){input.gramsPerPiece=positive(raw.gramsPerPiece,'Peso netto per pezzo in grammi');input.volumeMl=positive(raw.volumeMl,'Volume di riempimento per pezzo in ml');input.packCost=nonnegative(raw.packCost,'Costo pack €/pz');if(typeof raw.cartoning!=='boolean')fail('Indicare se è prevista astucciatura.');input.cartoning=raw.cartoning;}
 return input;
}
export function chooseEstimateStation(resources,kg,allowedIds,pieces=null,kgPerPiece=null) {
 const candidates=resources.filter(m=>m.active!==false&&['TurboEmulsore','Miscelatore'].includes(m.type)&&allowedIds.includes(m.id)).map(machine=>{
  if(!(number(machine.maximumCapacity)>0)||number(machine.minimumCapacity)==null)return null;
  const maxPieces=pieces==null?null:Math.floor(Number(machine.maximumCapacity)/kgPerPiece+1e-9);
  const lots=pieces==null?Math.ceil(Math.round(kg/Number(machine.maximumCapacity)*1e9)/1e9):maxPieces>0?Math.ceil(pieces/maxPieces):Infinity,perLot=kg/lots;
  const smallest=pieces==null?perLot:Math.floor(pieces/lots)*kgPerPiece,largest=pieces==null?perLot:Math.ceil(pieces/lots)*kgPerPiece;
  return lots>0&&lots<=10000&&smallest>0&&smallest>=Number(machine.minimumCapacity)&&largest<=Number(machine.maximumCapacity)+1e-8?{machine,lots,perLot}:null;
 }).filter(Boolean).sort((a,b)=>a.lots-b.lots||Number(a.machine.maximumCapacity)-Number(b.machine.maximumCapacity)||a.machine.id-b.machine.id);
 if(!candidates.length)fail('Nessuna STATION compatibile con tipo lavorazione e capacità richiesta. Verificare quantità e compatibilità MES.');
 return candidates[0];
}
function chooseFilling(resources,product,finished,pieces,volumeMl,cartoning){
 if(!finished)return [];
 const lines=resources.filter(m=>m.active!==false&&['LineaLiquidi','LineaTubi','LineaVasi'].includes(m.type)&&(!product?.fillingIds?.length||product.fillingIds.includes(m.id))&&
  (number(m.minimumCapacity)??0)<=volumeMl&&(!(number(m.maximumCapacity)>0)||volumeMl<=Number(m.maximumCapacity)));
 const eligible=lines.filter(m=>number(m.speed)>0).sort((a,b)=>Number(b.speed)-Number(a.speed)||a.id-b.id);
 const filling=eligible[0];if(!filling)fail('Linea di riempimento compatibile o velocità non disponibile per questo formato.');
 const rows=[{type:'Packaging',impiantoId:filling.id,durationMinutes:Math.ceil(pieces/Number(filling.speed)*60),lotCount:1,operators:filling.minOperators,quantity:pieces}];
 if(cartoning){const machine=resources.find(m=>m.active!==false&&String(m.code).toUpperCase()==='AST01');if(!machine||!(number(machine.speed)>0))fail('Impianto AST01 o velocità di astucciatura non disponibili.');rows.push({type:'Cartoning',impiantoId:machine.id,durationMinutes:Math.ceil(pieces/Number(machine.speed)*60),lotCount:1,operators:machine.minOperators,quantity:pieces});}
 return rows;
}
export function calculateEstimateScenario(input,source,context) {
 const {product,formula,resources}=source;
 if(!Array.isArray(resources)||source.contractVersion!==1)fail('Dati MES per il preventivo non validi: aggiornare MES.');
 if(!input.manual&&(!formula||!product))fail('Prodotto o formula MES non disponibili.');
 if(input.mode==='new'&&!input.manual&&(product.isFinished||String(product.unit).toUpperCase()!=='KG'))fail('Nel nuovo prodotto selezionare un FP semilavorato espresso in kg.');
 if(input.mode==='existing'&&input.finished!==product.isFinished)fail(product.isFinished?'Per questo prodotto finito indicare la quantità in pezzi.':'Per questo semilavorato indicare la quantità in kg.');
 if(formula&&String(formula.unit).toUpperCase()!=='KG')fail('La formula deve essere espressa in kg.');
 const existing=input.mode==='existing',kgPerPiece=existing?number(product.kgPerPiece):input.gramsPerPiece/1000;
 const kg=input.finished?input.quantity*positive(kgPerPiece,'Kg di formula per pezzo'):input.quantity;
 const turns=input.manual?input.turns:number(formula.productionHours)>0?Number(formula.productionHours)/8:number(formula.phaseMinutes)>0?Number(formula.phaseMinutes)/480:null;
 if(!(turns>0))fail('Durata della formula non disponibile.');
 const allowed=input.manual?resources.filter(m=>m.type===(input.thermal==='hot'?'TurboEmulsore':'Miscelatore')).map(m=>m.id):formula.stationIds||[];
 const station=chooseEstimateStation(resources,kg,allowed,input.finished?input.quantity:null,input.finished?kgPerPiece:null);
 if(station.lots*turns>2000)fail('La quantità richiede oltre 2.000 turni: elaborare un preventivo per una quantità inferiore.');
 const raw= input.manual?[{code:'COSTO FORMULA INSERITO',description:'Costo formula inserito dall’utente',quantity:kg,unit:'KG'}]:(formula.materials||[]).map(m=>({...m,quantity:kg*Number(m.percent)/100/(Number(formula.yieldPercent)/100),unit:'KG'}));
 if(!input.manual&&(!(number(formula.yieldPercent)>0)||!raw.length||Math.abs(formula.materials.reduce((sum,m)=>sum+(number(m.percent)??NaN),0)-100)>.01||raw.some(m=>!m.code||!(m.quantity>0))))fail('Percentuali, resa o componenti formula non validi.');
 const packaging=input.finished?(existing?(product.packaging||[]).map(m=>({...m,quantity:Number(m.quantity)*input.quantity})):[{code:'PACK INSERITO',description:input.cartoning?'Packaging complessivo, astuccio compreso':'Packaging complessivo',unit:'PZ',quantity:input.quantity}]):[];
 const cartoning=input.finished&&(existing?cartoningRequirement({packaging}).required:input.cartoning);
 if(input.finished&&existing&&!(number(product.volumeMl)>0))fail('Volume di riempimento mancante nell’anagrafica MES.');
 const fillingOps=chooseFilling(resources,existing?product:null,input.finished,input.quantity,existing?number(product.volumeMl):input.volumeMl,cartoning);
 const operations=[{type:'Production',impiantoId:station.machine.id,durationMinutes:Math.ceil(turns*480),nominalTurns:turns,lotCount:station.lots,operators:context.configuration?.settings?.mixingOperatorsCount,quantity:kg},...fillingOps];
 for(const machineId of new Set(operations.map(o=>o.impiantoId))){const m=resources.find(m=>m.id===machineId);if(!(number(m.washMinutes)>=0))fail(`Durata lavaggio non disponibile: ${m.code}.`);operations.push({type:'Cleaning',impiantoId:machineId,durationMinutes:Number(m.washMinutes),lotCount:machineId===station.machine.id?station.lots:1,operators:m.minOperators,quantity:0});}
 const articles=new Map(context.articles);if(input.manual)articles.set('COSTO FORMULA INSERITO',{costo_ultimo:input.formulaCost});if(input.finished&&!existing)articles.set('PACK INSERITO',{costo_ultimo:input.packCost});
 const settings=context.configuration?.settings;if(!settings)fail('Configurazione costi attuale non disponibile.');
 const machines=resources.map(m=>({...m,...settings.machines?.find(setting=>Number(setting.id)===m.id),id:m.id,code:m.code,type:m.type,washMinutes:m.washMinutes}));
 const timing={formulaVersionId:formula?.id??null,hypothetical:input.manual,productionHours:turns*8,source:input.manual?'Ipotesi di lavorazione inserita':'Parametri formula MES correnti',calendar:context.calendar,operations};
 const evidence={id:'simulation',articleCode:existing?product.code:'Nuovo prodotto',articleName:existing?product.description:'Preventivo nuovo prodotto',unit:input.finished?'PZ':'KG',quantity:input.quantity,date:context.today,works:[],formulaRevision:formula?.revision??'Ipotesi manuale',baseline:{quantity:input.quantity,bulkQuantity:kg,materials:raw,packaging,plannedTiming:timing}};
 const configuration={...context.configuration,settings:{...settings,machines}};
 const result=estimateProduct(evidence,{...context,configuration,articles});
 if(result.cost==null)fail(`Preventivo non elaborabile: ${result.issues.join(' ')}`);
 return {id:'estimate-simulation',customer:'Preventivo simulato',articleCode:evidence.articleCode,description:evidence.articleName,unit:evidence.unit,quantity:input.quantity,cost:result.cost,detail:result.detail,formulaRevision:evidence.formulaRevision,
  sourceProduction:existing?'Formula corrente MES':input.manual?'Ipotesi manuale':`FP ${product.code}`,issues:[],selection:{station:station.machine.code,kg,lots:station.lots,kgPerLot:station.perLot,turnsPerLot:turns,cartoning,rule:'STATION compatibili: minimo numero di lotti, poi capacità più vicina. Disponibilità del planning non considerata.'}};
}
