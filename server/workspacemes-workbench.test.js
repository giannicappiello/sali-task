import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { activeOctLines, confirmedV4ProductionRequest, diagnosticBlocks, diagnosticMatchesWorkbenchLine, loadAllProductionOrders, withProductionCompletionDates, productionCompletionDate, rdpProductionState, requestStage, resolveWorkbenchOctUnit, resolveWorkbenchUnits, v2DecisionAvailability, visibleDiagnostic, workbenchBomComponent, workbenchDetailLines, workbenchLineMappingStatus, workbenchLineProductionState, workbenchOrderBelongsToCustomer } from "./workspacemes-workbench.js";

test("il Workbench cliente riconosce esclusivamente il codice cliente associato", () => {
  assert.equal(workbenchOrderBelongsToCustomer({ codice_cliente: "501.02281" }, "501.02281"), true);
  assert.equal(workbenchOrderBelongsToCustomer({ mexal_cod_conto: "501.02281" }, "501.02281"), true);
  assert.equal(workbenchOrderBelongsToCustomer({ codice_cliente: "501.99999" }, "501.02281"), false);
});

test("lista e dettaglio Workbench applicano lo scope cliente sul server", async () => {
  const source = await readFile(new URL("./workspacemes-workbench.js", import.meta.url), "utf8");
  assert.match(source, /if \(expectedCustomerCode\) ordersQuery = ordersQuery\.in\("codice_cliente", Array.isArray\(expectedCustomerCode\) \? expectedCustomerCode : \[expectedCustomerCode\]\)/);
  assert.match(source, /some\(\(order\) => !workbenchOrderBelongsToCustomer\(order, expectedCustomerCode\)\)/);
  assert.match(source, /OCT o RdP non disponibile per il cliente associato/);
});

test("le API Workbench derivano lo scope dall'associazione anagrafica e negano operazioni globali al cliente", async () => {
  const source = await readFile(new URL("./mexal/automation-handler.js", import.meta.url), "utf8");
  assert.match(source, /workspace_customer_user_links/);
  assert.match(source, /customerCode = await authorizedCustomerCode\(admin\)/);
  assert.match(source, /rejectCustomerScopedOperation\(admin, "Aggiornamento globale OCT"\)/);
  assert.match(source, /rejectCustomerScopedOperation\(admin, "Fabbisogni acquisto"\)/);
});

test("le route locali Production richiedono i permessi e il Workbench cliente nasconde le aree globali", async () => {
  const production = await readFile(new URL("../src/pages/Production/Production.jsx", import.meta.url), "utf8");
  const workbench = await readFile(new URL("../src/pages/Production/RdpWorkbench.jsx", import.meta.url), "utf8");
  assert.match(production, /sectionPath === "diagnostica"[\s\S]*isAdminUser/);
  assert.match(production, /sectionPath === "fabbisogni-acquisto"[\s\S]*!customerScoped/);
  assert.match(workbench, /customerScoped \? TABS\.filter/);
  assert.match(workbench, /!customerScoped && <button[^>]+rdp-toolbar-refresh/);
});

test("il dettaglio Workbench legge la data reale della revisione distinta", async () => {
  const source = await readFile(new URL("./workspacemes-workbench.js", import.meta.url), "utf8");
  assert.match(source, /workspace_finished_bom_revisions[\s\S]*unit_of_measure,effective_from/);
  assert.match(source, /capturedAt:\s*revision\.effective_from/);
  assert.doesNotMatch(source, /workspace_finished_bom_revisions[\s\S]{0,250}unit_of_measure,captured_at/);
});

test("una RdP annullata è storico e non resta tra i bloccati", () => {
  assert.equal(requestStage({ workspace_status: "Cancelled" }), "history");
  assert.equal(requestStage({ workspace_status: "Blocked" }), "blocked");
});

test("una RdP V4 confermata resta in attesa finché MES non restituisce gli OP", () => {
  assert.equal(requestStage({ workspace_status: "CONFIRMED" }), "confirmed");
});

test("una preview V4 confermata prevale sullo stato READY rimasto sulla richiesta", () => {
  const request = { id: "rdp-17", workspace_status: "READY", stato: "READY" };
  const effective = confirmedV4ProductionRequest(request, new Set(["rdp-17"]));
  assert.equal(effective.workspace_status, "CONFIRMED");
  assert.equal(requestStage(effective), "confirmed");
});

test("il Workbench riconcilia la RdP dalla conferma V4 persistita, non dallo stato transitorio della preview", async () => {
  const source = await readFile(new URL("./workspacemes-workbench.js", import.meta.url), "utf8");
  assert.match(source, /workspace_v4_confirmation_mirrors/);
  assert.match(source, /requestIdByPreview/);
  assert.doesNotMatch(source, /workspace_v4_previews[^\n]+\.eq\("status", "CONFIRMED"\)/);
});

test("lo stato operativo segue il vero stato degli OdP ProgreMES", () => {
  const request = { workspace_status: "CONFIRMED", rdp_number: 16 };
  assert.equal(rdpProductionState(request, [{ numeroOrdine: "RDP16", stato: "Nuovo" }]).stage, "scheduling");
  const newWithRequestedDate = rdpProductionState(request, [{
    numeroOrdine: "RDP16",
    stato: "Nuovo",
    dataPrevistaConsegna: "2026-09-25T14:34:00Z",
  }]);
  assert.equal(newWithRequestedDate.stage, "scheduling");
  assert.equal(newWithRequestedDate.status, "IN PIANIFICAZIONE");
  assert.equal(newWithRequestedDate.plannedCompletionDate, null);
  const planned = rdpProductionState(request, [{ numeroOrdine: "RDP16", stato: "Pianificato", dataPrevistaConsegna: "2026-12-01T12:00:00Z" }]);
  assert.equal(planned.stage, "planned");
  assert.equal(planned.plannedCompletionDate, "2026-12-01T12:00:00.000Z");
  assert.equal(rdpProductionState(request, [{ numeroOrdine: "RDP16", stato: "InProduzione" }]).stage, "production");
});

test("gli OdP precedenti a V4 aggiornano l'OCT collegato", () => {
  const state = rdpProductionState(null, [{
    numeroOrdine: "OC/2/425-01",
    riferimentoOct: "OC/2/425",
    stato: "InProduzione",
  }], "OC / 2 / 425");
  assert.equal(state.stage, "production");
  assert.equal(state.status, "IN PRODUZIONE");
  assert.equal(state.orders.length, 1);
});

test("gli OdP RDP e gli OdP canonici di articoli diversi vengono riconciliati insieme", () => {
  const state = rdpProductionState({ workspace_status: "CONFIRMED", rdp_number: 16 }, [{
    numeroOrdine: "RDP4-20260830105630-01",
    riferimentoRdp: "RDP4-20260830105630",
    riferimentoOct: "OC/2/427",
    stato: "Nuovo",
  }, {
    numeroOrdine: "OC/2/427",
    riferimentoOct: "OC/2/427",
    codiceArticolo: "CW0002",
    stato: "Pianificato",
    dataPrevistaConsegna: "2026-09-25T12:34:00Z",
  }], "OC/2/427");

  assert.equal(state.stage, "scheduling");
  assert.equal(state.status, "IN PIANIFICAZIONE");
  assert.equal(state.plannedCompletionDate, null);
  assert.deepEqual(state.orders.map((order) => order.numeroOrdine), ["RDP4-20260830105630-01", "OC/2/427"]);
});

test("il duplicato OCT dello stesso articolo non prevale sull'OdP RDP", () => {
  const state = rdpProductionState({ workspace_status: "CONFIRMED", rdp_number: 16 }, [{
    numeroOrdine: "RDP16", riferimentoOct: "OC/2/427", codiceArticolo: "CW0001", stato: "Nuovo",
  }, {
    numeroOrdine: "OC/2/427", riferimentoOct: "OC/2/427", codiceArticolo: "CW0001", stato: "Pianificato",
  }], "OC/2/427");
  assert.deepEqual(state.orders.map((order) => order.numeroOrdine), ["RDP16"]);
});

test("lo stato produzione resta separato per articolo nello stesso OCT", () => {
  const request = { workspace_status: "CONFIRMED", rdp_number: 139 };
  const productionState = rdpProductionState(request, [{
    numeroOrdine: "RDP139-01", riferimentoOct: "OC/2/139", codiceArticolo: "FPCOM38", stato: "InProduzione",
  }, {
    numeroOrdine: "RDP139-02", riferimentoOct: "OC/2/139", codiceArticolo: "FP220", stato: "Pianificato",
  }], "OC/2/139");

  assert.equal(productionState.status, "IN PRODUZIONE");
  assert.equal(workbenchLineProductionState({ codice_articolo: "FPCOM38" }, request, productionState), "IN PRODUZIONE");
  assert.equal(workbenchLineProductionState({ codice_articolo: "FP220" }, request, productionState), "PIANIFICATO");
});

test("una riga senza OdP proprio segnala l'OP mancante", () => {
  const request = { workspace_status: "CONFIRMED", rdp_number: 139 };
  const productionState = rdpProductionState(request, [{
    numeroOrdine: "RDP139-01", riferimentoOct: "OC/2/139", codiceArticolo: "FPCOM38", stato: "InProduzione",
  }], "OC/2/139");

  assert.equal(workbenchLineProductionState({ codice_articolo: "FP220" }, request, productionState), "OP MANCANTE");
});

test("una RdP confermata senza alcun OP resta in attesa di creazione", () => {
  const request = { workspace_status: "CONFIRMED", rdp_number: 152 };
  const state = rdpProductionState(request, [], "OC/2/221");
  assert.equal(state.stage, "confirmed");
  assert.equal(workbenchLineProductionState({ codice_articolo: "IT0036" }, request, state), "IN ATTESA CREAZIONE OP");
});

test("una riga V2 senza OP ma coperta dal magazzino non viene segnalata come mancante", () => {
  const request = { workspace_status: "PLANNED", contract_version: 2, rdp_number: 161 };
  const state = rdpProductionState(request, [{
    numeroOrdine: "RDP161-03", riferimentoOct: "OC/2/1081", codiceArticolo: "CO0016", stato: "Nuovo",
  }], "OC/2/1081");
  assert.equal(workbenchLineProductionState(
    { codice_articolo: "CO0014" }, request, state,
    { mes_payload: { requested: 28800, free: 28800, incoming: 0, plannable: 0, blockCode: "" } },
  ), "COPERTO DA MAGAZZINO");
});

test("uno stato produttivo storico senza OP viene segnalato come non riconciliato", () => {
  const state = rdpProductionState({ workspace_status: "PLANNED", rdp_number: 85 }, [], "OC/2/164");
  assert.equal(state.stage, "blocked");
  assert.equal(state.status, "OP NON RICONCILIATO");
});

test("il Workbench carica tutte le pagine degli OdP MES", async () => {
  const calls = [];
  const client = { request: async (_resource, query) => {
    calls.push(query.page);
    return query.page === 1
      ? { page: 1, pageSize: 2, total: 3, items: [{ id: 1 }, { id: 2 }] }
      : { page: 2, pageSize: 2, total: 3, items: [{ id: 3 }] };
  } };
  const items = await loadAllProductionOrders(client, 2);
  assert.deepEqual(calls, [1, 2]);
  assert.deepEqual(items.map((item) => item.id), [1, 2, 3]);
});

test("solo diagnostiche operative aperte bloccano una nuova RdP", () => {
  assert.equal(diagnosticBlocks({ severity: "Blocking", status: "Open" }), true);
  assert.equal(diagnosticBlocks({ severity: "Critical", status: "Acknowledged" }), true);
  assert.equal(diagnosticBlocks({ severity: "Blocking", status: "Resolved" }), false);
  assert.equal(diagnosticBlocks({ severity: "Blocking", status: "Archived" }), false);
});

test("le diagnostiche archiviate spariscono dal dettaglio operativo", () => {
  assert.equal(visibleDiagnostic({ status: "Resolved" }), true);
  assert.equal(visibleDiagnostic({ status: "Archived" }), false);
});

test("AwaitingDecision espone la decisione v2 solo con analisi complete e senza blocchi", () => {
  const request = { contract_version: 2, workspace_status: "AwaitingDecision" };
  assert.equal(v2DecisionAvailability(request, [{ mes_payload: { snapshotHash: "a", blockCode: "" } }]).available, true);
  assert.equal(v2DecisionAvailability(request, [{ mes_payload: { snapshotHash: "a", blockCode: "BOM_MISSING" } }]).available, false);
  assert.equal(v2DecisionAvailability(request, []).available, false);
});

test("il Workbench corrente nasconde le righe ritirate preservandole nel record sorgente", () => {
  const lines = [{ id: "current", mexal_attiva: true }, { id: "historical", mexal_attiva: false }];
  assert.deepEqual(activeOctLines(lines).map((line) => line.id), ["current"]);
  assert.equal(lines.length, 2);
});

test("il dettaglio RdP mostra righe attive e righe storiche appartenenti a quella RdP soltanto", () => {
  const lines = [
    { id: "current", mexal_attiva: true },
    { id: "retired-from-request", mexal_attiva: false },
    { id: "retired-from-old-request", mexal_attiva: false },
  ];
  const requestItems = [{ ordine_riga_id: "current" }, { ordine_riga_id: "retired-from-request" }];
  assert.deepEqual(workbenchDetailLines(lines, requestItems).map((line) => line.id), ["current", "retired-from-request"]);
});

test("V4 assegna a ProgreMES risoluzione formule e nettificazione dei componenti diretti", () => {
  assert.equal(workbenchLineMappingStatus({ riga_descrittiva: true }), "NOT_APPLICABLE");
  assert.equal(workbenchLineMappingStatus({ riga_descrittiva: false }), "BOM_PENDING_IN_WORKSPACE");
  assert.equal(workbenchLineMappingStatus({ riga_descrittiva: false }, { mapping_status: "RESOLVED" }), "RESOLVED");
  const bom = { components: [{ articleCode: "AS001" }, { articleCode: "FP120C" }] };
  assert.equal(workbenchLineMappingStatus({ riga_descrittiva: false }, null, bom), "BOM_EXPLODED");
  const direct = workbenchBomComponent({ id: 1, line_number: 1, article_code: "AS001", quantity: 2, unit_of_measure: "PZ", component_kind: "DIRECT_COMPONENT" }, 100, 1);
  const formula = workbenchBomComponent({ id: 2, line_number: 2, article_code: "FP120C", quantity: .5, unit_of_measure: "MES_MANAGED", component_kind: "FORMULA_COMPONENT" }, 100, 1);
  assert.equal(direct.owner, "PROGREMES");
  assert.equal(direct.status, "TO_NET_IN_MES");
  assert.equal(formula.owner, "PROGREMES");
  assert.equal(formula.status, "TO_RESOLVE_IN_MES");
});

test("una diagnostica di un altro OCT non viene associata soltanto per codice articolo", () => {
  const line = { id: "line-current", codice_articolo: "DC0012C" };
  assert.equal(diagnosticMatchesWorkbenchLine({ articleCode: "DC0012C", workspaceOctLineRevisionId: "line-other" }, line), false);
  assert.equal(diagnosticMatchesWorkbenchLine({ articleCode: "DC0012C", workspaceOctLineRevisionId: "line-current" }, line), true);
  assert.equal(diagnosticMatchesWorkbenchLine({ articleCode: "DC0012C" }, line), false);
});

test("il tipo UDM Mexal 1 usa la UDM principale autorevole anche nel dettaglio Workbench", () => {
  assert.equal(resolveWorkbenchOctUnit(
    { unita_misura_oct: null, tipo_unita_misura_mexal: "1" },
    { unita_misura: "PZ", dati_mexal: { um_principale: "KG" } },
  ), "PZ");
});

test("l'UDM esplicita OCT prevale sul tipo numerico Mexal", () => {
  assert.equal(resolveWorkbenchOctUnit(
    { unita_misura_oct: "pz.", tipo_unita_misura_mexal: "1" },
    { unita_misura: "KG" },
  ), "PZ");
});

test("il riepilogo Workbench non espone il codice tecnico 1 come una seconda UDM", () => {
  const products = new Map([["DR-BC07", { codice_articolo: "DR-BC07", unita_misura: "PZ" }]]);
  assert.deepEqual(resolveWorkbenchUnits([
    { codice_articolo: "DR-BC07", unita_misura_oct: "PZ" },
    { codice_articolo: "DR-BC07", unita_misura_oct: null, tipo_unita_misura_mexal: "1" },
  ], products), ["PZ"]);
});

test("Apri dettaglio non avvia una sincronizzazione Mexal", async () => {
  const source = await readFile(new URL("./mexal/automation-handler.js", import.meta.url), "utf8");
  const detailCase = source.slice(
    source.indexOf('case "progremes_workbench_detail"'),
    source.indexOf('case "progremes_diagnostic_action"'),
  );
  assert.match(detailCase, /productionWorkbenchDetail/);
  assert.doesNotMatch(detailCase, /syncWorkspaceV3MexalContracts|buildMexalClient/);
});


test("la chiusura usa l'ultima fase terminata e l'ultimo OP, non la data pianificata", async () => {
  const orders = [
    { id: 1, numeroOrdine: "RDP16", stato: "Completato", dataPrevistaConsegna: "2027-01-20" },
    { id: 2, numeroOrdine: "RDP16-02", stato: "Chiuso" },
    { id: 3, numeroOrdine: "RDP17", stato: "Pianificato" },
  ];
  const phases = [
    { productionOrderId: 1, end: "2026-12-17T10:00:00Z" },
    { productionOrderId: 99, end: "2027-01-01T10:00:00Z" },
    { productionOrderId: 1, end: "2026-12-18T12:00:00Z" },
    { productionOrderId: 2, end: "2026-12-19T13:00:00Z" },
    { productionOrderId: 2, end: "non valida" },
  ];
  const calls = [];
  const enriched = await withProductionCompletionDates({ request: async (resource, query) => {
    calls.push({ resource, ...query });
    return { total: phases.length, items: phases.slice((query.page - 1) * 2, query.page * 2) };
  } }, orders, 2);
  assert.deepEqual(calls.map(call => call.page), [1, 2, 3]);
  assert.ok(calls.every(call => call.resource === "production-progress" && call.status === "Terminato"));
  assert.equal(enriched[0].completionDate, "2026-12-18T12:00:00.000Z");
  assert.equal(enriched[2].completionDate, null);
  assert.equal(orders[0].completionDate, undefined);
  const state = rdpProductionState({ rdp_number: 16 }, enriched);
  assert.equal(state.stage, "completed");
  assert.equal(state.completionDate, "2026-12-19T13:00:00.000Z");
  assert.equal(state.plannedCompletionDate, "2027-01-20T00:00:00.000Z");
  assert.equal(productionCompletionDate([enriched[0], { stato: "Completato" }]), null);
  assert.equal(productionCompletionDate([enriched[0], enriched[2]]), null);
  assert.equal(productionCompletionDate([]), null);
});

test("senza OP conclusi non legge inutilmente lo storico delle fasi MES", async () => {
  const orders = [{ id: 1, stato: "InProduzione" }];
  assert.equal(await withProductionCompletionDates({ request: () => assert.fail("lettura non necessaria") }, orders), orders);
});

test("date MES incomplete non diventano false date di completamento", async () => {
  await assert.rejects(withProductionCompletionDates({ request: async (_resource, { page }) => ({
    total: 2, items: page === 1 ? [{ productionOrderId: 1, end: "2026-12-17T10:00:00Z" }] : [],
  }) }, [{ id: 1, stato: "Completato" }], 1), /incompleta/);
});
