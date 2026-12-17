import {supabase} from '../../lib/supabaseClient.js';
import {postOrderJson} from '../../modules/orders/services/orderApiRequest.js';
export async function logisticsCalendarApi(operation,input={},publicRequest=false) {
  if(!publicRequest) return postOrderJson('/api/mexal/automation?route=logistics-calendar',{operation,...input},{supabase});
  const headers={'Content-Type':'application/json'};
  const response=await fetch('/api/mexal/automation?route=logistics-calendar',{method:'POST',headers,body:JSON.stringify({operation,...input})});
  let result;
  try {result=await response.json();} catch {throw new Error('Risposta non disponibile. Riprova per verificare la prenotazione.');}
  if(!response.ok) throw Object.assign(new Error(result.error||'Calendario non disponibile.'),{status:response.status});
  return result;
}
