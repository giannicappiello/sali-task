import {materialBaseline,materialCode} from "./material-baseline.js";
import {packagingBaseline} from "./packaging-evidence.js";
import {materialConsumptionEvidence} from "./material-consumption.js";

const number=v=>v!==null&&v!==undefined&&v!==""&&Number.isFinite(Number(v))?Number(v):null;
const unit=v=>String(v||"").trim().toUpperCase();
function aggregate(rows) {
 const quantities=rows.map(m=>number(m.quantity)),values=rows.map((m,i)=>quantities[i]!==null&&quantities[i]>=0&&number(m.unitCost)!==null?quantities[i]*Number(m.unitCost):null);
 const known=values.filter(v=>v!==null);
 return {quantity:rows.length&&quantities.every(q=>q!==null&&q>=0)?quantities.reduce((s,q)=>s+q,0):null,
  amount:known.length?known.reduce((s,v)=>s+v,0):null,partial:values.some(v=>v===null)};
}
function totals(rows) {
 const sum=side=>{const values=rows.map(r=>r[side].amount).filter(v=>v!==null);return {amount:values.length?values.reduce((s,v)=>s+v,0):null,partial:rows.some(r=>r[side].partial||r[side].amount===null)};};
 const planned=sum("planned"),actual=sum("actual");
 return {planned,actual,variance:planned.amount!==null&&actual.amount!==null?planned.amount-actual.amount:null};
}
export function materialComparison(record) {
 const plan=materialBaseline(record),consumption=materialConsumptionEvidence(record),packagingPlan=packagingBaseline(record);
 const sources=[
  ["Raw","planned",record.plannedMaterialRows??plan.rows],
  ["Packaging","planned",record.plannedPackaging??packagingPlan.rows],
  ["Raw","actual",record.actualMaterialRows??consumption.raw],
  ["Packaging","actual",record.actualPackagingRows??consumption.packaging],
  ["Unknown","actual",consumption.unclassified],
 ];
 const units=new Map();
 for(const [kind,,rows] of sources)for(const m of rows){const key=kind+":"+materialCode(m.code),u=unit(m.unit);if(!units.has(key))units.set(key,new Set());if(u)units.get(key).add(u);}
 const grouped=new Map();
 for(const [kind,side,rows] of sources)for(const m of rows){
  const code=materialCode(m.code),knownUnits=units.get(kind+":"+code),u=unit(m.unit)||(knownUnits?.size===1?[...knownUnits][0]:"");
  const key=JSON.stringify([kind,code,u]);
  if(!grouped.has(key))grouped.set(key,{key,code,kind,unit:u,description:m.description||"",plannedRows:[],actualRows:[]});
  const row=grouped.get(key);row.description ||= m.description||"";row[side+"Rows"].push(m);
 }
 const rows=[...grouped.values()].map(r=>{
  const planned=aggregate(r.plannedRows),actual=aggregate(r.actualRows);
  const complete=r.kind==="Raw"?plan.complete:r.kind==="Packaging"&&packagingPlan.rows.length>0&&packagingPlan.rows.every(m=>number(m.quantity)!==null);
  if(!r.plannedRows.length&&complete){planned.quantity=0;planned.amount=0;}
  // A missing issue is unknown. Only an explicit recorded zero is displayed as zero.
  return {...r,planned,actual,variance:planned.amount!==null&&actual.amount!==null?planned.amount-actual.amount:null};
 }).sort((a,b)=>["Raw","Packaging","Unknown"].indexOf(a.kind)-["Raw","Packaging","Unknown"].indexOf(b.kind)||a.code.localeCompare(b.code,"it",{numeric:true})||a.unit.localeCompare(b.unit));
 return {rows,raw:totals(rows.filter(r=>r.kind==="Raw")),packaging:totals(rows.filter(r=>r.kind==="Packaging")),total:totals(rows)};
}
