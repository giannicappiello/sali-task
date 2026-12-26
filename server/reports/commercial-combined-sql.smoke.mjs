import assert from 'node:assert/strict';
// Optional real SQL smoke with a pinned local PGlite 0.3.15 ESM module.
// Runs only in-memory with synthetic data. Never uses Supabase credentials.
import { readFile } from 'node:fs/promises';
const local = filename => readFile(new URL('../../supabase/migrations/'+filename,import.meta.url),'utf8');
const f = {
  pkg:globalThis.process.env.PGLITE_MODULE||'@electric-sql/pglite',
  old:await local('20261107184049_commercial_report_delivery.sql'),
  late:await local('20261111202716_commercial_report_late_delivery.sql'),
  resend:await local('20261112071500_commercial_report_authorized_resend.sql'),
  multi:await local('20261112075000_commercial_report_multipart.sql'),
  productSQL:await local('20261203111500_commercial_report_product_checkpoints.sql'),
  invoiceSQL:await local('20261203182200_commercial_prof_invoice_checkpoints.sql'),
  progressive:await local('20261203184000_commercial_as_ready_delivery.sql'),
};
const {PGlite}=await import(f.pkg);
const db=new PGlite();
const owner='00000000-0000-4000-8000-000000000001',role='00000000-0000-4000-8000-000000000002';
const oldId='00000000-0000-4000-8000-000000000003',activeId='00000000-0000-4000-8000-000000000004',
futureId='00000000-0000-4000-8000-000000000005',revision='00000000-0000-4000-8000-000000000006';
const keys=['602.00050','602.00044','group:prof'],manifest=keys.map((key,i)=>({key,kind:i===2?'group':'agent',network:'prof',source:'fatture',agentCodes:i===2?keys.slice(0,2):[key]}));
const recipient1='one@example.test',recipient2='two@example.test';
const routes=[{delivery_key:'as-ready:'+'a'.repeat(64),recipient:recipient1,subject:'Synthetic',body:'Synthetic',artifact_keys:[keys[0]]},
 {delivery_key:'as-ready:'+'b'.repeat(64),recipient:recipient2,subject:'Synthetic',body:'Synthetic',artifact_keys:[keys[1]]},
 {delivery_key:'as-ready:'+'c'.repeat(64),recipient:recipient2,subject:'Synthetic',body:'Synthetic',artifact_keys:[keys[2]]}];
const expectCode=(p,code)=>assert.rejects(p, e=>e.code===code || (console.log(e.code,e.message),false));
const attempt=(sql,args)=>db.query(sql,args);
const count=async(id,status)=>+(await attempt('select count(*) as n from public.commercial_report_emails where batch_id=$1 and ($2::text is null or status=$2)',[id,status??null])).rows[0].n;
const batchStatus=async id=>(await attempt('select status from public.commercial_report_batches where id=$1',[id])).rows[0].status;
const legacyQueue=id=>attempt('select public.commercial_report_queue($1,$2::jsonb)',[id,JSON.stringify([{delivery_key:'aggregate',recipient:recipient1,subject:'Synthetic',body:'Synthetic',artifact_keys:keys}])]);
const insertFile=(batch,period,key)=>attempt(`insert into public.commercial_report_files(batch_id,artifact_key,period,network,source,filename,base64,sha256,bytes,verified,pages)
 values($1,$2,$3,'prof','fatture','fixture.pdf','UERG',repeat('0',64),100,true,3)`,[batch,key,period]);
const birth=(id,period,approved=false)=>attempt(`insert into public.commercial_report_batches(id,period,owner_id,policy_hash,status,manifest,recipients_hash,as_ready_revision,as_ready_approved_at,as_ready_policy_hash,as_ready_routes)
 values($1,$2,$3,'fixture','triggering',$4::jsonb,'fixture',$5,$6,$8,$7::jsonb)`,
 [id,period,owner,JSON.stringify(manifest),approved?revision:null,approved?'2026-01-01T10:00:00Z':null,approved?JSON.stringify(routes):null,approved?'c'.repeat(64):null])
 .then(()=>attempt("update public.commercial_report_batches set status='requested' where id=$1",[id]));
const claim=async name=>(await attempt("select * from public."+name+"('fixture-worker')",[])).rows[0];
const complete=async (job,keys)=>{
 const p='b'.repeat(64);
 assert.equal((await attempt('select public.commercial_report_claim_part($1,$2,$3,0,1,$4,$5::jsonb) as result',
 [job.id,'fixture-worker',job.lock_token,p,JSON.stringify(keys)])).rows[0].result,'claimed');
 assert.equal((await attempt("select public.commercial_report_finish_part($1,$2,$3,0,$4,'sent','fixture-receipt',null) as result",
 [job.id,'fixture-worker',job.lock_token,p])).rows[0].result,true);
};
try {
 await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
 create table public.ruoli (id uuid primary key,amministratore_workspace boolean not null);
 create table public.utenti (id uuid primary key,ruolo_id uuid references public.ruoli(id),attivo boolean not null);
 grant select on public.utenti, public.ruoli to service_role;`+f.old+f.late+f.resend+f.multi+f.productSQL+f.invoiceSQL+f.progressive);
 console.log('Progressive migration applies on fresh synthetic PostgreSQL: PASS');
 await attempt('insert into public.ruoli values($1,true)',[role]);
 await attempt('insert into public.utenti values($1,$2,true)',[owner,role]);
 await attempt("insert into public.commercial_report_settings(owner_id,enabled,policy_hash,trigger_id,token_encrypted) values($1,true,'fixture','agtch_fixture','placeholder')",[owner]);
 await db.exec('set role service_role');
 await birth(oldId,'2026-01-01');
 await expectCode(birth(activeId,'2026-02-01',true),'42501');
 await attempt("update public.commercial_report_settings set as_ready_revision=$1,as_ready_approved_at='2026-01-01T10:00:00Z',as_ready_policy_hash=repeat('c',64)",[revision]);
 await birth(activeId,'2026-02-01',true);
 await birth(futureId,'2099-01-01',true);
 // Both features are enabled for one synthetic progressive batch.
 const scope={batchId:activeId,artifactKey:'group:prof',period:'2026-02-01',agentCode:keys[0],
 productCode:'SYNTH001',stream:'month',from:'2026-02-01',to:'2026-02-28'};
 const aggregate={source:'fatture',agent:{code:keys[0]},from:scope.from,to:scope.to,rows:[{code:scope.productCode}],nextOffset:null};
 const savedProduct=await attempt('select public.commercial_report_commit_product_page($1,$2,$3,$4,0,null,$5::jsonb) as saved',
 [owner,activeId,keys[0],'month',JSON.stringify(aggregate)]);
 assert.equal(savedProduct.rows[0].saved,true);
 const payload=JSON.stringify({schema:1,...scope,source:'fatture',offset:0,nextOffset:null,rows:[{
 line_id:'invoice:synth:1',document_id:'D1',document_number:'FT 1/1',document_date:'2026-02-15',document_status:'Documento sincronizzato',
 customer_code:'SYN-CUSTOMER',product_code:scope.productCode,quantity:3,unit:'PZ',net_amount:10,line_position:1,
 }]});
 const {createHash}=await import('node:crypto');
 const invoiceWrite=()=>attempt('select public.commercial_report_commit_prof_invoice_page($1,$2,$3,$4,$5,$6,0,null,$7,$8) as saved',
 [owner,activeId,'group:prof',keys[0],scope.productCode,'month',payload,createHash('sha256').update(payload).digest('hex')]);
 assert.equal((await invoiceWrite()).rows[0].saved,true);
 assert.equal((await invoiceWrite()).rows[0].saved,false);
 assert.equal(await count(activeId),0);
 // In both orderings the birth-time mode is exclusive, including under separate queued attempts.
 await legacyQueue(oldId);
 await expectCode(attempt("update public.commercial_report_batches set as_ready_revision=$1,as_ready_approved_at='2026-01-01T10:00:00Z',as_ready_policy_hash=repeat('c',64),as_ready_routes=$2::jsonb where id=$3",
 [revision,JSON.stringify(routes),oldId]),'22023');
 await expectCode(legacyQueue(activeId),'22023');
 assert.equal(await count(activeId),0);
 await insertFile(activeId,'2026-02-01',keys[0]);
 assert.equal(await batchStatus(activeId),'requested');
 assert.equal(await count(activeId,'pending'),1);
 await expectCode(insertFile(activeId,'2026-02-01',keys[0]),'23505');
 assert.equal(await count(activeId),1);
 await expectCode(legacyQueue(activeId),'22023');
 const legacy=await claim('commercial_report_claim_email');assert.equal(legacy.batch_id,oldId);
 const early=await claim('commercial_report_claim_as_ready');
 assert.equal(early.batch_id,activeId);assert.deepEqual(early.artifact_keys,[keys[0]]);
 await complete(early,[keys[0]]);
 assert.equal(await batchStatus(activeId),'requested');
 assert.equal(await count(activeId,'sent'),1);
 await insertFile(activeId,'2026-02-01',keys[1]);
 assert.equal(await batchStatus(activeId),'requested');
 const second=await claim('commercial_report_claim_as_ready');assert.deepEqual(second.artifact_keys,[keys[1]]);
 await complete(second,[keys[1]]);
 assert.equal(await batchStatus(activeId),'requested');
 assert.equal((await invoiceWrite()).rows[0].saved,false);
 await insertFile(activeId,'2026-02-01',keys[2]);
 assert.equal(await batchStatus(activeId),'queued');
 assert.equal(await count(activeId),3);
 await expectCode(invoiceWrite(),'42501');
 const removed=(await attempt("delete from public.commercial_report_emails where batch_id=$1 and status='pending' returning *",[activeId])).rows[0];
 assert.equal((await attempt('select public.commercial_report_finish_batch($1) as finish',[activeId])).rows[0].finish,false);
 assert.equal(await batchStatus(activeId),'queued');
 await attempt('insert into public.commercial_report_emails (id,batch_id,delivery_key,recipient,subject,body,artifact_keys) values($1,$2,$3,$4,$5,$6,$7::jsonb)',
  [removed.id,removed.batch_id,removed.delivery_key,removed.recipient,removed.subject,removed.body,JSON.stringify(removed.artifact_keys)]);
 assert.equal(await claim('commercial_report_claim_email'),undefined);
 const third=await claim('commercial_report_claim_as_ready');assert.deepEqual(third.artifact_keys,[keys[2]]);
 await complete(third,[keys[2]]);
 assert.equal(await batchStatus(activeId),'sent');
 await insertFile(futureId,'2099-01-01',keys[0]);
 assert.equal(await count(futureId,'pending'),1);
 assert.equal(await claim('commercial_report_claim_as_ready'),undefined);
 await db.exec('reset role; set role authenticated;');
 await expectCode(claim('commercial_report_claim_as_ready'),'42501');
 console.log('Atomic upload+queue / progressive-only claim / frozen legacy race orders / no early window / full receipt set / grants / checkpoint plus progressive same batch: PASS');
} finally { await db.close(); }
