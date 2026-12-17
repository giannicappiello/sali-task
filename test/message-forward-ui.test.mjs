import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build,transformWithOxc} from 'vite';
import {Window} from 'happy-dom';
import {forwardRecipients} from '../src/pages/Messages/messageForward.js';

const actor={id:'a',nome:'Anna',reparto_id:'production',ruoli:{nome:'Operatore'}};
const users=[actor,{id:'b',nome:'Bruno',reparto_id:'production',ruoli:{nome:'Operatore'}},{id:'x',nome:'Esterno',reparto_id:'sales',ruoli:{nome:'Operatore'}}];
const conversations=[{id:'one',title:'Gruppo produzione'},{id:'locked',title:'Chat non consentita'}];
test('recipient search excludes incompatible users and read-only conversations',()=>{
  const options=forwardRecipients(conversations,['one'],users,actor);
  assert.deepEqual(options.map(x=>x.value),['chat:one','user:b']);
  assert.deepEqual(forwardRecipients(conversations,['one'],users,actor,'BRUNO').map(x=>x.id),['b']);
});

const win=new Window({url:'http://localhost'});
for(const name of ['window','document','navigator','HTMLElement','HTMLInputElement','HTMLTextAreaElement','HTMLSelectElement','Event','MouseEvent'])
  Object.defineProperty(globalThis,name,{configurable:true,value:name==='window'?win:win[name]});
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const {default:React,act}=await import('react');
const {createRoot}=await import('react-dom/client');
await mkdir('.tmp',{recursive:true});
const entry=fileURLToPath(new URL('../.tmp/message-forward-entry.js',import.meta.url));
await writeFile(entry,`export { default as Dialog, ForwardedMessage } from '../src/pages/Messages/ForwardMessageDialog.jsx';`);
const built=await build({configFile:false,logLevel:'silent',plugins:[{name:'jsx',async transform(code,id){if(id.endsWith('.jsx'))return transformWithOxc(code,id,{jsx:{runtime:'automatic'}});}}],build:{write:false,minify:false,lib:{entry,formats:['es']},rollupOptions:{external:['react','react/jsx-runtime']}}});
const output=(Array.isArray(built)?built[0]:built).output.find(item=>item.type==='chunk');
const bundle=new URL('../.tmp/message-forward-ui.mjs',import.meta.url);
await writeFile(bundle,output.code);
const {Dialog,ForwardedMessage}=await import(bundle.href);
const message={id:'source',utenti:{nome:'Autore',cognome:'Originale'},messaggio:'Testo da inoltrare <script>non eseguire</script>',created_at:'2026-12-17T10:00:00Z'};
async function setup(onForward){
  const host=document.createElement('div');document.body.append(host);const root=createRoot(host);let closed=0;
  await act(async()=>root.render(React.createElement(Dialog,{message,attachments:[{id:'file',nome_file:'scheda.pdf'}],conversations,writableIds:['one'],users,actor,onForward,onClose:()=>closed++})));
  return {host,root,get closed(){return closed;},async close(){await act(async()=>root.unmount());host.remove();}};
}
async function change(input,value){await act(async()=>{const proto=input.tagName==='TEXTAREA'?win.HTMLTextAreaElement.prototype:input.tagName==='SELECT'?win.HTMLSelectElement.prototype:win.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(input,value);input.dispatchEvent(new win.Event(input.tagName==='SELECT'?'change':'input',{bubbles:true}));});}
async function submit(host){await act(async()=>host.querySelector('form').dispatchEvent(new win.Event('submit',{bubbles:true,cancelable:true})));}
test('dialog previews source and attachments, sends only after confirmation, and prevents duplicate clicks',async()=>{
  const calls=[];let finish;const pending=new Promise(resolve=>finish=resolve);
  const ui=await setup(async args=>{calls.push(args);await pending;});
  try{
    assert.ok(ui.host.querySelector('dialog').open);
    assert.match(ui.host.textContent,/Autore Originale/);assert.match(ui.host.textContent,/scheda.pdf/);
    assert.equal(ui.host.querySelectorAll('script').length,0);assert.equal(calls.length,0);
    assert.equal(ui.host.querySelector('[type=submit]').disabled,true);
    await change(ui.host.querySelector('select'),'chat:one');
    await change(ui.host.querySelector('textarea'),'Un commento');
    assert.match(ui.host.querySelector('[aria-label="Anteprima messaggio inoltrato"]').textContent,/Un commento/);
    await submit(ui.host);await submit(ui.host);
    assert.equal(calls.length,1);assert.equal(calls[0].p_conversation_id,'one');assert.equal(calls[0].p_message_id,'source');assert.equal(calls[0].p_comment,'Un commento');assert.equal(calls[0].p_recipient_id,null);
    assert.equal(ui.host.querySelector('select').disabled,true);
    await act(async()=>finish());assert.equal(ui.closed,1);
  }finally{finish();await ui.close();}
});
test('a failed attempt keeps its request ID for safe retry and retains the comment',async()=>{
  const calls=[];const ui=await setup(async args=>{calls.push(args);if(calls.length===1)throw new Error('Rete non disponibile');});
  try{
    await change(ui.host.querySelector('select'),'user:b');await change(ui.host.querySelector('textarea'),'Per Bruno');
    await submit(ui.host);assert.match(ui.host.querySelector('[role=alert]').textContent,/Rete non disponibile/);assert.equal(ui.closed,0);
    await submit(ui.host);assert.equal(calls.length,2);assert.equal(calls[0].p_request_id,calls[1].p_request_id);
    assert.equal(calls[1].p_recipient_id,'b');assert.equal(calls[1].p_conversation_id,null);assert.equal(ui.closed,1);
  }finally{await ui.close();}
});
test('cancel sends nothing and forwarded messages render author, original text and comment',async()=>{
  let sent=0;const ui=await setup(async()=>sent++);
  try{await act(async()=>ui.host.querySelector('[aria-label="Chiudi inoltro"]').click());assert.equal(ui.closed,1);assert.equal(sent,0);
    await act(async()=>ui.root.render(React.createElement(ForwardedMessage,{author:'Autore Originale',sentAt:message.created_at,text:message.messaggio,comment:'Commento'})));
    assert.match(ui.host.textContent,/Messaggio inoltrato/);assert.match(ui.host.textContent,/Autore Originale/);assert.match(ui.host.textContent,/Commento/);assert.equal(ui.host.querySelectorAll('script').length,0);
  }finally{await ui.close();}
});
