import test from 'node:test';
import assert from 'node:assert/strict';
import {lotInventoryForWarehouses} from '../server/order-preparation-mexal.js';
import {allocateFifo,distributeLots} from '../shared/orderPreparation.js';

test('FIFO explicitly reads each source warehouse; omitted coordinate would read warehouse 1', async () => {
  const scopes=[];
  const factory=({warehouse})=>{
    scopes.push(warehouse);
    assert.ok([4,5].includes(warehouse));
    return {async getJson(path){
      if(path.startsWith('/progressivi-articoli'))return {
        cod_articolo:[[1,'IT0082'],[2,'IT0418']],
        id_magazzino:[[1,warehouse],[2,warehouse]],
        id_lotto:[[1,warehouse*100+1],[2,warehouse*100+2]],
        qta_inventario:[[1,warehouse===5?378:1],[2,warehouse===5?3976:0]],
        qta_carico:[],qta_scarico:[],
      };
      const id=Number(path.split('/').at(-1));
      return {id,cod_articolo:id%100===1?'IT0082':'IT0418',stato:'C',caricato:'S',data_carico:'20260101',data_validita:'20271231',cod_ute_lotto:'L'+id};
    }};
  };
  const lines=[{code:'IT0082',warehouse:5,quantity:24,position:1,lotRequired:true},{code:'IT0082',warehouse:4,quantity:1,position:2,lotRequired:true},{code:'IT0418',warehouse:5,quantity:13,position:3,lotRequired:true}];
  const inventory=await lotInventoryForWarehouses(factory,lines);
  assert.deepEqual(scopes,[5,4]);
  assert.deepEqual(inventory.lines.map(l=>[l.code,l.warehouse,l.physical]),[['IT0082',5,378],['IT0082',4,1],['IT0418',5,3976]]);
  const allocated=allocateFifo(inventory.lines,inventory.lots,[],'20261031');
  assert.equal(allocated.reduce((n,l)=>n+l.quantity,0),38);
  assert.ok(allocated.every(l=>l.lotId===l.warehouse*100+(l.code==='IT0082'?1:2)));
});

test('FIFO never borrows stock from another warehouse', async()=>{
  const inventory=await lotInventoryForWarehouses(({warehouse})=>({async getJson(){return {cod_articolo:[[1,'IT0082']],id_magazzino:[[1,warehouse===5?1:5]],id_lotto:[[1,101]],qta_inventario:[[1,1000]],qta_carico:[],qta_scarico:[]};}}),[{code:'IT0082',warehouse:5,quantity:24,lotRequired:true}]);
  assert.equal(inventory.lines[0].physical,0);
  assert.deepEqual(inventory.lots,[]);
  assert.throws(()=>allocateFifo(inventory.lines,inventory.lots,[],'20261031'),/insufficienti/);
});


test('FIFO exhausts the oldest lot then takes only the remaining quantity from the newer lot, preserving box contents',()=>{
  const allocations=allocateFifo([{code:'IT0082',position:1,warehouse:5,quantity:24,lotRequired:true}],
    [{code:'IT0082',warehouse:5,lotId:10005,lotCode:'100701063',quantity:376,entryDate:'20260727'},
     {code:'IT0082',warehouse:5,lotId:9209,lotCode:'100701062',quantity:2,entryDate:'20260413'}],[],'20261031');
  assert.deepEqual(allocations.map(a=>[a.lotCode,a.quantity]),[['100701062',2],['100701063',22]]);
  const contents=distributeLots({pallets:[{id:'pallet1'}],packages:[{id:'box1',palletId:'pallet1'},{id:'box2',palletId:'pallet1'}],scans:[{packageId:'box1',code:'IT0082',quantity:12},{packageId:'box2',code:'IT0082',quantity:12}]},allocations);
  assert.deepEqual(contents.map(c=>[c.packageId,c.lotCode,c.quantity]),[['box1','100701062',2],['box1','100701063',10],['box2','100701063',12]]);
});

const adjustmentLine = {code:'IT0064',warehouse:5,quantity:24,position:1,lotRequired:true};
async function adjustmentInventory(metadata={}) {
  return lotInventoryForWarehouses(()=>({async getJson(path){
    if(path.startsWith('/progressivi-articoli')) return {
      cod_articolo:[[1,'IT0064']],id_magazzino:[[1,5]],id_lotto:[[1,9962]],
      qta_inventario:[],qta_carico:[],qta_scarico:[[1,-2089]],
    };
    assert.equal(path,'/lotti/9962');
    return {id:9962,cod_articolo:'IT0064',cod_ute_lotto:'106400001',stato:'C',caricato:'N',data_carico:'',data_validita:'',...metadata};
  }}),[adjustmentLine]);
}

test('positive adjustment stock without loading metadata permits verification with an explicit warning and real lot',async()=>{
  const inventory=await adjustmentInventory();
  const allocated=allocateFifo(inventory.lines,inventory.lots,[],'20261209');
  assert.equal(allocated[0].lotId,9962);
  assert.equal(allocated[0].quantity,24);
  assert.equal(allocated[0].capacity,2089);
  assert.equal(allocated[0].entryDate,''); // No invented loading date.
  assert.match(allocated[0].warnings[0],/flag di carico.*data di carico assente/);
  assert.equal(inventory.observations[0].loaded,'N');
  assert.throws(()=>allocateFifo(inventory.lines,inventory.lots,[{code:'IT0064',warehouse:5,lotId:9962,quantity:2070}],'20261209'),/mancano 5/);
});

test('known dated lots precede undated lots and only the remaining quantity comes from the undated lot',async()=>{
  const inventory=await adjustmentInventory();
  const allocated=allocateFifo(inventory.lines,[...inventory.lots,{...inventory.lots[0],lotId:11000,lotCode:'DATED',quantity:10,entryDate:'20261101',allowUndated:false,warnings:[]}],[],'20261209');
  assert.deepEqual(allocated.map(a=>[a.lotId,a.quantity]),[[11000,10],[9962,14]]);
  assert.equal(allocated[0].warnings,undefined);
  assert.ok(allocated[1].warnings.length);
});

test('missing loading metadata never overrides lot identity, blocked states, expiry or invalid/future dates',async()=>{
  for(const metadata of [{stato:'B'},{stato:'A'},{stato:'S'},{data_validita:'20261208'},{data_validita:'invalid'},{data_carico:'invalid'},{data_carico:'20261210'}]){
    const inventory=await adjustmentInventory(metadata);
    assert.throws(()=>allocateFifo(inventory.lines,inventory.lots,[],'20261209'),/insufficienti/);
  }
  await assert.rejects(adjustmentInventory({cod_articolo:'IT9999'}),/Identità lotto/);
  const inventory=await adjustmentInventory({caricato:'S'});
  assert.match(allocateFifo(inventory.lines,inventory.lots,[],'20261209')[0].warnings[0],/data di carico assente/);
});
