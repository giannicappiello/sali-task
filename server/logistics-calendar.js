import {createHash} from 'node:crypto';
import {createProgremesReadonlyAdmin} from './progremes-readonly-auth.js';
import {preparationSession,checked} from './order-preparation-auth.js';
import {CALENDAR_SCREEN,validCalendarDay,addCalendarDays,freeSlots,validateBooking,calendarSchedule} from '../shared/logisticsCalendar.js';

const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
const SETTINGS='logistics_calendar_settings',BOOKINGS='logistics_bookings';
async function calendarRows(db,{from,to,fields='*',excludeCancelled=false}) {
  const rows=[];
  for(let offset=0;offset<100000;offset+=1000) {
    let query=db.from(BOOKINGS).select(fields).gte('day',from).lte('day',to).order('day').order('slot').order('id').range(offset,offset+999);
    if(excludeCancelled)query=query.neq('status','cancelled');
    const page=checked(await query)||[];rows.push(...page);
    if(page.length<1000)return rows;
  }
  fail('Intervallo calendario troppo esteso. Seleziona un periodo più breve.',400);
}
async function session(req,admin) {
  const auth=await preparationSession(req,{admin,screen:CALENDAR_SCREEN});
  const permitted=async code=>checked(await admin.rpc('workspace_screen_permission_for_user',{target_user_id:auth.profile.id,permission_code:code,target_screen:CALENDAR_SCREEN}))===true;
  return {...auth,canWrite:await permitted('logistics.calendar.write'),canConfigure:await permitted('logistics.calendar.configure')};
}
function safeError(error) {
  if(error instanceof SyntaxError) return ['Richiesta non valida.',400];
  if(error.code==='23505') return ['La fascia è appena stata occupata. Scegli un altro orario.',409];
  const errors={FORBIDDEN:['Operazione non autorizzata o prenotazioni pubbliche sospese.',403],VERSION_CONFLICT:['Appuntamento aggiornato da un altro operatore. Ricarica il calendario.',409],REQUEST_CONFLICT:['Identificativo già utilizzato per una prenotazione diversa.',409],PAST_SLOT:['La fascia scelta è trascorsa o oltre il limite di prenotazione.',400],CONTACT_REQUIRED:['Inserisci un telefono o una email.',400]};
  if(errors[error.message]) return errors[error.message];
  const scheduleErrors={OUTSIDE_HOURS:['La fascia scelta è fuori dagli orari di apertura aggiornati. Ricarica le disponibilità.',409],INVALID_SCHEDULE:['Imposta orari e numero di mezzi validi.',400],SCHEDULE_BOOKINGS_CONFLICT:['Ci sono appuntamenti futuri fuori dai nuovi orari. Spostali o annullali prima di modificare gli orari.',409],CAPACITY_BOOKINGS_CONFLICT:['Il numero di mezzi è inferiore alle prenotazioni già confermate in una fascia futura. Sposta o annulla gli appuntamenti in eccesso.',409]};
  if(scheduleErrors[error.message]) return scheduleErrors[error.message];
  if(error.code==='23514'||error.code==='22P02'||error.code==='22007') return ['Dati della prenotazione non validi.',400];
  return [error.status && error.status<500?error.message:'Calendario non disponibile. Riprova tra poco.',error.status||500];
}
export function createLogisticsCalendarHandler({adminFactory=createProgremesReadonlyAdmin,authorize=session,now=()=>new Date()}={}) {
  return async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    if(req.method!=='POST') {res.setHeader('Allow','POST');return res.status(405).json({error:'Metodo non consentito.'});}
    try {
      const body=typeof req.body==='string'?JSON.parse(req.body):req.body||{};
      if(JSON.stringify(body).length>12000) fail('Richiesta troppo grande.',413);
      const db=adminFactory();
      if(['availability','book'].includes(body.operation)) {
        const forwarded=String(req.headers?.['x-forwarded-for']||req.socket?.remoteAddress||'unknown').split(',')[0].trim();
        const key=createHash('sha256').update('logistics:'+forwarded).digest('hex');
        const allowed=checked(await db.rpc('logistics_calendar_rate',{p_key:body.operation+':'+key,p_limit:body.operation==='book'?5:120,p_minutes:body.operation==='book'?10:1}));
        if(!allowed) fail('Troppe richieste. Riprova tra qualche minuto.',429);
        const cfg=checked(await db.from(SETTINGS).select('public_enabled,location,opening_time,closing_time,vehicles_per_slot').eq('id',true).single());
        if(!cfg.public_enabled) fail('Le prenotazioni online sono temporaneamente sospese. Contatta la logistica.',403);
        const screen=checked(await db.from('workspace_schermate').select('attiva').eq('codice','logistica.prenotazione_pubblica').maybeSingle());
        if(!screen?.attiva) fail('Le prenotazioni online sono temporaneamente sospese.',403);
        if(body.operation==='availability') {
          if(!validCalendarDay(body.day)) fail('Data non valida.');
          const occupied=await calendarRows(db,{from:body.day,to:body.day,fields:'slot,status,kind',excludeCancelled:true});
          return res.status(200).json({day:body.day,slots:freeSlots(body.day,occupied,now(),cfg),location:cfg.location,schedule:calendarSchedule(cfg)});
        }
        if(body.website) fail('Prenotazione non valida.');
        const input=validateBooking(body.booking,{now:now(),settings:cfg});
        const booking=checked(await db.rpc('logistics_booking_save',{p_data:input,p_actor:null}));
        // Never return task, internal audit or other carriers' details publicly.
        return res.status(200).json({booking:{id:booking.id,day:booking.day,slot:booking.slot,kind:booking.kind,carrier:booking.carrier,reference:booking.reference,status:booking.status},location:cfg.location});
      }
      const auth=await authorize(req,db);
      if(body.operation==='list') {
        if(!validCalendarDay(body.from)||!validCalendarDay(body.to)||body.to<body.from||body.to>addCalendarDays(body.from,31)) fail('Intervallo calendario non valido.');
        const [settings,bookings]=await Promise.all([
          db.from(SETTINGS).select('*').eq('id',true).single(),
          calendarRows(db,{from:body.from,to:body.to}),
        ]);
        return res.status(200).json({settings:checked(settings),bookings,canWrite:auth.canWrite,canConfigure:auth.canConfigure});
      }
      if(body.operation==='save') {
        if(!auth.canWrite) fail('Modifica calendario non autorizzata.',403);
        const cfg=checked(await db.from(SETTINGS).select('*').eq('id',true).single());
        const input=validateBooking(body.booking,{internal:true,now:now(),settings:cfg});
        const booking=checked(await db.rpc('logistics_booking_save',{p_data:input,p_actor:auth.profile.id}));
        return res.status(200).json({booking});
      }
      if(body.operation==='configuration') {
        if(!auth.canConfigure) fail('Configurazione non autorizzata.',403);
        const [users,departments,settings]=await Promise.all([db.from('utenti').select('id,nome,cognome').eq('attivo',true).order('nome'),db.from('reparti').select('id,nome').eq('attivo',true).order('nome'),db.from(SETTINGS).select('*').eq('id',true).single()]);
        return res.status(200).json({users:checked(users),departments:checked(departments),settings:checked(settings)});
      }
      if(body.operation==='settings') {
        if(!auth.canConfigure) fail('Configurazione non autorizzata.',403);
        const input=body.settings||{};
        if(typeof input.public_enabled!=='boolean'||typeof input.location!=='string'||!input.location.trim()||input.location.length>300) fail('Configurazione non valida.');
        const [manager,department]=await Promise.all([db.from('utenti').select('id').eq('id',input.manager_id).eq('attivo',true).maybeSingle(),db.from('reparti').select('id').eq('id',input.department_id).eq('attivo',true).maybeSingle()]);
        if(!checked(manager)||!checked(department)) fail('Seleziona responsabile e reparto attivi.');
        const schedule=calendarSchedule(input);
        const settings=checked(await db.rpc('logistics_calendar_settings_save',{p_actor:auth.profile.id,p_data:{manager_id:input.manager_id,department_id:input.department_id,public_enabled:input.public_enabled,location:input.location.trim(),...schedule}}));
        return res.status(200).json({settings});
      }
      fail('Operazione non riconosciuta.');
    }catch(error){const [message,status]=safeError(error);return res.status(status).json({error:message});}
  };
}
export default createLogisticsCalendarHandler();
