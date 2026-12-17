import {useCallback,useEffect,useRef,useState} from 'react';
import {Link,useSearchParams} from 'react-router-dom';
import {CalendarDays,ChevronLeft,ChevronRight,Copy,ExternalLink,Plus,RefreshCw,Settings,X} from 'lucide-react';
import {ALL_HALF_HOURS,PUBLIC_BOOKING_PATH,addCalendarDays,calendarWeek,kindLabel,romeToday,validCalendarDay,newBooking,calendarSlots,remainingCapacity,scheduleLabel} from '../../../shared/logisticsCalendar.js';
import {logisticsCalendarApi as api} from './logisticsCalendarApi.js';
import LogisticsBookingForm from './LogisticsBookingForm.jsx';
import './logisticsCalendar.css';

function Dialog({title,children,onClose}) {
  const ref=useRef(null);
  useEffect(()=>{const dialog=ref.current;dialog.showModal();return ()=>dialog.close();},[]);
  return <dialog ref={ref} className="lc-dialog" onCancel={event=>{event.preventDefault();onClose();}} aria-label={title}><header><h2>{title}</h2><button aria-label="Chiudi" onClick={onClose}><X size={20}/></button></header>{children}</dialog>;
}
function Configuration({onClose,onSaved}) {
  const [data,setData]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{let active=true;api('configuration').then(value=>{if(active)setData(value);}).catch(e=>{if(active)setError(e.message);});return ()=>{active=false;};},[]);
  const set=(key,value)=>setData(old=>({...old,settings:{...old.settings,[key]:value}}));
  async function save(event){event.preventDefault();setBusy(true);try{await api('settings',{settings:data.settings});onSaved();onClose();}catch(e){setError(e.message);}finally{setBusy(false);}}
  return <Dialog title="Configurazione calendario" onClose={onClose}>{error&&<p role="alert" className="lc-error">{error}</p>}{data?<form className="lc-form" onSubmit={save}><div className="lc-fields">
    <label className="lc-wide">Sede / indicazioni di accesso<input required maxLength={300} value={data.settings.location} onChange={e=>set('location',e.target.value)}/></label>
    <label>Responsabile notifiche<select value={data.settings.manager_id} onChange={e=>set('manager_id',e.target.value)}>{data.users.map(u=><option key={u.id} value={u.id}>{u.nome} {u.cognome}</option>)}</select></label>
    <label>Reparto attività condivise<select value={data.settings.department_id} onChange={e=>set('department_id',e.target.value)}>{data.departments.map(d=><option key={d.id} value={d.id}>{d.nome}</option>)}</select></label>
    <label>Orario di apertura<select value={String(data.settings.opening_time??'08:00').slice(0,5)} onChange={e=>set('opening_time',e.target.value)}>{ALL_HALF_HOURS.map(time=><option key={time} value={time}>{time}</option>)}</select></label>
    <label>Orario di chiusura<select value={String(data.settings.closing_time??'16:00').slice(0,5)} onChange={e=>set('closing_time',e.target.value)}>{[...ALL_HALF_HOURS.slice(1),'24:00'].map(time=><option key={time} value={time}>{time}</option>)}</select></label>
    <label>Mezzi contemporanei per fascia<input type="number" required min={1} max={50} step={1} value={data.settings.vehicles_per_slot??1} onChange={e=>set('vehicles_per_slot',Number(e.target.value))}/></label>
    <label className="lc-wide lc-check"><input type="checkbox" checked={data.settings.public_enabled} onChange={e=>set('public_enabled',e.target.checked)}/> Consenti prenotazioni dalla pagina pubblica</label>
  </div><p className="lc-muted">Lunedì–venerdì, fasce di 30 minuti. Orari e capacità aggiornano anche la pagina corrieri. Le modifiche incompatibili con appuntamenti futuri vengono segnalate. Responsabile e reparto si applicano alle nuove attività.</p><div className="lc-actions"><button className="lc-primary" disabled={busy}>{busy?'Salvataggio…':'Salva configurazione'}</button></div></form>:<p>Caricamento…</p>}</Dialog>;
}

export default function LogisticsCalendar() {
  const [params,setParams]=useSearchParams();
  const day=validCalendarDay(params.get('data'))?params.get('data'):romeToday();
  const [view,setView]=useState(()=>window.matchMedia('(max-width: 760px)').matches?'day':'week'),[data,setData]=useState(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[form,setForm]=useState(null),[formError,setFormError]=useState(''),[saving,setSaving]=useState(false),[configuration,setConfiguration]=useState(false);
  const dates=view==='week'?calendarWeek(day):[day],from=String(dates[0]),to=String(dates.at(-1));
  const loading=!data||data.period!==from+to;
  const requestSequence=useRef(0);
  const load=useCallback(()=>{const sequence=++requestSequence.current;return api('list',{from,to}).then(result=>{if(sequence===requestSequence.current){setData({...result,period:from+to});setError('');}}).catch(e=>{if(sequence===requestSequence.current)setError(e.message);});},[from,to]);
  useEffect(()=>{const sequenceState=requestSequence;void load();const timer=setInterval(()=>void load(),60000);const focused=()=>void load();window.addEventListener('focus',focused);return ()=>{sequenceState.current++;clearInterval(timer);window.removeEventListener('focus',focused);};},[load]);
  function selectDay(value){if(validCalendarDay(value))setParams({data:value});}
  function open(booking){setFormError('');setForm(booking.id?{...booking,slot:booking.slot.slice(0,5)}:newBooking(booking.day,booking.slot));}
  async function save(event){event.preventDefault();if(saving)return;setSaving(true);setFormError('');
    try {const booking=form.kind==='blocked'?{...form,carrier:'Indisponibile',contact_name:'Logistica',reference:(form.notes||'Fascia non prenotabile').slice(0,240)}:form;await api('save',{booking});setForm(null);setNotice('Appuntamento salvato. Calendario e attività aggiornati.');await load();}
    catch(e){setFormError(e.message);if(e.status===409)await load();}finally{setSaving(false);}}
  async function copy(){try{await navigator.clipboard.writeText(window.location.origin+PUBLIC_BOOKING_PATH);setNotice('Link per i corrieri copiato.');}catch{setNotice('Link pubblico: '+window.location.origin+PUBLIC_BOOKING_PATH);}}
  const bookings=data?.bookings||[],active=bookings.filter(b=>b.status!=='cancelled'),canWrite=data?.canWrite===true;
  const configuredSlots=calendarSlots(data?.settings),slots=[...new Set([...configuredSlots,...active.map(booking=>booking.slot.slice(0,5))])].sort();
  const dateLabel=value=>new Date(value+'T12:00:00').toLocaleDateString('it-IT',{weekday:'short',day:'2-digit',month:'2-digit'});
  const availableSlots=form?[...new Set([...configuredSlots,...(form.id&&form.slot?[form.slot]:[])])].sort().filter(slot=>{
    if(form.id&&slot===form.slot)return true;
    const others=active.filter(b=>b.day===form.day&&b.id!==form.id);
    return form.kind==='blocked'?!others.some(b=>b.slot.slice(0,5)===slot):remainingCapacity(slot,others,data?.settings)>0;
  }):[];
  return <main className="lc-page">
    <div className="lc-heading"><div><span className="lc-eyebrow">Logistica</span><h1><CalendarDays/> Calendario carico/scarico</h1><p>Lunedì–venerdì · {scheduleLabel(data?.settings)}</p></div><div className="lc-actions">
      <button onClick={()=>void load()} disabled={loading}><RefreshCw size={17}/> Aggiorna</button>
      <button onClick={copy}><Copy size={17}/> Copia link corrieri</button>
      <a className="lc-button" href={PUBLIC_BOOKING_PATH} target="_blank" rel="noreferrer"><ExternalLink size={17}/> Pagina corrieri</a>
      {data?.canConfigure&&<button onClick={()=>setConfiguration(true)}><Settings size={17}/> Configurazione</button>}
      {canWrite&&<button className="lc-primary" onClick={()=>open({day,slot:''})}><Plus size={18}/> Nuovo appuntamento</button>}
    </div></div>
    {error&&<p className="lc-error" role="alert">{error}</p>}{notice&&<p className="lc-notice" role="status">{notice}</p>}
    {data?.settings.public_enabled===false&&<p className="lc-notice">Prenotazioni pubbliche sospese. Gli addetti possono continuare a gestire il calendario.</p>}
    <section className="lc-card"><div className="lc-toolbar">
      <div className="lc-actions"><button aria-label="Periodo precedente" onClick={()=>selectDay(addCalendarDays(day,view==='week'?-7:-1))}><ChevronLeft size={20}/></button><button onClick={()=>selectDay(romeToday())}>Oggi</button><button aria-label="Periodo successivo" onClick={()=>selectDay(addCalendarDays(day,view==='week'?7:1))}><ChevronRight size={20}/></button><label className="lc-date">Data<input type="date" value={day} onChange={e=>selectDay(e.target.value)}/></label></div>
      <div className="lc-actions" aria-label="Vista calendario"><button className={view==='day'?'lc-selected':''} onClick={()=>setView('day')}>Giorno</button><button className={view==='week'?'lc-selected':''} onClick={()=>setView('week')}>Settimana</button></div>
    </div><div className="lc-legend"><span>Consegna</span><span>Ritiro</span><span>Indisponibile</span><small>{loading?'Aggiornamento…':`${active.filter(b=>b.kind!=='blocked').length} appuntamenti · ${data?.settings.location||''}`}</small></div>
    <div className={'lc-calendar-wrap '+(view==='day'?'lc-daily':'')}><table className="lc-calendar" data-column-controls="off"><thead><tr><th scope="col">Ora</th>{dates.map(date=><th key={date} scope="col" className={date===romeToday()?'lc-today':''}>{dateLabel(date)}</th>)}</tr></thead><tbody>{slots.map(slot=><tr key={slot}><th scope="row">{slot}</th>{dates.map(date=>{
      const daily=active.filter(b=>b.day===date),appointments=daily.filter(b=>b.slot.slice(0,5)===slot),remaining=remainingCapacity(slot,daily,data?.settings);
      return <td key={date}>{appointments.map(booking=><button key={booking.id} className={'lc-booking lc-'+booking.kind} onClick={()=>open(booking)}><strong>{kindLabel(booking.kind)} · {booking.carrier}</strong><span>{booking.reference}</span><small>{booking.contact_name}{booking.status==='completed'?' · Completato':''}</small></button>)}{remaining>0&&configuredSlots.includes(slot)&&<button className="lc-free" disabled={!canWrite||[0,6].includes(new Date(date+'T12:00:00Z').getUTCDay())} onClick={()=>open({day:date,slot})} aria-label={`Nuovo appuntamento ${dateLabel(date)} ${slot}`}>{canWrite&&<Plus size={14}/>} {remaining} {remaining===1?'posto libero':'posti liberi'}</button>}</td>;
    })}</tr>)}</tbody></table></div></section>
    {bookings.some(b=>b.status==='cancelled')&&<details className="lc-card"><summary>Appuntamenti annullati nel periodo</summary>{bookings.filter(b=>b.status==='cancelled').map(b=><button className="lc-cancelled" key={b.id} onClick={()=>open(b)}>{dateLabel(b.day)} {b.slot.slice(0,5)} · {b.carrier} · {b.reference}</button>)}</details>}
    {form&&<Dialog title={form.id?'Appuntamento · '+form.id.slice(0,8).toUpperCase():'Nuovo appuntamento'} onClose={()=>{if(!saving)setForm(null);}}>
      {canWrite?<LogisticsBookingForm value={form} onChange={setForm} onSubmit={save} busy={saving} error={formError} slots={availableSlots} internal/>:<div><h3>{kindLabel(form.kind)} · {form.carrier}</h3><p>{form.day} · {form.slot}</p><p>{form.contact_name} · {form.phone} · {form.email}</p><p>{form.reference}</p><p>{form.notes}</p></div>}
      {form.task_id&&<p><Link to={'/activities/tasks?task='+form.task_id}>Apri attività collegata</Link></p>}
    </Dialog>}
    {configuration&&<Configuration onClose={()=>setConfiguration(false)} onSaved={()=>void load()}/>}
  </main>;
}
