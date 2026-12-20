import test from 'node:test';
import assert from 'node:assert/strict';
import {handleProductionCosts} from './production-costs.js';

test('sincronizzazione storico Private usa il permesso della propria schermata e valida le pagine',async()=>{
 let authorized=false;
 await assert.rejects(handleProductionCosts({}, {operation:'private-sync',page:0.5},{sessionFactory:async(_req,screen,write)=>{
  assert.equal(screen,'produzione.consuntivi_private');assert.equal(write,false);authorized=true;
  return {admin:{},caller:{},profile:{},scope:{mode:'tutti'}};
 }}),/Pagina non valida/);
 assert.equal(authorized,true);
});

test('sincronizzazione Private rispetta dinieghi di accesso e percorsi in sola lettura',async()=>{
 const denied=Object.assign(new Error('Operazione non autorizzata'),{status:403});
 await assert.rejects(handleProductionCosts({}, {operation:'private-sync'},{sessionFactory:async()=>{throw denied;}}),{status:403});
 await assert.rejects(handleProductionCosts({}, {operation:'private-sync'},{readOnly:true,sessionFactory:async()=>assert.fail('Accesso non previsto')}),{status:400});
});
