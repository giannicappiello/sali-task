import { pathToFileURL } from "node:url";
const { PGlite } = await import(process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE).href : "@electric-sql/pglite");
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const db = new PGlite();
const order='00000000-0000-0000-0000-000000000001', source='00000000-0000-0000-0000-000000000002', parentChild='00000000-0000-0000-0000-000000000003';
await db.exec(`
create role anon; create role authenticated; create role service_role;
create table ordini_testate(id uuid primary key,codice_cliente text,numero_ocx text,numero_oci text,stato_sincronizzazione text default 'completato', modulo_ordini text default 'prof',data_ordine date, mexal_sigla text,mexal_serie integer,mexal_numero text,mexal_anno integer,
sync_token uuid,arresto_sync_richiesto boolean,arresto_sync_richiesto_il timestamptz,arresto_sync_richiesto_da uuid,
sincronizzazione_iniziata_il timestamptz,sincronizzazione_heartbeat_il timestamptz,ultimo_tentativo_sync timestamptz,errore_sincronizzazione text);
create table workspace_order_mexal_references(ordine_id uuid,codice_cliente text,sigla text,serie int,numero text,anno int,source text,unique(ordine_id,codice_cliente,sigla,serie,numero,anno));
create table workspace_invoice_reference_index(fattura_id uuid,codice_cliente text,sigla text,serie int,numero text,anno int);
create table test_invoice(id int primary key,ordine_id uuid references ordini_testate);
create table mexal_sync_runs(id uuid primary key default gen_random_uuid(),sync_type text,status text, metadata jsonb,completed_at timestamptz,processed int,updated int,failed int,error_message text);
create table ordini_righe(id uuid primary key,ordine_id uuid,codice_articolo text);
create table ordini_documenti_mexal(
 id uuid not null unique default gen_random_uuid(), ordine_id uuid not null references ordini_testate, tipo_documento text not null,
 stato text not null default 'reconciled', stato_operativo text not null default 'APERTO', presente_in_mexal boolean default true,
 modulo text, sigla text not null, serie int, numero text, anno int, cod_modulo text not null, dati_mexal jsonb,
 verificato_il timestamptz, ultimo_sync_mexal timestamptz, aggiornato_il timestamptz default clock_timestamp(), errore text,
 causale_magazzino_codice text, causale_magazzino_descrizione text,
 primary key(ordine_id,tipo_documento)
);
create unique index docref on ordini_documenti_mexal(sigla,serie,numero,anno) where numero is not null;
create table ordini_documenti_mexal_righe(documento_mexal_id uuid references ordini_documenti_mexal(id) on delete cascade,ordine_riga_id uuid, posizione int,
 codice_articolo text,descrizione text,quantita numeric,prezzo numeric,sconto text,dati_mexal jsonb,aggiornato_il timestamptz,
 unique(documento_mexal_id,posizione));
insert into ordini_testate(id,codice_cliente,numero_ocx) values('${order}','501.00001','91'); insert into test_invoice values(1,'${order}');
insert into ordini_documenti_mexal(id,ordine_id,tipo_documento,modulo,sigla,serie,numero,anno,cod_modulo,aggiornato_il) values
 ('${source}','${order}','OCX','ORDINIPR','OC',1,'91',2026,'X','2026-01-01'),
 ('${parentChild}','${order}','OCM','ORDINIPR','OC',1,'90',2026,'M','2026-01-01');
insert into ordini_documenti_mexal_righe (documento_mexal_id,posizione,codice_articolo,quantita) values ('${source}',1,'IT0035',10),('${source}',2,'IT0036',8);
`);
const permanentRefsMigration = await readFile(new URL('../supabase/migrations/20261023130000_permanent_order_invoice_links.sql', import.meta.url),'utf8');
await db.exec(permanentRefsMigration.match(/create function public\.capture_workspace_order_references[\s\S]+?\$\$;/)[0]);
await db.exec(await readFile(new URL('../supabase/migrations/20261215140000_workspace_ocx_partial_fulfillment.sql', import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../supabase/migrations/20261216081500_workspace_oci_lifecycle.sql', import.meta.url),'utf8'));
const payload=(numero,module)=>({sigla:'OC',serie:1,numero,cod_modulo:module,cod_conto:'501.00001',data_documento:'20260103'});
const row=(q)=>({posizione:1,codice_articolo:'IT0035',quantita:q});
const commit=(time,residual)=>db.query('select workspace_apply_ocx_fulfillment($1,$2,$3,$4,null,null) as result',
  [source,time,JSON.stringify(payload(91,'X')),JSON.stringify([row(residual)])]);
const lines=()=>db.query('select d.numero,r.quantita from ordini_documenti_mexal d join ordini_documenti_mexal_righe r on r.documento_mexal_id=d.id order by d.numero');
assert.equal((await commit('2026-01-03T10:00:00Z',4)).rows[0].result,0);
assert.deepEqual((await lines()).rows,[{numero:'91',quantita:'4'}]);
await commit('2026-01-03T10:01:00Z',4);
assert.deepEqual((await lines()).rows,[{numero:'91',quantita:'4'}]);
await commit('2026-01-03T10:02:00Z',2);
assert.deepEqual((await lines()).rows,[{numero:'91',quantita:'2'}]);
assert.equal((await commit('2026-01-03T10:01:00Z',4)).rows[0].result,-1);
await assert.rejects(commit('2026-01-03T10:03:00Z',-1));
assert.deepEqual((await lines()).rows,[{numero:'91',quantita:'2'}]);
assert.equal((await db.query("select count(*)::int as n from ordini_documenti_mexal where numero='90'")).rows[0].n,1);
assert.deepEqual((await db.query("select has_function_privilege('authenticated','workspace_apply_ocx_fulfillment(uuid,timestamptz,jsonb,jsonb,text,text,boolean)','execute') as member,has_function_privilege('service_role','workspace_apply_ocx_fulfillment(uuid,timestamptz,jsonb,jsonb,text,text,boolean)','execute') as service")).rows,[{member:false,service:true}]);
console.log("Pass: exact residue only, replay, second fulfillment, stale read, atomic rollback, original OCM, roles.");

const {syncOrderDocuments}=await import("../server/mexal/sync-order-documents.js");
function supabaseFixture() {
  const q=(table)=> {
    assert.ok(["mexal_sync_runs","ordini_testate","ordini_documenti_mexal","workspace_invoice_reference_index"].includes(table));
    const filters=[],values=[];
    let action="select",cols="*",body,one=false;
    const value=(v)=>{values.push(v && typeof v==="object"&&!Array.isArray(v)?JSON.stringify(v):v);return "$"+values.length;};
    const run=async()=>{
      try {
        let sql;
        if(action==="insert"){
          const fields=Object.keys(body);
          sql="insert into "+table+"("+fields.join(",")+") values("+fields.map(k=>value(body[k])).join(",")+") returning "+cols;
        }else if(action==="update"){
          const sets=Object.keys(body).map(k=>k+"="+value(body[k]));
          sql="update "+table+" set "+sets.join(",")+(filters.length?" where "+filters.join(" and "):"")+" returning "+cols;
        }else sql="select "+cols+" from "+table+(filters.length?" where "+filters.join(" and "):"");
        const rows=(await db.query(sql,values)).rows;
        return {data:one?rows[0]??null:rows,error:null};
      }catch(error){return {error};}
    };
    return {
      select(x){cols=x;return this;},
      update(x){action="update";body=x;return this;},insert(x){action="insert";body=x;return this;},
      eq(k,v){filters.push(k+"="+value(v));return this;},neq(k,v){filters.push(k+"<>"+value(v));return this;},
      not(k,op,v){assert.equal(op,"is");assert.equal(v,null);filters.push(k+" is not null");return this;},
      or(value){assert.equal(value,"stato_operativo.neq.EVASO,and(tipo_documento.eq.OCI,modulo.eq.ORDINIPR)");filters.push("(stato_operativo<>'EVASO' or (tipo_documento='OCI' and modulo='ORDINIPR'))");return this;},
      limit(n){assert.equal(n,10);return this;},
      in(k,v){filters.push(k+" in ("+v.map(value).join(",")+")");return this;},
      single(){one=true;return run();},maybeSingle(){one=true;return run();},then(ok,err){return run().then(ok,err);},
    };
  };
  return {
    from:q,
    async rpc(name,input) {
      if (name==="workspace_apply_oci_fulfillment") {
        try {
          const {rows}=await db.query("select workspace_apply_oci_fulfillment($1,$2,$3,$4,$5,$6,$7,$8) as result",
            [input.p_source,input.p_expected_type,input.p_observed_at,input.p_payload===null?null:JSON.stringify(input.p_payload),JSON.stringify(input.p_lines),input.p_reason_code,input.p_reason_description,input.p_successor===null?null:JSON.stringify(input.p_successor)]);
          return {data:rows[0].result,error:null};
        }catch(error){return {error};}
      }
      assert.equal(name,"workspace_apply_ocx_fulfillment");
      try {const {rows}=await db.query("select workspace_apply_ocx_fulfillment($1,$2,$3,$4,$5,$6,$7) as result",
        [input.p_source,input.p_observed_at,input.p_payload===null?null:JSON.stringify(input.p_payload),JSON.stringify(input.p_lines),input.p_reason_code,input.p_reason_description,input.p_missing]);
        return {data:rows[0].result,error:null};
      }catch(error){return {error};}
    }
  };
}
await db.exec("update ordini_documenti_mexal set stato_operativo='EVASO' where tipo_documento='OCM'");
const orderPayload=(num,qty,mod="X")=>({...payload(num,mod),codice_articolo:[[1,"IT0035"]],quantita:[[1,qty]],id_riga:[[1,1]]});
let mode="residual",reads=0;
const mexal={
  async getJson(uri) {
    assert.ok(uri.endsWith("OC%2B1%2B91"));
    reads++;
    if(mode==="timeout") throw Object.assign(new Error("timeout"),{status:504});
    if(mode==="gone") throw Object.assign(new Error('6001 - errore gestionale [Documento "OC1/91" non trovato]'),{status:404});
    return orderPayload(91,1);
  },
  async orderHistory(){throw new Error("No intermediate OCM lookups");},
};
const getRuns=async()=>Number((await db.query("select count(*) as n from mexal_sync_runs")).rows[0].n);
const runsBefore=await getRuns();
const preview=await syncOrderDocuments({supabase:supabaseFixture(),mexal,ocxBatch:{ids:[source,parentChild],dryRun:true}});
assert.equal(preview.dry_run,true);
assert.deepEqual(preview.skipped_ids,[parentChild]);
assert.deepEqual(preview.outcomes.map(x=>[x.numero,x.outcome,x.residual_lines]),[["91","would_refresh",1]]);
assert.equal(await getRuns(),runsBefore);
assert.deepEqual((await lines()).rows.map(r=>[r.numero,r.quantita]),[["91","2"]]);
await assert.rejects(syncOrderDocuments({supabase:supabaseFixture(),mexal,ocxBatch:{ids:[source],dryRun:false}}), /non abilitata/);
let result=await syncOrderDocuments({supabase:supabaseFixture(),mexal,reconcilePartialOcx:true,origin:"isolated-fixture"});
assert.equal(result.failed,0);
assert.deepEqual((await lines()).rows.map(r=>[r.numero,r.quantita]),[["91","1"]]);
mode="timeout";
result=await syncOrderDocuments({supabase:supabaseFixture(),mexal,reconcilePartialOcx:true,origin:"isolated-fixture"});
assert.equal(result.failed,1);
assert.equal((await db.query("select count(*)::int as n from ordini_documenti_mexal where numero='91'")).rows[0].n,1);
await db.exec("update ordini_documenti_mexal set stato_operativo='EVASO' where tipo_documento='OCM'");
mode="gone";
const changed = await syncOrderDocuments({supabase:supabaseFixture(),mexal,reconcilePartialOcx:true,allowOcxDeletion:true,origin:"isolated-fixture",ocxBatch:{ids:[source],dryRun:false,expected:"would_refresh"}});
assert.equal(changed.failed,1);
assert.equal(changed.ocx_eliminati,0);
assert.deepEqual((await lines()).rows.map(r=>[r.numero,r.quantita]),[["91","1"]]);
reads=0;
result=await syncOrderDocuments({supabase:supabaseFixture(),mexal,reconcilePartialOcx:true,origin:"isolated-fixture",ocxBatch:{ids:[source,parentChild],dryRun:false}});
assert.equal(result.failed,1);
assert.equal(result.ocx_eliminati,0);
assert.equal((await db.query("select count(*)::int as n from ordini_documenti_mexal where numero='91'")).rows[0].n,1);
reads=0;
result=await syncOrderDocuments({supabase:supabaseFixture(),mexal,reconcilePartialOcx:true,allowOcxDeletion:true,origin:"isolated-fixture",ocxBatch:{ids:[source,parentChild],dryRun:false}});
assert.deepEqual(result.skipped_ids,[parentChild]);
assert.equal(reads,2);
assert.equal(result.ocx_eliminati,1);
assert.equal((await db.query("select count(*)::int as n from ordini_documenti_mexal_righe where documento_mexal_id=$1",[source])).rows[0].n,0);
assert.equal((await db.query("select count(*)::int as n from ordini_documenti_mexal where numero='91'")).rows[0].n,0);
assert.equal((await db.query("select count(*)::int as n from test_invoice where ordine_id=$1",[order])).rows[0].n,1);
assert.equal((await db.query("select count(*)::int as n from workspace_order_mexal_references where ordine_id=$1 and numero='91'",[order])).rows[0].n,1);
assert.deepEqual((await db.query("select numero_ocx,ocx_rimosso_mexal_il is not null as removed from ordini_testate where id=$1",[order])).rows,[{numero_ocx:null,removed:true}]);
await db.exec("update ordini_testate set stato_sincronizzazione='errore'");
assert.equal((await db.query("select avvia_sync_ordine($1,gen_random_uuid()) as started",[order])).rows[0].started,false);
result=await syncOrderDocuments({supabase:supabaseFixture(),mexal,reconcilePartialOcx:true,origin:"isolated-fixture"});
assert.equal(result.ocx_eliminati,0);
assert.equal((await db.query("select count(*)::int as n from ordini_documenti_mexal where tipo_documento='OCM'")).rows[0].n,1);
console.log("Pass: scoped dry-run has no writes, rejects other types, actual Workspace sync handler + isolated PostgreSQL, exact residue, no new OCM, timeout, double absence, OCX/rows physically deleted, original OCM and invoice preserved, no resend or duplicate.");
const ociOrder='00000000-0000-0000-0000-000000000011';
const ociSource='00000000-0000-0000-0000-000000000012';
await db.exec(`insert into ordini_testate(id,codice_cliente,numero_ocx) values('${ociOrder}','501.00001','92');
  insert into test_invoice values(2,'${ociOrder}');
  insert into ordini_documenti_mexal(id,ordine_id,tipo_documento,modulo,sigla,serie,numero,anno,cod_modulo,aggiornato_il)
  values('${ociSource}','${ociOrder}','OCX','ORDINIPR','OC',1,'92',2026,'X','2026-01-01');`);
let closedOci=false, wrongRef=true, noHistory=false;
const ociClient={
  async getJson(uri) {
    if(uri.includes("ordini-clienti")) {
      if(closedOci) throw Object.assign(new Error('6001 - errore gestionale [Documento "OC1/92" non trovato]'),{status:404});
      return orderPayload(92,7,"I");
    }
    assert.ok(uri.includes("movimenti-magazzino"));
    return {sigla:"BC",serie:1,numero:100,cod_conto:"501.00001",data_documento:"20260922",
      sigla_ordine:[[1,"OC"]],serie_ordine:[[1,1]],numero_ordine:[[1,wrongRef?93:92]],data_ordine:[[1,"20260103"]]};
  },
  async orderHistory() {return {storia_ordine:noHistory ? [] : [{sigla_documento:"BC",serie_documento:1,numero_documento:100,data_documento:"20260922"}]};},
};
const ociSync=(kind,dryRun,expected)=>syncOrderDocuments({supabase:supabaseFixture(),mexal:ociClient,reconcileOci:true,ocxBatch:{ids:[ociSource],kind,dryRun,expected}});
assert.equal((await ociSync("OCX_TO_OCI",true)).outcomes[0].outcome,"would_convert");
assert.equal((await ociSync("OCX_TO_OCI",false,"would_convert")).oci_riclassificati,1);
assert.deepEqual((await db.query("select numero_ocx,numero_oci from ordini_testate where id=$1",[ociOrder])).rows,[{numero_ocx:null,numero_oci:"92"}]);
assert.deepEqual((await db.query("select tipo_documento,cod_modulo from ordini_documenti_mexal where id=$1",[ociSource])).rows,[{tipo_documento:"OCI",cod_modulo:"I"}]);
assert.deepEqual((await lines()).rows,[{numero:"92",quantita:"7"}]);
closedOci=true;
assert.equal((await ociSync("OCI",true)).outcomes[0].outcome,"unverified");
assert.equal((await ociSync("OCI",false,"would_delete")).oci_eliminati,0);
wrongRef=false; noHistory=true;
assert.equal((await ociSync("OCI",true)).outcomes[0].outcome,"unverified");
noHistory=false;
assert.deepEqual((await ociSync("OCI",true)).outcomes[0].successor,{sigla:"BC",serie:1,numero:100,anno:2026,source:"mexal_native_history"});
assert.equal((await ociSync("OCI",false,"would_delete")).oci_eliminati,1);
assert.deepEqual((await lines()).rows,[]);
assert.equal((await db.query("select count(*)::int as n from test_invoice where ordine_id=$1",[ociOrder])).rows[0].n,1);
assert.equal((await db.query("select count(*)::int as n from workspace_order_mexal_references where ordine_id=$1 and numero='92'",[ociOrder])).rows[0].n,1);
assert.deepEqual((await db.query("select numero_oci,oci_rimosso_mexal_il is not null as removed,oci_documento_successivo->>'sigla' as successor from ordini_testate where id=$1",[ociOrder])).rows,[{numero_oci:null,removed:true,successor:"BC"}]);
assert.deepEqual((await db.query("select has_function_privilege('authenticated','workspace_apply_oci_fulfillment(uuid,text,timestamptz,jsonb,jsonb,text,text,jsonb)','execute') as member,has_function_privilege('service_role','workspace_apply_oci_fulfillment(uuid,text,timestamptz,jsonb,jsonb,text,text,jsonb)','execute') as service")).rows,[{member:false,service:true}]);
console.log("Pass: OCX reclassified as OCI on same ID, no blind deletion, exact DDT link, retained parent/invoice and isolated permissions.");
await db.close();
