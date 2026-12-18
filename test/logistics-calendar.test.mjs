import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {SLOT_TIMES,romeToday,addCalendarDays,calendarWeek,freeSlots,validateBooking,isWorkingDay,calendarSlots,calendarSchedule,remainingCapacity,slotEnd} from '../shared/logisticsCalendar.js';
import {createLogisticsCalendarHandler} from '../server/logistics-calendar.js';

const migration=new URL('../supabase/migrations/20261216140017_logistics_loading_calendar.sql',import.meta.url);
const manager='11111111-1111-4111-8111-111111111111',department='22222222-2222-4222-8222-222222222222';
const future=()=>{let day=addCalendarDays(romeToday(),3);while(!isWorkingDay(day))day=addCalendarDays(day,1);return day;};
const booking=(values={})=>({request_id:randomUUID(),day:future(),slot:'09:00',kind:'delivery',carrier:'Corriere Test',contact_name:'Autista Test',reference:'Cliente Test / DDT 123',phone:'123456789',email:'',notes:'2 pallet',...values});

test('opening hours, Italian timezone, weekends and occupied slots define public availability',()=>{
  assert.equal(SLOT_TIMES.length,16);assert.equal(SLOT_TIMES[0],'08:00');assert.equal(SLOT_TIMES.at(-1),'15:30');
  assert.equal(romeToday(new Date('2026-12-15T23:30:00Z')),'2026-12-16');
  assert.deepEqual(calendarWeek('2026-12-20'),['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18']);
  const now=new Date('2026-12-16T08:15:00Z');
  assert.deepEqual(freeSlots('2026-12-16',[{slot:'09:30:00',status:'confirmed'},{slot:'10:00:00',status:'cancelled'}],now).slice(0,2),['10:00','10:30']);
  assert.deepEqual(freeSlots('2026-12-19',[],now),[]);
  assert.deepEqual(freeSlots('2026-12-15',[],now),[]);
});

test('public input cannot inject an internal booking or block a slot and rejects invalid data',()=>{
  for(const values of [{kind:'blocked'},{day:'2026-02-31'},{slot:'16:00'},{slot:'08:15'},{email:'invalid'},{phone:'',email:''},{reference:''}])assert.throws(()=>validateBooking(booking(values)));
  const result=validateBooking(booking({id:randomUUID(),version:99,status:'cancelled',task_id:randomUUID()}));
  assert.equal(result.status,'confirmed');assert.equal(result.id,undefined);assert.equal(result.task_id,undefined);
});

async function database(PGlite){
  const sql=new PGlite();
  await sql.exec(`create role anon;create role authenticated;create role service_role;
    create table reparti(id uuid primary key,nome text,attivo boolean default true);
    create table utenti(id uuid primary key,nome text,cognome text,attivo boolean default true,ruolo_id uuid);
    create table utenti_reparti(utente_id uuid,reparto_id uuid);
    create table workspace_moduli(codice text primary key,nome text,descrizione text,tipo text,area text,aree text[],percorso text,provider text,sempre_disponibile boolean,assegnabile_reparto boolean,configurabile_ruolo boolean,mostra_menu boolean,attivo boolean,ordine int,icona text);
    create table workspace_schermate(codice text primary key,nome text,descrizione text,provider text,percorso text,chiave_componente text,protetta boolean,attiva boolean,ordine int,area text,aree text[],icona text,metadati jsonb);
    create table workspace_moduli_schermate(modulo_codice text,schermata_codice text,ordine int,predefinita boolean,visibile_menu boolean,unique(modulo_codice,schermata_codice));
    create table workspace_menu_moduli(voce_codice text,modulo_codice text,ordine int,unique(voce_codice,modulo_codice));
    create table permessi(codice text primary key,descrizione text,modulo text);
    create table reparti_moduli(reparto_id uuid,modulo text,unique(reparto_id,modulo));
    create table ruoli_moduli(ruolo_id uuid,modulo text,livello_accesso text,unique(ruolo_id,modulo));
    create table v4_fasi_progetto(id uuid primary key default gen_random_uuid(),titolo text,descrizione text,reparto_id uuid,assegnato_a uuid,deadline date,stato text,priorita text,source_type text,source_id uuid,creato_da uuid,modificato_da uuid,completato_at timestamptz,updated_at timestamptz default now());
    create table v4_fase_reparti(fase_id uuid,reparto_id uuid);
    create table tasks(id uuid primary key);
    create table notifiche(id uuid primary key default gen_random_uuid(),utente_id uuid,titolo text,messaggio text,tipo text,evento text,url text,task_id uuid references tasks(id),metadata jsonb);
    create table notifiche_regole(codice text primary key,nome text,descrizione text,gruppo text,anticipo_minuti integer[]);
    create function workspace_screen_permission_for_user(uuid,text,text) returns boolean language sql as $$ select $1='${manager}'::uuid $$;
    insert into reparti values('${department}','Magazzino',true);
    insert into utenti values('${manager}','Paolo','Casaburo',true,null);
    insert into utenti_reparti values('${manager}','${department}');
  `);
  await sql.exec(await readFile(migration,'utf8'));
  await sql.exec(await readFile(new URL('../supabase/migrations/20261217065040_logistics_calendar_hours_capacity.sql',import.meta.url),'utf8'));
  await sql.exec(await readFile(new URL('../supabase/migrations/20261218090953_logistics_booking_notification_link.sql',import.meta.url),'utf8'));
  return sql;
}
const save=async(sql,data,actor=null)=>(await sql.query('select logistics_booking_save($1::jsonb,$2::uuid) result',[JSON.stringify(data),actor])).rows[0].result;
const configure=async(sql,patch,actor=manager)=>(await sql.query('select logistics_calendar_settings_save((select to_jsonb(s) from logistics_calendar_settings s where id)||$1::jsonb,$2::uuid) result',[JSON.stringify(patch),actor])).rows[0].result;

test('configured hours and capacity drive public slots, including the last half-hour and full-slot blocks',()=>{
  const settings={opening_time:'07:00:00',closing_time:'18:00:00',vehicles_per_slot:2};
  assert.equal(calendarSlots(settings).length,22);assert.equal(calendarSlots(settings)[0],'07:00');assert.equal(calendarSlots(settings).at(-1),'17:30');
  const rows=[{slot:'09:00',status:'confirmed',kind:'delivery'}],now=new Date('2026-12-16T05:00:00Z');
  assert.equal(remainingCapacity('09:00',rows,settings),1);
  assert.ok(freeSlots('2026-12-17',rows,now,settings).includes('09:00'));
  assert.ok(!freeSlots('2026-12-17',[...rows,{...rows[0],kind:'pickup'}],now,settings).includes('09:00'));
  assert.equal(remainingCapacity('09:00',[{...rows[0],kind:'blocked'}],settings),0);
  assert.equal(slotEnd('17:30'),'18:00');assert.equal(slotEnd('23:30'),'24:00');
  for(const patch of [{opening_time:'18:00'},{opening_time:'07:15'},{vehicles_per_slot:0},{vehicles_per_slot:1.5},{vehicles_per_slot:51}])assert.throws(()=>calendarSchedule({...settings,...patch}));
  assert.equal(validateBooking(booking({slot:'07:00'}),{settings}).slot,'07:00');
  assert.throws(()=>validateBooking(booking({slot:'18:00'}),{settings}),error=>error.status===409);
});

test('configured capacity accepts exactly N bookings and a block closes the whole slot',{skip:!process.env.PGLITE_MODULE},async()=>{
  const {PGlite}=await import(process.env.PGLITE_MODULE),sql=await database(PGlite);
  try{
    const cfg=await configure(sql,{opening_time:'07:00',closing_time:'18:00',vehicles_per_slot:2});
    const results=await Promise.allSettled(Array.from({length:3},()=>save(sql,booking({slot:'07:30'}))));
    assert.equal(results.filter(r=>r.status==='fulfilled').length,2);assert.equal(results.find(r=>r.status==='rejected').reason.code,'23505');
    const rows=(await sql.query('select slot,status,kind from logistics_bookings')).rows;
    assert.equal(remainingCapacity('07:30',rows,cfg),0);
    const first=results.find(r=>r.status==='fulfilled').value;
    await save(sql,{...first,slot:'07:30',status:'cancelled'},manager);
    await save(sql,booking({slot:'07:30'}));
    assert.equal((await sql.query("select count(*)::int n from logistics_bookings where status<>'cancelled'")).rows[0].n,2);
    await save(sql,booking({slot:'08:00',kind:'blocked'}),manager);
    await assert.rejects(save(sql,booking({slot:'08:00'})),/SLOT_FULL/);
    await assert.rejects(save(sql,booking({slot:'07:30',kind:'blocked'}),manager),/SLOT_FULL/);
    await save(sql,booking({slot:'17:30'}));
    await assert.rejects(save(sql,booking({slot:'18:00'})),/OUTSIDE_HOURS/);
    await assert.rejects(configure(sql,{vehicles_per_slot:3},randomUUID()),/FORBIDDEN/);
  }finally{await sql.close();}
});

test('reducing hours or capacity cannot hide or overbook existing future appointments',{skip:!process.env.PGLITE_MODULE},async()=>{
  const {PGlite}=await import(process.env.PGLITE_MODULE),sql=await database(PGlite);
  try{
    await configure(sql,{vehicles_per_slot:2});
    const first=await save(sql,booking()),second=await save(sql,booking());
    await assert.rejects(configure(sql,{vehicles_per_slot:1}),/CAPACITY_BOOKINGS_CONFLICT/);
    await assert.rejects(configure(sql,{opening_time:'10:00'}),/SCHEDULE_BOOKINGS_CONFLICT/);
    await assert.rejects(configure(sql,{closing_time:'09:00'}),/SCHEDULE_BOOKINGS_CONFLICT/);
    const current=(await sql.query('select * from logistics_calendar_settings')).rows[0];
    assert.equal(current.vehicles_per_slot,2);assert.equal(current.opening_time,'08:00:00');
    for(const row of [first,second])await save(sql,{...row,slot:'09:00',status:'cancelled'},manager);
    const cfg=await configure(sql,{opening_time:'10:00',closing_time:'12:00',vehicles_per_slot:1});
    assert.equal(cfg.vehicles_per_slot,1);
    await assert.rejects(save(sql,booking({slot:'09:00'})),/OUTSIDE_HOURS/);
    await save(sql,booking({slot:'11:30'}));
  }finally{await sql.close();}
});

test('midnight closing permits 23:30 but closing at 23:30 rejects it without time wraparound',{skip:!process.env.PGLITE_MODULE},async()=>{
  const {PGlite}=await import(process.env.PGLITE_MODULE),sql=await database(PGlite);
  try{
    await configure(sql,{opening_time:'23:00',closing_time:'24:00'});
    const row=await save(sql,booking({slot:'23:30'}));
    await assert.rejects(configure(sql,{closing_time:'23:30'}),/SCHEDULE_BOOKINGS_CONFLICT/);
    await save(sql,{...row,slot:'23:30',status:'cancelled'},manager);
    await configure(sql,{closing_time:'23:30'});
    await assert.rejects(save(sql,booking({slot:'23:30'})),/OUTSIDE_HOURS/);
  }finally{await sql.close();}
});

test('database atomically books one vehicle, shares one task, notifies Paolo, handles retry, reschedule and cancellation',{skip:!process.env.PGLITE_MODULE},async()=>{
  const {PGlite}=await import(process.env.PGLITE_MODULE),sql=await database(PGlite);
  try{
    const input=booking(),results=await Promise.allSettled([save(sql,input),save(sql,booking({day:input.day,slot:input.slot}))]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.code,'23505');
    const first=results.find(r=>r.status==='fulfilled').value;
    const retry=await save(sql,input);assert.equal(retry.id,first.id);
    assert.equal((await sql.query('select count(*)::int n from notifiche')).rows[0].n,1);
    assert.equal((await sql.query('select count(*)::int n from v4_fasi_progetto')).rows[0].n,1);
    const notification=(await sql.query('select * from notifiche')).rows[0];
    assert.equal(notification.utente_id,manager);
    assert.equal(notification.task_id,null);
    assert.equal(notification.metadata.workspace_task_id,first.task_id);
    assert.equal(notification.metadata.booking_id,first.id);
    assert.equal(notification.url,`/logistica/calendario-carico-scarico?data=${input.day}`);
    assert.equal((await sql.query('select reparto_id from v4_fase_reparti')).rows[0].reparto_id,department);
    await assert.rejects(save(sql,{...input,id:first.id,version:1},randomUUID()),/FORBIDDEN/);
    const moved=await save(sql,{...input,id:first.id,version:1,slot:'10:00'},manager);
    assert.equal(moved.task_id,first.task_id);assert.equal(moved.version,2);
    assert.match((await sql.query('select titolo from v4_fasi_progetto')).rows[0].titolo,/10:00/);
    await assert.rejects(save(sql,{...input,id:first.id,version:1},manager),/VERSION_CONFLICT/);
    await save(sql,{...moved,slot:'10:00',status:'cancelled'},manager);
    assert.equal((await sql.query('select stato from v4_fasi_progetto')).rows[0].stato,'annullata');
    const replacement=await save(sql,booking({day:input.day,slot:'10:00'}));assert.notEqual(replacement.id,first.id);
    assert.equal((await sql.query('select count(*)::int n from logistics_booking_events')).rows[0].n,4);
    await sql.exec('update logistics_calendar_settings set public_enabled=false');
    await assert.rejects(save(sql,booking({slot:'11:00'})),/FORBIDDEN/);
    // Staff may still add an appointment while online bookings are suspended.
    await save(sql,booking({slot:'11:00'}),manager);
    await sql.exec('set role anon');
    await assert.rejects(sql.query('select * from logistics_bookings'),/permission denied/);
    await assert.rejects(sql.query('select logistics_booking_save($1::jsonb,null)',[JSON.stringify(booking())]),/permission denied/);
    await sql.exec('reset role');
    await sql.exec('set role authenticated');
    await assert.rejects(sql.query('select * from logistics_bookings'),/permission denied/);
    await sql.exec('reset role');
    assert.equal((await sql.query("select count(*)::int n from workspace_moduli_schermate where modulo_codice='calendario_logistica'")).rows[0].n,2);
  }finally{await sql.close();}
});

test('a notification failure rolls back the booking and its activity, and rate limiting persists',{skip:!process.env.PGLITE_MODULE},async()=>{
  const {PGlite}=await import(process.env.PGLITE_MODULE),sql=await database(PGlite);
  try{
    await sql.exec("alter table notifiche add constraint fail_notification check(titolo='impossible')");
    await assert.rejects(save(sql,booking()),/fail_notification/);
    for(const table of ['logistics_bookings','v4_fasi_progetto','v4_fase_reparti','logistics_booking_events']) assert.equal((await sql.query('select count(*)::int n from '+table)).rows[0].n,0);
    for(const expected of [true,true,false])assert.equal((await sql.query("select logistics_calendar_rate('test',2,10) ok")).rows[0].ok,expected);
  }finally{await sql.close();}
});

test('API separates public availability from staff details and never exposes other carriers',async()=>{
  let authorized=false;
  const db={rpc:async(name)=>({data:name==='logistics_calendar_rate'?true:{id:randomUUID(),day:future(),slot:'09:00',kind:'delivery',carrier:'Mine',reference:'Mine',status:'confirmed',task_id:randomUUID(),phone:'private'}}),from(table){
    const query={select(){return this;},eq(){return this;},neq(){return this;},gte(){return this;},lte(){return this;},order(){return this;},range(){return this;},single(){return Promise.resolve({data:{public_enabled:true,location:'Magazzino'}});},maybeSingle(){return Promise.resolve({data:{attiva:true}});},then(resolve){return Promise.resolve({data:[{slot:'09:00:00',status:'confirmed',carrier:'Other private name'}]}).then(resolve);}};
    assert.ok(['logistics_calendar_settings','logistics_bookings','workspace_schermate'].includes(table));return query;
  }};
  const handler=createLogisticsCalendarHandler({adminFactory:()=>db,authorize:async()=>{authorized=true;throw Object.assign(Error('Sessione mancante.'),{status:401});}});
  async function call(body){const res={setHeader(){},status(code){this.code=code;return this;},json(data){this.data=data;return this;}};await handler({method:'POST',headers:{},body},res);return res;}
  const availability=await call({operation:'availability',day:future()});
  assert.equal(availability.code,200);assert.ok(!availability.data.slots.includes('09:00'));assert.ok(!JSON.stringify(availability.data).includes('Other private'));assert.equal(authorized,false);
  const receipt=await call({operation:'book',booking:booking()});assert.equal(receipt.code,200);assert.equal(receipt.data.booking.task_id,undefined);assert.equal(receipt.data.booking.phone,undefined);
  assert.equal((await call({operation:'list',from:future(),to:future()})).code,401);assert.equal(authorized,true);
});

test('public availability reads beyond the first database page before declaring a slot free',async()=>{
  const rows=Array.from({length:1050},(_,i)=>({slot:(i<1000?`${String(Math.floor(i/100)).padStart(2,'0')}:${Math.floor(i/50)%2?'30':'00'}`:'23:30')+':00',status:'confirmed',kind:'delivery'}));
  const ranges=[];
  const db={rpc:async()=>({data:true}),from(table){let start=0,end=999;return {
    select(){return this;},eq(){return this;},neq(){return this;},gte(){return this;},lte(){return this;},order(){return this;},range(a,b){start=a;end=b;ranges.push([a,b]);return this;},
    single:async()=>({data:{public_enabled:true,location:'Magazzino',opening_time:'00:00',closing_time:'24:00',vehicles_per_slot:50}}),maybeSingle:async()=>({data:{attiva:true}}),
    then(resolve){assert.equal(table,'logistics_bookings');return Promise.resolve({data:rows.slice(start,end+1)}).then(resolve);}
  };}};
  const handler=createLogisticsCalendarHandler({adminFactory:()=>db});
  const res={setHeader(){},status(code){this.code=code;return this;},json(data){this.data=data;return this;}};
  await handler({method:'POST',headers:{},body:{operation:'availability',day:future()}},res);
  assert.equal(res.code,200);assert.deepEqual(ranges,[[0,999],[1000,1999]]);assert.ok(!res.data.slots.includes('23:30'));
});
