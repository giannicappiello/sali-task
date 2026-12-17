import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const migrationPath='supabase/migrations/20261217150449_crm_product_category_kpis.sql';
test('category KPIs preserve scopes, credits, uncategorized products and global pagination',async()=>{
 const {PGlite}=await import(process.env.PGLITE_MODULE),db=new PGlite();
 try{
  await db.exec(`create role anon;create role authenticated;create role service_role;
  create table prodotti(id integer primary key,codice text,categoria_mexal text,attivo boolean,updated_at timestamptz);
  create table fixture_products(code text,description text,quantity numeric,documents bigint,net_amount numeric,unknown_amounts bigint,customers bigint,agents bigint,kind text,module text,customer_group text,agent text,document_date date,visible boolean default true);
  insert into fixture_products values
   ('IT1','Crema',10,2,100,0,2,1,'ordered','ph','regular','A','2026-10-10',true),
   ('IT2','Gel',2,1,20,0,1,1,'ordered','prof','regular','A','2026-10-10',true),
   ('IT3','Senza categoria',1,1,0,1,1,1,'ordered','ph','regular','A','2026-10-10',true),
   ('IT4','Fatturato con nota di credito',-2,2,-20,0,1,1,'purchased','ph','regular','A','2026-10-10',true),
   ('IT5','MyPharma',7,1,70,0,1,1,'purchased','prof','mypharma','A','2026-10-10',true),
   ('IT6','Prenotato',1,1,10,0,1,1,'reserved','ph','regular','A','2026-10-10',true),
   ('IT7','Altro agente',1,1,10,0,1,1,'ordered','ph','regular','B','2026-10-10',true),
   ('IT8','Fuori periodo',1,1,10,0,1,1,'ordered','ph','regular','A','2025-10-10',true),
   ('HIDDEN','Nascosto',1000,1,9999,0,1,1,'ordered','ph','regular','A','2026-10-10',false);
  insert into prodotti values(1,'IT1','Viso',true,now()),(2,'IT1','Categoria obsoleta',false,now()),
   (3,'IT2','Corpo',true,now()),(4,'IT4','Viso',true,now()),(5,'IT5','Corpo',true,now());
  create function crm_dashboard_product_groups_with_agents_kpi(p_crm_type text,p_from date,p_to date,p_agent text default null,p_category text default null,p_limit integer default 500,p_offset integer default 0)
  returns table(code text,description text,quantity numeric,documents bigint,net_amount numeric,unknown_amounts bigint,customers bigint,agents bigint)
  language sql stable security definer as $$select code,description,quantity,documents,net_amount,unknown_amounts,customers,agents from fixture_products
    where visible and p_crm_type='b2b' and document_date between p_from and p_to and (p_agent is null or agent=p_agent) and kind=p_category and current_setting('test.visible',true) is distinct from 'none'$$;
  create function crm_b2b_order_product_groups_with_agents_kpi(p_customer_group text,p_crm_type text,p_from date,p_to date,p_agent text default null,p_category text default null,p_limit integer default 500,p_offset integer default 0,p_order_module text default null)
  returns table(code text,description text,quantity numeric,documents bigint,net_amount numeric,unknown_amounts bigint,customers bigint,agents bigint)
  language sql stable security definer as $$select g.* from crm_dashboard_product_groups_with_agents_kpi(p_crm_type,p_from,p_to,p_agent,p_category)g
    join fixture_products f using(code) where f.module=p_order_module and (p_customer_group='all' or f.customer_group=p_customer_group)$$;
  grant execute on function crm_dashboard_product_groups_with_agents_kpi(text,date,date,text,text,integer,integer),
   crm_b2b_order_product_groups_with_agents_kpi(text,text,date,date,text,text,integer,integer,text) to authenticated;
  `);
  // The actual paging gateway is used, including its allowlist and SQL argument checks.
  const gateway=await readFile('supabase/migrations/20261101120000_crm_kpi_paged_details.sql','utf8');
  await db.exec(gateway.slice(gateway.indexOf('create function public.crm_kpi_field')));
  await db.exec(await readFile(migrationPath,'utf8'));
  await db.exec('set role authenticated');
  const args={p_crm_type:'b2b',p_from:'2026-01-01',p_to:'2026-12-17',p_agent:'A',p_category:'ordered'};
  const columns=[{key:'product_category'},{key:'products',format:'number'},{key:'quantity',format:'number'},{key:'net_amount',format:'money'}];
  const page=async(params={},options={})=>(await db.query('select crm_kpi_detail_page($1,$2::jsonb,$3::jsonb,p_limit=>$4,p_offset=>$5,p_search=>$6,p_sort=>$7,p_direction=>$8) d',[
   options.source||'crm_product_category_groups',JSON.stringify({...args,...params}),JSON.stringify(columns),options.limit||25,options.offset||0,options.search||'',options.sort||'',options.direction||'asc'])).rows[0].d;
  let d=await page();assert.equal(d.total,3);assert.equal(d.sums.products,3);assert.equal(d.sums.quantity,13);assert.equal(d.sums.net_amount,120);
  assert.equal(d.rows.find(r=>r.product_category==='Viso').products,1); // duplicate catalog codes never multiply sales
  assert.equal(d.rows.find(r=>r.product_category==='Categoria non assegnata').unknown_amounts,1);
  d=await page({p_order_module:'ph'});assert.equal(d.sums.products,2);assert.equal(d.sums.quantity,11);
  d=await page({p_order_module:'prof',p_customer_group:'regular'});assert.equal(d.sums.products,1);assert.equal(d.sums.net_amount,20);
  d=await page({p_order_module:'ph',p_category:'purchased'});assert.equal(d.sums.quantity,-2);assert.equal(d.sums.net_amount,-20);
  d=await page({p_order_module:'prof',p_customer_group:'mypharma',p_category:'purchased'});assert.equal(d.sums.net_amount,70);
  d=await page({p_order_module:'prof',p_customer_group:'regular',p_category:'purchased'});assert.equal(d.total,0);
  d=await page({p_product_category:'Viso'},{source:'crm_product_category_products'});assert.equal(d.rows.length,1);assert.equal(d.rows[0].code,'IT1');
  await assert.rejects(page({p_category:'reserved'}),/Perimetro/);
  await assert.rejects(page({p_crm_type:'online'}),/Perimetro/);
  await assert.rejects(page({p_order_module:'invalid'}),/Perimetro/);
  // 1,100 products/categories ensure sorting and filtering are not limited to page one.
  await db.exec(`reset role;
   insert into fixture_products select 'BULK'||i,'Bulk '||i,i,1,i,0,1,1,'ordered','ph','regular','A','2026-10-10',true from generate_series(1,1100)i;
   insert into prodotti select 10000+i,'BULK'||i,'Categoria '||lpad(i::text,4,'0'),true,now() from generate_series(1,1100)i;
   set role authenticated;`);
  d=await page({}, {limit:25,sort:'quantity',direction:'desc'});assert.equal(d.total,1103);assert.equal(d.rows.length,25);assert.equal(d.rows[0].quantity,1100);assert.equal(d.sums.products,1103);
  d=await page({}, {search:'Categoria 1099'});assert.equal(d.total,1);assert.equal(d.rows[0].quantity,1099);
  await db.exec("set test.visible='none'");assert.equal((await page()).total,0);
  await db.exec('reset role;set role anon');await assert.rejects(page(),/permission denied/);
 }finally{await db.close();}
});
