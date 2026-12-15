import test from "node:test";
import assert from "node:assert/strict";
import { collectOcxFulfillment } from "./reconcile-ocx-fulfillment.js";

const document = { sigla: "OC", serie: 1, numero: "17810", anno: 2026 };
const x = (overrides = {}) => ({ sigla: "OC", serie: 1, numero: 17810, data_documento: "20261130",
  cod_modulo: "X", cod_conto: "501.00000", codice_articolo: [[1,"IT0039"],[2,"IT0058"],[4,"IT0078"],[5,"IT0105"],
    [6,"IT0448"],[7,"IT0490"],[8,"IT0492"],[9,"IT0539"]],
  quantita: [[1,6],[2,18],[4,6],[5,6],[6,6],[7,12],[8,24],[9,3]], ...overrides });
const missing = Object.assign(new Error("Documento non trovato"), { status: 404 });
function source(...responses) {
  let index = 0;
  return { get reads() { return index; }, run: () => collectOcxFulfillment({
    clientForYear(year) {
      assert.equal(year, 2026);
      return {
        async getJson(path) {
          assert.equal(path, "/documenti/ordini-clienti/OC%2B1%2B17810");
          const result = responses[index++];
          if (result instanceof Error) throw result;
          return result;
        },
        orderHistory() { throw new Error("Non serve leggere lo storico OCM"); }
      };
    },
    document, customerCode: "501.00000", isMissing: error => error === missing,
  }) };
}

test("OCX 17810: solo 8 righe, 81 pezzi; nessuna dipendenza da OCM", async () => {
  const f = source(x(), x());
  const result = await f.run();
  assert.equal(f.reads, 2);
  assert.equal(result.lines.length, 8);
  assert.equal(result.lines.reduce((a,b) => a+b.quantita, 0), 81);
  assert.ok(result.lines.every(l => l.codice_articolo !== "IT0190"));
  assert.equal(result.documents, undefined);
});

test("doppia assenza certa; timeout o ricomparsa non consentono eliminazione", async () => {
  const f = source(missing,missing);
  assert.deepEqual(await f.run(), {payload:null,lines:[],missing:true});
  assert.equal(f.reads, 2);
  await assert.rejects(source(missing,x()).run(), /ricomparso/);
  await assert.rejects(source(missing,new Error("timeout")).run(), /timeout/);
});

test("rifiuta uno snapshot ambiguo o cambiato tra le due letture", async () => {
  await assert.rejects(source(x({cod_conto:"501.00001"})).run(), /non corrisponde/);
  await assert.rejects(source(x({cod_modulo:"M"})).run(), /non corrisponde/);
  await assert.rejects(source(x({data_documento:"20251130"})).run(), /anno/);
  await assert.rejects(source(x({codice_articolo:[],quantita:[]})).run(), /senza residuo/);
  await assert.rejects(source(x(),x({codice_articolo:[[1,"IT0039"]],quantita:[[1,1]]})).run(), /cambiato/);
});
