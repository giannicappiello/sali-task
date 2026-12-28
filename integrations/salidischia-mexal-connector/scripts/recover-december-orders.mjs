import assert from 'node:assert/strict';
import {readFile,writeFile,rename} from 'node:fs/promises';
import {wooClient,mexalTransport} from '../src/clients.mjs';
import {MexalAdapter} from '../src/adapter.mjs';
import {prepareOrder,documentPayload} from '../src/order.mjs';
import {Journal} from '../src/journal.mjs';
import {resumeOrder} from '../src/sync.mjs';
import {syncVerifiedOrderReference} from '../src/order-reference.mjs';
import {publishOrderStatus} from '../src/order-status.mjs';
import {acquireRunLock} from '../src/run-lock.mjs';

const id=process.argv[2],expected={
 14001:{phase:'reserved',error:'Indirizzo troppo lungo per i campi Mexal verificati.',customer:null},
 14004:{phase:'destination_pending',error:'Rilettura differente: first_name.',customer:'501.03903'},
 14007:{phase:'customer_pending',error:'Richiesta API non riuscita (HTTP 400). Mexal 6001, campo codice_sdi.',customer:null},
}[id];
assert(expected&&process.argv.includes('--write'),'Recupero limitato ai tre ordini di dicembre, con --write.');
const release=await acquireRunLock();let journal;
try{
 const raw=await readFile('.private/connector-config.json','utf8'),config=JSON.parse(raw);
 const woo=wooClient(process.env,undefined,{enableWrites:true}),source=await woo.order(id),plan=prepareOrder(source,config);
 const status=await woo.connectorStatus();
 assert(config.cutoverVerified&&config.contractVerified&&Number(id)>config.legacyReconciledThrough&&plan.date>=config.importFrom);
 assert(status.partition_active===true&&status.last_legacy_order_id===config.legacyReconciledThrough&&status.authenticated_key_id===status.connector_key_id);
 journal=new Journal('data/connector.sqlite');const entry=journal.get(plan.key);
 assert(entry?.status==='reconciliation_required'&&entry.plan_hash===plan.hash&&!entry.document_ref);
 assert.equal(entry.last_phase,expected.phase);assert.equal(entry.last_error,expected.error);assert.equal(entry.customer_code,expected.customer);
 const mexal=new MexalAdapter(mexalTransport(process.env,undefined,{enableWrites:true}),config);
 assert(!await mexal.findExistingOrder(plan),'OC già esistente: nessun reinvio consentito.');
 if(id==='14004'){
  assert(!config.destinationReferenceMaxLength||config.destinationReferenceMaxLength===36);
  config.destinationReferenceMaxLength=36;
 }
 if(id==='14007'){
  assert.equal(plan.customer.sdi,'0000');assert(plan.customer.pec&&plan.customer.type==='azienda');
  config.orderSdiOverrides={...config.orderSdiOverrides,[id]:{sourceValue:'0000',value:''}};
 }
 await mexal.preflight(plan,config);documentPayload(plan,'PREFLIGHT',config);
 const stamp=Date.now();journal.db.exec(`VACUUM INTO '.private/journal-before-december-recovery-${id}-${stamp}.sqlite'`);
 await writeFile(`.private/config-before-december-recovery-${id}-${stamp}.json`,raw,{flag:'wx'});
 await writeFile(`.private/december-recovery-${id}-${stamp}.json`,JSON.stringify({at:new Date().toISOString(),entry,plan},null,2),{flag:'wx'});
 if(JSON.stringify(config)!==JSON.stringify(JSON.parse(raw))){
  const pending=`.private/config-december-${id}.tmp`;await writeFile(pending,JSON.stringify(config,null,2));await rename(pending,'.private/connector-config.json');
 }
 if(!entry.customer_code){
  try{
   journal.set(plan.key,'customer_pending');
   const code=await mexal.ensureCustomer(plan.customer);
   journal.set(plan.key,'customer_pending',code);await mexal.verifyCustomer(code,plan.customer);
   journal.set(plan.key,'reconciliation_required',code);
  }catch(error){journal.fail(plan.key,error);throw error;}
 }
 const result=await resumeOrder(plan,{journal,mexal,config}),record=journal.get(plan.key);
 assert.equal(record.status,'verified');
 const crmReference=await syncVerifiedOrderReference({source,plan,record,woo});
 let catalogAt=null;try{catalogAt=JSON.parse(await readFile('output/catalog-last-run.json','utf8')).at;}catch{}
 const crmStatus=await publishOrderStatus({source,result,record,woo,catalogAt});
 const report={at:new Date().toISOString(),orderId:id,customerCode:record.customer_code,...result,crmReference,crmStatus,amountComparison:JSON.parse(record.verification_json||'null')};
 await writeFile(`output/order-${id}-recovered.json`,JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}catch(error){await writeFile(`.private/recovery-${id}-last-error.json`,JSON.stringify({message:error.message,status:error.status,details:error.apiDetails},null,2));console.error(error.message);process.exitCode=1;}
finally{journal?.close();await release();}
