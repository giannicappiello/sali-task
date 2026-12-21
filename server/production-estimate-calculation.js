import {readAllRows} from './private-orders-workbench.js';
import {readCodeRows} from './production-estimates.js';
import {readCostCalendar} from './production-cost-calendar.js';
import {createProgremesClient} from './progremes-readonly-client.js';
import {readStationHistory,stationHistorySummary} from './production-station-history.js';
import {readFillingHistory,fillingHistorySummary} from './production-filling-history.js';
import {fillingPolicyContext} from '../src/features/production-costs/objective-policy.js';
import {calculateEstimateScenario,validateEstimateInput} from '../src/features/production-costs/estimate-calculation.js';

export async function calculateProductionEstimate({admin,scope},raw,{sourceReader=code=>createProgremesClient().request('production-estimate-source',{articleCode:code}),calendarReader=readCostCalendar,stationReader=readStationHistory,fillingReader=readFillingHistory}={}){
 if(['cliente','customer'].includes(scope.mode)||scope.customer_code||scope.customer_codes?.length||scope.customerCode||scope.customerCodes?.length)throw Object.assign(new Error('Preventivi riservati agli utenti interni.'),{status:403});
 const input=validateEstimateInput(raw);
 let source;try{source=await sourceReader(input.articleCode);}catch(error){if(error.upstreamStatus===404)throw Object.assign(new Error('Aggiornare MES per abilitare Elabora Preventivo.'),{status:503});throw error;}
 const [configurations,calendar]=await Promise.all([
  readAllRows(()=>admin.from('production_cost_configurations').select('*').order('effective_from',{ascending:false}).order('created_at',{ascending:false})),calendarReader(admin)]);
 const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Rome'}).format(new Date());
 const current=configurations.find(c=>String(c.effective_from).slice(0,10)<=today);
 if(!current)throw Object.assign(new Error('Configurazione costi attuale non disponibile.'),{status:400});
 const configuration={...current,settings:{...current.settings,companyCalendar:calendar}},settings=configuration.settings;
 const codes=[...new Set([...(source.formula?.materials||[]),...(source.product?.packaging||[])].map(m=>m.code).filter(Boolean))];
 const [articles,station,filling]=await Promise.all([
  readCodeRows(admin,'ordini_prodotti_cache','codice_articolo',codes,'codice_articolo,costo_ultimo'),
  settings.laborRules?.station?.basis==='historical_productivity'?stationReader(admin,{persist:false,settings,companyCalendar:calendar}):null,
  input.finished&&settings.laborRules?.filling?.basis==='historical_pieces'?fillingReader(admin,{persist:false,settings,companyCalendar:calendar}):null]);
 return {row:calculateEstimateScenario(input,source,{today,configuration,articles:new Map(articles.map(a=>[String(a.codice_articolo).trim().toUpperCase(),a])),
  calendar:{companyCalendar:calendar,shifts:settings.shifts},
  stationContext:station?{policy:configuration,history:stationHistorySummary(station)}:null,
  fillingContext:filling?fillingPolicyContext(configuration,fillingHistorySummary(filling)):null})};
}
