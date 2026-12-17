import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';

test('category documents, customers and agents are distinct across products and expand through the scoped gateway',async()=>{
 const {PGlite}=await import(process.env.PGLITE_MODULE),db=new PGlite();
 try{
  const fields='category text,line_id text,document_id text,document_number text,document_date date,document_status text,customer_code text,customer_name text,product_code text,description text,quantity numeric,unit text,net_amount numeric,line_position integer';
  await db.exec(`create role anon;create role authenticated;create role service_role;
   create table prodotti(id integer,codice text,categoria_mexal text,attivo boolean,updated_at timestamptz);
   insert into prodotti values(1,'IT1','Viso',true,now()),(2,'IT2','Viso',true,now()),(3,'IT3','Corpo',true,now()),(4,'IT1','Obsoleta',false,now());
   create table ordini_clienti_cache(codice_cliente text primary key,codice_agente_mexal text);
   insert into ordini_clienti_cache values('C1','A'),('C2','A'),('C3','B'),('MYP','A'),('C4',null);
   create function crm_customer_agent_label(text)returns text language sql stable as $$select 'Agente '||$1$$;
   create type category_line as(${fields});
   create table fixture_lines as select(null::category_line).* limit 0;
   alter table fixture_lines add module text default 'ph',add customer_group text default 'regular',add visible boolean default true;
   insert into fixture_lines(category,line_id,document_id,document_number,document_date,document_status,customer_code,customer_name,product_code,description,quantity,unit,net_amount,line_position) values
    ('ordered','a1','D1','PH 1','2026-10-10','aperto','C1','Cliente 1','IT1','Crema',2,'PZ',20,1),
    ('ordered','a2','D1','PH 1','2026-10-10','aperto','C1','Cliente 1','IT2','Siero',3,'PZ',30,2),
    ('ordered','b1','D2','PH 2','2026-10-10','aperto','C2','Cliente 2','IT1','Crema',4,'PZ',40,1),
    ('ordered','c1','D3','PH 3','2026-10-10','aperto','C3','Cliente 3','IT2','Siero',1,'PZ',10,1),
    ('ordered','d1','D4','PH 4','2026-10-10','aperto','C1','Cliente 1','IT3','Corpo',5,'PZ',50,1),
    ('ordered','z1','D5','PH 5','2026-10-10','aperto','C4','Cliente 4','IT4','Non classificato',1,'PZ',null,1),
    ('purchased','f1','F1','FT 1/1','2026-10-11','fatturato','C1','Cliente 1','IT1','Crema',5,'PZ',50,1),
    ('purchased','f2','F1','FT 1/1','2026-10-11','fatturato','C1','Cliente 1','IT2','Siero',6,'PZ',60,2),
    ('purchased','nc','NC1','NC 1/2','2026-10-12','fatturato','C1','Cliente 1','IT1','Crema',-1,'PZ',-10,1),
    ('ordered','m1','M1','PR 1','2026-10-10','aperto','MYP','MyPharma','IT1','Crema',7,'PZ',70,1),
    ('ordered','hidden','H1','PH 9','2026-10-10','aperto','C1','Cliente 1','IT1','Nascosto',999,'PZ',9999,1);
   update fixture_lines set module='prof',customer_group='mypharma' where line_id='m1';
   update fixture_lines set visible=false where line_id='hidden';
   create function fixture_rows(kind text,d_from date,d_to date,agent text default null,mod text default null,cgroup text default null)
   returns setof category_line language sql stable security definer as $$select row(l.category,l.line_id,l.document_id,l.document_number,l.document_date,l.document_status,l.customer_code,l.customer_name,l.product_code,l.description,l.quantity,l.unit,l.net_amount,l.line_position)::category_line
    from fixture_lines l join ordini_clienti_cache c on c.codice_cliente=l.customer_code where l.visible and l.category=kind and l.document_date between d_from and d_to
    and (agent is null or c.codice_agente_mexal=agent) and(mod is null or l.module=mod) and(cgroup is null or cgroup='all' or l.customer_group=cgroup)
    and current_setting('test.scope',true) is distinct from 'none'$$;
   create function crm_dashboard_purchased_product_rows(p_crm_type text,p_from date,p_to date,p_agent text,p_product text)returns setof category_line language sql stable security definer as $$select * from fixture_rows('purchased',$2,$3,$4) where $1='b2b'$$;
   create function crm_dashboard_product_rows_orders_only(p_crm_type text,p_from date,p_to date,p_agent text)returns setof category_line language sql stable security definer as $$select * from fixture_rows('ordered',$2,$3,$4) where $1='b2b'$$;
   create function crm_b2b_order_product_rows_orders_only(p_customer_group text,p_crm_type text,p_from date,p_to date,p_agent text,p_order_module text)returns setof category_line language sql stable security definer as $$select * from fixture_rows('ordered',$3,$4,$5,$6,$1) where $2='b2b'$$;
   create function crm_b2b_order_customers(p_customer_group text,p_order_module text,p_from date,p_to date,p_agent text) returns table(customer_code text)language sql stable security definer as $$select distinct x.customer_code from fixture_rows('ordered',$3,$4,$5,$2,$1)x$$;
   create function crm_product_category_groups_kpi(text,date,date,text,text,text,text)returns table(product_category text,products bigint,quantity numeric,net_amount numeric,unknown_amounts bigint)language sql as $$select null::text,0::bigint,0::numeric,0::numeric,0::bigint where false$$;
  `);
  const gateway=await readFile('supabase/migrations/20261101120000_crm_kpi_paged_details.sql','utf8');
  await db.exec(gateway.slice(gateway.indexOf('create function public.crm_kpi_field')).replace("'crm_dashboard_product_groups_with_agents','crm_b2b_order_product_groups_with_agents',","'crm_dashboard_product_groups_with_agents','crm_b2b_order_product_groups_with_agents','crm_product_category_groups','crm_product_category_products',"));
  const file=(await readdir('supabase/migrations')).find(name=>name.endsWith('_crm_category_document_customer_agent_details.sql'));
  await db.exec(await readFile('supabase/migrations/'+file,'utf8'));
  await db.exec('set role authenticated');
  const parameters={p_crm_type:'b2b',p_from:'2026-01-01',p_to:'2026-12-17',p_category:'ordered'};
  const page=async(source,extra={},transform='rows',customer=null,document=null)=>(await db.query('select crm_kpi_detail_page($1,$2::jsonb,$3::jsonb,p_transform=>$4,p_customer=>$5,p_document=>$6) d',[source,JSON.stringify({...parameters,...extra}),JSON.stringify([{key:'product_category'},{key:'quantity',format:'number'},{key:'net_amount',format:'money'},{key:'documents',format:'number'},{key:'customers',format:'number'},{key:'agents',format:'number'}]),transform,customer,document])).rows[0].d;
  let d=await page('crm_product_category_groups',{p_order_module:'ph'}),viso=d.rows.find(r=>r.product_category==='Viso');
  assert.equal(viso.products,2);assert.equal(viso.documents,3);assert.equal(viso.customers,3);assert.equal(viso.agents,2);assert.equal(viso.quantity,10);assert.equal(viso.net_amount,100);
  const unknown=d.rows.find(r=>r.product_category==='Categoria non assegnata');assert.equal(unknown.agents,0);assert.equal(unknown.documents,1);assert.equal(unknown.unknown_amounts,1);
  d=await page('crm_product_category_groups',{p_order_module:'ph',p_agent:'A'});viso=d.rows.find(r=>r.product_category==='Viso');assert.equal(viso.documents,2);assert.equal(viso.customers,2);assert.equal(viso.agents,1);
  const category={p_product_category:'Viso',p_order_module:'ph'};
  d=await page('crm_product_category_lines',category,'product_documents');assert.equal(d.total,3);assert.equal(d.rows.find(r=>r.document_id==='D1').quantity,5);
  d=await page('crm_product_category_lines',category,'product_customers');assert.equal(d.total,3);assert.equal(d.rows.find(r=>r.customer_code==='C1').quantity,5);assert.equal(d.rows.find(r=>r.customer_code==='C1').documents,1);
  d=await page('crm_product_category_lines',category,'product_documents','C1');assert.equal(d.total,1);assert.equal(d.rows[0].document_id,'D1');
  d=await page('crm_product_category_lines',category,'rows','C1','D1');assert.equal(d.total,2);assert.ok(d.rows.every(r=>['IT1','IT2'].includes(r.product_code)));
  d=await page('crm_product_category_agents',category);assert.equal(d.total,2);assert.equal(d.rows.find(r=>r.agent_code==='A').quantity,9);assert.equal(d.rows.find(r=>r.agent_code==='A').customers,2);assert.equal(d.rows.find(r=>r.agent_code==='A').agent_name,'Agente A');
  d=await page('crm_product_category_groups',{p_category:'purchased',p_order_module:'ph'});viso=d.rows.find(r=>r.product_category==='Viso');assert.equal(viso.documents,2);assert.equal(viso.customers,1);assert.equal(viso.agents,1);assert.equal(viso.quantity,10);assert.equal(viso.net_amount,100);
  d=await page('crm_product_category_groups',{p_order_module:'prof',p_customer_group:'regular'});assert.equal(d.total,0);
  d=await page('crm_product_category_groups',{p_order_module:'prof',p_customer_group:'mypharma'});assert.equal(d.rows[0].quantity,7);assert.equal(d.rows[0].customers,1);
  d=await page('crm_product_category_groups',{p_from:'2027-01-01',p_to:'2027-12-31'});assert.equal(d.total,0);
  await db.exec("set test.scope='none'");assert.equal((await page('crm_product_category_groups')).total,0);
  await assert.rejects(page('crm_product_category_lines',{p_order_module:'invalid'}),/Perimetro/);
  await db.exec('reset role;set role anon');await assert.rejects(page('crm_product_category_groups'),/permission denied/);
 }finally{await db.close();}
});
