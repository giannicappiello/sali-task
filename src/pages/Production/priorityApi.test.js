import test from "node:test";
import assert from "node:assert/strict";
import { requestPriority, priorityReviewUrl } from "./priorityApi.js";

const id = "11111111-1111-4111-8111-111111111111";

test("lookup and material consultation use current authenticated tools and preserve quantities", async () => {
  const calls = [];
  const fixture = { materials: [{ articleCode: "MP2038", physical: 5315.507, totalReserved: 6000,
    donors: [{ orderId: 6571, orderNumber: "RDP85-02", reserved: 200 }] }] };
  const transport = async (url, options) => {
    assert.equal(url, "/api/mexal/automation?route=second-brain");
    assert.equal(options.headers.Authorization, "Bearer session-test");
    const body = JSON.parse(options.body); calls.push(body);
    return Response.json({ success: true, callId: id, result: body.name === "MES_PRIORITY_LOOKUP"
      ? { orders: [{ orderId: 6495, orderNumber: "RDP85" }] } : fixture });
  };
  const found = await requestPriority("session-test", "priority_lookup", { query: "RDP85" }, transport);
  const detail = await requestPriority("session-test", "priority_materials", { orderNumber: found.orders[0].orderNumber }, transport);
  assert.deepEqual(detail, fixture);
  assert.deepEqual(calls, [
    { action: "call", name: "MES_PRIORITY_LOOKUP", arguments: { query: "RDP85" } },
    { action: "call", name: "MES_PRIORITY_MATERIALS", arguments: { orderNumber: "RDP85" } },
  ]);
});

test("revision deep link and history are reads, while simulation stays explicit", async () => {
  const calls = [];
  const transport = async (_, options) => { calls.push(JSON.parse(options.body)); return Response.json({ result: {} }); };
  await requestPriority("session-test", "priority_status", { id }, transport);
  await requestPriority("session-test", "priority_history", {}, transport);
  const input = { orderNumber: "RDP85", materials: [] };
  await requestPriority("session-test", "priority_simulate", { input }, transport);
  assert.deepEqual(calls.map(x => x.name), ["MES_PRIORITY_STATUS", "MES_PRIORITY_HISTORY", "MES_PRIORITY_SIMULATE"]);
  assert.deepEqual(calls[0].arguments, { id });
  assert.deepEqual(calls[2].arguments, input);
});

test("preparing a revision only proposes it and returns a separate human review link", async () => {
  const calls = [];
  const result = await requestPriority("session-test", "priority_propose", { input: { targetId: id, expectedHash: "a".repeat(64) } },
    async (_, options) => { calls.push(JSON.parse(options.body)); return Response.json({ result: {
      changed: false, requiresConfirmation: true, controlledAction: { id, tool: "MES_PRIORITY_REVISE" },
    } }); });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "MES_PRIORITY_REVISE");
  assert.equal(result.changed, false);
  assert.equal(priorityReviewUrl(result.controlledAction), `/assistente-ai?view=review&kind=controlled&proposalId=${id}`);
  await assert.rejects(requestPriority("session-test", "controlled_decide", {}, () => { throw Error("must not call"); }), /non disponibile/);
  assert.throws(() => priorityReviewUrl({ id, tool: "MES_PLAN_APPLY" }), /non valida/);
  assert.throws(() => priorityReviewUrl({ id: "https://example.test", tool: "MES_PRIORITY_REVISE" }), /non valida/);
});

test("authentication, permission errors and missing results never fall back to the removed assistant", async () => {
  await assert.rejects(requestPriority(null, "priority_lookup", {}, () => { throw Error("must not call"); }), /Accedi/);
  for (const status of [401, 403, 502]) {
    let calls = 0;
    await assert.rejects(requestPriority("session-test", "priority_lookup", { query: "RDP85" }, async () => {
      calls++; return Response.json({ success: false, error: "Accesso negato" }, { status });
    }), /Accesso negato/);
    assert.equal(calls, 1);
  }
  await assert.rejects(requestPriority("session-test", "priority_history", {}, async () => Response.json({ success: true })), /incompleta/);
});
