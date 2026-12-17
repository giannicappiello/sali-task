export const CALENDAR_PATH = '/logistica/calendario-carico-scarico';
export const PUBLIC_BOOKING_PATH = '/prenota-carico-scarico';
export const CALENDAR_SCREEN = 'logistica.calendario';
export const SLOT_TIMES = Array.from({length:16},(_,i)=>`${String(8+Math.floor(i/2)).padStart(2,'0')}:${i%2?'30':'00'}`);
export const kindLabel = kind => ({delivery:'Consegna',pickup:'Ritiro',blocked:'Indisponibile'}[kind] || kind);
export function newBooking(day=romeToday(),slot='') {
  return {request_id:globalThis.crypto.randomUUID(),day,slot,kind:'delivery',carrier:'',contact_name:'',reference:'',phone:'',email:'',notes:'',status:'confirmed'};
}
export function romeToday(now=new Date()) {
  return new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Rome',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
}
export function addCalendarDays(day,count) {
  const date=new Date(day+'T12:00:00Z');date.setUTCDate(date.getUTCDate()+count);return date.toISOString().slice(0,10);
}
export function validCalendarDay(day) {
  return typeof day==='string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day+'T12:00:00Z')) && new Date(day+'T12:00:00Z').toISOString().slice(0,10)===day;
}
export function isWorkingDay(day) { return validCalendarDay(day) && ![0,6].includes(new Date(day+'T12:00:00Z').getUTCDay()); }
export function calendarWeek(day) {
  const weekday=new Date(day+'T12:00:00Z').getUTCDay();
  const monday=addCalendarDays(day,-(weekday===0?6:weekday-1));
  return Array.from({length:5},(_,i)=>addCalendarDays(monday,i));
}
export function freeSlots(day,occupied=[],now=new Date()) {
  if(!isWorkingDay(day)) return [];
  const today=romeToday(now),clock=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Rome',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(now);
  if(day<today || day>addCalendarDays(today,180)) return [];
  return SLOT_TIMES.filter(time=>!(day===today && time<=clock) && !occupied.some(row=>row.status!=='cancelled' && String(row.slot).slice(0,5)===time));
}
export function validateBooking(input,{internal=false,now=new Date()}={}) {
  const fail=message=>{throw Object.assign(new Error(message),{status:400});};
  if(!input || typeof input!=='object' || Array.isArray(input)) fail('Prenotazione non valida.');
  if(!validCalendarDay(input.day) || !isWorkingDay(input.day)) fail('Scegli una data dal lunedì al venerdì.');
  if(!SLOT_TIMES.includes(input.slot)) fail('Scegli una fascia di 30 minuti tra le 08:00 e le 16:00.');
  if(!['delivery','pickup',...(internal?['blocked']:[])].includes(input.kind)) fail('Tipo di appuntamento non valido.');
  const status=internal?(input.status || 'confirmed'):'confirmed';
  if(!['confirmed','cancelled','completed'].includes(status)) fail('Stato non valido.');
  if(!input.id && !freeSlots(input.day,[],now).includes(input.slot)) fail('La fascia scelta è trascorsa o oltre il limite di 180 giorni.');
  const result={day:input.day,slot:input.slot,kind:input.kind,status};
  for(const [name,max] of Object.entries({carrier:160,contact_name:160,reference:240,phone:60,email:254,notes:2000})) {
    if(input[name]!=null && typeof input[name]!=='string') fail('Campo non valido: '+name);
    result[name]=String(input[name]||'').trim();
    if(result[name].length>max) fail('Testo troppo lungo: '+name);
  }
  if(!result.carrier || !result.contact_name || !result.reference) fail('Compila trasportatore, referente e cliente/fornitore.');
  if(input.kind!=='blocked' && !result.phone && !result.email) fail('Inserisci almeno un recapito: telefono oppure email.');
  if(result.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.email)) fail('Indirizzo email non valido.');
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.request_id||'')) fail('Identificativo prenotazione non valido. Ricarica la pagina.');
  result.request_id=input.request_id;
  if(internal && input.id) {
    if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.id) || !Number.isSafeInteger(input.version) || input.version<1) fail('Versione appuntamento non valida.');
    result.id=input.id;result.version=input.version;
  }
  return result;
}
