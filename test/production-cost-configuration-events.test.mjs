import test from 'node:test';
import assert from 'node:assert/strict';
import {notifyCostConfigurationChanged,subscribeCostConfigurationChanges} from '../src/features/production-costs/configuration-events.js';
test('salvataggio configurazione notifica più schermate aperte e rimuove le sottoscrizioni',async t=>{
 const original=globalThis.window;globalThis.window=new EventTarget();
 let first=0,second=0,resolve;
 const received=new Promise(r=>{resolve=r;});
 const off1=subscribeCostConfigurationChanges(()=>{first++;if(first&&second)resolve();});
 const off2=subscribeCostConfigurationChanges(()=>{second++;if(first&&second)resolve();});
 t.after(()=>{off1();off2();if(original===undefined)delete globalThis.window;else globalThis.window=original;});
 const timeout=setTimeout(()=>resolve(),1500);
 notifyCostConfigurationChanged();await received;clearTimeout(timeout);
 assert.equal(first,1);assert.equal(second,1);
 off1();off2();notifyCostConfigurationChanged();await new Promise(r=>setTimeout(r,25));
 assert.equal(first,1);assert.equal(second,1);
});
test('fallback senza BroadcastChannel aggiorna la schermata e pulisce gli eventi',t=>{
 const originalWindow=globalThis.window,originalChannel=globalThis.BroadcastChannel;
 globalThis.window=new EventTarget();globalThis.BroadcastChannel=undefined;
 t.after(()=>{globalThis.BroadcastChannel=originalChannel;if(originalWindow===undefined)delete globalThis.window;else globalThis.window=originalWindow;});
 let changes=0;const off=subscribeCostConfigurationChanges(()=>changes++);
 notifyCostConfigurationChanged();assert.equal(changes,1);off();notifyCostConfigurationChanged();assert.equal(changes,1);
});
