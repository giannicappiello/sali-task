const NAME='workspace:production-cost-configuration:v1';
export function notifyCostConfigurationChanged(){
 if(typeof window==='undefined')return;
 if(typeof BroadcastChannel==='function'){
  try{const channel=new BroadcastChannel(NAME);channel.postMessage({type:'saved'});channel.close();return;}catch{/* Same-window fallback when channels are blocked. */}
 }
 window.dispatchEvent(new Event(NAME));
}
export function subscribeCostConfigurationChanges(onChange){
 if(typeof window==='undefined')return()=>{};
 if(typeof BroadcastChannel==='function'){
  try{const channel=new BroadcastChannel(NAME);channel.onmessage=event=>{if(event.data?.type==='saved')onChange();};return()=>channel.close();}catch{/* Same-window fallback. */}
 }
 window.addEventListener(NAME,onChange);return()=>window.removeEventListener(NAME,onChange);
}
