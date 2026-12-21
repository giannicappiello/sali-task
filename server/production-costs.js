import {fillingPolicyContext} from "../src/features/production-costs/objective-policy.js";
import {readProductionEstimates} from './production-estimates.js';
import {calculateProductionEstimate} from './production-estimate-calculation.js';
import { editProductionDates } from "./production-date-editor.js";
import {recoverInvoiceIdentity} from "./production-invoice-identity.js";
import { recoverFormulaLinks } from "./production-formula-links.js";
import { readCostCalendar } from "./production-cost-calendar.js";
import {automaticInvoiceMatches} from "./production-invoice-links.js";
import { privateProductionRecord } from "../src/features/production-costs/private-report.js";
import { costSession } from "./production-action-session.js";
import { createProgremesClient } from "./progremes-readonly-client.js";
import { readAllRows, readRowsByIds } from "./private-orders-workbench.js";
import { calculateRecord, allocateBulkCosts, validateSettings, number, sumKnown } from "../src/features/production-costs/cost-engine.js";
import { withCustomerNames } from "../src/features/production-costs/search.js";
import { applicableConfiguration, historicalCostConfiguration } from "../src/features/production-costs/history.js";
import { resolveOctRevenue } from "../src/features/production-costs/commercial-revenue.js";
import { handleCostAI, approvedCostSettings } from "./ai/production-costs.js";
import { readStationHistory, stationHistorySummary } from "./production-station-history.js";
import { activeStationPolicy } from "../src/features/production-costs/station-history.js";
import { readFillingHistory,fillingHistorySummary } from "./production-filling-history.js";
import { activeFillingPolicy } from "../src/features/production-costs/filling-history.js";
import { validateOvertime,latestCostAdjustment } from "../src/features/production-costs/overtime.js";
import { recoverPackagingSl, slReferences } from "./mexal/production-packaging-sl.js";
import { recoverProductionOct } from "./mexal/production-oct.js";
import { needsOctRecovery,octRecoverySignature } from "./production-oct-refresh.js";

const fail = (message,status=400) => Object.assign(new Error(message),{status});
const check = (result) => {if(result.error)throw result.error;return result.data;};
const CONFIG="produzione.configurazione_costi",REPORT="produzione.consuntivi";
export { costSession } from "./production-action-session.js";

function scoped(rows,scope) {
 const codes=scope.customer_codes|| (scope.customer_code?[scope.customer_code]:[]);
 // Customer accounts are always bounded, including mixed-customer productions.
 if(!codes.length&&scope.mode!=="cliente")return rows;
 return rows.filter(r=>r.evidence.customerCode&&codes.includes(r.evidence.customerCode)&&
  (r.evidence.links||[]).every(l=>codes.includes(l.customerCode)));
}
async function recordFor(session,id) {
 const r=check(await session.admin.from("production_cost_records").select("*").eq("mes_order_id",id).maybeSingle());
 if(!r||!scoped([r],session.scope).length)throw fail("Produzione non disponibile.",404);
 return r;
}
export function configurationFor(evidence,configs) {
 return applicableConfiguration(evidence,configs);
}
async function readConfigurations(admin) {return readAllRows(()=>admin.from("production_cost_configurations").select("*").order("effective_from",{ascending:false}).order("created_at",{ascending:false}));}
export async function handleProductionCosts(req,body,{readOnly=false,sessionFactory=costSession}={}) {
 if(readOnly && (body.operation||"list")!=="list")throw fail("Lettura consuntivi: operazione non consentita.",400);
 const op=body.operation||"list",isAI=["ai-propose","ai-history","ai-proposal"].includes(op),isConfig=isAI||["configuration","save-configuration","machines","station-history","filling-history"].includes(op);
 const write=isAI||["dates-read","dates-preview","dates-save","save-configuration","adjust","overtime","allocate-invoice"].includes(op);
 const privateReport=op==="private-list"||op==="private-sync";
 const session=await sessionFactory(req,["estimates","calculate-estimate"].includes(op)?"produzione.preventivi":privateReport?"produzione.consuntivi_private":isConfig?CONFIG:REPORT,write),{admin,caller,profile}=session;
 if(op==="calculate-estimate")return calculateProductionEstimate(session,body.input);
 if(op==="estimates")return readProductionEstimates(session);
 if(isAI)return handleCostAI(req,body,session);
 if(["dates-read","dates-preview","dates-save"].includes(op)){
  const row=await recordFor(session,Number(body.id));
  const result=await editProductionDates(session,row,body);
  if(result.applied===true&&result.after){
   const current=await recordFor(session,row.mes_order_id), actual=result.after;
   const evidence={...current.evidence,works:current.evidence.works.map(w=>w.id===actual.productionId?{...w,start:actual.start,end:actual.end,personnel:(w.personnel||[]).map(p=>{
    const updated=actual.personnel?.find(x=>x.id===p.id);return updated?{...p,start:updated.start,end:updated.end}:p;
   })}:w)};
   const saved=await admin.from("production_cost_records").update({evidence,refreshed_at:new Date().toISOString()}).eq("mes_order_id",row.mes_order_id).eq("evidence",current.evidence).select("mes_order_id");
   if(saved.error||!saved.data?.length)return {...result,warning:"Date salvate in MES. Aggiornare lo storico dei consuntivi per riallineare la copia Workspace."};
  }
  return result;
 }
 if(op==="filling-history"){
  if(body.settings)validateSettings(body.settings);
  return {history:fillingHistorySummary(await readFillingHistory(admin,{settings:body.settings}))};
 }
 if(op==="station-history"){
  if(body.settings)validateSettings(body.settings);
  return {history:stationHistorySummary(await readStationHistory(admin,{settings:body.settings}))};
 }
 if(op==="configuration")return {configurations:await readConfigurations(admin),companyCalendar:await readCostCalendar(admin),canWrite:session.canWrite};
 if(op==="save-configuration"){
  validateSettings(body.settings);
  const settings=await approvedCostSettings(admin,profile.id,body);
  delete settings.companyCalendar;
  if(settings.laborRules?.station?.basis==="historical_productivity"&&settings.shifts.length>1){
   const calendarCheck=await readStationHistory(admin,{settings});
   if(calendarCheck.errorCode==="INVALID_COST_CALENDAR")throw fail(calendarCheck.error);
  }
  if(settings.laborRules?.filling?.basis==="historical_pieces"&&settings.shifts.length>1){
   const calendarCheck=await readFillingHistory(admin,{settings});
   if(calendarCheck.errorCode==="INVALID_COST_CALENDAR")throw fail(calendarCheck.error);
  }
  if(!/^\d{4}-\d{2}-\d{2}$/.test(body.effectiveFrom||""))throw fail("Data di decorrenza obbligatoria.");
  const configuration=check(await admin.from("production_cost_configurations").insert({
   settings,effective_from:body.effectiveFrom,created_by:profile.id,note:String(body.note||"").slice(0,2000),apply_to_history:body.applyToHistory===true
  }).select().single());
  check(await admin.rpc("production_cost_assign_missing_configurations"));
  if(body.applyToHistory===true){
   const history=await readAllRows(()=>admin.from("production_cost_records").select("*").order("mes_order_id"));
   const targets=history;
   for(let offset=0;offset<targets.length;offset+=100)check(await admin.from("production_cost_adjustments").insert(
    targets.slice(offset,offset+100).map(r=>({mes_order_id:r.mes_order_id,details:{configurationId:configuration.id},
     reason:"Applicazione esplicita della versione costi a tutte le lavorazioni pregresse",created_by:profile.id}))));
  }
  return {configuration};
 }
 if(op==="machines")return {machines:await createProgremesClient().request("production-cost-machines")};
 if(op==="sync-oct"){
  const row=await recordFor(session,Number(body.id));
  const recovery=await recoverProductionOct(row.evidence);
  // Re-read before merging so simultaneous SL recovery cannot be overwritten.
  const current=await recordFor(session,row.mes_order_id);
  const evidence={...current.evidence,recoveredOctLines:recovery.lines,
   octRecovery:{warnings:recovery.warnings,recoveredAt:recovery.recoveredAt,targetSignature:octRecoverySignature(row.evidence)}};
  check(await admin.from("production_cost_records").update({evidence}).eq("mes_order_id",row.mes_order_id));
  return {recovered:recovery.lines.length,warnings:recovery.warnings};
 }
 if(op==="sync-product-sl"){
  const row=await recordFor(session,Number(body.id));
  const recovery=await recoverPackagingSl(row.evidence);
  const evidence={...row.evidence,historicalProductSl:recovery.documents,productSlRecovery:{warnings:recovery.warnings,recoveredAt:recovery.recoveredAt}};
  check(await admin.from("production_cost_records").update({evidence,refreshed_at:new Date().toISOString()}).eq("mes_order_id",row.mes_order_id));
  return {recovered:recovery.documents.length,warnings:recovery.warnings};
 }
 if(op==="sync"||op==="private-sync"){
  // A page is atomic. The browser advances only after successful persistence;
  // repeated pages update evidence without overwriting the frozen cost revision.
  const page=Number(body.page||1);
  if(!Number.isInteger(page)||page<1||page>100000)throw fail("Pagina non valida.");
  let result;
  try {result=await createProgremesClient({timeoutMs: 300000}).request("production-cost-evidence",{page,pageSize:100});}
  catch(error){throw fail(error.upstreamStatus===404?"Aggiornare MES: il collegamento ai consuntivi non è ancora installato. I dati già importati restano disponibili.":"MES non raggiungibile per i consuntivi. I dati già importati restano disponibili.",502);}
  const configs=await readConfigurations(admin);
  const existing=await readAllRows(()=>admin.from("production_cost_records").select("*").order("mes_order_id"));
  const incomingIds=new Set(result.items.map(e=>e.id));
  result.items=recoverFormulaLinks([...existing.filter(r=>!incomingIds.has(r.mes_order_id)).map(r=>r.evidence),...result.items]).filter(e=>incomingIds.has(e.id));
  const byId=new Map(existing.map(x=>[x.mes_order_id,x]));
  const identityLines=await readRowsByIds(admin,"mexal_fatture_vendita_righe","codice_articolo",result.items.filter(e=>!e.customerCode).map(e=>e.articleCode));
  const identityHeaders=await readRowsByIds(admin,"mexal_fatture_vendita","id",identityLines.map(l=>l.fattura_id));
  const identityEvidence=[...existing.filter(r=>!incomingIds.has(r.mes_order_id)).map(r=>r.evidence),...result.items];
  result.items=result.items.map(e=>recoverInvoiceIdentity(e,identityEvidence,identityHeaders,identityLines));

  for(const e of result.items){
   const old=byId.get(e.id);
   const customerOverride=old?.evidence?.confirmedCustomer;
   if(customerOverride&&customerOverride.articleCode===e.articleCode&&customerOverride.orderNumber===e.orderNumber){
    e.confirmedCustomer=customerOverride;
    e.customerCode=customerOverride.customerCode;
    e.customerName=customerOverride.customerName;
   }
   e.historicalProductSl=old?.evidence?.historicalProductSl||[];
   e.productSlRecovery=old?.evidence?.productSlRecovery;
   e.recoveredOctLines=old?.evidence?.recoveredOctLines||[];
   e.octRecovery=old?.evidence?.octRecovery;
   e.authorizedInvoicePricing=old?.evidence?.authorizedInvoicePricing;
   check(await admin.from("production_cost_records").upsert({mes_order_id:e.id,evidence:e,
    configuration_id:old?.configuration_id||configurationFor(e,configs)?.id||null,refreshed_at:new Date().toISOString()}));
  }
  const recoveryIds=scoped(result.items.map(e=>({evidence:e})),session.scope)
   .filter(r=>slReferences(r.evidence.productSlReference).length).map(r=>r.evidence.id);
  const octRecoveryIds=scoped(result.items.map(e=>({evidence:e})),session.scope).filter(r=>needsOctRecovery(r.evidence)).map(r=>r.evidence.id);
  return {page,total:result.total,imported:result.items.length,hasMore:page*100<result.total,recoveryIds,octRecoveryIds};
 }
 if(op==="overtime"){
  const source=await recordFor(session,Number(body.id));
  if(!String(body.reason||"").trim())throw fail("Indicare la fonte dello straordinario.");
  const now=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Rome",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit"}).format(new Date()).replace(" ","T");
  const overtime=validateOvertime(body.overtime,source.evidence.works||[],now);
  check(await admin.from("production_cost_adjustments").insert({mes_order_id:Number(body.id),details:{overtime},reason:String(body.reason).slice(0,2000),created_by:profile.id}));
  return {saved:true};
 }
 if(op==="adjust"){
  await recordFor(session,Number(body.id));
  if(!String(body.reason||"").trim())throw fail("Indicare la fonte del dato consuntivo.");
  const washes=body.washes||[];
  if(!Array.isArray(washes)||washes.some(w=>!Number.isInteger(Number(w.productionId))||!Number.isInteger(Number(w.count))||Number(w.count)<0||number(w.minutes)===null||Number(w.minutes)<0))throw fail("Lavaggi non validi.");
  const source=await recordFor(session,Number(body.id));
  if(washes.some(w=>!source.evidence.works.some(x=>x.id===Number(w.productionId))))throw fail("Lavorazione non appartenente alla produzione.");
  check(await admin.from("production_cost_adjustments").insert({mes_order_id:body.id,details:{washes},reason:String(body.reason).slice(0,2000),created_by:profile.id}));
  return {saved:true};
 }
 if(op==="invoice-candidates"||op==="allocate-invoice"){
  const row=await recordFor(session,Number(body.id)),e=row.evidence;
  const invoices=await readAllRows(()=>caller.from("mexal_fatture_vendita").select("id,sigla,serie,numero,data_documento,codice_cliente").eq("codice_cliente",e.customerCode).order("id"));
  const lines=(await readRowsByIds(caller,"mexal_fatture_vendita_righe","fattura_id",invoices.map(x=>x.id)))
   .filter(l=>l.codice_articolo===e.articleCode&&number(l.quantita)!==null&&Math.abs(Number(l.quantita))>0)
   .map(l=>({...l,document:invoices.find(i=>i.id===l.fattura_id)}));
  if(op==="invoice-candidates")return {lines};
  const line=lines.find(l=>String(l.id)===String(body.lineId));
  if(!line)throw fail("Riga fattura non autorizzata o non compatibile con cliente e articolo.",403);
  if(number(body.quantity)===null||Number(body.quantity)<=0)throw fail("Quantità non valida.");
  check(await admin.rpc("production_cost_allocate_invoice",{p_order:Number(body.id),p_line:Number(body.lineId),p_quantity:Number(body.quantity),p_user:profile.id}));
  return {saved:true};
 }
 if(op!=="list"&&!privateReport)throw fail("Operazione non disponibile.");
 const [records,configs,adjustments]=await Promise.all([
  readAllRows(()=>admin.from("production_cost_records").select("*").order("mes_order_id")),readConfigurations(admin),
  readAllRows(()=>admin.from("production_cost_adjustments").select("*").order("created_at",{ascending:false}).order("id"))]);
 const companyCalendar=await readCostCalendar(admin);
 for(const config of configs)config.settings={...config.settings,companyCalendar};
 const recovered=recoverFormulaLinks(records.map(r=>r.evidence));
 for(let i=0;i<records.length;i++)records[i].evidence=recovered[i];
 const visible=scoped(records,session.scope);
 const revalued=new Map(visible.map(r=>[r.mes_order_id,historicalCostConfiguration(r.evidence,configs,adjustments.filter(a=>a.mes_order_id===r.mes_order_id))]));
 const revaluedIds=new Set([...revalued.values()].filter(Boolean).map(c=>c.id));
 const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Rome",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
 const policy=activeStationPolicy(configs,today);
 const needsHistory=policy||configs.some(c=>c.settings?.laborRules?.station?.basis==="historical_productivity");
 const fillingPolicy=activeFillingPolicy(configs,today);
 const needsFillingHistory=fillingPolicy||configs.some(c=>c.settings?.laborRules?.filling?.basis==="historical_pieces");
 const [sourceHistory,sourceFillingHistory]=await Promise.all([
  needsHistory?readStationHistory(admin,{persist:!readOnly,settings:policy?.settings,companyCalendar}):null,
  needsFillingHistory?readFillingHistory(admin,{persist:!readOnly,settings:fillingPolicy?.settings,companyCalendar}):null
 ]);
 const fillingHistory=fillingHistorySummary(sourceFillingHistory),fillingHistoriesByConfig=new Map();
 if(needsFillingHistory&&sourceFillingHistory&&!sourceFillingHistory.error){
  await Promise.all(configs.filter(c=>c.settings?.laborRules?.filling?.basis==="historical_pieces"&&(!fillingPolicy||revaluedIds.has(c.id))).map(async c=>{
   fillingHistoriesByConfig.set(c.id,c.id===fillingPolicy?.id?fillingHistory:fillingHistorySummary(await readFillingHistory(admin,{persist:false,request:async()=>[sourceFillingHistory],settings:c.settings,companyCalendar})));
  }));
 }
 const history=stationHistorySummary(sourceHistory);
 const historiesByConfig=new Map();
 if(needsHistory&&sourceHistory&&!sourceHistory.error){
  await Promise.all(configs.filter(c=>c.settings?.laborRules?.station?.basis==="historical_productivity"&&(!policy||revaluedIds.has(c.id))).map(async c=>{
   historiesByConfig.set(c.id,c.id===policy?.id?history:stationHistorySummary(await readStationHistory(admin,{persist:false,request:async()=>[sourceHistory],settings:c.settings,companyCalendar})));
  }));
 }
 const currentWorks=new Map((sourceHistory?.works||[]).map(w=>[w.id,w]));
 const currentFillingWorks=new Map((sourceFillingHistory?.works||[]).map(w=>[w.id,w]));
 // Enrich only customers belonging to already-authorized productions, including
 // all OCT customers of a shared production. Do not overwrite historical evidence.
 const customerCodes=[...new Set(visible.flatMap(r=>[r.evidence.customerCode,...(r.evidence.links||[]).map(l=>l.customerCode)]).map(c=>String(c||"").trim()).filter(Boolean))];
 const customerNames=new Map();
 for(let start=0;start<customerCodes.length;start+=100){
  const customers=await readAllRows(()=>admin.from("crm_classified_customers").select("codice_cliente,ragione_sociale")
   .in("codice_cliente",customerCodes.slice(start,start+100)).order("codice_cliente"));
  for(const customer of customers)if(customer.ragione_sociale?.trim())customerNames.set(String(customer.codice_cliente).trim(),customer.ragione_sociale);
  const missing=customerCodes.slice(start,start+100).filter(code=>!customerNames.has(code));
  if(missing.length){
   const cached=check(await admin.from("ordini_clienti_cache").select("codice_cliente,ragione_sociale").in("codice_cliente",missing));
   for(const customer of cached)if(customer.ragione_sociale?.trim())customerNames.set(String(customer.codice_cliente).trim(),customer.ragione_sociale);
  }

 }
 const ids=visible.map(x=>x.mes_order_id);

 const allocations=await readAllRows(()=>admin.from("production_cost_invoice_allocations").select("*").order("id"));
 const allowedAllocations=allocations.filter(a=>ids.includes(a.mes_order_id));
 const invoiceLines=await readRowsByIds(caller,"mexal_fatture_vendita_righe","id",allowedAllocations.map(a=>a.invoice_line_id));
 const invoiceHeaders=await readRowsByIds(caller,"mexal_fatture_vendita","id",invoiceLines.map(a=>a.fattura_id));
 const orderLines=await readRowsByIds(caller,"ordini_righe","id",visible.flatMap(r=>(r.evidence.links||[]).map(l=>l.lineId)));
 const linkedHeaders=[];
 for(let start=0;start<customerCodes.length;start+=100){
 linkedHeaders.push(...await readAllRows(()=>caller.from("mexal_fatture_vendita").select("id,sigla,serie,numero,data_documento,codice_cliente,dati_mexal").eq("sigla","FT").in("codice_cliente",customerCodes.slice(start,start+100)).order("id")));
 }
 const linkedLines=await readRowsByIds(caller,"mexal_fatture_vendita_righe","fattura_id",linkedHeaders.map(h=>h.id));
 const allEvidence=records.map(x=>x.evidence);
 const calc=visible.map(r=>{
  const e=withCustomerNames(r.evidence,customerNames);
  if(sourceHistory&&!sourceHistory.error)e.works=(e.works||[]).map(w=>w.phase==="Semilavorato"&&currentWorks.has(w.id)?{...w,...currentWorks.get(w.id)}:w);
  if(sourceFillingHistory)e.works=(e.works||[]).map(w=>{
   const current=currentFillingWorks.get(w.id);
   return current&&current.orderId===r.mes_order_id&&current.phase===w.phase?{...w,...current}:w;
  });
  const oct=resolveOctRevenue(e,orderLines,allEvidence);
  const matches=allowedAllocations.filter(a=>a.mes_order_id===r.mes_order_id).map(a=>{
   const l=invoiceLines.find(x=>String(x.id)===String(a.invoice_line_id)),h=invoiceHeaders.find(x=>x.id===l?.fattura_id);
   const sign=h?.sigla?.toUpperCase()==="NC"?-1:1;
   return {...a,document:h,line:l,quantity:sign*Number(a.quantity),amount:l&&h&&number(l.valore_netto)!==null?sign*Math.abs(Number(l.valore_netto))*Number(a.quantity)/Math.abs(Number(l.quantita)):null};
  });
  matches.push(...automaticInvoiceMatches(e,allEvidence,linkedHeaders,linkedLines,allocations));
  const commercial={...oct,invoiceRevenue:sumKnown(matches.map(x=>x.amount)),invoicedQuantity:matches.length&&matches.every(x=>x.quantity!=null)?matches.reduce((s,x)=>s+x.quantity,0):null,invoices:matches};
  const audit=adjustments.filter(a=>a.mes_order_id===r.mes_order_id);
  const override=revalued.get(r.mes_order_id);
  const config=override||configs.find(c=>c.id===r.configuration_id)||configurationFor(e,configs);
  const stationPolicy=override?(config.settings?.laborRules?.station?.basis==="historical_productivity"?config:null):policy;
  const piecePolicy=override?(config.settings?.laborRules?.filling?.basis==="historical_pieces"?config:null):fillingPolicy;
  const stationContext=stationPolicy||config?.settings?.laborRules?.station?.basis==="historical_productivity"?{policy:stationPolicy,history:historiesByConfig.get(stationPolicy?.id||config?.id)||history}:null;
  const fillingContext=piecePolicy||config?.settings?.laborRules?.filling?.basis==="historical_pieces"?fillingPolicyContext(piecePolicy,fillingHistoriesByConfig.get(piecePolicy?.id||config?.id)||fillingHistory):null;
  return {...calculateRecord(e,config,latestCostAdjustment(audit),commercial,undefined,stationContext,fillingContext),audit,refreshedAt:r.refreshed_at};
 });
 const calculated=allocateBulkCosts(calc);
 if(privateReport)return {records:calculated.map(privateProductionRecord),canWrite:false};
 return {records:calculated,canWrite:session.canWrite,configurationsAvailable:configs.length};
}
