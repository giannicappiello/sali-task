begin;

-- Match the existing internal-logistics API boundary, regardless of inherited areas.
create or replace function public.workspace_internal_logistics_user(target_user_id uuid)
returns boolean language sql stable security definer set search_path=public as $$
 select coalesce((select
   coalesce(r.nome,'') !~* 'client|portal'
   and not exists(select 1 from public.workspace_customer_user_links c where c.user_id=u.id)
   and not exists(select 1 from public.workspace_private_document_customer_access c where c.utente_id=u.id)
 from public.utenti u left join public.ruoli r on r.id=u.ruolo_id
 where u.id=target_user_id and u.attivo is not false),false)
$$;
revoke all on function public.workspace_internal_logistics_user(uuid) from public,anon,authenticated;
grant execute on function public.workspace_internal_logistics_user(uuid) to service_role;

-- Preserve current HR, exceptions and other screen rules, including their ACLs.
do $migration$
declare definition text;
 anchor text := $anchor$when not s.attiva then 'nessuno'$anchor$;
 guard text := $guard$
   when target_screen in ('magazzino.allestisci_ordini','logistica.calendario')
     and not public.workspace_internal_logistics_user(t.id) then 'nessuno'$guard$;
begin
 definition := pg_get_functiondef('public.workspace_screen_level_for_user(uuid,text)'::regprocedure);
 if position('workspace_internal_logistics_user' in definition)>0 then return; end if;
 if position(anchor in definition)=0 then raise exception 'Screen authorization definition changed; review migration';end if;
 execute replace(definition,anchor,anchor||guard);
end
$migration$;
notify pgrst,'reload schema';
commit;
