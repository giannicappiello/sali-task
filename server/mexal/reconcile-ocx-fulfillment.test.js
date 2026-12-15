import test from "node:test";
import assert from "node:assert/strict";
import { collectOcxFulfillment } from "./reconcile-ocx-fulfillment.js";

const source = {sigla:"OC", serie:1, numero:"91", anno:2026};
const reference = number => "/documenti/ordini-clienti/" + encodeURIComponent("OC+1+"+number);
const native = (numero,cod_modulo,items,customer="501.00001") => ({
  sigla:"OC", serie:1, numero, cod_modulo, cod_conto:customer, data_documento:"20261215",
  codice_articolo:items.map(([pos,code])=>[pos,code]),
  quantita:items.map(([pos,,qty])=>[pos,qty]),
  id_riga:items.map(([pos])=>[pos,pos+100]),
});
const history = (...numbers)=>numbers.map(numero_documento=>({sigla_documento:"OC",serie_documento:1,numero_documento}));
function fixture({records=history(91,92,92,93), docs={}, secondOcx}={}) {
  const values = {
    [reference(91)]: native(91,"X",[[1,"IT0035",4],[2,"IT0035",2]]),
    [reference(92)]: native(92,"M",[[1,"IT0035",6]]),
    [reference(93)]: native(93,"M",[[1,"IT0035",2]]),
    ...docs,
  };
  let reads = 0;
  const calls=[];
  const clientForYear=year=>({
    async getJson(path) {
      assert.equal(year,2026);
      calls.push(path);
      if (path === reference(91) && ++reads===2 && secondOcx) return secondOcx;
      if (!values[path]) throw new Error("Not found");
      return values[path];
    },
    async orderHistory(ref) {
      assert.deepEqual(ref,{series:1,number:91,year:2026});
      return {storia_ordine:records};
    },
  });
  return {calls,run:()=>collectOcxFulfillment({clientForYear,document:source,customerCode:"501.00001"})};
}

test("replaces OCX with exact native 4-piece residue and imports a distinct OCM with 6 pieces",async()=>{
  const f=fixture({records:history(91,92,92),docs:{[reference(91)]:native(91,"X",[[1,"IT0035",4]])}});
  const a=await f.run(), b=await f.run();
  assert.equal(a.lines[0].quantita,4);
  assert.equal(a.documents[0].lines[0].quantita,6);
  assert.equal(a.documents.length,1);
  assert.equal(f.calls.filter(call=>call===reference(92)).length,2);
  assert.deepEqual(a,b);
});

test("supports successive releases and repeat article codes without merging native rows",async()=>{
  const a=await fixture().run();
  assert.deepEqual(a.lines.map(x=>x.quantita),[4,2]);
  assert.deepEqual(a.documents.map(x=>x.number),[92,93]);
});

test("ignores other modules and non-order movements, rejects different customer",async()=>{
  const f=fixture({records:[...history(91,92),{sigla_documento:"BC",serie_documento:1,numero_documento:100}],docs:{[reference(92)]:native(92,"I",[[1,"IT0035",6]])}});
  assert.equal((await f.run()).documents.length,0);
  await assert.rejects(fixture({docs:{[reference(92)]:native(92,"M",[[1,"IT0035",6]],"501.00002")}}).run(),/Cliente OCM/);
});

test("does not produce a write payload for incomplete history or a changed source",async()=>{
  await assert.rejects(fixture({records:history(92)}).run(),/non attesta/);
  await assert.rejects(fixture({secondOcx:native(91,"X",[[1,"IT0035",3]])}).run(),/cambiato/);
  await assert.rejects(fixture({docs:{[reference(91)]:native(91,"M",[[1,"IT0035",6]])}}).run(),/non corrisponde/);
  await assert.rejects(fixture({docs:{[reference(91)]:native(91,"X",[])}}).run(),/senza residuo/);
});

test("known invoiced OCM is not recreated when its order no longer opens", async () => {
  const x = native(17810, "X",[[1,"IT0539",3],[2,"IT0039",6],[3,"IT0078",6],[4,"IT0448",6],[5,"IT0492",24],[6,"IT0490",12],[7,"IT0105",6],[8,"IT0058",18]]);
  const archived = { series:1, number:17809, year:2026 };
  const clientForYear = () => ({
    getJson: async path => {
      if (path === reference(17810)) return x;
      throw Object.assign(new Error("Documento non trovato"), { status: 404 });
    },
    orderHistory: async () => ({storia_ordine:history(17810,17809)}),
  });
  const params = {
    clientForYear, document:{...source, numero:"17810"}, customerCode:"501.00001",
    isMissing:error=>error.status===404,
    isAlreadyInvoicedOcm:async ref=>{assert.deepEqual(ref,archived);return true;},
  };
  const result = await collectOcxFulfillment(params);
  assert.equal(result.lines.length,8);
  assert.equal(result.lines.some(row=>row.codice_articolo==="IT0190"),false);
  assert.equal(result.documents.length,0);
  await assert.rejects(collectOcxFulfillment({...params,isAlreadyInvoicedOcm:async()=>false}), /non trovato/);
  await assert.rejects(collectOcxFulfillment({...params,isMissing:()=>false}), /non trovato/);
});

test("hard removal plan needs two exact absences and preserves genuinely new OCMs", async () => {
  let misses=0;
  const clientForYear=()=>({
    async getJson(path) {
      if (path === reference(91)) { misses++; throw Object.assign(new Error("not found"),{status:404}); }
      return native(92,"M",[[1,"IT0035",10]]);
    },
    async orderHistory() { return {storia_ordine:history(91,92)}; },
  });
  const result=await collectOcxFulfillment({clientForYear,document:source,customerCode:"501.00001",isMissing:error=>error.status===404});
  assert.equal(misses,2);
  assert.equal(result.missing,true);
  assert.equal(result.payload,null);
  assert.equal(result.lines.length,0);
  assert.equal(result.documents[0].number,92);
});

test("timeout or an OCX that reappears between reads never permits removal", async () => {
  for (const second of ["timeout","reappears"]) {
    let calls=0;
    const clientForYear=()=>({
      async getJson() {
        calls++;
        if (calls===1) throw Object.assign(new Error("not found"),{status:404});
        if (second==="timeout") throw Object.assign(new Error("timeout"),{status:504});
        return native(91,"X",[[1,"IT0035",4]]);
      },
      async orderHistory(){return {storia_ordine:[]};},
    });
    await assert.rejects(collectOcxFulfillment({clientForYear,document:source,customerCode:"501.00001",isMissing:error=>error.status===404}),/timeout|ricomparso/);
  }
});
