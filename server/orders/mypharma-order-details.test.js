import assert from "node:assert/strict";
import test from "node:test";
import { createMyPharmaDetailsHandler } from "../../api/mexal/orders/mypharma-details.js";
import { readMyPharmaOrders } from "./mypharma-order-details.js";

const orderId = "40e2e934-5813-4fbe-9398-e77011ab72d4";
const ids = { OCM: "2026.1", OCX: "2026.2" };
const env = { MYPHARMA_USERNAME: "fixture", MYPHARMA_PASSWORD: "fixture" };

function harness({ deny = false, failBackorder = false } = {}) {
  const calls = [];
  let linkVersion = 0;
  const handler = createMyPharmaDetailsHandler({
    loadIds: async () => {
      if (deny) throw Object.assign(new Error("Ordine PH non disponibile."), { status: 404 });
      return ids;
    },
    readOrders: (parts) => readMyPharmaOrders(parts, {
      env,
      fetchImpl: async (url, options) => {
        const path = new URL(url).pathname;
        const body = JSON.parse(options.body);
        if (path === "/user/logIn") return Response.json({ token: "fixture-token" });
        assert.equal(path, "/external/returnOrder");
        assert.equal(body.token, "fixture-token");
        assert.equal(body.order_number, undefined);
        calls.push(body.order_id);
        if (failBackorder && body.order_id === ids.OCX) {
          return Response.json({ status: "OK", ordine: { id: ids.OCM } });
        }
        const packed = body.order_id === ids.OCM;
        return Response.json({
          status: "OK",
          ordine: { id: body.order_id, order_number: "100/2026", status: packed ? "packaged" : "to_work" },
          prodotti: [{ product_code: "000012", quantity_requested: "10", quantity_fulfilled: packed ? 0 : null }],
          spedizione: packed ? { carrier_name: "Corriere", num_colli: 2, num_pedane: 0 } : null,
          ddt: packed ? { pdf_url: `https://files.example/ddt?version=${++linkVersion}` } : null,
          fatture: packed ? [{ number_document: "F-7", pdf_url: "https://files.example/f7" },
            { number_document: "F-8", pdf_url: "javascript:alert(1)" }] : [],
        });
      },
    }),
  });
  return {
    calls,
    async request(body = {}) {
      const result = {};
      await handler({ method: "POST", body: { orderId, ...body } }, {
        setHeader: (name, value) => { result[name] = value; },
        status(code) { result.status = code; return this; },
        json(data) { result.data = data; },
      });
      return result;
    },
  };
}

test("reads each saved MyPharma ID and returns separate fulfillment details without signed URLs", async () => {
  const { request, calls } = harness();
  const response = await request({ order_id: "untrusted-id" });
  assert.equal(response.status, 200);
  assert.equal(response["Cache-Control"], "private, no-store");
  assert.deepEqual(calls, ["2026.1", "2026.2"]);
  const { OCM, OCX } = response.data.parts;
  assert.equal(OCM.status, "packaged");
  assert.equal(OCM.products[0].fulfilled, "0");
  assert.equal(OCM.shipment.packages, "2");
  assert.equal(OCM.shipment.pallets, "0");
  assert.equal(OCX.status, "to_work");
  assert.equal(OCX.products[0].fulfilled, "");
  assert.equal(OCX.shipment, null);
  assert.equal(OCX.ddt, null);
  assert.equal(OCM.ddt.downloadable, true);
  assert.equal(OCM.invoices[1].downloadable, false);
  assert.doesNotMatch(JSON.stringify(response.data), /files\.example|fixture-token/);
});

test("fetches a fresh PDF link for the selected part and invoice", async () => {
  const { request, calls } = harness();
  const ddt = { part: "OCM", document: { kind: "ddt" } };
  await request();
  assert.equal((await request(ddt)).data.url, "https://files.example/ddt?version=2");
  assert.equal((await request(ddt)).data.url, "https://files.example/ddt?version=3");
  assert.equal((await request({ part: "OCM", document: { kind: "invoice", invoiceNumber: "F-7" } })).data.url, "https://files.example/f7");
  assert.equal((await request({ part: "OCX", document: { kind: "invoice", invoiceNumber: "F-7" } })).status, 404);
  assert.equal((await request({ part: "OCM", document: { kind: "invoice", invoiceNumber: "F-8" } })).status, 404);
  assert.deepEqual(calls.slice(2), [ids.OCM, ids.OCM, ids.OCM, ids.OCX, ids.OCM]);
});

test("blocks requests outside the authorized order and isolates mismatched MyPharma responses", async () => {
  const restricted = harness({ deny: true });
  assert.equal((await restricted.request()).status, 404);
  assert.deepEqual(restricted.calls, []);
  const partial = harness({ failBackorder: true });
  const response = await partial.request();
  assert.equal(response.data.parts.OCM.status, "packaged");
  assert.equal(response.data.parts.OCX, null);
});
