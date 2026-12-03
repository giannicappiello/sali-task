import { commercialProductCheckpoint, commercialProductCheckpointsEnabled } from '../reports/commercial-product-checkpoint.js';
import { commercialProfInvoiceCheckpoint, commercialProfInvoiceCheckpointsEnabled } from '../reports/commercial-prof-invoice-checkpoint.js';
import { objectSchema,uuidSchema } from './schema.js';
import { canReadModule } from '../ai/operational-read.js';
import { AGENTS,must,requireThat } from '../reports/commercial-policy.js';
import { reportPlan,reportArtifact,reportStatus,reportTemplate } from '../reports/commercial-service.js';

const LINE_LIMIT=50;
const BATCH_LIMIT=8;
const offsetSchema={type:'integer',minimum:0,maximum:1000000};
const productCodeSchema={type:'string',minLength:1,maxLength:100,pattern:'\\S'};
const requestsSchema={type:'array',minItems:1,maxItems:BATCH_LIMIT,items:objectSchema({productCode:productCodeSchema,offset:offsetSchema},['productCode','offset'])};

async function readLinePages(auth,rpc,args,requests) {
  requireThat(requests.length>0&&requests.length<=BATCH_LIMIT,'Indicare da 1 a 8 pagine prodotto.');
  requireThat(new Set(requests.map(r=>r.productCode)).size===requests.length,'Usare un solo cursore per codice prodotto.');
  // Bound DB concurrency and keep the response under the legacy 50-row limit.
  const chunks=[];
  for(let i=0;i<requests.length;i+=3) {
    chunks.push(...await Promise.all(requests.slice(i,i+3).map(async r=>({
      ...r,rows:must(await auth.scoped.rpc(rpc,{...args,p_product:r.productCode,p_offset:r.offset}))||[],
    }))));
  }
  const take=chunks.map(chunk=>Math.min(chunk.rows.length,Math.floor(LINE_LIMIT/chunks.length)));
  let remaining=LINE_LIMIT-take.reduce((sum,n)=>sum+n,0);
  // Reuse the capacity of short pages fairly; unreturned rows are still behind each cursor.
  for(let allocated=true;remaining>0&&allocated;) {
    allocated=false;
    for(let i=0;i<chunks.length&&remaining>0;i++)if(take[i]<chunks[i].rows.length) {
      take[i]++;remaining--;allocated=true;
    }
  }
  return chunks.map((chunk,i)=>({
    productCode:chunk.productCode,offset:chunk.offset,rows:chunk.rows.slice(0,take[i]),
    nextOffset:chunk.rows.length>take[i]?chunk.offset+take[i]:null,
  }));
}

export function commercialReportTools(auth) {
  if(!canReadModule(auth,['crm_b2b'])||auth.profile.ruoli?.amministratore_workspace!==true)return {};
  const tools = {
    COMMERCIAL_REPORT_PLAN:{effect:'read',description:'Legge il piano report mensile autorizzato, i 14 agenti, i contatti e lo stato dei lotti. Non attiva né invia nulla.',inputSchema:objectSchema(),execute:()=>reportPlan(auth)},
    COMMERCIAL_REPORT_TEMPLATE:{effect:'read',description:'Verifica e legge gli originali Word della skill Progre AI per il lotto mensile attivo del titolare. Passa solo batchId per manifest, SHA-256 e numero di parti; poi filename e part (da zero) per scaricare frammenti base64. Non crea report e non invia email.',inputSchema:objectSchema({batchId:uuidSchema,filename:{type:'string',enum:['Template_Modello.docx','Template_Istruzioni.docx']},part:{type:'integer',minimum:0,maximum:9}},['batchId']),execute:input=>reportTemplate(auth,input)},
    COMMERCIAL_REPORT_STATUS:{effect:'read',description:'Verifica in sola lettura lo stato del lotto mensile del titolare: PDF verificati, parti mancanti e ricevute email. Non carica, finalizza, accoda o invia. Richiede il piano attivo e il batchId autorizzato.',inputSchema:objectSchema({batchId:uuidSchema},['batchId']),execute:input=>reportStatus(auth,input)},
    COMMERCIAL_REPORT_ARTIFACT:{effect:'artifact',description:'Carica SOLO i PDF elencati nel manifest del lotto mensile già approvato e attivo dal titolare in Workspace. Non modifica dati aziendali e non consente destinatari liberi. Accoda normalmente al completamento del lotto; esclusivamente per i nuovi lotti con modalità progressiva approvata, accoda i destinatari del singolo PDF verificato. Non è un invio libero: ogni agente il proprio; responsabili solo la propria squadra; alle due caselle centrali tutti gli individuali e i consolidati PR/PH. Usare COMMERCIAL_REPORT_STATUS per le verifiche di stato; queued non significa sent. Senza delega attiva rifiuta ogni caricamento.',inputSchema:objectSchema({
      action:{type:'string',enum:['chunk','finalize','status']},batchId:uuidSchema,artifactKey:{type:'string',minLength:1,maxLength:100},
      part:{type:'integer',minimum:0,maximum:99},total:{type:'integer',minimum:1,maximum:100},base64:{type:'string',maxLength:40000},
      sha256:{type:'string',pattern:'^[a-f0-9]{64}$'},period:{type:'string',format:'date'},network:{type:'string',enum:['prof','ph']},source:{type:'string',enum:['fatture','ordiniph']},verified:{type:'boolean'},
    },['action','batchId']),execute:input=>reportArtifact(auth,input)},
    COMMERCIAL_REPORT_DATA:{effect:'read',description:'Legge gli stessi dettagli paginati prodotti e righe della dashboard CRM per uno dei 14 agenti approvati. Professional: prodotti acquistati da fatture; Farmacie: prodotti ordinati da ordiniph. catalog restituisce classificazioni ufficiali prodotti. Con kind=lines puoi raggruppare fino a 8 codici distinti usando lineRequests [{productCode,offset}] al posto di productCode/offset. La risposta linePages ha un nextOffset separato per codice: paginare ognuno fino a null. Non usare la cache ordini come KPI. Le letture applicano RLS personali.',inputSchema:objectSchema({agentCode:{type:'string',enum:AGENTS.map(a=>a.code)},from:{type:'string',format:'date'},to:{type:'string',format:'date'},kind:{type:'string',enum:['products','lines','catalog']},productCode:{type:'string',maxLength:100},offset:offsetSchema,lineRequests:requestsSchema},['agentCode','from','to','kind']),execute:async input=>{
      const a=AGENTS.find(a=>a.code===input.agentCode);
      requireThat(canReadModule(auth,[a.network==='ph'?'ordini_ph':'ordini_pr']),'Modulo rete non autorizzato.',403);
      requireThat(input.from<=input.to,'Intervallo date non valido.');
      if(input.lineRequests!==undefined)requireThat(input.kind==='lines'&&input.productCode===undefined&&input.offset===undefined,'lineRequests richiede kind=lines e non si combina con productCode o offset globali.');
      if(input.kind==='catalog') {
        requireThat(canReadModule(auth,['prodotti']),'Catalogo prodotti non autorizzato.',403);
        const offset=input.offset||0;
        let q=auth.scoped.from('prodotti').select('id,codice,nome,linea_mexal,categoria_mexal,sottocategoria_mexal').order('id').range(offset,offset+50);
        if(input.productCode)q=q.eq('codice',input.productCode);
        const rows=must(await q)||[];
        return {source:'prodotti',rows:rows.slice(0,50),nextOffset:rows.length>50?offset+50:null};
      }
      const rpc=input.kind==='products'?'crm_b2b_order_product_groups_with_agents':'crm_b2b_order_product_detail_lines';
      const args={p_customer_group:a.network==='ph'?'all':'regular',p_crm_type:'b2b',p_order_module:a.network,p_from:input.from,p_to:input.to,p_agent:a.code,p_category:a.network==='ph'?'ordered':'purchased',p_limit:LINE_LIMIT+1,p_offset:input.offset||0};
      if(input.kind==='lines'&&input.lineRequests!==undefined) {
        const linePages=await readLinePages(auth,rpc,args,input.lineRequests);
        return {source:a.source,rpc,agent:a,from:input.from,to:input.to,linePages,readAt:new Date().toISOString()};
      }
      if(input.kind==='lines') {requireThat(input.productCode,'Indicare il codice prodotto per le righe.');args.p_product=input.productCode;}
      const rows=must(await auth.scoped.rpc(rpc,args))||[];
      return {source:a.source,rpc,agent:a,from:input.from,to:input.to,rows:rows.slice(0,50),nextOffset:rows.length>50?(input.offset||0)+50:null,readAt:new Date().toISOString()};
    }},
  };
  if (commercialProductCheckpointsEnabled()) {
    const target = {batchId:uuidSchema,artifactKey:{type:'string',enum:AGENTS.map(a=>a.code)}};
    const stream = {type:'string',enum:['month','year_to_date','previous_year_to_date']};
    const run = input => commercialProductCheckpoint(auth, input, {read:tools.COMMERCIAL_REPORT_DATA.execute});
    tools.COMMERCIAL_REPORT_PRODUCT_CHECKPOINT = {
      effect:'read',
      description:'Legge i cursori prodotti salvati del lotto autorizzato (progress) o rilegge una pagina già salvata (page). Non avanza, non prepara PDF e non invia.',
      inputSchema:objectSchema({...target,action:{type:'string',enum:['progress','page']},stream,offset:offsetSchema},['batchId','artifactKey','action']),
      execute:run,
    };
    tools.COMMERCIAL_REPORT_PRODUCT_ACQUIRE = {
      effect:'preview',
      description:'Acquisisce e salva esattamente la prossima pagina aggregata dei prodotti di un singolo report del lotto autorizzato, con dati CRM letti sotto i permessi correnti. Non genera PDF e non invia. Per riprendere dopo un esito incerto leggere prima COMMERCIAL_REPORT_PRODUCT_CHECKPOINT con action=progress.',
      inputSchema:objectSchema({...target,stream},['batchId','artifactKey','stream']),
      execute:input=>run({...input,action:'advance'}),
    };
  }
  if (commercialProfInvoiceCheckpointsEnabled()) {
    const scope = {
      batchId:uuidSchema,artifactKey:{type:'string',const:'group:prof'},
      agentCode:{type:'string',enum:AGENTS.filter(a=>a.network==='prof').map(a=>a.code)},
      stream:{type:'string',enum:['month','year_to_date','previous_year_to_date']},productCode:productCodeSchema,
    };
    const required = ['batchId','artifactKey','agentCode','stream','productCode'];
    const run = input => commercialProfInvoiceCheckpoint(auth, input, {read:tools.COMMERCIAL_REPORT_DATA.execute});
    tools.COMMERCIAL_REPORT_PROF_INVOICE_CHECKPOINT = {
      effect:'read',
      description:'Per il solo consolidato group:prof legge progresso o una pagina fattura gia salvata, verificandone perimetro e SHA-256. Nessuna lettura della fonte, scrittura o invio.',
      inputSchema:objectSchema({...scope,action:{type:'string',enum:['progress','page']},offset:offsetSchema},[...required,'action']),
      execute:run,
    };
    tools.COMMERCIAL_REPORT_PROF_INVOICE_ACQUIRE = {
      effect:'preview',
      description:'Salva fino a tre pagine ufficiali per un agente, un prodotto e un intervallo esatto del consolidato group:prof. Il prodotto deve essere gia attestato dagli aggregati dello stesso agente e intervallo. Il prossimo cursore deriva dal checkpoint; dopo esito incerto verifica progress. Non genera o invia PDF.',
      inputSchema:objectSchema({...scope,maxPages:{type:'integer',minimum:1,maximum:3}},required),
      execute:input=>run({...input,action:'advance'}),
    };
  }
  return tools;
}
