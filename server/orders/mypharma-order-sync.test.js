import assert from "node:assert/strict";
import test from "node:test";
import { buildMyPharmaOrder, formatMyPharmaUserAgent, runMyPharmaOrderQueue } from "./mypharma-order-sync.js";
import { readMyPharmaAvailability, splitMyPharmaOrder } from "./mypharma-stock-split.js";
import { resolveMyPharmaAddress } from "./mypharma-delivery-address.js";
import { enqueueMyPharmaAddressEmail, MYPHARMA_ADDRESS_EMAIL_EVENT } from "./order-email-queue.js";

const order = {
  id: "order",
  modulo_ordini: "ph",
  stato: "aperto",
  confermato_at: "2026-11-19T15:50:00Z",
  data_ordine: "2026-11-19",
  numero_ordine_visualizzato: "123/2026",
  partita_iva: "IT00000000001",
  ragione_sociale_cliente: "Farmacia di prova",
  versione_conferma: 1,
  codice_agente_mexal: "602.00068",
  destinazione_mexal: { indirizzo: "Via Roma, 61/A", cap: "00101", localita: "Roma", provincia: "RM" },
  totale_imponibile: 15.58,
  addebito_spedizione: 10,
};
const lines = [
  { id: "line-1", codice_articolo: "IT001", ean: "0123456789012", quantita: 2, prezzo_netto: 2.79 },
  { riga_spedizione: true, quantita: 1, prezzo_netto: 10 },
];
const address = { address_id: 32, address: "VIA ROMA", num_civico: "61 A", city: "ROMA", provincia: "RM", cap: "00101" };

test("sends the EAN in product_code and charges freight once", () => {
  assert.deepEqual(buildMyPharmaOrder(order, lines, "fdeangelis"), {
    prodotti: [{ product_code: "0123456789012", product_price: "2,79", ordered_quantity: 2 }],
    spese_trasporto: "10,00",
    order_number: "123/2026",
    order_date: "2026-11-19 16:50",
    order_note: "",
    user_agent: "fdeangelis",
  });
  assert.throws(() => buildMyPharmaOrder({ ...order, totale_imponibile: 15.57 }, lines), /imponibile/);
  assert.throws(() => buildMyPharmaOrder({ ...order, numero_ordine_visualizzato: null }, lines), /riferimento/);
});

test("formats the given-name initial and full surname for MyPharma", () => {
  assert.equal(formatMyPharmaUserAgent({ nome: " Francesco ", cognome: " De  Angelis " }), "fdeangelis");
  assert.equal(formatMyPharmaUserAgent({ nome: "Pierpaolo", cognome: "Annecchino" }), "pannecchino");
  assert.equal(formatMyPharmaUserAgent({ nome: "Abbaticchio Virginio Filippo", cognome: "Abbaticchio" }), "vabbaticchio");
  assert.equal(formatMyPharmaUserAgent({ nome: null, cognome: "De Angelis Francesco" }), null);
});

test("uses a matching delivery address without reporting formatting differences", () => {
  assert.deepEqual(resolveMyPharmaAddress(order, [address, { ...address, cap: "10100" }]), { addressId: 32, difference: null });
  const withCivicPrefix = { ...order, destinazione_mexal: { ...order.destinazione_mexal, indirizzo: "Via Roma, n.61/A" } };
  assert.deepEqual(resolveMyPharmaAddress(withCivicPrefix, [address]), { addressId: 32, difference: null });
  const withAbbreviation = { ...order, destinazione_mexal: { ...order.destinazione_mexal, indirizzo: "P.zza Roma 61/A" } };
  assert.deepEqual(resolveMyPharmaAddress(withAbbreviation, [{ ...address, address: "Piazza Roma" }]), { addressId: 32, difference: null });
  assert.throws(() => resolveMyPharmaAddress(order, [address, { ...address, address_id: 33 }]), /univoco/);
});

const differentAddress = { ...address, address_id: 33, address: "VIA MILANO", num_civico: "15" };
const anotherAddress = { ...address, address_id: 34, address: "VIA TORINO", num_civico: "5" };

test("selects the sole, default or uniquely matching legal delivery address in MyPharma", () => {
  assert.deepEqual(resolveMyPharmaAddress(order, [differentAddress]), {
    addressId: 33, difference: { workspaceAddress: "Via Roma, 61/A, 00101 Roma RM", myPharmaAddress: "VIA MILANO 15, 00101 ROMA RM" },
  });
  const legal = {
    client_address_sede_legale: "Via Milano", client_num_civico_sede_legale: "15",
    client_cap_sede_legale: "00101", client_city_sede_legale: "Roma", client_provincia_sede_legale: "RM",
  };
  assert.equal(resolveMyPharmaAddress(order, [differentAddress, { ...anotherAddress, is_default: true }], legal).addressId, 34);
  assert.equal(resolveMyPharmaAddress(order, [differentAddress, anotherAddress], legal).addressId, 33);
  assert.throws(() => resolveMyPharmaAddress(order, [differentAddress, anotherAddress]), /univoco/);
  assert.throws(() => resolveMyPharmaAddress(order, []), /univoco/);
});

function fakeQueue(agentCode = order.codice_agente_mexal, existing = {}) {
  const job = {
    ordine_id: order.id,
    stato: "in_attesa",
    stato_principale: null,
    stato_stralcio: null,
    mypharma_order_id: null,
    mypharma_ox_order_id: null,
    ...existing,
  };
  const updates = [];
  const db = {
    async rpc(name) {
      assert.equal(name, "ordini_ph_claim_mypharma");
      if (job.stato !== "in_attesa") return { data: null };
      job.stato = "in_corso";
      return { data: order.id };
    },
    from(table) {
      if (table === "ordini_ph_mypharma") {
        return {
          update(updated) {
            const filters = [];
            const query = {
              eq(key, value) { filters.push([key, value]); return query; },
              is(key, value) { return query.eq(key, value); },
              select() { return query; },
              async single() {
                if (!filters.every(([key, value]) => job[key] === value)) return { data: null };
                updates.push(updated);
                Object.assign(job, updated);
                return { data: { ordine_id: order.id } };
              },
            };
            return query;
          },
        };
      }
      if (table === "mexal_agenti") {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: "agent", nome: null, cognome: "Francesco De Angelis" } }) }) }) };
      }
      if (table === "utenti") {
        return { select: () => ({ eq: () => ({ not: async () => ({ data: [{ nome: "Francesco", cognome: "De Angelis" }] }) }) }) };
      }
      const read = table === "ordini_testate"
        ? { data: { ...order, codice_agente_mexal: agentCode } }
        : { data: lines };
      return {
        select() {
          return {
            eq() {
              return { single: async () => read, order: () => ({ order: async () => read }) };
            },
          };
        },
      };
    },
  };
  return { db, job, updates };
}

function simulatedMyPharma(createOrder, addresses = [address]) {
  return async (url, options) => {
    const path = new URL(url).pathname;
    if (path === "/user/logIn") return Response.json({ token: "test" });
    if (path === "/external/viewClient") {
      return Response.json({ status: "OK", cliente: { client_id: 22, client_partita_iva: "00000000001" }, indirizzi: addresses });
    }
    assert.equal(path, "/external/createOrder");
    return createOrder(JSON.parse(options.body));
  };
}

const env = { MYPHARMA_USERNAME: "test", MYPHARMA_PASSWORD: "test-password" };
const availability = (units) => async () => new Map([["IT001", units]]);

for (const [result, status, agentCode, expectedUserAgent = "fdeangelis"] of [
  [{ status: "OK", order_id: "2026.8000" }, "inviato"],
  [{ status: "OK", order_id: "2026.8001" }, "inviato", "602.00003", "progre"],
  [{ status: "error", error: "Errore inserimento ordine: SQL statement" }, "da_verificare"],
  [new Error("timeout after dispatch"), "da_verificare"],
]) {
  test(`persists ${status} and never dispatches the same job twice (${result.status || "timeout"}, ${expectedUserAgent})`, async () => {
    const { db, job } = fakeQueue(agentCode);
    const calls = [];
    const fetchImpl = simulatedMyPharma((body) => {
      calls.push(body);
      assert.equal(body.id_client, 22);
      assert.equal(body.id_address, 32);
      assert.equal(body.order_number, "123/2026");
      assert.equal(body.user_agent, expectedUserAgent);
      assert.equal(Object.hasOwn(body, "agent_name"), false);
      assert.equal(body.prodotti[0].product_code, "0123456789012");
      assert.equal(Object.hasOwn(body.prodotti[0], "ean_code"), false);
      if (result instanceof Error) throw result;
      return Response.json(result);
    });
    const options = { fetchImpl, env, readAvailability: availability(2) };
    assert.equal(await runMyPharmaOrderQueue(db, options), 1);
    assert.equal(await runMyPharmaOrderQueue(db, options), 0);
    assert.equal(job.stato, status);
    assert.equal(job.stato_principale, status);
    assert.equal(job.mypharma_order_id, result.order_id ?? null);
    assert.equal(job.stato_stralcio, null);
    assert.equal(calls.length, 1);
  });
}

test("reads only article resources in Mexal and uses net stock once per code", async () => {
  const paths = [];
  const mexal = { async getJson(path) {
    paths.push(path);
    return { dati: { codice: "IT001", qta_inventario: 5, qta_carico: 3, qta_scarico: 1, ord_cli_e: 2, ord_fornitori: 100 } };
  } };
  assert.deepEqual(await readMyPharmaAvailability(["IT001", "IT001"], { mexal }), new Map([["IT001", 5]]));
  assert.deepEqual(paths, ["/articoli/IT001"]);
  await assert.rejects(readMyPharmaAvailability(["IT002"], { mexal }), /Giacenza Mexal non verificabile.*IT002/);
});

test("allocates a shared availability across repeated order lines, preserving their prices and quantities", () => {
  const products = [
    { product_code: "0123456789012", product_price: "2,79", ordered_quantity: 3 },
    { product_code: "0123456789012", product_price: "2,20", ordered_quantity: 4 },
  ];
  const payload = {
    prodotti: products, order_number: "123/2026", user_agent: "fdeangelis",
    order_note: "Nota Workspace", spese_trasporto: "10,00",
  };
  const { principale, stralcio } = splitMyPharmaOrder(payload, ["IT001", "IT001"], new Map([["IT001", 5]]));
  assert.deepEqual(principale.prodotti, [products[0], { ...products[1], ordered_quantity: 2 }]);
  assert.deepEqual(stralcio.prodotti, [{ ...products[1], ordered_quantity: 2 }]);
  assert.equal(principale.order_note, "Nota Workspace");
  assert.equal(principale.spese_trasporto, "10,00");
  assert.equal(stralcio.order_note, "stralcio");
  assert.equal(Object.hasOwn(stralcio, "spese_trasporto"), false);
  assert.equal(stralcio.order_number, principale.order_number);
  assert.equal(stralcio.user_agent, principale.user_agent);
});

test("sends only an OX with freight when all items are missing", async () => {
  const { db, job } = fakeQueue();
  const calls = [];
  const fetchImpl = simulatedMyPharma((body) => {
    calls.push(body);
    return Response.json({ status: "OK", order_id: "2026.8002" });
  });
  await runMyPharmaOrderQueue(db, { fetchImpl, env, readAvailability: availability(-1) });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].order_note, "stralcio");
  assert.equal(calls[0].spese_trasporto, "10,00");
  assert.equal(job.stato_principale, null);
  assert.equal(job.mypharma_order_id, null);
  assert.equal(job.stato_stralcio, "inviato");
  assert.equal(job.mypharma_ox_order_id, "2026.8002");
});

for (const [orderId, expectedState] of [
  ["2026.8004", "inviato"], [null, "da_verificare"], ["2026.8003", "da_verificare"],
]) {
  test(`persists the main order before creating OX (OX ID ${orderId})`, async () => {
    const { db, job } = fakeQueue();
    const calls = [];
    const fetchImpl = simulatedMyPharma((body) => {
      calls.push(body);
      if (calls.length === 1) {
        const righe = [{ id: "line-1", quantita: 1, ean: "0123456789012", prezzo_netto: 2.79 }];
        assert.deepEqual(job.ripartizione_pdf.principale, { righe, trasporto: 10 });
        assert.deepEqual(job.ripartizione_pdf.stralcio, { righe, trasporto: 0 });
        return Response.json({ status: "OK", order_id: "2026.8003" });
      }
      assert.equal(job.mypharma_order_id, "2026.8003");
      assert.equal(job.stato_principale, "inviato");
      return orderId ? Response.json({ status: "OK", order_id: orderId }) : Response.json({ status: "error", error: "Errore inserimento ordine" });
    });
    const options = { fetchImpl, env, readAvailability: availability(1) };
    assert.equal(await runMyPharmaOrderQueue(db, options), 1);
    assert.equal(await runMyPharmaOrderQueue(db, options), 0);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls.map((body) => body.order_number), ["123/2026", "123/2026"]);
    assert.deepEqual(calls.map((body) => body.user_agent), ["fdeangelis", "fdeangelis"]);
    assert.deepEqual(calls.map((body) => body.prodotti[0].ordered_quantity), [1, 1]);
    assert.deepEqual(calls.map((body) => body.order_note), ["", "stralcio"]);
    assert.deepEqual(calls.map((body) => body.spese_trasporto), ["10,00", undefined]);
    assert.equal(job.stato, expectedState);
    assert.equal(job.stato_stralcio, expectedState);
    assert.equal(job.mypharma_ox_order_id, expectedState === "inviato" ? orderId : null);
  });
}

test("does not call MyPharma if Mexal availability is unverified", async () => {
  const { db, job } = fakeQueue();
  const fetchImpl = async () => assert.fail("unexpected MyPharma call");
  await runMyPharmaOrderQueue(db, { fetchImpl, env, readAvailability: availability(undefined) });
  assert.equal(job.stato, "errore");
  assert.match(job.errore, /Giacenza Mexal non verificabile/);
  assert.equal(job.stato_principale, null);
});

test("a previously sent part blocks rebasing the delivery and sending it again", async () => {
  const { db } = fakeQueue(undefined, { stato_principale: "inviato", mypharma_order_id: "2026.8003" });
  let dispatches = 0;
  const fetchImpl = simulatedMyPharma(() => { dispatches++; return Response.json({ status: "OK", order_id: "2026.8004" }); });
  await assert.rejects(runMyPharmaOrderQueue(db, { fetchImpl, env, readAvailability: availability(1) }), /Esito MyPharma non registrato/);
  assert.equal(dispatches, 0);
});

test("uses the MyPharma address for both parts and queues one notice", async () => {
  const { db, job } = fakeQueue();
  const calls = [];
  const notices = [];
  const fetchImpl = simulatedMyPharma((body) => {
    calls.push(body);
    return Response.json({ status: "OK", order_id: `2026.800${calls.length}` });
  }, [differentAddress]);
  const enqueueAddressEmail = async (notice) => { notices.push(notice); return { recipients: 2 }; };
  const options = { fetchImpl, env, readAvailability: availability(1), enqueueAddressEmail };
  await runMyPharmaOrderQueue(db, options);
  await runMyPharmaOrderQueue(db, options);
  assert.equal(job.stato, "inviato");
  assert.deepEqual(calls.map((body) => body.id_address), [33, 33]);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].order.numero_ordine_visualizzato, "123/2026");
  assert.match(notices[0].difference.myPharmaAddress, /VIA MILANO 15/);
});

test("missing backoffice recipients do not prevent the order from being sent", async () => {
  const { db, job } = fakeQueue();
  const fetchImpl = simulatedMyPharma(() => Response.json({ status: "OK", order_id: "2026.8001" }), [differentAddress]);
  await runMyPharmaOrderQueue(db, { fetchImpl, env, readAvailability: availability(2), enqueueAddressEmail: async () => ({ recipients: 0 }) });
  assert.equal(job.stato, "inviato");
  assert.match(job.errore, /Nessun backoffice PH/);
});

test("the address email uses distinct PH backoffice recipients and the order email deduplication key", async () => {
  let queued;
  const supabase = { from(table) {
    if (table === "ordini_moduli_configurazione") {
      return { select: () => ({ eq: () => ({ maybeSingle: async () => ({
        data: { backoffice_1_email: "Shared@example.com", backoffice_2_email: "shared@example.com" },
      }) }) }) };
    }
    assert.equal(table, "ordini_email_invio");
    return { async upsert(rows, options) { queued = { rows, options }; return {}; } };
  } };
  const difference = { workspaceAddress: "Via Roma 61/A", myPharmaAddress: "Via Milano 15" };
  assert.deepEqual(await enqueueMyPharmaAddressEmail({ supabase, order, difference, dispatch: async () => {} }), { recipients: 1 });
  assert.equal(queued.rows.length, 1);
  assert.equal(queued.rows[0].destinatario, "shared@example.com");
  assert.equal(queued.rows[0].evento, MYPHARMA_ADDRESS_EMAIL_EVENT);
  assert.equal(queued.rows[0].versione_conferma, 1);
  assert.match(queued.rows[0].corpo, /Via Roma 61\/A/);
  assert.match(queued.rows[0].corpo, /Via Milano 15/);
  assert.equal(queued.options.ignoreDuplicates, true);
});
