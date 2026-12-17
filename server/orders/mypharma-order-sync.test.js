import assert from "node:assert/strict";
import test from "node:test";
import { buildMyPharmaOrder, formatMyPharmaUserAgent, resolveMyPharmaAddress, runMyPharmaOrderQueue } from "./mypharma-order-sync.js";

const order = {
  id: "order",
  modulo_ordini: "ph",
  stato: "aperto",
  confermato_at: "2026-11-19T15:50:00Z",
  data_ordine: "2026-11-19",
  numero_ordine_visualizzato: "123/2026",
  partita_iva: "IT00000000001",
  codice_agente_mexal: "602.00068",
  destinazione_mexal: { indirizzo: "Via Roma, 61/A", cap: "00101", localita: "Roma", provincia: "RM" },
  totale_imponibile: 15.58,
  addebito_spedizione: 10,
};
const lines = [
  { codice_articolo: "IT001", ean: "0123456789012", quantita: 2, prezzo_netto: 2.79 },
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

test("requires a unique matching delivery address", () => {
  assert.equal(resolveMyPharmaAddress(order, [address, { ...address, cap: "10100" }]), 32);
  const withCivicPrefix = { ...order, destinazione_mexal: { ...order.destinazione_mexal, indirizzo: "Via Roma, n.61/A" } };
  assert.equal(resolveMyPharmaAddress(withCivicPrefix, [address]), 32);
  assert.throws(() => resolveMyPharmaAddress(order, [address, { ...address, address_id: 33 }]), /univoca/);
});

function fakeQueue(agentCode = order.codice_agente_mexal) {
  let status = "in_attesa";
  const updates = [];
  const db = {
    async rpc(name) {
      assert.equal(name, "ordini_ph_claim_mypharma");
      if (status !== "in_attesa") return { data: null };
      status = "in_corso";
      return { data: order.id };
    },
    from(table) {
      if (table === "ordini_ph_mypharma") {
        return {
          update(updated) {
            updates.push(updated);
            status = updated.stato;
            return { eq: () => ({ eq: () => ({ select: () => ({ single: async () => ({ data: { ordine_id: order.id } }) }) }) }) };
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
  return { db, updates };
}

for (const [result, status, agentCode, expectedUserAgent = "fdeangelis"] of [
  [{ status: "OK", order_id: "2026.8000" }, "inviato"],
  [{ status: "OK", order_id: "2026.8001" }, "inviato", "602.00003", "progre"],
  [{ status: "error", error: "Errore inserimento ordine: SQL statement" }, "da_verificare"],
  [new Error("timeout after dispatch"), "da_verificare"],
]) {
  test(`persists ${status} and never dispatches the same job twice (${result.status || "timeout"}, ${expectedUserAgent})`, async () => {
    const { db, updates } = fakeQueue(agentCode);
    const calls = [];
    const env = { MYPHARMA_USERNAME: "test", MYPHARMA_PASSWORD: "test-password" };
    const fetchImpl = async (url, options) => {
      const path = new URL(url).pathname;
      calls.push(path);
      if (path === "/user/logIn") return Response.json({ token: "test" });
      if (path === "/external/viewClient") {
        return Response.json({ status: "OK", cliente: { client_id: 22, client_partita_iva: "00000000001" }, indirizzi: [address] });
      }
      const body = JSON.parse(options.body);
      assert.equal(body.id_client, 22);
      assert.equal(body.id_address, 32);
      assert.equal(body.order_number, "123/2026");
      assert.equal(body.user_agent, expectedUserAgent);
      assert.equal(Object.hasOwn(body, "agent_name"), false);
      assert.equal(body.prodotti[0].product_code, "0123456789012");
      assert.equal(Object.hasOwn(body.prodotti[0], "ean_code"), false);
      if (result instanceof Error) throw result;
      return Response.json(result);
    };
    assert.equal(await runMyPharmaOrderQueue(db, { fetchImpl, env }), 1);
    assert.equal(await runMyPharmaOrderQueue(db, { fetchImpl, env }), 0);
    assert.equal(updates[0].stato, status);
    assert.equal(updates[0].mypharma_order_id, result.order_id);
    assert.equal(calls.filter((path) => path === "/external/createOrder").length, 1);
  });
}
