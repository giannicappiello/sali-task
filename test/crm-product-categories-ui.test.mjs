import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build,transformWithOxc} from 'vite';
import {Window} from 'happy-dom';

const win=new Window({url:'http://localhost'});
for(const name of ['window','document','navigator','HTMLElement','HTMLInputElement','HTMLTextAreaElement','Event','MouseEvent'])
 Object.defineProperty(globalThis,name,{configurable:true,value:name==='window'?win:win[name]});
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const{default:React,act}=await import('react');
const{createRoot}=await import('react-dom/client');
const{MemoryRouter}=await import('react-router-dom');
const fixture={calls:[],allowed:true};globalThis.__CRM_CATEGORY_FIXTURE__=fixture;
fixture.respond=(name,args)=>{
 fixture.calls.push({name,args});
 if(name.endsWith('product_summary'))return{data:{ordered:2,purchased:1,reserved:0},error:null};
 if(name==='crm_kpi_detail_page'){
  const rows=args.p_source==='crm_product_category_groups'?[{product_category:'Viso',products:2,quantity:12,net_amount:120,unknown_amounts:0,documents:3,customers:2,agents:2}]
   :args.p_source==='crm_product_category_products'?[{code:'IT1',description:'Crema',quantity:12,documents:1,customers:1,agents:1,net_amount:120,unknown_amounts:0}]
   :args.p_source.endsWith('_agents')?[{agent_name:'Agente Test',quantity:12,net_amount:120,customers:1}]
   :args.p_source==='crm_product_category_lines'?(args.p_transform==='product_customers'?[{customer_code:'C1',customer_name:'Cliente Test',quantity:12,net_amount:120,documents:2}]
     :args.p_transform==='product_documents'?[{document_id:'D1',document_number:'FT 1/1',customer_code:'C1',customer_name:'Cliente Test',document_date:'2026-10-10',quantity:12,net_amount:120,document_status:'fatturato'}]
     :[{product_code:'IT1',description:'Crema',quantity:12,net_amount:120}]):[];
  return{data:{rows,total:rows.length,available:rows.length,sums:{}},error:null};
 }
 return{data:{},error:null};
};
const mocks={
 AuthContext:`export function useAuth(){return {hasScreenAccess:()=>globalThis.__CRM_CATEGORY_FIXTURE__.allowed}}`,
 supabaseClient:`const f=globalThis.__CRM_CATEGORY_FIXTURE__;export const supabase={rpc(name,args){const result=f.respond(name,args);return{abortSignal:()=>Promise.resolve(result),then:(r,e)=>Promise.resolve(result).then(r,e)}},from(){return{select(){return this},eq(){return this},maybeSingle:async()=>({data:{},error:null})}},functions:{invoke:async()=>({data:{events:[]},error:null})}};`,
 CrmWorkspaceUI:`import{createElement as h}from'react';export function CrmPageHeader({title,children}){return h('header',null,h('h1',null,title),children)}export function CrmSectionNav(){return null}`,
 CrmPeriodFilter:`export default function Period(){return null}`,
 CrmCustomerLink:`export default function Customer(){return null}`,
 CrmB2BFinancialDialog:`export default function Financial(){return null}`,
 CrmOpenOrdersDialog:`export default function Orders(){return null}`,
};
await mkdir('.tmp',{recursive:true});
const entry=fileURLToPath(new URL('../.tmp/crm-category-entry.js',import.meta.url));
await writeFile(entry,`export{default}from'../src/modules/crm/CrmB2BDashboard.jsx';`);
const bundle=await build({configFile:false,logLevel:'silent',plugins:[{
 name:'category-fixtures',enforce:'pre',resolveId(id){const key=id.split('/').at(-1).replace(/\.(jsx?|tsx?)$/,'');if(mocks[key])return'\0fixture:'+key;if(id.endsWith('/screen-export/totals.js'))return'\0fixture:totals';},load(id){if(id==='\0fixture:totals')return'export const registerTableTotals=()=>()=>{};export const registerTableSummary=()=>()=>{};';if(id.startsWith('\0fixture:'))return mocks[id.slice(9)];},
 async transform(code,id){if(id.endsWith('.jsx'))return transformWithOxc(code,id,{jsx:{runtime:'automatic'}});}
}],build:{write:false,minify:false,lib:{entry,formats:['es']},rollupOptions:{external:['react','react/jsx-runtime','react-router-dom']}}});
const output=(Array.isArray(bundle)?bundle[0]:bundle).output.find(item=>item.type==='chunk');
const moduleUrl=new URL('../.tmp/crm-category-ui.mjs',import.meta.url);await writeFile(moduleUrl,output.code);
const{default:Dashboard}=await import(moduleUrl.href);
const delay=()=>new Promise(resolve=>setTimeout(resolve,300));
async function click(button){assert.ok(button);await act(async()=>button.click());await act(delay);}
const period={from:'2026-09-19',to:'2026-12-17',withPeriod:value=>value};
const empty=[];

for(const scope of [{label:'B2B'},{label:'PH',orderModule:'ph'},{label:'PR',orderModule:'prof',customerGroup:'regular'},{label:'MYPHARMA',orderModule:'prof',customerGroup:'mypharma'}]){
 test(`${scope.label}: category cards open paginated details and lazily retain all filters`,async()=>{
  fixture.calls=[];fixture.allowed=true;const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
  try{
   await act(async()=>root.render(React.createElement(MemoryRouter,null,React.createElement(Dashboard,{...scope,data:{crm_status:{total:3,active:3}},firstOrderSuggestions:empty,scopeCodes:empty,agentCustomers:empty,loading:false,period,retry(){},agent:'602.00073',onAgentChange(){}}))));
   await act(delay);
   const cards=[...host.querySelectorAll('.b2b-kpi-open')];
   const inactiveIndex=cards.findIndex(c=>c.textContent.includes('Clienti senza attività nel periodo'));
   assert.match(cards[inactiveIndex+1].textContent,/Prodotti ordinati per categoria/);
   assert.match(cards[inactiveIndex+2].textContent,/Prodotti fatturati per categoria/);
   assert.equal(fixture.calls.filter(c=>c.name==='crm_kpi_detail_page').length,0);
   await click(cards[inactiveIndex+1]);assert.ok(host.querySelector('dialog').open);
   let call=fixture.calls.find(c=>c.args?.p_source==='crm_product_category_groups');assert.ok(call);
   assert.equal(call.args.p_parameters.p_from,period.from);assert.equal(call.args.p_parameters.p_to,period.to);assert.equal(call.args.p_parameters.p_agent,'602.00073');assert.equal(call.args.p_parameters.p_category,'ordered');
   assert.equal(call.args.p_parameters.p_order_module,scope.orderModule);assert.equal(call.args.p_parameters.p_customer_group,scope.customerGroup);
   assert.equal(fixture.calls.some(c=>c.args?.p_source==='crm_product_category_products'),false);
   await click(host.querySelector('[aria-label="Viso: 2 prodotti. Apri dettaglio"]'));
   call=fixture.calls.find(c=>c.args?.p_source==='crm_product_category_products');assert.equal(call.args.p_parameters.p_product_category,'Viso');
   const productRow=[...host.querySelectorAll('tbody tr')].find(row=>[...row.children].some(cell=>cell.tagName==='TD'&&cell.textContent==='IT1'));
   assert.ok(productRow);await click(productRow.querySelector('td:last-child button'));
   const detail=fixture.calls.find(c=>c.args?.p_source?.endsWith('product_agents'));
   assert.ok(detail);assert.equal(detail.args.p_parameters.p_product,'IT1');assert.equal('p_product_category'in detail.args.p_parameters,false);
   assert.equal(detail.args.p_parameters.p_order_module,scope.orderModule);
   for(const label of ['Documenti','Clienti','Agenti'])assert.ok([...host.querySelectorAll('thead th button')].some(button=>button.textContent===label));
   await click(host.querySelector('[aria-label="Viso: 3 documenti. Apri dettaglio"]'));
   assert.ok(fixture.calls.some(c=>c.args?.p_source==='crm_product_category_lines'&&c.args.p_transform==='product_documents'&&c.args.p_parameters.p_product_category==='Viso'));
   await click(host.querySelector('[aria-label="Viso: 2 clienti. Apri dettaglio"]'));
   assert.ok(fixture.calls.some(c=>c.args?.p_source==='crm_product_category_lines'&&c.args.p_transform==='product_customers'));
   const clients=host.querySelector('section[aria-label="Clienti · Viso"]');
   assert.ok(clients.textContent.includes('Cliente Test'));
   await click(clients.querySelector('tbody tr td:last-child button'));
   assert.ok(fixture.calls.some(c=>c.args?.p_source==='crm_product_category_lines'&&c.args.p_customer==='C1'&&c.args.p_transform==='product_documents'));
   const documentButton=[...clients.querySelectorAll('button')].find(button=>button.textContent.includes('FT 1/1'));
   await click(documentButton);
   assert.ok(fixture.calls.some(c=>c.args?.p_source==='crm_product_category_lines'&&c.args.p_customer==='C1'&&c.args.p_document==='D1'));
   await click(host.querySelector('[aria-label="Viso: 2 agenti. Apri dettaglio"]'));
   const categoryAgents=fixture.calls.find(c=>c.args?.p_source==='crm_product_category_agents');
   assert.ok(categoryAgents);assert.equal(categoryAgents.args.p_parameters.p_product_category,'Viso');assert.equal(categoryAgents.args.p_parameters.p_order_module,scope.orderModule);
   assert.equal('p_product'in categoryAgents.args.p_parameters,false);
   await click(host.querySelector('[aria-label="Chiudi dettaglio"]'));
   await click(cards[inactiveIndex+2]);
   assert.ok(fixture.calls.some(c=>c.args?.p_source==='crm_product_category_groups'&&c.args.p_parameters.p_category==='purchased'));
  }finally{await act(async()=>root.unmount());host.remove();}
 });
}
test('category popup respects existing product-screen access',async()=>{
 fixture.calls=[];fixture.allowed=false;const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 try{
  await act(async()=>root.render(React.createElement(MemoryRouter,null,React.createElement(Dashboard,{data:{},firstOrderSuggestions:empty,scopeCodes:empty,agentCustomers:empty,period,retry(){},onAgentChange(){}}))));await act(delay);
  await click([...host.querySelectorAll('.b2b-kpi-open')].find(c=>c.textContent.includes('Prodotti ordinati per categoria')));
  assert.match(host.querySelector('dialog').textContent,/non autorizzata/);assert.equal(fixture.calls.some(c=>c.args?.p_source==='crm_product_category_groups'),false);
 }finally{await act(async()=>root.unmount());host.remove();fixture.allowed=true;}
});
