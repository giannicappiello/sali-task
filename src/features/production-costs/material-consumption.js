import { materialCode } from "./material-baseline.js";
import { packagingBaseline,productDocuments,productRows } from "./packaging-evidence.js";

// Classify mixed MES withdrawals by BOM/document evidence, never by prefixes.
// All source snapshots stay intact; only derived accounting rows are selected.
export function classifyMaterialRows(evidence,rows) {
 const products=productRows(evidence);
 const bulk=new Set([evidence.historicalPackaging?.bulkCode,...(evidence.historicalProductConsumption||[]).filter(m=>m.kind==="Bulk").map(m=>m.code),...products.filter(m=>m.kind==="Bulk").map(m=>m.code)].map(materialCode).filter(Boolean));
 const packaging=new Set([...packagingBaseline(evidence).rows,...(evidence.historicalProductConsumption||[]).filter(m=>m.kind==="Packaging"),...products.filter(m=>m.kind==="Packaging")].map(m=>materialCode(m.code)).filter(Boolean));
 return rows.map(m=>({...m,kind:m.kind==="Bulk"||bulk.has(materialCode(m.code))?"Bulk":m.kind==="Packaging"||packaging.has(materialCode(m.code))?"Packaging":"Raw"}));
}
const number=v=>v!==null&&v!==undefined&&v!==""&&Number.isFinite(Number(v))?Number(v):null;
export function issuedMaterials(evidence) {
 return classifyMaterialRows(evidence,(evidence.historicalMaterials||[]).filter(m=>m.withdrawnAt).map(m=>({...m,
  unitCost:number(m.currentUnitCost)>0?Number(m.currentUnitCost):null,source:"Prelievo MES",
  valuationSource:"Quantità scaricata in MES; costo ultimo disponibile, non prezzo SL storico"})));
}
function documentMaterials(documents) {
 return (documents||[]).flatMap(d=>(d.materials||[]).map(m=>({...m,source:"SL",document:d.document,date:d.date,valuationSource:d.valuationSource||"Snapshot SL conservato"})));
}
export function materialConsumptionEvidence(evidence) {
 const issues=issuedMaterials(evidence),bulkDocuments=classifyMaterialRows(evidence,documentMaterials(evidence.bulkSl));
 const raw=evidence.bulkSl?.length?bulkDocuments.filter(m=>m.kind==="Raw"):issues.filter(m=>m.kind==="Raw");
 const products=productRows(evidence),productPackaging=products.filter(m=>m.kind==="Packaging");
 const sourceRows=documentMaterials(productDocuments(evidence));
 const documents=classifyMaterialRows(evidence,sourceRows).filter(m=>m.kind==="Packaging");
 // Keep line provenance and the original product-SL classification together.
 const productCodes=new Set(productPackaging.map(m=>materialCode(m.code)));
 const product=documents.filter(m=>productCodes.has(materialCode(m.code)));
 const commitments=(evidence.historicalProductConsumption||[]).filter(m=>m.kind==="Packaging"&&m.consumedAt).map(m=>({...m,
  quantity:number(m.quantity)>0?Number(m.quantity):null,unitCost:number(m.currentUnitCost)>0?Number(m.currentUnitCost):null,
  source:"Impegno MES",valuationSource:"Fabbisogno consumato ricostruito; quantità zero nell'impegno non prova consumo effettivo nullo"}));
 const packaging=[],selected=new Set();
 // Alternative sources for one article must never be added together. Lots
 // within the selected source are retained and aggregated only for display.
 for(const rows of [product,bulkDocuments.filter(m=>m.kind==="Packaging"),issues.filter(m=>m.kind==="Packaging"),commitments]){
  const codes=new Set(rows.map(m=>materialCode(m.code)));
  packaging.push(...rows.filter(m=>!selected.has(materialCode(m.code))));
  for(const code of codes)selected.add(code);
 }
 const unknownCodes=new Set(products.filter(m=>m.kind==="Unknown").map(m=>materialCode(m.code)));
 const unclassified=sourceRows.filter(m=>unknownCodes.has(materialCode(m.code))).map(m=>({...m,sourceUnitCost:m.unitCost,unitCost:null,source:"Riga SL da classificare (esclusa dai costi MP/packaging)"}));
 return {raw,packaging,unclassified,recoveredRaw:evidence.bulkSl?.length?[]:raw,
  reconstructedPackaging:packaging.some(m=>m.source!=="SL")};
}
