import {useEffect,useRef,useState} from 'react';
import {CalendarDays,CheckCircle2,Truck} from 'lucide-react';
import {addCalendarDays,isWorkingDay,kindLabel,romeToday,newBooking,scheduleLabel} from '../../../shared/logisticsCalendar.js';
import {logisticsCalendarApi as api} from './logisticsCalendarApi.js';
import LogisticsBookingForm from './LogisticsBookingForm.jsx';
import './logisticsCalendar.css';

export default function LogisticsPublicBooking() {
  const [form,setForm]=useState(()=>newBooking()),[availability,setAvailability]=useState(null),[error,setError]=useState(''),[availabilityError,setAvailabilityError]=useState(''),[busy,setBusy]=useState(false),[receipt,setReceipt]=useState(null),[refresh,setRefresh]=useState(0);
  const trap=useRef(null);
  useEffect(()=>{
    let active=true;
    if(!form.day || !isWorkingDay(form.day)) return;
    api('availability',{day:form.day},true).then(result=>{if(active){setAvailability(result);setAvailabilityError('');}}).catch(e=>{if(active)setAvailabilityError({day:form.day,message:e.message});});
    return ()=>{active=false;};
  },[form.day,refresh]);
  async function submit(event) {
    event.preventDefault();if(busy)return;setBusy(true);setError('');
    try {const result=await api('book',{booking:form,website:trap.current?.value||''},true);setReceipt(result);}
    catch(e){setError(e.message);if(e.status===409){setForm(value=>({...value,slot:''}));setRefresh(v=>v+1);}}
    finally{setBusy(false);}
  }
  const dayLabel=day=>new Date(day+'T12:00:00').toLocaleDateString('it-IT',{weekday:'long',day:'numeric',month:'long',year:'numeric'});
  return <div className="lc-public lc-page">
    <header className="lc-public-header"><div className="lc-brand">PROGRÈ<span>WORKSPACE · LOGISTICA</span></div><div><h1><Truck size={26}/> Prenota una consegna o un ritiro</h1><p>Lunedì–venerdì · {availability?.schedule?scheduleLabel(availability.schedule):'Fasce di 30 minuti'}</p></div></header>
    <main className="lc-card">
      {receipt ? <section className="lc-receipt" aria-live="polite"><CheckCircle2 size={44}/><h2>Prenotazione confermata</h2><p>{kindLabel(receipt.booking.kind)} · <strong>{dayLabel(receipt.booking.day)}</strong></p><p className="lc-receipt-time">{String(receipt.booking.slot).slice(0,5)}</p><p>{receipt.location}</p><p>{receipt.booking.carrier} · {receipt.booking.reference}</p><p className="lc-muted">Riferimento prenotazione: {receipt.booking.id.slice(0,8).toUpperCase()}</p><p>Per modifiche o annullamenti contatta la logistica indicando questo riferimento.</p><button onClick={()=>{setReceipt(null);setForm(newBooking());setRefresh(v=>v+1);}}>Nuova prenotazione</button></section> : <>
        <h2><CalendarDays size={22}/> Dati dell’appuntamento</h2><p className="lc-muted">La fascia viene confermata subito. Gli orari sono riferiti all’Italia.</p>
        {availability?.location && <p className="lc-location">{availability.location}</p>}
        <LogisticsBookingForm value={form} onChange={value=>{setForm(value);setError('');if(value.day!==form.day){setAvailability(null);setAvailabilityError('');}}} onSubmit={submit} busy={busy} error={error||(availabilityError?.day===form.day?availabilityError.message:'')} slots={availability?.day===form.day&&availabilityError?.day!==form.day?availability.slots:[]}>
          <label className="lc-honeypot" aria-hidden="true">Sito web<input ref={trap} tabIndex={-1} autoComplete="off" name="website" /></label>
          <p className="lc-muted">I dati saranno utilizzati per organizzare l’accesso al magazzino e gestire l’appuntamento. Prenotazioni disponibili fino al {dayLabel(addCalendarDays(romeToday(),180))}.</p>
        </LogisticsBookingForm>
      </>}
    </main>
  </div>;
}
