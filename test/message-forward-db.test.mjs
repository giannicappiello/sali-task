import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration=await readFile('supabase/migrations/20261217143432_chat_message_forwarding.sql','utf8');
test('forwarding checks source and recipient permissions, snapshots files, and commits exactly once', {skip:!process.env.PGLITE_MODULE}, async()=>{
  const {PGlite}=await import(process.env.PGLITE_MODULE), db=new PGlite();
  const id=n=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
  try {
    await db.exec(`create role anon; create role authenticated; create schema auth;
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create table ruoli(id uuid primary key,nome text,amministratore_workspace boolean default false);
      create table reparti(id uuid primary key,nome text,attivo boolean default true);
      create table utenti(id uuid primary key,auth_user_id uuid,nome text,cognome text,attivo boolean default true,ruolo_id uuid,reparto_id uuid);
      create table utenti_reparti(utente_id uuid,reparto_id uuid);
      create table chat_conversazioni(id uuid primary key default gen_random_uuid(),titolo text,tipo text,created_by uuid,created_at timestamptz default now(),updated_at timestamptz default now());
      create table chat_partecipanti(conversazione_id uuid,utente_id uuid,ultimo_letto_il timestamptz,primary key(conversazione_id,utente_id));
      create table chat_messaggi(id uuid primary key default gen_random_uuid(),conversazione_id uuid,mittente_id uuid,messaggio text,created_at timestamptz default now());
      create table chat_allegati(id uuid primary key default gen_random_uuid(),conversazione_id uuid,messaggio_id uuid references chat_messaggi on delete cascade,caricato_da_id uuid,nome_file text,file_url text,storage_path text,tipo_file text,dimensione_bytes bigint);
      create function current_app_user_id() returns uuid language sql stable as $$select auth.uid()$$;
      create function workspace_module_enabled_for_user(uuid,text) returns boolean language sql stable as $$select true$$;
      create function club_external_identity() returns boolean language sql stable as $$select false$$;
      create function workspace_user_is_admin() returns boolean language sql stable as $$select false$$;
      create function chat_user_can_access(cid uuid) returns boolean language sql stable as $$select exists(select 1 from chat_partecipanti where conversazione_id=cid and utente_id=auth.uid())$$;
      insert into ruoli values('${id(1)}','Operatore',false);
      insert into reparti values('${id(10)}','Produzione',true),('${id(11)}','Vendite',true);
      insert into utenti(id,auth_user_id,nome,cognome,ruolo_id,reparto_id) values
        ('${id(21)}','${id(21)}','Anna','Test','${id(1)}','${id(10)}'),
        ('${id(22)}','${id(22)}','Bruno','Test','${id(1)}','${id(10)}'),
        ('${id(23)}','${id(23)}','Carla','Test','${id(1)}','${id(10)}'),
        ('${id(24)}','${id(24)}','Esterno','Test','${id(1)}','${id(11)}');
      insert into chat_conversazioni(id,tipo) values('${id(31)}','diretta'),('${id(32)}','gruppo'),('${id(33)}','diretta');
      insert into chat_partecipanti(conversazione_id,utente_id) values
        ('${id(31)}','${id(21)}'),('${id(31)}','${id(22)}'),
        ('${id(32)}','${id(21)}'),('${id(32)}','${id(23)}'),
        ('${id(33)}','${id(21)}'),('${id(33)}','${id(24)}');
      insert into chat_messaggi(id,conversazione_id,mittente_id,messaggio) values('${id(41)}','${id(31)}','${id(22)}','Testo originale');
      insert into chat_allegati(conversazione_id,messaggio_id,caricato_da_id,nome_file,file_url,storage_path,tipo_file,dimensione_bytes)
        values('${id(31)}','${id(41)}','${id(22)}','scheda.pdf','https://files.test/scheda.pdf','original/scheda.pdf','application/pdf',1234);`);
    const rules=await readFile('supabase/migrations/20260915160000_chat_department_directory.sql','utf8');
    for (const name of ['chat_is_leader','chat_department_ids','chat_pair_allowed','chat_members_compatible','chat_can_send','chat_create_direct','chat_guard_message','chat_guard_attachment']) {
      const sql=rules.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\n\\$\\$;`,'i'))?.[0];
      assert.ok(sql,name);await db.exec(sql);
    }
    await db.exec(`create trigger guard_message before insert or update on chat_messaggi for each row execute function chat_guard_message();
      create trigger guard_file before insert or update on chat_allegati for each row execute function chat_guard_attachment();`);
    await db.exec(migration);
    await db.exec(`select set_config('request.jwt.claim.sub','${id(21)}',false)`);
    const send=(request,extra={})=>db.query(`select chat_forward_message($1,$2,$3,$4,$5) result`,[id(41),request,extra.chat??id(32),extra.user??null,extra.comment??'Da leggere']);
    const first=(await send(id(51))).rows[0].result;
    assert.equal(first.conversation_id,id(32));assert.equal(first.replayed,false);
    const snapshot=(await db.query('select * from chat_inoltri where messaggio_id=$1',[first.message_id])).rows[0];
    assert.equal(snapshot.autore_originale,'Bruno Test');assert.equal(snapshot.testo_originale,'Testo originale');assert.equal(snapshot.commento,'Da leggere');
    const files=(await db.query('select * from chat_allegati where messaggio_id=$1',[first.message_id])).rows;
    assert.equal(files.length,1);assert.equal(files[0].nome_file,'scheda.pdf');assert.equal(files[0].conversazione_id,id(32));
    const retry=(await send(id(51))).rows[0].result;
    assert.equal(retry.message_id,first.message_id);assert.equal(retry.replayed,true);
    await assert.rejects(send(id(51),{comment:'changed'}),/già utilizzata/);
    await assert.rejects(send(id(52),{chat:id(33)}),/regole di reparto/);
    await assert.rejects(send(id(53),{chat:id(32),user:id(23)}),/destinatario/);
    await assert.rejects(send(id(54),{comment:'x'.repeat(4001)}),/4000/);
    // RPC cannot read a source merely because its ID is known.
    await db.exec(`select set_config('request.jwt.claim.sub','${id(23)}',false)`);
    await assert.rejects(send(id(55)),/originale non disponibile/);
    await db.exec(`select set_config('request.jwt.claim.sub','${id(21)}',false)`);
    const direct=(await db.query('select chat_forward_message($1,$2,null,$3,null) result',[id(41),id(56),id(23)])).rows[0].result;
    assert.ok(direct.message_id);
    await assert.rejects(db.query('select chat_forward_message($1,$2,null,$3,null)',[id(41),id(57),id(24)]),/repart/);
    // An attachment failure rolls back the message and forwarding snapshot too.
    await db.exec(`create function fail_copy() returns trigger language plpgsql as $$begin raise exception 'copy failed'; end$$;
      create trigger fail_copy before insert on chat_allegati for each row execute function fail_copy();`);
    const before=(await db.query('select count(*) n from chat_messaggi')).rows[0].n;
    await assert.rejects(send(id(58)),/copy failed/);
    assert.equal((await db.query('select count(*) n from chat_messaggi')).rows[0].n,before);
    await db.exec('drop trigger fail_copy on chat_allegati');
    await db.exec(`grant usage on schema public,auth to authenticated; grant select on chat_messaggi,chat_partecipanti to authenticated;
      select set_config('request.jwt.claim.sub','${id(24)}',false); set role authenticated;`);
    assert.equal((await db.query('select * from chat_inoltri')).rows.length,0);
    await assert.rejects(db.query('insert into chat_inoltri(messaggio_id) values($1)',[id(41)]),/permission denied/);
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','${id(23)}',false); set role authenticated;`);
    assert.equal((await db.query('select * from chat_inoltri')).rows.length,2);
    await db.exec(`reset role; delete from chat_messaggi where id='${id(41)}';`);
    assert.equal((await db.query('select * from chat_inoltri where messaggio_id=$1',[first.message_id])).rows.length,1);
    assert.equal((await db.query('select * from chat_allegati where messaggio_id=$1',[first.message_id])).rows.length,1);
    await db.exec(`select set_config('request.jwt.claim.sub','',false)`);
    await assert.rejects(send(id(59)),/non autorizzato/);
  } finally {await db.close();}
});
