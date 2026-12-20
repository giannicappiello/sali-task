import { productionCalendarRequest } from './hr-production-calendar.js';
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { privateWorkbenchSession, loadPrivateWorkbenchOrders, assertPrivateWorkbenchDetailScope } from "./private-orders-workbench.js";
import { listProductionWorkbench, productionWorkbenchDetail } from "./workspacemes-workbench.js";
import { privateWorkbenchMatchesSearch } from "../src/modules/orders/services/privateWorkbenchSearch.js";

function database(tables = {}, rpcs = {}, apiRowCap = Infinity) {
  return {
    auth: { getUser: async () => ({ data: { user: { id: "AUTH" } } }) },
    rpc: async (name) => ({ data: rpcs[name] ?? null }),
    from(table) {
      let rows = [...(tables[table] || [])], single = false;
      const query = {
        select: () => query,
        eq: (key, value) => { rows = rows.filter((row) => row[key] === value); return query; },
        in: (key, values) => { rows = rows.filter((row) => values.includes(row[key])); return query; },
        order: (key, opts = {}) => { rows.sort((a, b) => String(a[key] ?? "").localeCompare(String(b[key] ?? "")) * (opts.ascending === false ? -1 : 1)); return query; },
        limit: (n) => { rows = rows.slice(0, n); return query; },
        range: (a, b) => { rows = rows.slice(a, b + 1); return query; },
        maybeSingle: () => { single = true; return query; },
        then: (resolve, reject) => Promise.resolve({ data: single ? rows[0] || null : rows.slice(0, apiRowCap), error: null }).then(resolve, reject),
      };
      return query;
    },
  };
}

test("global OCT pagination retains OC/2/640 and existing late RdP links without writes", async () => {
  const headers = Array.from({length: 1205}, (_, i) => ({
    id: String(i).padStart(5, "0"), origine: "mexal_oct", codice_cliente: "ALFA",
    mexal_sigla: "OC", mexal_serie: 2, mexal_numero: i + 1, data_consegna: "2026-12-01",
  }));
  const requests = headers.filter(o => o.mexal_numero !== 640).map(o => ({
    id: `R${o.id}`, ordine_id: o.id, rdp_number: Number(o.id)+1,
    workspace_status: "READY", contract_version: 4, created_at: "2026-11-25",
  }));
  const tables = {
    ordini_testate: headers,
    ordini_righe: headers.map(o => ({id:`L${o.id}`,ordine_id:o.id,codice_articolo:"BT0086",quantita:5000,mexal_attiva:true})),
    workspace_production_requests: requests,
    workspace_production_request_items: requests.map(r => ({id:`I${r.id}`,production_request_id:r.id,ordine_id:r.ordine_id,ordine_riga_id:`L${r.ordine_id}`})),
    workspace_v4_previews: requests.map(r => ({id:`P${r.id}`,production_request_id:r.id})),
    workspace_v4_confirmation_mirrors: requests.map(r => ({id:`C${r.id}`,preview_id:`P${r.id}`})),
    workspace_production_request_audit: [],
  };
  const result = await listProductionWorkbench({admin:database(tables,{},1000)});
  assert.equal(result.items.length,1205);
  const target = result.items.filter(o => o.label === "OC/2/640");
  assert.equal(target.length,1);
  assert.equal(target[0].requestId,null);
  assert.equal(target[0].stage,"evaluation");
  assert.equal(target[0].lines[0].articleCode,"BT0086");
  assert.equal(target[0].quantity,5000);
  const late = result.items.find(o => o.id === "01204");
  assert.equal(late.requestId,"R01204");
  assert.equal(late.rdpNumber,1205);
  assert.notEqual(late.stage,"evaluation");
  const scoped = await listProductionWorkbench({admin:database({...tables,ordini_testate:[...headers,{...headers[0],id:"foreign",codice_cliente:"BETA"}]},{},1000),customerCode:"ALFA"});
  assert.equal(scoped.items.length,1205);
  assert.ok(scoped.items.every(o=>o.id!=="foreign"));
  const backing = database(tables,{},1000);
  const failing = {from(table) {
    const query=backing.from(table), range=query.range;
    query.range=(a,b)=>table==="ordini_testate" && a===500
      ? Promise.resolve({data:null,error:new Error("second page unavailable")}) : range(a,b);
    return query;
  }};
  await assert.rejects(listProductionWorkbench({admin:failing}),/second page unavailable/);
});
const orders = [
  { id: "A", modulo_ordini: "private", origine: "mexal_oct", codice_cliente: "ALFA", codice_agente_mexal: "AG1", mexal_sigla: "OC", mexal_serie: "2", mexal_numero: 139, data_consegna: "2026-09-20" },
  { id: "B", modulo_ordini: "private", origine: "mexal_oct", codice_cliente: "BETA", codice_agente_mexal: "AG2" },
  { id: "PR", modulo_ordini: "prof", codice_cliente: "ALFA", codice_agente_mexal: "AG1" },
  { id: "DRAFT", modulo_ordini: "private", origine: "workspace", codice_cliente: "ALFA", codice_agente_mexal: "AG1", numero_ordine_visualizzato: "W/123", stato: "bozza" },
];
function session(scope, overrides = {}) {
  const admin = database({
    utenti: [{ id: "U", auth_user_id: "AUTH", attivo: true, ruoli: { amministratore_workspace: false }, ...overrides.profile }],
    integrazioni_utenti: [{ utente_id: "U", modulo: "gestione_ordini_private", enabled: overrides.enabled !== false }],
  }, { workspace_module_enabled_for_user: overrides.module !== false });
  const caller = database({ ordini_testate: orders }, {
    workspace_session_access: { scope, access: { role: { livello_accesso: "lettura" }, module_levels: { ordini_private: overrides.level || "lettura" } } },
    workspace_private_customer_codes: ["ALFA", "BETA"],
    visible_mexal_agent_codes: ["AG2"],
  });
  return privateWorkbenchSession({ headers: { authorization: "Bearer QA" } }, { admin, caller });
}
test("private director sees all PRIVATE, never PR; operational agents need not match", async () => {
  assert.deepEqual((await session({ mode: "team", commercial_mode: "team", private_commercial_read: true })).orders.map((o) => o.id).sort(), ["A", "B", "DRAFT"]);
});
test("multiple linked customers override global commercial scope and integration", async () => {
  assert.deepEqual((await session({ commercial_mode: "tutti", customer_codes: ["ALFA", "BETA"] }, { enabled: false })).orders.map((o) => o.id).sort(), ["A", "B", "DRAFT"]);
  assert.deepEqual((await session({ commercial_mode: "tutti", customer_codes: ["BETA"] })).orders.map((o) => o.id), ["B"]);
});
test("agent scope and no-scope fail closed", async () => {
  assert.deepEqual((await session({ mode: "team" })).orders.map((o) => o.id), ["B"]);
  assert.deepEqual(await loadPrivateWorkbenchOrders(database({ ordini_testate: orders }), { column: "codice_agente_mexal", values: [] }), []);
});
test("denies missing login, disabled account, module, integration and read level", async () => {
  await assert.rejects(privateWorkbenchSession({ headers: {} }), { status: 401 });
  for (const overrides of [{ profile: { attivo: false } }, { module: false }, { enabled: false }, { level: "nessuno" }]) {
    await assert.rejects(session({ commercial_mode: "tutti" }, overrides), { status: 403 });
  }
});
test("all pages are loaded without 500/1000-row truncation and drafts are retained", async () => {
  const many = Array.from({ length: 1103 }, (_, index) => ({ ...orders[0], id: String(index).padStart(5, "0") }));
  const result = await loadPrivateWorkbenchOrders(database({ ordini_testate: many.concat(orders[2]) }), null);
  assert.equal(result.length, 1103);
});
test("one shared source returns the exact Workbench quantities and per-article state", async () => {
  const tables = {
    ordini_testate: [orders[0]],
    ordini_clienti_cache: [{ codice_cliente: "ALFA", ragione_sociale: "Alfa Laboratori" }],
    ordini_righe: [
      { id: "L1", ordine_id: "A", mexal_posizione: 1, codice_articolo: "FPCOM38", descrizione: "Shampoo", quantita: 3000, quantita_evasa: 100, unita_misura_oct: "KG" },
      { id: "L2", ordine_id: "A", mexal_posizione: 2, codice_articolo: "FP220", descrizione: "Spray", quantita: 600, unita_misura_oct: "KG" },
      { id: "FOREIGN", ordine_id: "PR", codice_articolo: "SECRET", quantita: 100 },
    ],
    workspace_production_requests: [{ id: "R", ordine_id: "A", rdp_number: 16, workspace_status: "CONFIRMED" }],
  };
  const productionOrders = [{ numeroOrdine: "RDP16", riferimentoOct: "OC/2/139", codiceArticolo: "FPCOM38", stato: "InProduzione" }];
  const admin = database(tables);
  const actual = await listProductionWorkbench({ admin, productionOrders, scopedOrders: [orders[0]] });
  const original = await listProductionWorkbench({ admin, productionOrders });
  assert.deepEqual(actual.items, original.items);
  assert.equal(actual.items[0].customer, "Alfa Laboratori");
  assert.equal(actual.items[0].lines[0].residualQuantity, 2900);
  assert.equal(actual.items[0].lines[0].productionStatus, "IN PRODUZIONE");
  assert.notEqual(actual.items[0].lines[1].productionStatus, "IN PRODUZIONE");
  assert.equal(actual.items[0].lines.length, 2);
  const completed = await listProductionWorkbench({ admin, scopedOrders: [orders[0]], productionOrders: [
    { ...productionOrders[0], stato: "Completato", completionDate: "2026-12-18T12:00:00Z" },
    { numeroOrdine: "RDP16-02", codiceArticolo: "FP220", stato: "Completato", completionDate: "2026-12-19T13:00:00Z" },
  ] });
  assert.equal(completed.items[0].completionDate, "2026-12-19T13:00:00.000Z");
  assert.equal(completed.items[0].lines[0].completionDate, "2026-12-18T12:00:00.000Z");
  assert.equal(completed.items[0].lines[1].completionDate, "2026-12-19T13:00:00.000Z");
});
test("a foreign request cannot be opened using an owned order ID", async () => {
  const admin = database({ workspace_production_requests: [{ id: "R", ordine_id: "B" }] });
  await assert.rejects(productionWorkbenchDetail({ admin, requestId: "R", orderId: "A", allowedOrderIds: ["A"] }), { status: 404 });
  assert.throws(() => assertPrivateWorkbenchDetailScope(["A", "B"], ["A"]), { status: 404 });
  assert.doesNotThrow(() => assertPrivateWorkbenchDetailScope(["A", "B"], ["A", "B"]));
});
test("global search includes customer, product, RDP, article state and dates across all stages", () => {
  const row = { customer: "Alfà Laboratori", label: "OC/2/139", rdpNumber: 16, deliveryDate: "2026-09-20", stage: "production", lines: [{ articleCode: "FP220", description: "Crema Q 10", productionStatus: "PIANIFICATO" }] };
  for (const search of ["", "alfa crema", "q 10", "RDP16", "20/09/2026", "PIANIFICATO", "139"]) assert.equal(privateWorkbenchMatchesSearch(row, search), true, search);
  assert.equal(privateWorkbenchMatchesSearch(row, "cliente assente"), false);
});
test("Private navigation hides old lists; existing PR/PH navigation and creation remain", async () => {
  const source = await readFile(new URL("../src/modules/orders/OrdersModule.jsx", import.meta.url), "utf8");
  const page = await readFile(new URL("../src/modules/orders/pages/PrivateOrdersDashboard.jsx", import.meta.url), "utf8");
  assert.match(source, /!privateModule && <OrdersModuleNavigation/);
  assert.match(source, /privateModule \? <PrivateOrdersDashboard \/> : <OrdersDashboard \/>/);
  assert.match(page, /Nuovo OCT/); assert.match(page, /Genera con AI/);
  assert.match(page, /<DetailPanel[^>]+readOnly/);
  assert.doesNotMatch(page, /rdp-tabs|Fabbisogni acquisto|Storico RdP|Ordini produzione MES|setInterval|enqueue/);
});

test('calendario cliente riusa la riconciliazione reale Produzioni senza ampliare il cliente', async () => {
 const admin = database({
  ordini_righe: [{id:'L1',ordine_id:'A',codice_articolo:'FP1',quantita:10}],
  workspace_production_requests: [{id:'R1',ordine_id:'A',rdp_number:16}],
 });
 const base={articleCode:'FP1',articleDescription:'Prodotto',start:'2026-09-20T08:00:00',end:'2026-09-20T16:00:00',status:'Pianificato',resourceCode:'ST7'};
 const result=await productionCalendarRequest({method:'GET',query:{from:'2026-09-01',to:'2026-09-30'}},{
  admin, authorize:async()=>({operations:['Production','Packaging'],orders:[orders[0]]}),
  readPlan:async()=>({items:[
   {...base,productionOrderId:1,orderNumber:'RDP16',operationType:'Production'},
   {...base,productionOrderId:1,orderNumber:'RDP16',operationType:'Packaging'},
   {...base,productionOrderId:2,orderNumber:'RDP160',operationType:'Production'},
  ]}),
 });
 assert.deepEqual(result.items.map(x=>x.operationType),['Production','Packaging']);
 assert.ok(result.items.every(x=>x.productionOrderId===1 && !x.resourceCode));
});

test("global OCT list retains late articles beyond the API row cap and excludes unrelated order lines", async () => {
  const textLines = Array.from({ length: 1100 }, (_, index) => ({
    id: `A-${String(index).padStart(4, "0")}`, ordine_id: "A", mexal_posizione: index + 1,
    riga_descrittiva: true, mexal_attiva: true, quantita: 0,
  }));
  const admin = database({
    ordini_testate: [orders[0], { ...orders[1], mexal_numero: 1063 }],
    ordini_righe: [...textLines,
      { id: "A-late", ordine_id: "A", mexal_posizione: 1101, codice_articolo: "CO0020", quantita: 9600, mexal_attiva: true },
      { id: "B-late", ordine_id: "B", mexal_posizione: 1102, codice_articolo: "CO0020", quantita: 9600, mexal_attiva: true },
      { id: "outside", ordine_id: "NOT-DISPLAYED", mexal_posizione: 1, codice_articolo: "UNRELATED", quantita: 100 },
      { id: "inactive", ordine_id: "A", mexal_posizione: 1103, codice_articolo: "OLD", quantita: 100, mexal_attiva: false },
    ],
    workspace_production_requests: [],
  }, {}, 1000);
  const result = await listProductionWorkbench({ admin });
  assert.equal(result.items.length, 2);
  for (const id of ["A", "B"]) {
    const order = result.items.find(row => row.id === id);
    assert.equal(order.ready, true);
    assert.equal(order.productiveLineCount, 1);
    assert.equal(order.quantity, 9600);
    assert.equal(order.lines[0].articleCode, "CO0020");
  }
  assert.equal(result.items.find(row => row.id === "A").lineCount, 1101);
});

test("order overviews avoid full MES response payloads and retain active and historical RdP state", async () => {
  const tables = {
    ordini_testate: [orders[0]],
    ordini_righe: [{ id: "L", ordine_id: "A", codice_articolo: "FP1", quantita: 12 }],
    workspace_production_requests: [
      { id: "R-active", external_id: "E-active", ordine_id: "A", rdp_number: 18, workspace_status: "CONFIRMED", created_at: "2026-10-30" },
      { id: "R-old", external_id: "E-old", ordine_id: "A", rdp_number: 17, workspace_status: "CANCELLED", created_at: "2026-10-29", cancelled_at: "2026-10-30T08:00:00Z" },
    ],
    workspace_production_request_items: [{ id: "I", production_request_id: "R-active", ordine_id: "A", ordine_riga_id: "L", mes_payload: { requested: 12, free: 12, plannable: 0 } }],
  };
  for (const scopedOrders of [null, [orders[0]]]) {
    const backing = database(tables);
    let reads = 0;
    const admin = { from(table) {
      const query = backing.from(table);
      if (table === "workspace_production_requests") query.select = columns => {
        reads++;
        // Model the timeout caused by serializing the full MES analysis.
        assert.ok(!columns.split(",").some(column => ["*", "last_response"].includes(column.trim())), "overview requested the heavy MES response");
        return query;
      };
      return query;
    } };
    const result = await listProductionWorkbench({ admin, scopedOrders });
    assert.ok(reads > 0);
    assert.equal(result.items[0].requestExternalId, "E-active");
    assert.equal(result.items[0].rdpNumber, 18);
    assert.equal(result.items[0].lines[0].productionStatus, "COPERTO DA MAGAZZINO");
    assert.equal(result.history[0].rdpNumber, 17);
    assert.equal(result.history[0].sourceTimestamp, "2026-10-30T08:00:00Z");
  }
});


test("ricerca Dashboard Private include le date effettive di chiusura", () => {
  assert.equal(privateWorkbenchMatchesSearch({ completionDate: "2026-12-19T13:00:00Z" }, "19/12/2026"), true);
  assert.equal(privateWorkbenchMatchesSearch({ lines: [{ completionDate: "2026-12-18T13:00:00Z" }] }, "18/12/2026"), true);
});
