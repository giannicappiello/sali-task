import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { monthlyAttendance } from '../src/modules/hr/hrMonthlyGrid.js';
import { PGlite } from '../.tmp/hr-test-runtime/node_modules/@electric-sql/pglite/dist/index.js';

const id = () => randomUUID();
test('Monthly calendar event persistence and HR authorization', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  const admin = id(), employee = id(), manager = id(), outsider = id(), dept = id(), adminRole = id(), normalRole = id();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated;
    create table ruoli(id uuid primary key,amministratore_workspace boolean);
    create table reparti(id uuid primary key default gen_random_uuid(),nome text,descrizione text,attivo boolean default true);
    create table utenti(id uuid primary key,auth_user_id uuid,attivo boolean default true,nome text,cognome text,ruolo_id uuid,reparto_id uuid);
    create table utenti_reparti(utente_id uuid,reparto_id uuid,primary key(utente_id,reparto_id));
    create table workspace_eccezioni_utente(utente_id uuid,ambito text,codice text,decisione text,livello_accesso text,motivazione text,valida_fino_a timestamptz,creata_da uuid,aggiornata_il timestamptz,unique(utente_id,ambito,codice));
    create function workspace_user_is_admin() returns boolean language sql stable security definer as $$ select coalesce((select r.amministratore_workspace from utenti u join ruoli r on r.id=u.ruolo_id where u.auth_user_id=auth.uid() and u.attivo),false) $$;
    create function workspace_current_profile_id() returns uuid language sql stable security definer as $$ select id from utenti where auth_user_id=auth.uid() $$;
    create function workspace_touch_access_revision() returns trigger language plpgsql as $$ begin return null; end $$;
    create table notifiche(id uuid primary key default gen_random_uuid(),utente_id uuid,titolo text,messaggio text,tipo text,evento text,url text,metadata jsonb);
    create table workspace_access_revision(id boolean primary key, revision bigint default 0);
    insert into workspace_access_revision values(true,0);
    create function workspace_screen_level_for_user(target_user_id uuid,target_screen text) returns text language sql stable security definer as $$
      with t as (select target_user_id id),s as(select '{}'::jsonb metadati)
      select case when s.metadati->>'admin_only'='true' then 'nessuno' else 'lettura' end from t,s $$;
    create table workspace_moduli(codice text primary key,nome text,descrizione text,tipo text,area text,percorso text,provider text,sempre_disponibile boolean,assegnabile_reparto boolean,configurabile_ruolo boolean,mostra_menu boolean,attivo boolean,ordine integer,icona text,livello_self_service text);
    create table workspace_schermate(codice text primary key,nome text,descrizione text,provider text,percorso text,chiave_componente text,ordine integer,icona text,metadati jsonb);
    create table workspace_moduli_schermate(modulo_codice text,schermata_codice text,ordine integer,predefinita boolean,visibile_menu boolean);
    create table workspace_menu_voci(codice text,nome text,descrizione text,icona text,ordine integer,attiva boolean);
    create table workspace_menu_moduli(voce_codice text,modulo_codice text,ordine integer);
    create function workspace_module_enabled_for_user(target_user_id uuid,target_module text) returns boolean language sql stable security definer as $$
      with target as (select u.id,r.amministratore_workspace is_admin from utenti u join ruoli r on r.id=u.ruolo_id where u.id=target_user_id and u.attivo)
      select coalesce((select case when t.is_admin then true else false end from target t join workspace_moduli m on m.codice=target_module),false) $$;
    insert into ruoli values('${adminRole}',true),('${normalRole}',false);
    insert into utenti(id,auth_user_id,nome,ruolo_id) values('${admin}','${admin}','Admin','${adminRole}'),('${employee}','${employee}','Dipendente','${normalRole}'),('${manager}','${manager}','Gestore','${normalRole}'),('${outsider}','${outsider}','Esterno','${normalRole}');
    insert into reparti(id,nome) values('${dept}','Produzione');
  `);
  const accessMigration = await readFile(new URL('../supabase/migrations/20260912150000_workspace_access_consistency.sql', import.meta.url), 'utf8');
  await db.exec(accessMigration.slice(accessMigration.indexOf('create or replace function public.workspace_save_user_access('), accessMigration.indexOf('-- One canonical department')));
  const migration = await readFile(new URL('../supabase/migrations/20260916180000_workspace_hr.sql', import.meta.url), 'utf8');
  try { await db.exec(migration); await db.exec(await readFile(new URL('../supabase/migrations/20260916190000_workspace_hr_site_address.sql', import.meta.url), 'utf8')); await db.exec(await readFile(new URL('../supabase/migrations/20260916200000_workspace_hr_flexible_agreements.sql', import.meta.url), 'utf8')); await db.exec(await readFile(new URL('../supabase/migrations/20260916210000_workspace_hr_home_punch.sql', import.meta.url), 'utf8')); await db.exec(await readFile(new URL('../supabase/migrations/20260916220000_workspace_hr_catalog_alias.sql', import.meta.url), 'utf8')); await db.exec(await readFile(new URL('../supabase/migrations/20260916230000_workspace_hr_request_recipients.sql', import.meta.url), 'utf8')); } catch (error) { console.error('Migration:', error.message, error.where); throw error; }
  await db.exec(await readFile(new URL('../supabase/migrations/20260917120000_workspace_hr_employee_editor.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20260917160000_workspace_company_calendar.sql', import.meta.url), 'utf8'));
  for (const migration of ['20260924180000_workspace_hr_admin_absences','20260924190000_verify_workspace_hr_admin_absence_rpc','20260924200000_workspace_hr_admin_absence_validation']) await db.exec(await readFile(new URL('../supabase/migrations/'+migration+'.sql', import.meta.url),'utf8'));
  async function as(user, sql, args = []) {
    await db.exec('begin; set local role authenticated;');
    try { await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]); const result = await db.query(sql, args); await db.exec('commit'); return result.rows; }
    catch (error) { await db.exec('rollback'); throw error; }
  }
  const rpc = async (user, fn, args) => (await as(user, `select ${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) as value`, args))[0].value;

  await db.exec(await readFile(new URL('../supabase/migrations/20261124095200_hr_monthly_calendar_requests.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20260920190000_hr_employee_recipients.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20260924210000_workspace_hr_separate_overtime.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20261101110000_hr_default_presence.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20261124103323_hr_personal_attendance_scope.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20261124110530_hr_presence_schedule_overtime_flag.sql',import.meta.url),'utf8'));
  // Use the real canonical resolver, including role/module/area inputs.
  await db.exec(`alter table ruoli add column livello_accesso text default 'lettura'; alter table workspace_schermate add column attiva boolean default true; alter table workspace_schermate add column aree text[] default '{}'; create table ruoli_moduli(ruolo_id uuid,modulo text,livello_accesso text); create function workspace_area_access_codes(uuid) returns text[] language sql stable as $area$ select '{}'::text[] $area$;`);
  const levelsMigration=await readFile(new URL('../supabase/migrations/20260912210000_workspace_multiple_screen_areas.sql',import.meta.url),'utf8');
  const levelsStart=levelsMigration.indexOf('CREATE OR REPLACE FUNCTION public.workspace_screen_level_for_user(');
  let levelsDefinition=levelsMigration.slice(levelsStart,levelsMigration.indexOf('$function$;',levelsStart)+12);
  levelsDefinition=levelsDefinition.replace("when s.metadati->>'admin_only'='true' then 'nessuno'","when s.metadati->>'admin_only'='true' then 'nessuno' when target_screen='hr' then case when workspace_module_enabled_for_user(t.id,'hr') then 'scrittura' else 'nessuno' end");
  await db.exec(levelsDefinition);
  await db.exec(await readFile(new URL('../supabase/migrations/20261130084912_hr_screen_permission_alignment.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20261130104506_hr_calendar_event_deletion.sql',import.meta.url),'utf8'));
  const hr=(await db.query('select id from reparti where workspace_hr')).rows[0].id;
  for(const user of [employee,manager]) await rpc(admin,'workspace_save_user_access',[user,normalRole,[hr],'[]',true]);
  await rpc(admin,'workspace_hr_configure',['member',JSON.stringify({user_id:manager,manager:true})]);
  const site=(await rpc(admin,'workspace_hr_configure',['site',JSON.stringify({name:'Sede test',latitude:40,longitude:14})])).id;
  for(const user of [employee,manager]) await rpc(admin,'workspace_hr_configure',['contract',JSON.stringify({user_id:user,effective_from:'2020-01-01',site_id:site,weekly_hours:40,start_time:'08:00',end_time:'17:00',weekdays:[1,2,3,4,5],break_minutes:60,agreed_pay:1000,pay_period:'month',overtime_mode:'paid',overtime_rate:10,overtime_percent:25})]);
  const save=(user,payload)=>rpc(user,'workspace_hr_save_calendar_request',[JSON.stringify(payload)]);
  const draft=(kind='permission',from='2030-11-04T08:00:00Z',to='2030-11-04T09:00:00Z')=>({user_id:employee,id:null,expected:null,kind,starts_at:from,ends_at:to,note:'Evento di prova',request_key:id()});
  const version=async key=>(await db.query("select jsonb_build_object('kind',kind,'starts_at',starts_at,'ends_at',ends_at,'note',note,'status',status) as v from workspace_hr_requests where id=$1",[key])).rows[0].v;
  async function recipients(employeeId, reviewers) {
    await db.exec('begin');
    try {
      await db.query("select set_config('request.jwt.claim.sub',$1,true)",[admin]);
      await db.query('select workspace_hr_set_employee_recipients($1,$2)',[employeeId,reviewers]);
      await db.exec('commit');
    } catch(error) { await db.exec('rollback'); throw error; }
  }
  await recipients(employee,[manager]);
  let inserted, original;
  await t.test('manager assigns an approved partial absence; retries never duplicate; key cannot change payload',async()=>{
    original=draft(); inserted=await save(manager,original);
    assert.equal(inserted.status,'approved');
    assert.deepEqual(await save(manager,original),inserted);
    assert.equal((await db.query('select count(*)::int n from workspace_hr_requests')).rows[0].n,1);
    await assert.rejects(save(manager,{...original,note:'Dati differenti'}),/dati diversi/);
  });
  await t.test('approved overtime for another employee coexists with partial permission on the same day',async()=>{
    const result=await save(admin,draft('overtime','2030-11-04T17:00:00Z','2030-11-04T19:30:00Z'));
    assert.equal(result.status,'approved');
    assert.equal((await db.query('select count(*)::int n from workspace_hr_requests')).rows[0].n,2);
  });
  await t.test('editing retains identity and prior history, enforces optimistic concurrency and overlap',async()=>{
    const expected=await version(inserted.id);
    const changed={...draft(),id:inserted.id,expected,starts_at:'2030-11-04T09:00:00Z',ends_at:'2030-11-04T10:00:00Z'};
    assert.equal((await save(admin,changed)).id,inserted.id);
    assert.deepEqual(await save(admin,changed),{id:inserted.id,status:'approved'});
    await assert.rejects(save(manager,{...changed,request_key:id(),ends_at:'2030-11-04T11:00:00Z'}),/altro utente/);
    await assert.rejects(save(manager,draft('leave','2030-11-04T09:30:00Z','2030-11-04T11:00:00Z')),/sovrapposto/);
    const audit=(await db.query("select details from workspace_hr_audit where action='calendar_request.save' and target_id=$1 order by id desc limit 1",[inserted.id])).rows[0].details;
    assert.equal(audit.before.ends_at,expected.ends_at); assert.equal(Date.parse(audit.after.ends_at),Date.parse('2030-11-04T10:00:00Z'));
  });
  await t.test('personal overtime edits require a new external approval even when previously approved',async()=>{
    const own={...draft('overtime','2030-11-05T17:00:00Z','2030-11-05T18:00:00Z'),user_id:manager};
    const result=await save(manager,own); assert.equal(result.status,'pending');
    const update={...own,id:result.id,expected:await version(result.id),request_key:id(),ends_at:'2030-11-05T19:00:00Z'};
    assert.equal((await save(manager,update)).status,'pending');
    await db.query("update workspace_hr_requests set status='approved',reviewed_by=$2 where id=$1",[result.id,admin]);
    const changed=await save(manager,{...update,expected:await version(result.id),request_key:id(),ends_at:'2030-11-05T20:00:00Z'});
    assert.equal(changed.status,'pending');
    const row=(await db.query('select reviewed_by,reviewed_at from workspace_hr_requests where id=$1',[result.id])).rows[0];
    assert.equal(row.reviewed_by,null);assert.equal(row.reviewed_at,null);
  });
  await t.test('ordinary users, anonymous callers, invalid periods and disabled overtime are rejected',async()=>{
    await assert.rejects(save(employee,draft()),/non autorizzata/);
    await assert.rejects(save(outsider,draft()));
    await assert.rejects(save(admin,{...draft(),note:''}),/motivazione/);
    await assert.rejects(save(admin,{...draft(),kind:'correction'}),/Causale/);
    await assert.rejects(save(admin,draft('overtime','2030-11-06T00:00:00Z','2030-11-06T17:00:00Z')),/16 ore/);
    await db.query("update workspace_hr_contracts set overtime_mode='disabled' where user_id=$1",[employee]);
    await assert.rejects(save(admin,draft('overtime','2030-11-06T17:00:00Z','2030-11-06T18:00:00Z')),/non abilitato/);
    assert.equal((await db.query('select count(*)::int n from workspace_hr_attendance')).rows[0].n,0);
    assert.equal((await db.query("select has_function_privilege('anon','public.workspace_hr_save_calendar_request(jsonb)','execute') allowed")).rows[0].allowed,false);
  });
  await t.test('operational roster is self plus explicit reports; admin configuration retains the archive',async()=>{
    const unrelated=id(), inactive=id();
    for(const user of [unrelated,inactive]) {
      await db.query('insert into utenti(id,auth_user_id,nome,ruolo_id) values($1,$1,$2,$3)',[user,user===inactive?'Inattivo':'Non associato',normalRole]);
      await rpc(admin,'workspace_save_user_access',[user,normalRole,[hr],'[]',true]);
      await rpc(admin,'workspace_hr_configure',['contract',JSON.stringify({user_id:user,effective_from:'2020-01-01',site_id:site,weekly_hours:40,start_time:'08:00',end_time:'17:00',weekdays:[1,2,3,4,5],break_minutes:60,agreed_pay:1000,pay_period:'month',overtime_mode:'paid',overtime_rate:10,overtime_percent:25})]);
    }
    await recipients(inactive,[manager]);
    await db.query('update workspace_hr_members set active=false where user_id=$1',[inactive]);
    for(const user of [employee,manager,unrelated,inactive]) await db.query(`insert into workspace_hr_attendance(user_id,site_id,request_key,checkin_at,checkout_at,entry_distance,entry_accuracy,site_latitude,site_longitude,checkout_radius,auto_checkout) values($1,$2,gen_random_uuid(),'2030-11-04T08:00Z','2030-11-04T17:00Z',0,1,40,14,100,false)`,[user,site]);
    const snapshot=(user,config=false)=>rpc(user,'workspace_hr_snapshot',['2030-11-01',config]);
    const ids=data=>data.employees.map(row=>row.user_id).sort();
    let own=await snapshot(employee); assert.deepEqual(ids(own),[employee]);
    let managed=await snapshot(manager); assert.deepEqual(ids(managed),[employee,manager].sort());
    for(const key of ['shifts','requests','attendance','presence_schedules']) assert.ok(managed[key].every(row=>[employee,manager].includes(row.user_id)),key);
    assert.ok(managed.shifts.some(row=>row.user_id===employee));
    assert.ok(managed.presence_schedules.every(row => typeof row.overtime_separate === 'boolean'));
    assert.ok(managed.presence_schedules.every(row => row.agreed_pay === undefined && row.overtime_rate === undefined));
    assert.equal(managed.contracts,undefined); assert.equal(managed.audit,undefined);
    assert.deepEqual(ids(await snapshot(admin)),[]);
    assert.ok(ids(await snapshot(admin,true)).includes(inactive));
    await assert.rejects(snapshot(employee,true),/(admin|autorizzate)/);
    await assert.rejects(save(manager,{...draft(),user_id:unrelated}),/responsabile/);
    // A reviewer need not have the global HR manager flag to read assigned staff.
    await recipients(employee,[manager,outsider]);
    const reviewer=await snapshot(outsider); assert.deepEqual(ids(reviewer),[employee]);
    assert.ok(reviewer.shifts.some(row=>row.user_id===employee));
    assert.equal(reviewer.attendance.length,1); assert.equal(reviewer.attendance[0].user_id,employee);
    assert.ok(reviewer.requests.some(row=>row.user_id===employee));
    // Revocation applies on the next call, even while the manager flag remains set.
    await recipients(employee,[outsider]);
    assert.deepEqual(ids(await snapshot(manager)),[manager]);
    await assert.rejects(save(manager,draft()),/responsabile/);
    assert.equal((await db.query("select has_function_privilege('authenticated','public.workspace_hr_snapshot_clocking_history(date,boolean)','execute') allowed")).rows[0].allowed,false);
  });
  await t.test('explicit HR administration enables associated day edits without HR manager flag; read-only and expired grants revoke it',async()=>{
    const grant=async(screen,level,decision='consenti',expired=false)=>db.query(`insert into workspace_eccezioni_utente(utente_id,ambito,codice,decisione,livello_accesso,valida_fino_a) values($1,'schermata',$2,$3,$4,$5) on conflict(utente_id,ambito,codice) do update set decisione=excluded.decisione,livello_accesso=excluded.livello_accesso,valida_fino_a=excluded.valida_fino_a`,[employee,screen,decision,level,expired?'2000-01-01':null]);
    const snap=(config=false)=>rpc(employee,'workspace_hr_snapshot',['2030-11-01',config]);
    const level=screen=>db.query('select workspace_screen_level_for_user($1,$2) level',[employee,screen]).then(r=>r.rows[0].level);
    await recipients(manager,[employee]);
    await db.query("update workspace_hr_contracts set overtime_mode='paid' where user_id=$1",[employee]);
    assert.equal((await db.query('select manager from workspace_hr_members where user_id=$1',[employee])).rows[0].manager,false);
    assert.equal((await snap()).manager,false);
    await grant('hr','amministrazione');
    assert.equal(await level('hr'),'amministrazione');
    assert.equal((await snap()).manager,true);
    const overtime={...draft('overtime','2030-11-18T17:00Z','2030-11-18T18:00Z'),user_id:manager};
    const inserted=await save(employee,overtime); assert.equal(inserted.status,'approved');
    const edited=await save(employee,{...overtime,id:inserted.id,expected:await version(inserted.id),ends_at:'2030-11-18T19:00Z',request_key:id()});
    assert.equal(edited.id,inserted.id);
    const absence={...draft('leave','2030-11-19T08:00Z','2030-11-19T17:00Z'),user_id:manager};
    assert.equal((await save(employee,absence)).status,'approved');
    const directAbsence=await rpc(employee,'workspace_hr_admin_request',[JSON.stringify({...absence,request_key:id(),starts_at:'2030-11-20T08:00Z',ends_at:'2030-11-20T17:00Z'})]);
    assert.ok(directAbsence.id);
    const shift={user_id:manager,date_from:'2030-11-21',date_to:'2030-11-21',weekdays:[1,2,3,4,5,6,7],start_time:'08:00',end_time:'17:00',break_minutes:60,site_id:site};
    await rpc(employee,'workspace_hr_operate',['shift',JSON.stringify(shift)]);
    await assert.rejects(rpc(employee,'workspace_hr_operate',['shift',JSON.stringify({...shift,user_id:outsider})]),/responsabile/);
    await assert.rejects(save(employee,{...overtime,user_id:outsider,request_key:id()}),/responsabile/);
    await assert.rejects(rpc(employee,'workspace_hr_admin_request',[JSON.stringify({...absence,user_id:outsider,request_key:id()})]),/responsabile/);
    assert.equal((await save(employee,{...overtime,user_id:employee,request_key:id()})).status,'pending');
    await grant('hr','lettura');
    assert.equal((await snap()).manager,false);
    assert.ok((await snap()).requests.filter(row=>row.user_id===manager).every(row=>row.can_review===false));
    await assert.rejects(rpc(employee,'workspace_hr_operate',['review',JSON.stringify({id:inserted.id,status:'approved',note:'Non consentito'})]),/Valutazione HR/);
    await assert.rejects(save(employee,{...overtime,request_key:id()}),/non autorizzata/);
    await assert.rejects(rpc(employee,'workspace_hr_operate',['request',JSON.stringify({...draft(),request_key:id()})]),/Scrittura HR/);
    await grant('hr','amministrazione','consenti',true);
    assert.equal(await level('hr'),'scrittura'); assert.equal((await snap()).manager,false);
    await grant('hr','nessuno','nega');
    await assert.rejects(snap(),/Accesso HR/);
    await grant('hr','scrittura');
    // Only an explicit HR reports grant can open this formerly admin-only screen.
    await grant('impostazioni.hr','amministrazione');
    assert.equal(await level('impostazioni.hr'),'amministrazione');
    let report=await snap(true); assert.equal(report.manager,true);
    assert.deepEqual(report.employees.map(e=>e.user_id).sort(),[employee,manager].sort());
    assert.equal(report.contracts,undefined);assert.equal(report.users,undefined);assert.equal(report.audit,undefined);
    await assert.rejects(rpc(employee,'workspace_hr_configure',['site',JSON.stringify({name:'Not allowed'})]),/admin/);
    await assert.rejects(rpc(employee,'workspace_hr_operate',['closure',JSON.stringify({name:'Not allowed',date_from:'2030-11-21',date_to:'2030-11-21'})]),/admin/);
    await grant('hr','lettura');await grant('impostazioni.hr','lettura');
    report=await snap(true);assert.equal(report.manager,false);
    await assert.rejects(save(employee,{...overtime,request_key:id()}),/non autorizzata/);
    await grant('impostazioni.hr','amministrazione','consenti',true);
    assert.equal(await level('impostazioni.hr'),'nessuno');await assert.rejects(snap(true),/autorizzate/);
    await grant('impostazioni.utenti_accessi','amministrazione');
    await db.query(`insert into workspace_schermate(codice,nome,metadati) values('impostazioni.utenti_accessi','Accessi','{"admin_only":true}') on conflict(codice) do nothing`);
    assert.equal(await level('impostazioni.utenti_accessi'),'nessuno');
    for(const fn of ['workspace_hr_can_manage(uuid)','workspace_hr_can_manage_employee(uuid,uuid)']) assert.equal((await db.query("select has_function_privilege('authenticated',$1,'execute') allowed",['public.'+fn])).rows[0].allowed,false);
  });
  await t.test('authorized deletion cancels events, updates totals and retains audit; stale or unauthorized changes are rejected',async()=>{
    await db.query(`insert into workspace_eccezioni_utente(utente_id,ambito,codice,decisione,livello_accesso,valida_fino_a) values($1,'schermata','hr','consenti','amministrazione',null) on conflict(utente_id,ambito,codice) do update set decisione='consenti',livello_accesso='amministrazione',valida_fino_a=null`,[employee]);
    await recipients(manager,[employee]);
    const remove=(actor,payload)=>rpc(actor,'workspace_hr_delete_calendar_request',[JSON.stringify(payload)]);
    const snapshot=()=>rpc(employee,'workspace_hr_snapshot',['2030-11-01',false]);
    const totals=async()=>monthlyAttendance(await snapshot(),'2030-11',new Date('2030-11-30T12:00Z')).rows.find(row=>row.employee.user_id===manager).total;
    const deletion=async row=>({user_id:manager,id:row.id,expected:await version(row.id),request_key:id(),note:'Rettifica evento di prova'});
    const overtime={...draft('overtime','2030-11-26T17:00Z','2030-11-26T19:00Z'),user_id:manager};
    const event=await save(employee,overtime),oldDelete=await deletion(event);
    const updated=await save(employee,{...overtime,id:event.id,expected:oldDelete.expected,request_key:id(),ends_at:'2030-11-26T20:00Z'});
    assert.equal(updated.id,event.id);
    await assert.rejects(remove(employee,oldDelete),/altro utente/);
    let payload=await deletion(event);
    await assert.rejects(remove(employee,{...payload,user_id:employee}),/non eliminabile/);
    await assert.rejects(remove(outsider,payload),/non autorizzata/);
    await recipients(manager,[]);await assert.rejects(remove(employee,payload),/responsabile/);await recipients(manager,[employee]);
    const before=await totals(),result=await remove(employee,payload);
    assert.deepEqual(result,{id:event.id,status:'cancelled',deleted:true});
    assert.deepEqual(await remove(employee,payload),result);
    await assert.rejects(remove(employee,{...payload,note:'Altri dati'}),/dati diversi/);
    assert.equal((await db.query('select status from workspace_hr_requests where id=$1',[event.id])).rows[0].status,'cancelled');
    const after=await totals();assert.equal(before.weekdayOvertime+before.festiveOvertime-after.weekdayOvertime-after.festiveOvertime,3);
    const audits=(await db.query("select details from workspace_hr_audit where action='calendar_request.delete' and target_id=$1",[event.id])).rows;
    assert.equal(audits.length,1);assert.equal(audits[0].details.before.status,'approved');assert.equal(audits[0].details.after.status,'cancelled');
    await assert.rejects(save(employee,{...overtime,id:event.id,expected:await version(event.id),request_key:id()}),/non modificabile/);
    for(const [kind,from,to,key] of [['permission','2030-11-27T09:00Z','2030-11-27T11:00Z','permission'],['leave','2030-11-28T08:00Z','2030-11-28T17:00Z','leave']]) {
      const created=await save(employee,{...draft(kind,from,to),user_id:manager});
      const count=(await totals())[key];await remove(employee,await deletion(created));assert.equal((await totals())[key],count-1);
    }
    const pending=await save(employee,{...draft('overtime','2030-11-29T17:00Z','2030-11-29T18:00Z'),user_id:employee});
    assert.equal(pending.status,'pending');
    const own={user_id:employee,id:pending.id,expected:await version(pending.id),request_key:id(),note:'Ritiro richiesta'};
    payload=await deletion(await save(employee,{...draft('permission','2030-11-30T09:00Z','2030-11-30T10:00Z'),user_id:manager}));
    await db.query("update workspace_eccezioni_utente set livello_accesso='lettura' where utente_id=$1 and codice='hr'",[employee]);
    await assert.rejects(remove(employee,payload),/non autorizzata/);
    await db.query("update workspace_eccezioni_utente set livello_accesso='amministrazione' where utente_id=$1 and codice='hr'",[employee]);
    assert.equal((await remove(employee,own)).status,'cancelled');
    assert.equal((await db.query("select has_function_privilege('anon','public.workspace_hr_delete_calendar_request(jsonb)','execute') allowed")).rows[0].allowed,false);
  });
});
