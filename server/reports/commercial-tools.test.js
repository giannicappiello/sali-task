import test from 'node:test';
import assert from 'node:assert/strict';
import process from 'node:process';
import {commercialReportTools} from '../second-brain/commercial-report-tools.js';
import {workerReady} from './commercial-service.js';
import {handleCommercialReports} from './commercial-handler.js';

const adminProfile={id:'owner',ruoli:{amministratore_workspace:true}};
test('commercial tools never appear for other users or disabled internal data',()=>{
  assert.deepEqual(commercialReportTools({profile:{ruoli:{}},capabilities:{internal_data:true}}),{});
  assert.deepEqual(commercialReportTools({profile:adminProfile,capabilities:{internal_data:false}}),{});
});
test('PH uses ordered RPC and Professional uses purchased RPC with complete pagination',async()=>{
  const calls=[];
  const auth={profile:adminProfile,capabilities:{internal_data:true},scoped:{rpc:async(name,args)=>{calls.push({name,args});return {data:Array.from({length:51},(_,i)=>({id:i})),error:null};}}};
  const tools=commercialReportTools(auth);
  const ph=await tools.COMMERCIAL_REPORT_DATA.execute({agentCode:'602.00069',from:'2026-10-01',to:'2026-10-31',kind:'products',offset:50});
  assert.equal(ph.rows.length,50);assert.equal(ph.nextOffset,100);assert.equal(ph.source,'ordiniph');
  assert.equal(calls[0].args.p_order_module,'ph');assert.equal(calls[0].args.p_category,'ordered');
  await tools.COMMERCIAL_REPORT_DATA.execute({agentCode:'602.00013',from:'2026-10-01',to:'2026-10-31',kind:'lines',productCode:'IT0039'});
  assert.equal(calls[1].args.p_order_module,'prof');assert.equal(calls[1].args.p_category,'purchased');assert.equal(calls[1].args.p_customer_group,'regular');
  await assert.rejects(()=>tools.COMMERCIAL_REPORT_DATA.execute({agentCode:'602.00013',from:'2026-10-01',to:'2026-10-31',kind:'lines'}),/codice prodotto/);
});
test('worker capability check never asks the order service to send anything',async()=>{
  const oldUrl=process.env.ARUBA_EMAIL_WORKER_URL,oldSecret=process.env.ARUBA_EMAIL_WORKER_SECRET;
  process.env.ARUBA_EMAIL_WORKER_URL='https://example.test/worker.php';process.env.ARUBA_EMAIL_WORKER_SECRET='test-not-a-real-secret';
  try {
    const result=await workerReady(async(url,options)=>{
      assert.equal(url,'https://example.test/worker.php?action=report_capabilities');
      assert.equal(options.method,'GET');assert.equal(options.body,undefined);
      return {ok:true,json:async()=>({report_protocol:1,report_recipient_lists:true,report_multipart:1,queue_enabled:true,from_email:'orders@example.test'})};
    });
    assert.equal(result.ready,true);
    await assert.rejects(()=>workerReady(async()=>({ok:true,json:async()=>({status:'idle'})})),/suddivisione/);
    await assert.rejects(()=>workerReady(async(_url,options)=>{assert.equal(options.method,'GET');return {ok:true,json:async()=>({report_protocol:1,queue_enabled:true})};}),/suddivisione/);
  }finally{if(oldUrl===undefined)delete process.env.ARUBA_EMAIL_WORKER_URL;else process.env.ARUBA_EMAIL_WORKER_URL=oldUrl;if(oldSecret===undefined)delete process.env.ARUBA_EMAIL_WORKER_SECRET;else process.env.ARUBA_EMAIL_WORKER_SECRET=oldSecret;}
});
test('configuration rejects non-admin requests and missing cron credentials before DB access',async()=>{
  const res={statusCode:200,status(n){this.statusCode=n;return this;},json(body){this.body=body;return this;}};
  await handleCommercialReports({method:'GET',headers:{},query:{}},res,{authorize:async()=>({profile:{ruoli:{}}})});
  assert.equal(res.statusCode,403);
  await handleCommercialReports({method:'GET',headers:{authorization:'Bearer wrong'},query:{cron:'1'}},res,{admin:()=>{throw new Error('must not create DB client');}});
  assert.equal(res.statusCode,401);
});
test('batched product line cursors exactly reconstruct the legacy reads without changing scope',async()=>{
  const counts=[54,1,0,4,0,60,8,2];
  const rows=Object.fromEntries(counts.map((n,i)=>['P'+i,Array.from({length:n},(_,j)=>({key:i+':'+j}))]));
  let active=0,peak=0;const calls=[];
  const auth={profile:adminProfile,capabilities:{internal_data:true},scoped:{rpc:async(name,args)=>{
    peak=Math.max(peak,++active);await Promise.resolve();active--;calls.push({name,args});
    return {data:rows[args.p_product].slice(args.p_offset,args.p_offset+args.p_limit)};
  }}};
  const tool=commercialReportTools(auth).COMMERCIAL_REPORT_DATA;
  const input={agentCode:'602.00013',from:'2026-11-01',to:'2026-11-30',kind:'lines'};
  let lineRequests=Object.keys(rows).map(productCode=>({productCode,offset:0}));
  const read=Object.fromEntries(Object.keys(rows).map(code=>[code,[]]));
  for(let round=0;lineRequests.length;round++){
    assert.ok(round<8);
    const {linePages,source}=await tool.execute({...input,lineRequests});
    assert.equal(source,'fatture');assert.equal(linePages.length,lineRequests.length);
    assert.ok(linePages.reduce((n,p)=>n+p.rows.length,0)<=50);
    for(const p of linePages)read[p.productCode].push(...p.rows);
    lineRequests=linePages.filter(p=>p.nextOffset!==null).map(p=>({productCode:p.productCode,offset:p.nextOffset}));
  }
  assert.deepEqual(read,rows);assert.ok(peak<=3);
  assert.ok(calls.every(({name,args})=>name==='crm_b2b_order_product_detail_lines'&&args.p_agent==='602.00013'&&args.p_category==='purchased'&&args.p_customer_group==='regular'));
  calls.length=0;
  await tool.execute({...input,agentCode:'602.00069',lineRequests:[{productCode:'P0',offset:1}]});
  assert.equal(calls[0].args.p_order_module,'ph');assert.equal(calls[0].args.p_customer_group,'all');assert.equal(calls[0].args.p_category,'ordered');
  await assert.rejects(()=>tool.execute({...input,productCode:'P0',lineRequests:[{productCode:'P1',offset:0}]}),/non si combina/);
  await assert.rejects(()=>tool.execute({...input,kind:'products',lineRequests:[{productCode:'P1',offset:0}]}),/richiede kind=lines/);
  await assert.rejects(()=>tool.execute({...input,lineRequests:[{productCode:'P0',offset:0},{productCode:'P0',offset:1}]}),/un solo cursore/);
  assert.equal(calls.length,1);
});
