import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENTS, AGGREGATE_TO, POLICY_HASH, AS_READY_POLICY_HASH, buildReportManifest, resolveRecipients,
  buildDeliveries, buildAsReadyDeliveries, recipientsFingerprint,
} from './commercial-policy.js';
import {reportArtifact} from './commercial-service.js';
import {handleCommercialReports} from './commercial-handler.js';

const rev='00000000-0000-4000-8000-000000000001';
const env='COMMERCIAL_AS_READY_DELIVERY_V1';

function fixture({asReady=true,forService=false}={}) {
  const aggregate=forService?[...AGGREGATE_TO]:['central-one@example.test','central-two@example.test'];
  const individual=AGENTS.map((a,i)=>({...a,to:`agent-${i}@example.test`,userId:'user-'+i,managerId:null}));
  individual[0].to=aggregate[0];
  const managers=[{id:'m1',name:'Synthetic manager',to:individual[5].to,agentCodes:[AGENTS[2].code,AGENTS[5].code]},
    {id:'m2',name:'Synthetic manager central',to:aggregate[1],agentCodes:[AGENTS[1].code]}];
  for(const mgr of managers)for(const a of individual.filter(a=>mgr.agentCodes.includes(a.code)))a.managerId=mgr.id;
  const agents=individual.map(a=>({codice:a.code,attivo_mexal:true,workspace_utente_id:a.userId}));
  const users=[...individual.map(a=>({id:a.userId,attivo:true,email:a.to,responsabile_utente_id:a.managerId})),
    ...managers.map(m=>({id:m.id,attivo:true,nome:m.name,email:m.to}))];
  const recipients=forService?resolveRecipients(agents,users):{individual,managers,aggregate};
  const manifest=buildReportManifest(recipients).targets,period='2026-10-01', files=manifest.map(item=>({
    batch_id:'batch',artifact_key:item.key,period,network:item.network,source:item.source,verified:true,bytes:1000,sha256:'f'.repeat(64),
  }));
  const batch={id:'batch',status:'requested',period,owner_id:'owner',delivery_day:2,
    manifest,policy_hash:POLICY_HASH,recipients_hash:recipientsFingerprint(recipients),
    ...(asReady?{as_ready_revision:rev,as_ready_routes:buildAsReadyDeliveries(period,recipients,rev),as_ready_policy_hash:AS_READY_POLICY_HASH}:{})};
  const record=files[0];
  const routes=buildAsReadyDeliveries(period,recipients,rev);
  const tables={
    commercial_report_settings:[{id:'settings',singleton:true,enabled:true,owner_id:'owner',policy_hash:POLICY_HASH,token_encrypted:'not-a-real-token'}],
    commercial_report_batches:[batch],commercial_report_files:[record],commercial_report_chunks:[],
    commercial_report_emails:asReady?routes.filter(j=>j.artifact_keys.includes(record.artifact_key)).map((j,i)=>({...j,id:'mail-'+i,batch_id:'batch',status:'pending'})):[],
    mexal_agenti:agents,utenti:[{id:'owner',attivo:true,ruoli:{amministratore_workspace:true}},...users],
  };
  const writes=[], db={
    from(name) {
      let predicates=[],limit=Infinity,first=false,op='read',patch;
      const q={select(){return q;},eq(k,v){predicates.push(r=>r[k]===v);return q;},in(k,vs){predicates.push(r=>vs.includes(r[k]));return q;},
        order(){return q;},limit(n){limit=n;return q;},single(){first=true;return q;},maybeSingle(){first=true;return q;},
        upsert(p){op='upsert';patch=p;return q;},update(p){op='update';patch=p;return q;},then(resolve,reject){
          return Promise.resolve().then(()=>{
            const data=tables[name].filter(r=>predicates.every(pred=>pred(r))).slice(0,limit);
            if(op!=='read'){writes.push([name,op,patch]);for(const row of data)Object.assign(row,patch);}
            return {data:first?(data[0]??null):data};
          }).then(resolve,reject);
        },
      };return q;
    },
    async rpc(name){
      if(name==='commercial_report_claim_email')return {data:[]};
      if(name==='commercial_report_claim_as_ready')return {data:tables.commercial_report_emails.slice(0,1)};
      throw Error('unexpected RPC '+name);
    },
  };
  const auth={admin:db,profile:{id:'owner',ruoli:{amministratore_workspace:true}}};
  return {auth,db,batch,recipients,files,record,tables,writes};
}

test('for every row the per-mailbox artifact set is exactly that of legacy bundles',()=>{
  const {batch,recipients,files}=fixture();
  const old=buildDeliveries(batch.period,recipients,files);
  const legacy=new Set(old.flatMap(env=>env.recipient.split(/,\s*/).flatMap(to=>env.artifact_keys.map(key=>to+'|'+key))));
  const progressive=buildAsReadyDeliveries(batch.period,recipients,rev);
  const actual=new Set(progressive.map(env=>env.recipient+'|'+env.artifact_keys[0]));
  assert.deepEqual(actual,legacy);assert.equal(progressive.length,legacy.size);
  assert.ok(progressive.every(m=>m.artifact_keys.length===1&&/^as-ready:[a-f0-9]{64}$/.test(m.delivery_key)));
  assert.deepEqual(buildAsReadyDeliveries(batch.period,recipients,rev),progressive);
  const reapproved=buildAsReadyDeliveries(batch.period,recipients,'00000000-0000-4000-8000-000000000002');
  assert.ok(reapproved.every(m=>!progressive.some(prev=>prev.delivery_key===m.delivery_key)));
  const unmailable=batch.manifest.find(a=>a.key==='manager:m2:prof');
  assert.ok(unmailable&&!progressive.some(m=>m.artifact_keys.includes(unmailable.key)));
});

test('already-stored verified PDF wakes the private dispatcher without waiting for the rest and never queues legacy',async t=>{
  const original=globalThis.process.env[env];
  t.after(()=>original===undefined?delete globalThis.process.env[env]:globalThis.process.env[env]=original);
  globalThis.process.env[env]='1';
  const f=fixture({forService:true}), input={action:'finalize',batchId:'batch',artifactKey:f.record.artifact_key,sha256:f.record.sha256};
  let calls=0;
  const options={dispatch:async()=>{calls++;},schedule:p=>p};
  const before=await reportArtifact(f.auth,input,{...options,now:new Date('2026-11-02T08:59:59Z')});
  assert.equal(before.deliveryMode,'as_ready');assert.equal(before.status,'uploaded');assert.equal(calls,0);
  const due=await reportArtifact(f.auth,input,{...options,now:new Date('2026-11-02T09:00:00Z')});
  assert.equal(due.status,'uploaded');assert.equal(due.received,1);assert.equal(due.dispatch,'dispatch_requested');assert.equal(calls,1);
  // Idempotent artifact replay with no pending envelope does not dispatch again.
  for(const e of f.tables.commercial_report_emails)e.status='sent';
  const replay=await reportArtifact(f.auth,input,{...options,now:new Date('2026-11-02T09:00:01Z')});
  assert.equal(replay.status,'uploaded');assert.equal(calls,1);assert.equal(f.writes.length,0);
});

test('legacy requested batch remains silent after a partial upload even when the new feature is available',async t=>{
  const original=globalThis.process.env[env];
  t.after(()=>original===undefined?delete globalThis.process.env[env]:globalThis.process.env[env]=original);
  globalThis.process.env[env]='1';
  const f=fixture({asReady:false,forService:true});let calls=0;
  const r=await reportArtifact(f.auth,{action:'finalize',batchId:'batch',artifactKey:f.record.artifact_key,sha256:f.record.sha256},
    {dispatch:async()=>{calls++;},schedule:p=>p,now:new Date('2026-11-13T10:00:00Z')});
  assert.equal(r.status,'uploaded');assert.equal(r.received,1);assert.equal(calls,0);assert.equal(f.tables.commercial_report_emails.length,0);
});

test('owner opt-in is explicit, versioned and only changes future settings',async t=>{
  const originals=[globalThis.process.env[env],globalThis.process.env.SUPABASE_SERVICE_ROLE_KEY];
  t.after(()=>[env,'SUPABASE_SERVICE_ROLE_KEY'].forEach((n,i)=>originals[i]===undefined?delete globalThis.process.env[n]:globalThis.process.env[n]=originals[i]));
  globalThis.process.env.SUPABASE_SERVICE_ROLE_KEY='synthetic-key-not-for-production';
  globalThis.process.env[env]='1';
  const f=fixture({asReady:false});
  f.tables.utenti=AGENTS.map((a,i)=>({id:'id'+i,attivo:true,email:`route-${i}@example.test`}));
  f.tables.mexal_agenti=AGENTS.map((a,i)=>({codice:a.code,attivo_mexal:true,workspace_utente_id:'id'+i}));
  const request=async extra=>{
    const res={code:200,status(n){this.code=n;return this;},json(body){this.body=body;return this;}};
    await handleCommercialReports({method:'POST',query:{},headers:{},body:{action:'configure',enabled:true,confirmPlan:true,
     triggerId:'agtch_synthetic',policyHash:POLICY_HASH,deliveryMode:'as_ready',...extra}},res,{
     authorize:async()=>f.auth,workerCheck:async()=>({ready:true}),
    });
    return res;
  };
  assert.equal((await request({})).code,409);assert.equal(f.writes.length,0);
  assert.equal((await request({confirmAsReady:true,asReadyPolicyHash:'stale'})).code,409);assert.equal(f.writes.length,0);
  assert.equal((await request({confirmAsReady:true,asReadyPolicyHash:AS_READY_POLICY_HASH})).code,200);
  assert.equal(f.writes.length,1);assert.equal(f.writes[0][0],'commercial_report_settings');
  assert.match(f.tables.commercial_report_settings[0].as_ready_revision,/^[0-9a-f-]{36}$/);
  assert.equal(f.batch.as_ready_revision,undefined);assert.equal(f.tables.commercial_report_emails.length,0);
});
