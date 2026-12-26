import test from 'node:test';
import assert from 'node:assert/strict';
import {triggerPrompt} from './commercial-service.js';
import {POLICY_HASH} from './commercial-policy.js';

test('approved progressive and both checkpoint flags coexist without changing legacy batch delivery', t=>{
  const names=['COMMERCIAL_PRODUCT_CHECKPOINTS','COMMERCIAL_PROF_INVOICE_CHECKPOINTS','COMMERCIAL_AS_READY_DELIVERY_V1'];
  const old=names.map(n=>globalThis.process.env[n]);
  t.after(()=>names.forEach((n,i)=>old[i]===undefined?delete globalThis.process.env[n]:globalThis.process.env[n]=old[i]));
  names.forEach(n=>globalThis.process.env[n]='1');
  const batch={id:'synthetic-batch',period:'2026-11-01',manifest:[{key:'group:prof'}]};
  const legacy=triggerPrompt(batch);
  const progressive=triggerPrompt({...batch,as_ready_revision:'00000000-0000-4000-8000-000000000001'});
  assert.equal(POLICY_HASH,'ab832d6de1a89216b53099baf3e4483d06044bf9d07fc4ba8224cbe7ee5c5d71');
  for(const prompt of [legacy,progressive]){
    assert.match(prompt,/COMMERCIAL_REPORT_PRODUCT_CHECKPOINT/);
    assert.match(prompt,/COMMERCIAL_REPORT_PROF_INVOICE_CHECKPOINT/);
  }
  assert.doesNotMatch(legacy,/Modalità di questo lotto/);
  assert.match(progressive,/Modalità di questo lotto/);
  assert.match(progressive,/non inviare per conto tuo/);
});
