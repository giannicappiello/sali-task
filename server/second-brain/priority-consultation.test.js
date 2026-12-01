import test from 'node:test';
import assert from 'node:assert/strict';
import process from 'node:process';
import { handleSecondBrain } from './handler.js';
import { createBrainCatalog } from './catalog.js';
import { requestPriority } from '../../src/pages/Production/priorityApi.js';

const id = '11111111-1111-4111-8111-111111111111';
const auth = {
  profile: { id, ruoli: {} },
  capabilities: { internal_data: true, role_ai_level: 'conferma', progremes: true },
  access: { modules: ['progremes'], module_levels: { progremes: 'scrittura' } },
  scoped: { rpc: async () => ({ data: true }) },
  admin: { from(table) {
    assert.equal(table, 'second_brain_calls');
    return { insert: async () => ({ error: null }), update: () => ({ eq: async () => ({ error: null }) }) };
  } },
};

test('current browser flow reads order reservations and own revisions without applying or reconciling', async t => {
  for (const [key, value] of Object.entries({ PROGREMES_URL: 'https://mes.example.test', PROGREMES_INTEGRATION_SECRET: 'test-only' })) {
    const previous = process.env[key]; process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.actor, `workspace:${id}`);
    calls.push(url.pathname);
    if (url.pathname.endsWith('/lookup')) return Response.json({ orders: [{ orderId: 6495, orderNumber: 'RDP85' }] });
    if (url.pathname.endsWith('/materials')) return Response.json({ materials: [{ articleCode: 'MP2038', totalReserved: 6000 }] });
    return Response.json(url.pathname.endsWith('/history') ? { revisions: [] } : { id, applied: true });
  });
  const browserTransport = async (url, options) => {
    assert.equal(url, '/api/mexal/automation?route=second-brain');
    const output = await handleSecondBrain({ method: options.method, body: JSON.parse(options.body) }, { authorize: async () => auth });
    return Response.json({ success: true, ...output });
  };
  const read = (action, input = {}) => requestPriority('session-test', action, input, browserTransport);
  const found = await read('priority_lookup', { query: 'RDP85' });
  const materials = await read('priority_materials', { orderNumber: found.orders[0].orderNumber });
  assert.equal(materials.materials[0].totalReserved, 6000);
  await read('priority_status', { id });
  await read('priority_history');
  assert.deepEqual(calls.map(x => x.split('/').at(-1)), ['lookup', 'materials', 'get', 'history']);
  assert.equal(createBrainCatalog(auth).MES_PRIORITY_STATUS.effect, 'read');
  assert.equal(createBrainCatalog(auth).MES_PRIORITY_HISTORY.effect, 'read');
  // admin.from above rejects any data mutation or reconciliation outside the call audit.
});

test('reads retain catalog and operational permissions and reject invalid revision IDs', async () => {
  const denied = { ...auth, capabilities: { ...auth.capabilities, role_ai_level: 'analisi' } };
  for (const name of ['MES_PRIORITY_LOOKUP', 'MES_PRIORITY_MATERIALS', 'MES_PRIORITY_STATUS', 'MES_PRIORITY_HISTORY'])
    assert.equal(createBrainCatalog(denied)[name], undefined);
  await assert.rejects(handleSecondBrain({ method: 'POST', body: { action: 'call', name: 'MES_PRIORITY_STATUS', arguments: { id: 'invalid' } } },
    { authorize: async () => auth }), /Parametri/);
  await assert.rejects(createBrainCatalog({ ...auth, scoped: { rpc: async () => ({ data: false }) } }).MES_PRIORITY_HISTORY.execute({}), /Permesso/);
});
