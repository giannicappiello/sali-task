import test from 'node:test';
import assert from 'node:assert/strict';
import { commercialReportTools } from '../second-brain/commercial-report-tools.js';
import { AGENTS, POLICY_HASH } from './commercial-policy.js';
import { commercialProductCheckpoint, productWindows } from './commercial-product-checkpoint.js';

const fixture = () => {
  const starts = [], saves = [], waits = [], rows = [];
  const batch = {id:'batch',status:'requested',period:'2026-11-01',manifest:[
    {key:'602.00050',kind:'agent',network:'prof',source:'fatture',agentCodes:['602.00050']},
    {key:'602.00044',kind:'agent',network:'prof',source:'fatture',agentCodes:['602.00044']},
    {key:'602.00069',kind:'agent',network:'ph',source:'ordiniph',agentCodes:['602.00069']},
    {key:'group:prof',kind:'group',network:'prof',source:'fatture',agentCodes:['602.00050','602.00044']},
  ]};
  const auth = {profile:{id:'owner',ruoli:{amministratore_workspace:true}},capabilities:{internal_data:true},admin:{
    from(name) {
      assert.equal(name,'commercial_report_product_pages');
      const filters = [];
      const q = {select(){return q;},eq(k,v){filters.push(r=>r[k]===v);return q;},order(){return q;},limit(){return q;},
        maybeSingle:async()=>({data:rows.filter(r=>filters.every(f=>f(r))).sort((a,b)=>b.page_offset-a.page_offset)[0]??null})};
      return q;
    },
    async rpc(name,input) {
      assert.equal(name,'commercial_report_commit_product_page');
      assert.equal(input.p_owner,'owner');
      saves.push(input);
      if (rows.some(r=>r.batch_id===input.p_batch && r.artifact_key===input.p_artifact &&
        r.stream===input.p_stream && r.page_offset===input.p_offset)) return {data:false};
      rows.push({batch_id:input.p_batch,artifact_key:input.p_artifact,stream:input.p_stream,
        page_offset:input.p_offset,next_offset:input.p_next,payload:input.p_payload});
      return {data:true};
    },
  }};
  const scope = {batchId:'batch',artifactKey:'602.00050'};
  const valid = req => ({source:req.agentCode==='602.00069'?'ordiniph':'fatture',agent:{code:req.agentCode},
    from:req.from,to:req.to,rows:Array.from({length:req.offset===0?50:17},(_,i)=>({code:'S'+(req.offset+i)})),
    nextOffset:req.offset===0?50:null});
  const options = {enabled:true,loadBatch:async (caller,id)=>{assert.equal(caller,auth);assert.equal(id,batch.id);return batch;},
    wait:async ms=>waits.push(ms),read:async req=>{starts.push(req);return valid(req);}};
  const run = (input, overrides) => commercialProductCheckpoint(auth, {...scope,...input}, {...options,...overrides});
  return {run,auth,batch,starts,saves,waits,rows,valid};
};
const advance = { action:'advance',stream:'month' };

test('period windows are derived from the approved month; no fake prior January cohort',()=>{
  assert.deepEqual(productWindows('2028-02-01'),{
    month:{from:'2028-02-01',to:'2028-02-29'},
    year_to_date:{from:'2028-01-01',to:'2028-02-29'},
    previous_year_to_date:{from:'2028-01-01',to:'2028-01-31'},
  });
  assert.equal(productWindows('2026-01-01').previous_year_to_date,null);
  assert.throws(()=>productWindows('2026-13-01'));
});

test('each report safely resumes and can replay saved pages without source calls',async()=>{
  const f=fixture();
  assert.equal((await f.run(advance)).nextOffset,50);
  assert.equal((await f.run({action:'progress'})).streams[0].nextOffset,50);
  assert.equal((await f.run({action:'page',stream:'month',offset:0})).rows.length,50);
  assert.equal((await f.run({...advance,artifactKey:'602.00044'})).nextOffset,50);
  assert.equal((await f.run(advance)).status,'complete');
  assert.equal((await f.run(advance)).status,'complete');
  assert.deepEqual(f.starts.map(r=>[r.agentCode,r.offset]),
    [['602.00050',0],['602.00044',0],['602.00050',50]]);
  assert.equal((await f.run({action:'page',stream:'month',offset:50})).rows[0].code,'S50');
});

test('the flag, approved status, manifest and module grants also protect replay',async()=>{
  const f=fixture();
  await assert.rejects(f.run(advance,{enabled:false}),/non attivi/);
  await assert.rejects(f.run({...advance,artifactKey:'group:prof'}),/manifest/);
  assert.equal((await f.run(advance)).nextOffset,50);
  f.auth.capabilities.allowed_modules=['crm_b2b','ordini_ph'];
  await assert.rejects(f.run({action:'page',stream:'month',offset:0}),/Modulo rete/);
  assert.equal((await f.run({...advance,artifactKey:'602.00069'})).nextOffset,50);
  f.batch.status='queued';
  await assert.rejects(f.run({...advance,artifactKey:'602.00069'}),/non aperto/);
  assert.equal(f.saves.length,2);
});

test('supports concurrent duplicates without overwriting the first observed page',async()=>{
  const f=fixture();let calls=0, release;
  const gate = new Promise(resolve=>{release=resolve;});
  const read = async req => {const revision=++calls;if(revision===2)release();await gate;return {...f.valid(req),revision};};
  const result=await Promise.all([f.run(advance,{read}),f.run(advance,{read})]);
  assert.deepEqual(result.map(r=>r.nextOffset),[50,50]);
  assert.equal(f.rows.length,1);
  assert.equal((await f.run({action:'page',stream:'month',offset:0})).revision,1);
});

test('transient reads get two retries; denied and invalid responses never write or retry',async()=>{
  const f=fixture();let calls=0;
  await f.run(advance,{read:async req=>{if(++calls<3)throw Object.assign(new Error('busy'),{status:503});return f.valid(req);}});
  assert.deepEqual(f.waits,[250,500]);
  const t=fixture();let denied=0;
  await assert.rejects(t.run(advance,{read:async()=>{denied++;throw Object.assign(new Error('denied'),{status:403});}}),/denied/);
  assert.equal(denied,1);
  await assert.rejects(t.run(advance,{read:async req=>({...t.valid(req),nextOffset:100})}),/cursore/);
  assert.deepEqual(t.saves,[]);
  assert.equal((await t.run({action:'progress'})).streams[0].status,'new');
});

test('a write with response lost is not retried; the next read recovers its cursor',async()=>{
  const f=fixture();const commit=f.auth.admin.rpc;let attempts=0;
  f.auth.admin.rpc=async(...args)=>{attempts++;const result=await commit(...args);
    if(attempts===1)throw new Error('response lost');return result;};
  await assert.rejects(f.run(advance),/response lost/);
  assert.equal(attempts,1);
  assert.equal((await f.run({action:'progress'})).streams[0].nextOffset,50);
  assert.equal((await f.run(advance)).nextOffset,null);
  assert.equal(attempts,2);
});

test('actual Second Brain entry point gates preview and only uses the scoped official read', async t=>{
  const flag='COMMERCIAL_PRODUCT_CHECKPOINTS', previous=globalThis.process.env[flag];
  t.after(()=>previous===undefined?delete globalThis.process.env[flag]:globalThis.process.env[flag]=previous);
  const f=fixture(), from=f.auth.admin.from.bind(f.auth.admin), sourceCalls=[];
  f.auth.admin.from = table => {
    if (table==='commercial_report_product_pages') return from(table);
    const value = ({
      commercial_report_settings:{singleton:true,enabled:true,owner_id:'owner',policy_hash:POLICY_HASH},
      commercial_report_batches:{...f.batch,owner_id:'owner',policy_hash:POLICY_HASH},
      utenti:{id:'owner',attivo:true,ruoli:{amministratore_workspace:true}},
    })[table];
    const q={select(){return q;},eq(k,v){assert.equal(value[k],v);return q;},maybeSingle:async()=>({data:value})};
    return q;
  };
  f.auth.scoped={rpc:async (name, input)=>{
    sourceCalls.push([name,input]);
    return {data:[{code:'S0'}]};
  }};
  delete globalThis.process.env[flag];
  assert.equal(commercialReportTools(f.auth).COMMERCIAL_REPORT_PRODUCT_ACQUIRE,undefined);
  globalThis.process.env[flag]='1';
  const tools=commercialReportTools(f.auth), base={batchId:'batch',artifactKey:'602.00050',stream:'month'};
  assert.equal(tools.COMMERCIAL_REPORT_PRODUCT_ACQUIRE.effect,'preview');
  assert.equal(tools.COMMERCIAL_REPORT_PRODUCT_CHECKPOINT.effect,'read');
  assert.equal((await tools.COMMERCIAL_REPORT_PRODUCT_ACQUIRE.execute(base)).status,'complete');
  assert.deepEqual((await tools.COMMERCIAL_REPORT_PRODUCT_CHECKPOINT.execute({...base,action:'page',offset:0})).rows,[{code:'S0'}]);
  assert.equal(sourceCalls.length,1);
  assert.equal(sourceCalls[0][0],'crm_b2b_order_product_groups_with_agents');
  assert.equal(sourceCalls[0][1].p_agent,AGENTS.find(a=>a.code===base.artifactKey).code);
  assert.deepEqual([sourceCalls[0][1].p_from,sourceCalls[0][1].p_to],['2026-11-01','2026-11-30']);
});
