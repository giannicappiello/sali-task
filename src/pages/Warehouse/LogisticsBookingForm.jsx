import {SLOT_TIMES,kindLabel} from '../../../shared/logisticsCalendar.js';

export default function LogisticsBookingForm({value,onChange,onSubmit,busy,error,slots=SLOT_TIMES,internal=false,children}) {
  const field=(name,next)=>onChange({...value,[name]:next});
  const blocked=value.kind==='blocked';
  return <form className="lc-form" onSubmit={onSubmit}>
    {error && <p className="lc-error" role="alert">{error}</p>}
    <div className="lc-fields">
      <label>Operazione<select value={value.kind} onChange={e=>field('kind',e.target.value)}>{['delivery','pickup',...(internal?['blocked']:[])].map(kind=><option key={kind} value={kind}>{kindLabel(kind)}</option>)}</select></label>
      <label>Data<input type="date" required value={value.day} onChange={e=>onChange({...value,day:e.target.value,slot:''})} /></label>
      {!blocked && <>
        <label>Trasportatore / corriere<input required autoComplete="organization" maxLength={160} value={value.carrier} onChange={e=>field('carrier',e.target.value)} /></label>
        <label>Nominativo referente<input required autoComplete="name" maxLength={160} value={value.contact_name} onChange={e=>field('contact_name',e.target.value)} /></label>
        <label className="lc-wide">Cliente / fornitore e riferimento ordine o DDT<input required maxLength={240} value={value.reference} onChange={e=>field('reference',e.target.value)} /></label>
        <label>Telefono<input type="tel" autoComplete="tel" maxLength={60} value={value.phone} onChange={e=>field('phone',e.target.value)} /></label>
        <label>Email<input type="email" autoComplete="email" maxLength={254} value={value.email} onChange={e=>field('email',e.target.value)} /></label>
      </>}
      <label className="lc-wide">{blocked?'Motivo indisponibilità':'Note — ad esempio numero pallet, targa o esigenze di scarico'}<textarea rows={2} maxLength={2000} value={value.notes} onChange={e=>field('notes',e.target.value)} /></label>
      {internal && value.id && <label>Stato<select value={value.status} onChange={e=>field('status',e.target.value)}><option value="confirmed">Confermato</option><option value="completed">Completato</option><option value="cancelled">Annullato — libera la fascia</option></select></label>}
    </div>
    {!blocked && <p className="lc-muted">Inserisci almeno un recapito tra telefono ed email.</p>}
    <fieldset className="lc-time-picker"><legend>{internal?'Fascia oraria':'Scegli una fascia disponibile'}</legend>
      {slots.length ? <div className="lc-slot-options">{slots.map(slot=><label key={slot} className={value.slot===slot?'selected':''}><input type="radio" name="booking-slot" required checked={value.slot===slot} onChange={()=>field('slot',slot)} />{slot}–{slot==='15:30'?'16:00':SLOT_TIMES[SLOT_TIMES.indexOf(slot)+1]}</label>)}</div> : <p role="status">Nessuna fascia disponibile per questa data. Scegli un altro giorno lavorativo.</p>}
    </fieldset>
    {children}
    <div className="lc-actions"><button className="lc-primary" disabled={busy || !value.slot} type="submit">{busy?'Salvataggio…':internal?(value.id?'Salva appuntamento':'Aggiungi appuntamento'):'Conferma prenotazione'}</button></div>
  </form>;
}
