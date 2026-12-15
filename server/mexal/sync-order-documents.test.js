import test from "node:test";
import assert from "node:assert/strict";
import { parseOcxBatch, isConfirmedMexalAbsence, isMissingMexalDocument, isOrderFullyMissingFromMexal, purgeEvictedOrderDocuments } from "./sync-order-documents.js";

test("riconosce come assente un documento eliminato da Mexal", () => {
  assert.equal(isMissingMexalDocument({ status: 404, message: "Not found" }), true);
  assert.equal(isMissingMexalDocument({ mexalResponse: { status: 410, body: "Risorsa non trovata" } }), true);
});

test("un ordine con tutti i documenti assenti non viene interpretato come evaso", () => {
  assert.equal(isOrderFullyMissingFromMexal([
    { numero: "11", stato_operativo: "ANNULLATO", presente_in_mexal: false },
  ]), true);
  assert.equal(isOrderFullyMissingFromMexal([
    { numero: "11", stato_operativo: "APERTO", presente_in_mexal: true },
  ]), false);
});

test("lo storico non viene cancellato neppure dai vecchi comandi di pulizia", async () => {
 const supabase={from(){throw new Error("Nessuna cancellazione o query consentita");}};
 const result=await purgeEvictedOrderDocuments({supabase,days:60});
 assert.equal(result.eliminati,0);
 assert.equal(result.conservazione_permanente,true);
});

test("rimozione OCX richiede il riferimento esatto attestato da Mexal", () => {
 const ref={serie:1,numero:"17657"};
 const observed='6001 - errore gestionale [Documento "OC1/17657" non trovato]';
 assert.equal(isConfirmedMexalAbsence({status:404,message:"Not found"},ref),false);
 assert.equal(isConfirmedMexalAbsence({status:422,message:'Documento "OC1/17657" non trovato'},ref),true);
 assert.equal(isConfirmedMexalAbsence({status:404,message:'Documento "OC1/91" non trovato'},ref),false);
 assert.equal(isConfirmedMexalAbsence({status:500,mexalResponse:{status:500},message:observed},ref),true);
 assert.equal(isConfirmedMexalAbsence({status:500,message:observed},ref),false);
 assert.equal(isConfirmedMexalAbsence({status:403,message:observed},ref),false);
 assert.equal(isConfirmedMexalAbsence({status:504,message:observed},ref),false);
 assert.equal(isConfirmedMexalAbsence({status:404,message:'Documento "OC1/17657" non trovato o con intestatario diverso'},ref),false);
});

test("lotto OCX: massimo dieci identificativi esatti e modalità esplicita", () => {
 const id="00000000-0000-0000-0000-000000000001";
 assert.deepEqual(parseOcxBatch({ids:[id,id],dryRun:true}),{ids:[id],dryRun:true});
 for(const input of [{ids:[id]}, {ids:[id],dryRun:"true"}, {ids:["OCX"],dryRun:true}, {ids:Array(11).fill(id),dryRun:true}, {ids:[],dryRun:true}]) {
   assert.throws(()=>parseOcxBatch(input),/UUID OCX/);
 }
});
