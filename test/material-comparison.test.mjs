import test from "node:test";
import assert from "node:assert/strict";
import {fixture} from "./material-comparison-fixture.mjs";
import {calculateRecord} from "../src/features/production-costs/cost-engine.js";
import {displayRecord} from "../src/features/production-costs/cost-display.js";
import {materialComparison} from "../src/features/production-costs/material-comparison.js";
import {materialConsumptionEvidence} from "../src/features/production-costs/material-consumption.js";
import {currentDetailRecord} from "../src/features/production-costs/detail-record.js";
import {costRows} from "../src/features/production-costs/cost-display.js";
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,`${a} != ${b}`);

test("TEST-ORDER screenshot regression: 1901.50 packaging is classified once and cancels the false raw overrun",()=>{
 const e=fixture(),original=structuredClone(e),r=calculateRecord(e),view=displayRecord(r),table=materialComparison(r);
 close(r.actualMaterialSummary.value,1561.04);close(r.actualPackagingCost,1901.50);
 close(table.raw.actual.amount,1561.04);close(table.packaging.actual.amount,1901.50);
 close(table.total.actual.amount,3462.54);close(table.raw.variance,0);close(table.packaging.variance,0);
 close(view.actualMaterialCost,table.raw.actual.amount);close(view.actualPackagingCost,table.packaging.actual.amount);
 assert.deepEqual(e,original);assert.equal(table.rows.some(m=>m.code==="TEST-BULK"),false);
});
test("real lot issues are aggregated once per article, ignoring alternative commitments",()=>{
 const e=fixture();e.historicalMaterials=e.historicalMaterials.filter(m=>m.code!=="PK-BOTTLE");
 e.historicalMaterials.push({code:"PK-BOTTLE",quantity:3000,unit:"PZ",currentUnitCost:.28,lot:"A",withdrawnAt:"2026-11-27"},{code:"pk-bottle",quantity:2100,unit:"PZ",currentUnitCost:.28,lot:"B",withdrawnAt:"2026-11-27"});
 const row=materialComparison(calculateRecord(e)).rows.find(m=>m.code==="PK-BOTTLE");
 assert.equal(row.actual.quantity,5100);close(row.actual.amount,1428);close(row.variance,-28);assert.equal(row.actualRows.length,2);
});
test("confirmed SL quantity, price and explicit zero take precedence over current MES issues",()=>{
 const e=fixture();e.productSl=[{document:"SL/1/77",date:"2026-11-27",materials:[{code:"TEST-BULK",quantity:2500,unitCost:.65},{code:"PK-BOTTLE",quantity:0,unitCost:0,unit:"PZ"}]}];
 const row=materialComparison(calculateRecord(e)).rows.find(m=>m.code==="PK-BOTTLE");
 assert.equal(row.actual.quantity,0);assert.equal(row.actual.amount,0);assert.equal(row.actualRows[0].document,"SL/1/77");
 assert.equal(e.productSl[0].materials[1].quantity,0);
});
test("zero impegno with no actual issue is unknown, not an invented zero consumption",()=>{
 const e=fixture();e.historicalMaterials=e.historicalMaterials.filter(m=>m.code!=="PK-BOTTLE");
 const r=calculateRecord(e),table=materialComparison(r),row=table.rows.find(m=>m.code==="PK-BOTTLE");
 assert.equal(row.actual.quantity,null);assert.equal(row.actual.amount,null);assert.equal(r.actualPackagingCost,null);
 assert.equal(table.packaging.actual.partial,true);close(displayRecord(r).actualPackagingCost,table.packaging.actual.amount);
});
test("same article in incompatible units is not added together",()=>{
 const e=fixture();e.historicalMaterials.push({code:"PK-BOTTLE",quantity:3,unit:"KG",currentUnitCost:4,withdrawnAt:"2026-11-27"});
 const rows=materialComparison(calculateRecord(e)).rows.filter(m=>m.code==="PK-BOTTLE");
 assert.equal(rows.length,2);assert.equal(rows.find(m=>m.unit==="PZ").actual.quantity,5000);assert.equal(rows.find(m=>m.unit==="KG").actual.quantity,3);
});
test("mixed bulk SL packaging is classified separately while original documents remain intact",()=>{
 const e=fixture();e.bulkSl=[{document:"SL/1/12",materials:[{code:"MP1",quantity:2500,unitCost:.624416,unit:"KG"},{code:"PK-BOTTLE",quantity:5000,unitCost:.25,unit:"PZ"}]}];
 const original=structuredClone(e),r=calculateRecord(e);close(r.actualMaterialSummary.value,1561.04);
 const row=materialComparison(r).rows.find(m=>m.code==="PK-BOTTLE");close(row.actual.amount,1250);assert.deepEqual(e,original);
});
test("missing planned and used data are unknown; unexpected materials in a complete plan start from zero",()=>{
 const e=fixture();e.historicalMaterials.push({code:"EXTRA",quantity:2,unit:"KG",currentUnitCost:7,withdrawnAt:"2026-11-27"});
 const table=materialComparison(calculateRecord(e)),water=table.rows.find(m=>m.code==="RAW-WATER"),extra=table.rows.find(m=>m.code==="EXTRA");
 assert.equal(water.actual.quantity,null);assert.equal(water.actual.amount,null);assert.equal(extra.planned.amount,0);assert.equal(extra.variance,-14);
});
test("missing packaging prices remain partial and no alternative sources are duplicated",()=>{
 const e=fixture();e.historicalMaterials.find(m=>m.code==="PK-CAP").currentUnitCost=null;
 const r=calculateRecord(e),table=materialComparison(r);assert.equal(r.actualPackagingCost,null);
 close(table.packaging.actual.amount,1724.5);close(displayRecord(r).actualPackagingCost,1724.5);
 assert.equal(materialConsumptionEvidence(e).packaging.length,4);
});
test("retrieved SL rows work even without an original snapshot, and unclassified lines remain visible",()=>{
 const e=fixture();e.historicalProductSl=[{document:"SL/1/88",recoveredAt:"2026-11-30",materials:[{code:"PK-BOTTLE",kind:"Packaging",quantity:5100,unit:"PZ",unitCost:.2},{code:"UNCLASSIFIED",kind:"Unknown",quantity:3,unit:"KG",unitCost:9}]}];
 const table=materialComparison(e),packaging=table.rows.find(m=>m.code==="PK-BOTTLE"),unknown=table.rows.find(m=>m.code==="UNCLASSIFIED");
 assert.equal(packaging.actual.quantity,5100);close(packaging.actual.amount,1020);
 assert.equal(unknown.kind,"Unknown");assert.equal(unknown.actual.quantity,3);assert.equal(unknown.actual.amount,null);assert.equal(unknown.actualRows[0].sourceUnitCost,9);
});
test("opened detail follows a background report refresh instead of keeping the old raw/packaging summary",()=>{
 const latest=calculateRecord(fixture()),old=structuredClone(latest);
 old.actualMaterialSummary.value=3462.54;old.actualPackagingSummary.value=0;old.actualPackagingCost=0;
 const before=materialComparison(old);assert.equal(before.summaryMismatch,true);
 const current=currentDetailRecord(old,[latest]);assert.equal(current,latest);
 const table=materialComparison(current),summary=costRows(current).find(r=>r.name==="Materie prime");
 assert.equal(table.summaryMismatch,false);close(summary.a,table.raw.actual.amount);close(summary.p-summary.a,0);
 assert.equal(currentDetailRecord(null,[latest]),null);assert.equal(old.actualMaterialSummary.value,3462.54);
});
test("zero comparable line deltas are distinguished from non-comparable amounts in the total",()=>{
 const e=fixture();e.baseline.materials.push({code:"ONLY-PLANNED",quantity:10,unit:"KG",unitCost:2});
 const table=materialComparison(calculateRecord(e));
 assert.equal(table.raw.changedRows,0);close(table.raw.comparableVariance,0);close(table.raw.variance,20);close(table.raw.unmatchedPlanned,20);close(table.raw.unmatchedActual,0);
});
