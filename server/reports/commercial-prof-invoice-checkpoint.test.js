import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { commercialProfInvoiceCheckpoint } from './commercial-prof-invoice-checkpoint.js';
import { commercialReportTools } from '../second-brain/commercial-report-tools.js';
import { POLICY_HASH } from './commercial-policy.js';

const advance = { action:'advance' };
const progress = { action:'progress' };
const replay = { action:'page',offset:0 };

function fixture(state = { pages:[], keys:[] }) {
  const agentCode='602.00050', batchId='00000000-0000-4000-8000-000000000001', productCode='SYNTH001';
  const base={batchId,artifactKey:'group:prof',agentCode,productCode,stream:'month'};
  const batch={id:batchId,period:'2026-11-01',status:'requested',manifest:[
    {key:base.artifactKey,kind:'group',network:'prof',source:'fatture',agentCodes:[agentCode,'602.00044']},
    {key:agentCode,kind:'agent',network:'prof',source:'fatture',agentCodes:[agentCode]},
    {key:'602.00044',kind:'agent',network:'prof',source:'fatture',agentCodes:['602.00044']},
    {key:'602.00059',kind:'agent',network:'prof',source:'fatture',agentCodes:['602.00059']},
    {key:'602.00069',kind:'agent',network:'ph',source:'ordiniph',agentCodes:['602.00069']},
  ]};
  const sourceCalls=[],writes=[],waits=[];
  const acceptedRanges=new Map([
    ['month',['2026-11-01','2026-11-30']],['year_to_date',['2026-01-01','2026-11-30']],
  ]);
  const line = i => ({category:'purchased',line_id:'invoice:synthetic-'+(i+1),document_id:'D'+i,
    document_number:'FT 1/'+(i+1),document_date:'2026-11-16',document_status:'Documento sincronizzato',
    customer_code:'SYN-CUSTOMER',customer_name:'Do not copy this name',email:'synthetic@example.test',
    description:'Do not copy free description',product_code:productCode,
    quantity:3,unit:'PZ',net_amount:10.45,line_position:1});
  const read = async request => {
    sourceCalls.push(request);
    const rows = request.offset===0 ? Array.from({length:50},(_,i)=>line(i)) : [line(50)];
    return {source:'fatture',agent:{code:request.agentCode},from:request.from,to:request.to,rows,
      nextOffset:request.offset===0?50:null};
  };
  const db = { from(table) {
    const filters={}, q={
      select(){return q;},eq(k,v){filters[k]=v;return q;},order(){return q;},limit(){return q;},
      contains(field,expected){filters[field]=expected;return q;},
      async maybeSingle() {
        if(table==='commercial_report_product_pages'){
          const scope=filters.payload, dates=acceptedRanges.get(filters.stream);
          const valid=filters.batch_id===batch.id && scope.source==='fatture' && scope.agent.code===filters.artifact_key &&
            ['602.00050','602.00044'].includes(filters.artifact_key) && scope.rows[0].code===productCode &&
            dates?.[0]===scope.from && dates?.[1]===scope.to;
          return {data:valid?{page_offset:0}:null};
        }
        if(table!=='commercial_report_prof_invoice_pages') {
          return {data:db.tables?.[table]??null};
        }
        const rows=state.pages.filter(r=>Object.entries(filters).every(([k,v])=>r[k]===v));
        return {data:rows.sort((a,b)=>b.page_offset-a.page_offset)[0]??null};
      },
    };
    return q;
  },async rpc(name,p) {
    if(name!=='commercial_report_commit_prof_invoice_page')throw Error('wrong RPC');
    writes.push(p);
    const prefix=JSON.stringify([p.p_batch,p.p_artifact,p.p_agent,p.p_product,p.p_stream]);
    const old=state.pages.find(row=>row.prefix===prefix&&row.page_offset===p.p_offset);
    if(old)return old.content_sha256===p.p_sha256?{data:false}:{error:{code:'22023'}};
    const keys=JSON.parse(p.p_canonical).rows.map(row=>prefix+'|'+row.line_id);
    if(keys.some(key=>state.keys.includes(key)))return {error:{code:'23505'}};
    state.pages.push({prefix,batch_id:p.p_batch,artifact_key:p.p_artifact,agent_code:p.p_agent,product_code:p.p_product,
      stream:p.p_stream,page_offset:p.p_offset,next_offset:p.p_next,canonical_payload:p.p_canonical,content_sha256:p.p_sha256});
    state.keys.push(...keys);
    return {data:true};
  }};
  const auth={profile:{id:'owner',ruoli:{amministratore_workspace:true}},capabilities:{internal_data:true},admin:db};
  const options={enabled:true,loadBatch:async()=>batch,read,wait:async ms=>waits.push(ms)};
  return {state,base,batch,auth,options,read,line,sourceCalls,writes,waits};
}
const run = (f,input,overrides) => commercialProfInvoiceCheckpoint(f.auth,{...f.base,...input},{...f.options,...overrides});

test('restart in a fresh Node process resumes a committed cursor without re-reading page zero',async()=>{
  const f=fixture();
  const first=await run(f,advance);
  assert.equal(first.nextOffset,50);
  assert.match(first.lastSha256,/^[a-f0-9]{64}$/);
  const moduleUrl=import.meta.resolve('./commercial-prof-invoice-checkpoint.js');
  const program=`
import { readFileSync } from 'node:fs';
const { moduleUrl, state } = JSON.parse(readFileSync(0,'utf8'));
const { commercialProfInvoiceCheckpoint:run } = await import(moduleUrl);
const fixture = ${fixture.toString()};
const f = fixture(state);
const page = await run(f.auth,{...f.base,action:'page',offset:0},f.options);
const resume = await run(f.auth,{...f.base,action:'advance'},f.options);
console.log(JSON.stringify({sha:page.sha256,resume,reads:f.sourceCalls,state:f.state}));`;
  const child=spawnSync(process.execPath,['--input-type=module','-e',program],{
    input:JSON.stringify({moduleUrl,state:f.state}),encoding:'utf8',timeout:15000,
  });
  assert.equal(child.status,0,child.error?.message ?? child.stderr.split('\n').slice(-14).join('\n'));
  const result=JSON.parse(child.stdout);
  assert.equal(result.sha,first.lastSha256);
  assert.equal(result.resume.status,'complete');
  assert.deepEqual(result.reads.map(i=>i.offset),[50]);
  assert.equal(result.state.pages.length,2);
  assert.equal(result.state.keys.length,51);
  assert.equal(f.state.pages.length,1);
});

test('proof, report manifest, plan status, and module grants also guard cached reads',async()=>{
  const f=fixture();
  await assert.rejects(run(f,{...advance,artifactKey:'group:ph'}),/manifest/);
  await assert.rejects(run(f,{...advance,agentCode:'602.00059'}),/manifest/);
  await assert.rejects(run(f,{...advance,agentCode:'602.00069'}),/manifest/);
  await assert.rejects(run(f,{...advance,productCode:'NOT-PROVEN'}),/non attestato/);
  await assert.rejects(run(f,{...advance,stream:'previous_year_to_date'}),/non attestato/);
  await assert.rejects(run(f,{...advance,offset:50}),/non valida/);
  assert.equal(f.sourceCalls.length,0);
  assert.equal((await run(f,advance)).nextOffset,50);
  f.auth.capabilities.allowed_modules=['crm_b2b','ordini_ph'];
  await assert.rejects(run(f,replay),/non autorizzate/);
  f.auth.capabilities.allowed_modules=['crm_b2b','ordini_pr'];
  f.batch.status='queued';
  await assert.rejects(run(f,replay),/non aperto/);
  assert.equal(f.writes.length,1);
});

test('canonical replay keeps only invoice fields, checks hash and does not read source again',async()=>{
  const f=fixture();
  await run(f,advance);
  const page=await run(f,replay);
  assert.equal(page.rows.length,50);
  assert.equal(page.rows[0].net_amount,10.45);
  assert.ok(!('customer_name' in page.rows[0] || 'email' in page.rows[0] || 'description' in page.rows[0]));
  const saved=f.state.pages[0];
  assert.equal(page.sha256,createHash('sha256').update(saved.canonical_payload).digest('hex'));
  saved.canonical_payload=saved.canonical_payload.replace('10.45','99.99');
  await assert.rejects(run(f,replay),/Integrità/);
  await assert.rejects(run(f,progress),/Integrità/);
  assert.equal(f.sourceCalls.length,1);
});

test('cross-page overlap is not silently discarded and does not move the cursor',async()=>{
  const f=fixture();
  await run(f,advance);
  await assert.rejects(run(f,advance,{read:async req=>({...await f.read(req),rows:[f.line(0)]})}),/sovrapposte/);
  assert.equal((await run(f,progress)).nextOffset,50);
  assert.equal(f.state.pages.length,1);
  assert.equal((await run(f,advance)).status,'complete');
});

test('distinct agents and windows never resume each other, and bounded advance saves every page',async()=>{
  const f=fixture();
  assert.equal((await run(f,{...advance,maxPages:2})).pagesSaved,2);
  assert.equal((await run(f,{...progress,agentCode:'602.00044'})).nextOffset,0);
  assert.equal((await run(f,{...progress,stream:'year_to_date'})).nextOffset,0);
  assert.equal((await run(f,{...advance,agentCode:'602.00044'})).nextOffset,50);
  await assert.rejects(run(f,{...advance,maxPages:4}),/non valida/);
  assert.equal(f.sourceCalls.length,3);
  assert.equal(f.sourceCalls[2].agentCode,'602.00044');
});

test('same canonical page committed concurrently replays; divergent content never overwrites',async()=>{
  const f=fixture();
  let requests=0, release;
  const gate=new Promise(resolve=>{release=resolve;});
  const read=async r=>{if(++requests===2)release();await gate;return f.read(r);};
  const results=await Promise.all([run(f,advance,{read}),run(f,advance,{read})]);
  assert.deepEqual(results.map(r=>r.nextOffset),[50,50]);
  assert.equal(f.state.pages.length,1);
  const d=fixture();requests=0;
  const otherGate=new Promise(resolve=>{release=resolve;});
  const changingRead=async r=>{
    const seq=++requests;if(seq===2)release();await otherGate;
    const x=await d.read(r);x.rows[0].net_amount+=seq;
    return x;
  };
  const divergent=await Promise.allSettled([run(d,advance,{read:changingRead}),run(d,advance,{read:changingRead})]);
  assert.equal(divergent.filter(x=>x.status==='rejected'&&x.reason.status===409).length,1);
  assert.equal(d.state.pages.length,1);
});

test('invalid lines cannot be committed and lost write responses do not trigger duplicate writes',async()=>{
  const f=fixture();
  await assert.rejects(run(f,advance,{read:async r=>{
    const x=await f.read(r);x.rows[0].document_date='2026-10-31';return x;
  }}),/fuori perimetro/);
  assert.equal(f.state.pages.length,0);
  const commit=f.auth.admin.rpc;
  f.auth.admin.rpc=async(...args)=>{await commit(...args);throw Error('connection lost after commit');};
  await assert.rejects(run(f,advance),/connection lost/);
  assert.equal(f.writes.length,1);
  assert.equal((await run(f,progress)).nextOffset,50);
  f.auth.admin.rpc=commit;
  const done=await run(f,advance);
  assert.equal(done.status,'complete');
  assert.equal(f.writes.length,2);
});

test('actual catalog uses the original personal invoice RPC; no new API when gated off',async t=>{
  const names=['COMMERCIAL_PRODUCT_CHECKPOINTS','COMMERCIAL_PROF_INVOICE_CHECKPOINTS'];
  const previous=names.map(n=>globalThis.process.env[n]);
  t.after(()=>names.forEach((n,i)=>previous[i]===undefined?delete globalThis.process.env[n]:globalThis.process.env[n]=previous[i]));
  const f=fixture(), requests=[];
  f.auth.admin.tables={
    commercial_report_settings:{singleton:true,enabled:true,owner_id:'owner',policy_hash:POLICY_HASH},
    commercial_report_batches:{...f.batch,owner_id:'owner',policy_hash:POLICY_HASH},
    utenti:{id:'owner',attivo:true,ruoli:{amministratore_workspace:true}},
  };
  f.auth.scoped={rpc:async (name,args)=>{requests.push([name,args]);return {data:[f.line(0)]};}};
  globalThis.process.env[names[0]]='1';delete globalThis.process.env[names[1]];
  assert.equal(commercialReportTools(f.auth).COMMERCIAL_REPORT_PROF_INVOICE_ACQUIRE,undefined);
  globalThis.process.env[names[1]]='1';
  const tools=commercialReportTools(f.auth);
  assert.equal(tools.COMMERCIAL_REPORT_PROF_INVOICE_ACQUIRE.effect,'preview');
  assert.equal(tools.COMMERCIAL_REPORT_PROF_INVOICE_CHECKPOINT.effect,'read');
  assert.equal((await tools.COMMERCIAL_REPORT_PROF_INVOICE_ACQUIRE.execute(f.base)).status,'complete');
  assert.equal((await tools.COMMERCIAL_REPORT_PROF_INVOICE_CHECKPOINT.execute({...f.base,...replay})).rows.length,1);
  assert.deepEqual(requests,[['crm_b2b_order_product_detail_lines',{
    p_customer_group:'regular',p_crm_type:'b2b',p_order_module:'prof',p_from:'2026-11-01',p_to:'2026-11-30',
    p_agent:'602.00050',p_category:'purchased',p_limit:51,p_offset:0,p_product:'SYNTH001',
  }]]);
});
