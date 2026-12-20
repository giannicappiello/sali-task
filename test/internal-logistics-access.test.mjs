import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {internalLogisticsScreenDenied,internalLogisticsModuleDenied} from '../src/config/internalLogisticsAccess.js';

test('external customers cannot reopen internal logistics via inherited areas, module rename or screen grants',()=>{
  const links=[{modulo_codice:'renamed_calendar',schermata_codice:'logistica.calendario'},
    {modulo_codice:'renamed_calendar',schermata_codice:'logistica.prenotazione_pubblica',visibile_menu:false}];
  for(const [profile,scope] of [[{ruoli:{nome:'Cliente'}},{}],[{ruoli:{nome:'Portal'}},{}],[{}, {customerCode:'501.TEST'}],[{}, {customerCodes:['501.TEST']}]]){
    assert.equal(internalLogisticsScreenDenied('logistica.calendario',profile,scope),true);
    assert.equal(internalLogisticsScreenDenied('magazzino.allestisci_ordini',profile,scope),true);
    assert.equal(internalLogisticsModuleDenied('renamed_calendar',links,profile,scope),true);
    assert.equal(internalLogisticsScreenDenied('logistica.prenotazione_pubblica',profile,scope),false);
    assert.equal(internalLogisticsScreenDenied('ordini.private',profile,scope),false);
  }
  assert.equal(internalLogisticsScreenDenied('logistica.calendario',{ruoli:{nome:'Magazzino'}},{}),false);
  assert.equal(internalLogisticsModuleDenied('renamed_calendar',links,{ruoli:{nome:'Admin'}},{}),false);
});

test('database refuses customer roles and both customer-link types before broad screen grants, preserving staff and other screens',{skip:!process.env.PGLITE_MODULE},async()=>{
  const {PGlite}=await import(process.env.PGLITE_MODULE),db=new PGlite();
  const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  try{
    await db.exec(`create role anon;create role authenticated;create role service_role;
      create table ruoli(id uuid primary key,nome text);
      create table utenti(id uuid primary key,ruolo_id uuid,attivo boolean);
      create table workspace_customer_user_links(user_id uuid);
      create table workspace_private_document_customer_access(utente_id uuid);
      create table workspace_schermate(codice text,attiva boolean);
      insert into ruoli values('${id(1)}','Cliente'),('${id(2)}','Magazzino'),('${id(3)}','Admin');
      insert into utenti values('${id(1)}','${id(1)}',true),('${id(2)}','${id(2)}',true),
        ('${id(3)}','${id(2)}',true),('${id(4)}','${id(2)}',true),('${id(5)}','${id(3)}',true);
      insert into workspace_customer_user_links values('${id(3)}');
      insert into workspace_private_document_customer_access values('${id(4)}');
      insert into workspace_schermate values('logistica.calendario',true),('magazzino.allestisci_ordini',true),('ordini.private',true);
      -- Model an inherited area or explicit grant that otherwise grants full access.
      create function workspace_screen_level_for_user(target_user_id uuid,target_screen text) returns text
      language sql stable security definer set search_path=public as $$
        select coalesce((select case when not s.attiva then 'nessuno' else 'amministrazione' end
          from utenti t join workspace_schermate s on s.codice=target_screen
          where t.id=target_user_id and t.attivo is not false),'nessuno')
      $$;`);
    const migration=await readFile(new URL('../supabase/migrations/20261220193202_logistics_staff_screen_access.sql',import.meta.url),'utf8');
    await db.exec(migration);
    await db.exec(migration); // Safe retry must not duplicate the injected guard.
    const level=async(n,screen)=>(await db.query('select workspace_screen_level_for_user($1,$2) level',[id(n),screen])).rows[0].level;
    for(const n of [1,3,4]){
      assert.equal(await level(n,'logistica.calendario'),'nessuno');
      assert.equal(await level(n,'magazzino.allestisci_ordini'),'nessuno');
      assert.equal(await level(n,'ordini.private'),'amministrazione');
    }
    for(const n of [2,5])assert.equal(await level(n,'logistica.calendario'),'amministrazione');
    await db.exec(`update utenti set attivo=false where id='${id(2)}'`);
    assert.equal(await level(2,'logistica.calendario'),'nessuno');
  }finally{await db.close();}
});
