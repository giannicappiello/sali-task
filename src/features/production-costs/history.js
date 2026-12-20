import { issuedMaterials } from "./material-consumption.js";
const number = value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value)) ? Number(value) : null;

export function evidenceDate(evidence) {
 // A reconstructed formula is not a new production date.
 return String(evidence.baseline?.capturedAt || evidence.works?.find(w => w.start)?.start || evidence.date || "").slice(0,10);
}
export function applicableConfiguration(evidence, configurations) {
 const date=evidenceDate(evidence);
 return configurations.filter(c=>c.effective_from<=date).sort((a,b)=>
  b.effective_from.localeCompare(a.effective_from)||String(b.created_at).localeCompare(String(a.created_at)))[0]||null;
}
// Revaluation is explicit and independent of a frozen original forecast.
export function historicalCostConfiguration(evidence, configurations, audit = []) {
 const starts=(evidence.works||[]).map(w=>Date.parse(w.start)).filter(Number.isFinite);
 const stamp=starts.length?Math.min(...starts):Date.parse(evidence.date||evidence.baseline?.capturedAt);
 const explicitId=audit.find(row=>row.details?.configurationId)?.details.configurationId;
 return configurations.filter(c=>c.id===explicitId||c.apply_to_history===true&&Number.isFinite(stamp)&&Date.parse(c.created_at)>=stamp)
  .sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))||String(b.id).localeCompare(String(a.id)))[0]||null;
}
export function historicalConsumption(evidence) {
 return issuedMaterials(evidence).filter(m=>m.kind==="Raw");
}
export function legacyOrderRevenue(evidence, allEvidence) {
 const source=evidence.sourceOrder;
 if(!source||!source.mesLineId||source.articleCode!==evidence.articleCode||!source.unit||
  source.unit.toUpperCase()!==String(evidence.unit).toUpperCase()||!(source.quantity>0)||!(source.lineValue>0))return null;
 const siblings=[...new Map([...allEvidence,evidence].map(e=>[e.id??e,e])).values()].filter(e=>String(e.state).toUpperCase()!=="ANNULLATO"&&e.sourceOrder?.mesLineId===source.mesLineId);
 if(siblings.some(e=>e.articleCode!==source.articleCode||String(e.unit).toUpperCase()!==source.unit.toUpperCase()))return null;
 if(!(number(evidence.quantity)>0)||siblings.some(e=>!(number(e.quantity)>0)))return null;
 const allocated=siblings.reduce((sum,e)=>sum+Number(e.quantity),0);
 return Number(source.lineValue)*Number(evidence.quantity)/Math.max(Number(source.quantity),allocated,Number(evidence.quantity));
}
