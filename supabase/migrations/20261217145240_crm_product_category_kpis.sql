begin;

-- Reuse the exact protected product totals used by the existing B2B/PH/PR cards.
-- Only product summaries cross the category boundary, never document lines.
create function public.crm_product_category_products_kpi(
 p_crm_type text,p_from date,p_to date,p_agent text default null,p_category text default null,
 p_order_module text default null,p_customer_group text default null,p_product_category text default null)
returns table(code text,description text,quantity numeric,documents bigint,net_amount numeric,
 unknown_amounts bigint,customers bigint,agents bigint,product_category text)
language plpgsql stable security definer set search_path=public as $products$
declare source text;
begin
 if p_crm_type is distinct from 'b2b' or p_category is null or p_category not in('ordered','purchased')
   or (p_order_module is not null and p_order_module not in('ph','prof'))
   or (p_customer_group is not null and p_customer_group not in('all','regular','mypharma')) then
  raise exception 'Perimetro prodotti per categoria non valido' using errcode='22023';
 end if;
 if p_order_module is null then
  source:='public.crm_dashboard_product_groups_with_agents_kpi(p_crm_type=>$1,p_from=>$2,p_to=>$3,p_agent=>$4,p_category=>$5)';
 else
  source:='public.crm_b2b_order_product_groups_with_agents_kpi(p_crm_type=>$1,p_from=>$2,p_to=>$3,p_agent=>$4,p_category=>$5,p_order_module=>$6,p_customer_group=>coalesce($7,''all''))';
 end if;
 return query execute 'select g.*,coalesce(nullif(btrim(p.categoria_mexal),''''),''Categoria non assegnata'') as product_category
  from '||source||' g
  left join lateral (
   select catalog.categoria_mexal from public.prodotti catalog
   where upper(btrim(catalog.codice))=upper(btrim(g.code))
   order by catalog.attivo desc nulls last,catalog.updated_at desc nulls last,catalog.id
   limit 1
  ) p on true
  where $8 is null or coalesce(nullif(btrim(p.categoria_mexal),''''),''Categoria non assegnata'')=$8'
 using p_crm_type,p_from,p_to,p_agent,p_category,p_order_module,p_customer_group,p_product_category;
end $products$;

create function public.crm_product_category_groups_kpi(
 p_crm_type text,p_from date,p_to date,p_agent text default null,p_category text default null,
 p_order_module text default null,p_customer_group text default null)
returns table(product_category text,products bigint,quantity numeric,net_amount numeric,unknown_amounts bigint)
language sql stable security invoker set search_path=public as $categories$
 select p.product_category,count(*),sum(p.quantity),sum(p.net_amount),sum(p.unknown_amounts)::bigint
 from public.crm_product_category_products_kpi(p_crm_type,p_from,p_to,p_agent,p_category,p_order_module,p_customer_group) p
 group by p.product_category order by p.product_category;
$categories$;

revoke all on function public.crm_product_category_products_kpi(text,date,date,text,text,text,text,text),
 public.crm_product_category_groups_kpi(text,date,date,text,text,text,text) from public,anon;
grant execute on function public.crm_product_category_products_kpi(text,date,date,text,text,text,text,text),
 public.crm_product_category_groups_kpi(text,date,date,text,text,text,text) to authenticated,service_role;

-- Register only these fixed sources in the existing paging/filtering/export gateway.
-- Its invoker security, argument validation and 15-second deadline remain intact.
do $gateway$
declare definition text; anchor text:='''crm_dashboard_product_groups_with_agents'',''crm_b2b_order_product_groups_with_agents'',';
begin
 definition:=pg_get_functiondef('public.crm_kpi_detail_page(text,jsonb,jsonb,text,jsonb,text,text,integer,integer,text,text,text,jsonb)'::regprocedure);
 if strpos(definition,'''crm_product_category_groups''')=0 then
  if strpos(definition,anchor)=0 then raise exception 'Contratto gateway KPI modificato';end if;
  definition:=replace(definition,anchor,anchor||E'\n ''crm_product_category_groups'',''crm_product_category_products'',');
  execute definition;
 end if;
end $gateway$;
notify pgrst,'reload schema';
commit;
