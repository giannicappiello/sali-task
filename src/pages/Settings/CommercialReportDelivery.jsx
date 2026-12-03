import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {supabase} from '../../lib/supabaseClient';
import CommercialReportUpload from './CommercialReportUpload';
import CommercialReportResend from './CommercialReportResend';

async function request(body,batchId) {
  const {data:{session}}=await supabase.auth.getSession();
  if(!session)throw new Error('Accedi nuovamente a Workspace.');
  const response=await fetch('/api/mexal/automation?route=commercial-reports'+(batchId?'&batchId='+encodeURIComponent(batchId):''),{
    method:body?'POST':'GET',headers:{Authorization:'Bearer '+session.access_token,'Content-Type':'application/json'},
    ...(body?{body:JSON.stringify(body)}:{}),
  });
  const payload=await response.json();if(!response.ok)throw new Error(payload.error||'Configurazione non disponibile.');return payload;
}
export default function CommercialReportDelivery() {
  const [plan,setPlan]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [triggerId,setTriggerId]=useState(''),[token,setToken]=useState(''),[confirmed,setConfirmed]=useState(false),[outcome,setOutcome]=useState('');
  const [deliveryMode,setDeliveryMode]=useState('full_batch'),[confirmAsReady,setConfirmAsReady]=useState(false);
  async function load() {try{const p=await request();setPlan(p);setTriggerId(p.triggerId||'');setDeliveryMode(p.deliveryMode||'full_batch');setConfirmAsReady(false);setError('');}catch(e){setError(e.message);}}
  useEffect(()=>{let cancelled=false;request().then(p=>{if(!cancelled){setPlan(p);setTriggerId(p.triggerId||'');setDeliveryMode(p.deliveryMode||'full_batch');setConfirmAsReady(false);}}).catch(e=>{if(!cancelled)setError(e.message);});return()=>{cancelled=true;};},[]);
  async function save(enabled) {
    setBusy(true);setError('');setOutcome('');
    try {await request({action:'configure',enabled,policyHash:plan.policyHash,confirmPlan:enabled?confirmed:true,triggerId,accessToken:token,...(plan.asReadyAvailable?{deliveryMode,confirmAsReady,asReadyPolicyHash:plan.asReadyPolicyHash}:{})});setToken('');setConfirmed(false);await load();setOutcome(enabled?(deliveryMode==='as_ready'?'Modalità progressiva salvata per i nuovi lotti. Nessuna email è stata inviata adesso.':'Invio mensile attivato. Nessuna email è stata inviata adesso.'):'Invio mensile sospeso.');}
    catch(e){setError(e.message);}finally{setBusy(false);}
  }
  return <main className="page" style={{maxWidth:1080,margin:'0 auto',padding:24}}>
    <Link to="/settings/ai">← Configurazione AI</Link>
    <h1>Invio report commerciali</h1>
    <p>I report del mese precedente vengono preparati in anticipo con il template Progre e i grafici approvati. L’invio è il {plan?.schedule.day??2} del mese alle 10:00, ora italiana.</p>
    {plan?.schedule.nextDay&&<p>Dopo il completamento di tutti gli invii del primo lotto, la data passerà al {plan.schedule.nextDay} di ogni mese.</p>}
    <p>I PDF si possono caricare anche prima della data di invio. I lotti già aperti conservano la modalità con cui sono nati.</p>
    {error&&<p role="alert">{error}</p>}{outcome&&<p role="status">{outcome}</p>}
    {!plan?<p>Caricamento configurazione…</p>:<>
      <p><strong>{plan.enabled?'Piano attivo':'Piano non attivo'}</strong></p>
      {plan.contactsError&&<p role="alert">{plan.contactsError}</p>}
      {plan.batches.filter(b=>b.status==='requested').map(batch=><CommercialReportUpload key={batch.id} batch={batch} request={request} onUploaded={load}/>)}
      {plan.batches.filter(b=>(['queued','sent'].includes(b.status)||(b.status==='requested'&&b.as_ready_revision))).map(batch=><CommercialReportResend key={batch.id} batch={batch} request={request} onUpdated={load}/>)}
      <section className="panel" style={{padding:20,marginBottom:20}}>
        <h2>Destinatari e contenuto</h2>
        <p>Oggetto: <strong>Report Commerciale mese di [mese anno]</strong>. Ogni agente riceve soltanto il proprio PDF.</p>
        <table><thead><tr><th>Agente</th><th>Rete</th><th>Fonte</th><th>Email individuale</th></tr></thead><tbody>{plan.recipients.individual.map(a=><tr key={a.code}><td>{a.name}</td><td>{a.network==='ph'?'Farmacie':'Professional'}</td><td>{a.source==='ordiniph'?'Ordini PH':'Fatture'}</td><td>{a.to}</td></tr>)}</tbody></table>
        <p>I due consolidati PR/PH e tutti i PDF individuali vengono inviati a: <strong>{plan.recipients.aggregate.join(', ')}</strong>. Se necessario, gli allegati vengono distribuiti in email numerate per rispettare il limite di dimensione.</p>
        <p>Ogni responsabile riceve il consolidato della propria squadra, con classifica agenti, e i report individuali dei soli agenti collegati. Se è anche agente, viene incluso anche il proprio report. Gli invii grandi vengono suddivisi in messaggi numerati.</p>
        <ul>{(plan.manifest?.managers||[]).map(m=><li key={m.id}>{m.name}: {m.to} — {m.agentCodes.map(c=>plan.agents.find(a=>a.code===c)?.name||c).join(', ')}</li>)}</ul>
        <p>Bertozzi, Bosco, Gudenzi, Esperto e MyPharma sono esclusi.</p>
      </section>
      <section className="panel" style={{padding:20,marginBottom:20}}>
        <h2>Collegamento</h2>
        <p>{plan.mail.ready?'Servizio email ordini pronto. Mittente: '+plan.mail.from:plan.mail.message}</p>
        <p><a href="https://chatgpt.com/agents/studio/edit/agt_6aef5e2ab1548191a65ca9d013eba409" target="_blank" rel="noreferrer">Apri l’agente ChatGPT</a></p>
        <label style={{display:'block',marginBottom:12}}>Codice del canale di collegamento ChatGPT<input aria-label="Codice del canale ChatGPT" value={triggerId} onChange={e=>setTriggerId(e.target.value)} placeholder="agtch_…" autoComplete="off" style={{display:'block',width:'100%'}}/></label>
        <label style={{display:'block',marginBottom:12}}>Autorizzazione riservata dell’agente<input aria-label="Autorizzazione riservata dell’agente" type="password" autoComplete="new-password" value={token} onChange={e=>setToken(e.target.value)} placeholder={plan.hasToken?'Già conservata in modo protetto; lascia vuoto per mantenerla':'Inserisci l’autorizzazione ChatGPT'} style={{display:'block',width:'100%'}}/></label>
        <p>L’autorizzazione viene cifrata sul server e non viene mostrata all’agente o agli altri utenti. Non serve una chiave della piattaforma OpenAI.</p>
        {plan.asReadyAvailable&&<fieldset>
          <legend>Consegna dei nuovi lotti</legend>
          <label><input type="radio" name="commercial-delivery-mode" checked={deliveryMode==='full_batch'} onChange={()=>{setDeliveryMode('full_batch');setConfirmAsReady(false);setConfirmed(false);}}/> Dopo il completamento del lotto</label>
          <label><input type="radio" name="commercial-delivery-mode" checked={deliveryMode==='as_ready'} onChange={()=>{setDeliveryMode('as_ready');setConfirmAsReady(false);setConfirmed(false);}}/> Man mano che i PDF verificati vengono caricati</label>
          {deliveryMode==='as_ready'&&<label style={{display:'block'}}><input type="checkbox" checked={confirmAsReady} onChange={e=>setConfirmAsReady(e.target.checked)}/> Approvo, solo per i nuovi lotti, una email per ciascun PDF e destinatario già previsto. L’invio non parte prima della data e dell’ora approvate. I lotti esistenti non vengono modificati.</label>}
        </fieldset>}
        <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Approvo questo piano ricorrente: i PDF degli agenti elencati possono essere inviati ai destinatari indicati usando il servizio email ordini.</label>
        <div style={{display:'flex',gap:12,marginTop:16}}><button disabled={busy||!confirmed||(plan.asReadyAvailable&&deliveryMode==='as_ready'&&!confirmAsReady)||!plan.mail.ready||!plan.contactsReady} onClick={()=>save(true)}>Collega e attiva invio mensile</button><button disabled={busy||!plan.enabled} onClick={()=>save(false)}>Sospendi invii</button><button disabled={busy} onClick={load}>Aggiorna verifica</button></div>
      </section>
      <section><h2>Ultimi lotti</h2>{!plan.batches.length?<p>Nessun lotto generato o inviato.</p>:<ul>{plan.batches.map(b=><li key={b.id}>{b.period}: {b.status}{b.as_ready_revision&&' (consegna progressiva)'}{b.conversation_url&&<> — <a href={b.conversation_url}>Apri esecuzione ChatGPT</a></>}</li>)}</ul>}</section>
    </>}
  </main>;
}
