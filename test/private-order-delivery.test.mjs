import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRequestedDeliveryDate, requestedDeliveryDateInput } from '../src/modules/orders/services/requestedDeliveryDate.js';
import { buildNewOrderInsertPayload, buildWritableOrderPayload } from '../src/modules/orders/services/orderPayload.js';
import { buildMexalOrderDocument } from '../server/mexal/order-documents.js';

const line = { codice_articolo: 'FP075', quantita: 10, quantita_documento: 10, prezzo_listino: 1 };
const order = { data_ordine: '2026-12-20', codice_cliente: '501.00001', data_consegna: '2027-01-15' };
test('data consegna: formato italiano, giorni reali e anni bisestili', () => {
  assert.equal(parseRequestedDeliveryDate(' 15-01-2027 '), '2027-01-15');
  assert.equal(parseRequestedDeliveryDate('29-02-2028'), '2028-02-29');
  assert.equal(parseRequestedDeliveryDate(''), null);
  assert.equal(requestedDeliveryDateInput('2027-01-15'), '15-01-2027');
  assert.equal(requestedDeliveryDateInput(null), '');
  for (const value of ['31-04-2027', '29-02-2027', '2027-01-15', '15/01/2027', '00-12-2026']) assert.throws(() => parseRequestedDeliveryDate(value), /gg-mm-aaaa/);
});
test('la data viene conservata nei payload di creazione e modifica della bozza', () => {
  const payload = buildNewOrderInsertPayload({ dataOrdine: order.data_ordine, requestedDeliveryDate: parseRequestedDeliveryDate('15-01-2027'), customer: {}, paymentDescription: () => '', comments: '' });
  assert.equal(payload.data_consegna, '2027-01-15');
  assert.equal(buildWritableOrderPayload(payload).data_consegna, '2027-01-15');
  assert.equal(requestedDeliveryDateInput(payload.data_consegna), '15-01-2027');
  assert.deepEqual(buildWritableOrderPayload({ data_consegna: null, mese_ordine: '2026-12' }), { data_consegna: null });
});
test('OCT trasmette Scadenza su tutte le righe articolo nei formati Mexal supportati', () => {
  for (const [dateFormat, expected] of [['yyyymmdd','20270115'],['dd/mm/yyyy','15/01/2027'],['iso','2027-01-15'],['typed-array-dd/mm/yyyy','15/01/2027']]) {
    const payload = buildMexalOrderDocument(order, 'OCT', [line, { ...line, codice_articolo: 'FP076' }], { moduleCode: 'T', dateFormat });
    assert.deepEqual(payload.dt_sca_riga, [[1, expected], [2, expected]]);
  }
});
test('senza data o per OCM la scadenza non viene aggiunta; data impossibile blocca il documento', () => {
  assert.equal(buildMexalOrderDocument({ ...order, data_consegna: null }, 'OCT', [line], { moduleCode: 'T' }).dt_sca_riga, undefined);
  assert.equal(buildMexalOrderDocument(order, 'OCM', [line]).dt_sca_riga, undefined);
  assert.throws(() => buildMexalOrderDocument({ ...order, data_consegna: '2027-02-30' }, 'OCT', [line], { moduleCode: 'T' }), /data valida/);
});
