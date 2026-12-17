begin;

-- Counts must use distinct identities across the whole category, never the sum
-- of per-product document/customer/agent counts (the same entity can buy two products).
create function public.crm_product_category_lines_kpi(
 p_crm_type text,p_from date,p_to date,p_agent text default null,p_category text default null,
 p_order_module text default null,p_customer_group text default null,p_product_category text default null)
returns table(category text,line_id text,document_id text,document_number text,document_date date,
 document_status text,customer_code text,customer_name text,product_code text,description text,
 quantity numeric,unit text,net_amount numeric,line_position integer,product_category text,agent_code text)
language plpgsql stable security definer set search_path=public as $lines$
declare source text; scope_filter text:='';
begin
 if p_crm_type is distinct from 'b2b' or p_category is null or p_category not in('ordered','purchased')
   or (p_order_module is not null and p_order_module not in('ph','prof'))
   or (p_customer_group is not null and p_customer_group not in('all','regular','mypharma')) then
  raise exception 'Perimetro prodotti per categoria non valido' using errcode='22023';
 end if;
 if p_category='purchased' then
  source:='public.crm_dashboard_purchased_product_rows($1,$2,$3,$4,null)';
  if p_order_module is not null then
   scope_filter:=' and x.customer_code in(select c.customer_code from public.crm_b2b_order_customers(coalesce($7,''all''),$6,$2,$3,$4) c)';
  end if;
 elsif p_order_module is null then
  source:='public.crm_dashboard_product_rows_orders_only($1,$2,$3,$4)';
 else
  source:='public.crm_b2b_order_product_rows_orders_only(coalesce($7,''all''),$1,$2,$3,$4,$6)';
 end if;
 return query execute 'with catalog as materialized (
   select distinct on(upper(btrim(p.codice))) upper(btrim(p.codice)) code,
     coalesce(nullif(btrim(p.categoria_mexal),''''),''Categoria non assegnata'') label
   from public.prodotti p
   order by upper(btrim(p.codice)),p.attivo desc nulls last,p.updated_at desc nulls last,p.id
  )
  select x.*,coalesce(p.label,''Categoria non assegnata''),nullif(btrim(c.codice_agente_mexal),'''')
  from '||source||' x
  left join catalog p on p.code=upper(btrim(x.product_code))
  left join public.ordini_clienti_cache c on c.codice_cliente=x.customer_code
  where x.category=$5'||scope_filter||'
    and ($8 is null or coalesce(p.label,''Categoria non assegnata'')=$8)'
 using p_crm_type,p_from,p_to,p_agent,p_category,p_order_module,p_customer_group,p_product_category;
end $lines$;

-- Additive return columns require recreating this routine; no CASCADE or data changes.
drop function public.crm_product_category_groups_kpi(text,date,date,text,text,text,text);
create function public.crm_product_category_groups_kpi(
 p_crm_type text,p_from date,p_to date,p_agent text default null,p_category text default null,
 p_order_module text default null,p_customer_group text default null)
returns table(product_category text,products bigint,quantity numeric,net_amount numeric,unknown_amounts bigint,
 documents bigint,customers bigint,agents bigint)
language sql stable security invoker set search_path=public as $groups$
 select x.product_category,count(distinct x.product_code)+least(count(*) filter(where x.product_code is null),1),
 sum(x.quantity),coalesce(sum(x.net_amount),0),count(*) filter(where x.net_amount is null),
 count(distinct x.document_id),count(distinct coalesce(nullif(x.customer_code,''),nullif(x.customer_name,''))),
 count(distinct x.agent_code)
 from public.crm_product_category_lines_kpi(p_crm_type,p_from,p_to,p_agent,p_category,p_order_module,p_customer_group) x
 group by x.product_category order by x.product_category;
$groups$;

create function public.crm_product_category_agents_kpi(
 p_crm_type text,p_from date,p_to date,p_agent text default null,p_category text default null,
 p_order_module text default null,p_customer_group text default null,p_product_category text default null)
returns table(agent_code text,agent_name text,quantity numeric,net_amount numeric,unknown_amounts bigint,customers bigint)
language sql stable security invoker set search_path=public as $agents$
 select a.agent_code,coalesce(nullif(public.crm_customer_agent_label(a.agent_code),''),a.agent_code),
 a.quantity,a.net_amount,a.unknown_amounts,a.customers
 from (
  select x.agent_code,sum(x.quantity) quantity,coalesce(sum(x.net_amount),0) net_amount,
   count(*) filter(where x.net_amount is null) unknown_amounts,
   count(distinct coalesce(nullif(x.customer_code,''),nullif(x.customer_name,''))) customers
  from public.crm_product_category_lines_kpi(p_crm_type,p_from,p_to,p_agent,p_category,p_order_module,p_customer_group,p_product_category) x
  where x.agent_code is not null group by x.agent_code
 ) a order by a.net_amount desc,a.agent_code;
$agents$;
revoke all on function public.crm_product_category_lines_kpi(text,date,date,text,text,text,text,text),
 public.crm_product_category_groups_kpi(text,date,date,text,text,text,text),
 public.crm_product_category_agents_kpi(text,date,date,text,text,text,text,text) from public,anon;
grant execute on function public.crm_product_category_lines_kpi(text,date,date,text,text,text,text,text),
 public.crm_product_category_groups_kpi(text,date,date,text,text,text,text),
 public.crm_product_category_agents_kpi(text,date,date,text,text,text,text,text) to authenticated,service_role;

do $gateway$
declare definition text; anchor text:='''crm_product_category_groups'',''crm_product_category_products'',';
begin
 definition:=pg_get_functiondef('public.crm_kpi_detail_page(text,jsonb,jsonb,text,jsonb,text,text,integer,integer,text,text,text,jsonb)'::regprocedure);
 if strpos(definition,'''crm_product_category_lines''')=0 then
  if strpos(definition,anchor)=0 then raise exception 'Contratto gateway categorie modificato';end if;
  execute replace(definition,anchor,anchor||E'\n ''crm_product_category_lines'',''crm_product_category_agents'',');
 end if;
end $gateway$;
notify pgrst,'reload schema';
commit;
