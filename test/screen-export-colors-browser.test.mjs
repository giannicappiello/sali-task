import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdir,writeFile,mkdtemp} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import process from 'node:process';
import {build} from 'vite';

const browserPath=process.env.EXPORT_TEST_BROWSER||[
 'C:/Program Files/Google/Chrome/Application/chrome.exe',
 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
 '/usr/bin/chromium','/usr/bin/google-chrome',
].find(path=>existsSync(path));

test('real browser exports modern CSS colors to an Excel workbook with visual pages and complete data',{skip:!browserPath,timeout:60000},async()=>{
 await mkdir('.tmp',{recursive:true});
 const entry=fileURLToPath(new URL('../.tmp/export-color-fixture.js',import.meta.url));
 await writeFile(entry,`
 import legacyRenderer from 'html2canvas';
 import {captureCompleteReport} from '../shared/screen-export/capture.js';
 import {appendReportTotals} from '../shared/screen-export/totals.js';
 import {renderVisualPages} from '../shared/screen-export/visual.js';
 import {buildReportXlsx} from '../shared/screen-export/formats.js';
 import PizZip from 'pizzip';
 async function run(){
  const root=document.querySelector('main');let legacyError='';
  try{await legacyRenderer(root,{logging:false});}catch(error){legacyError=error.message;}
  const liveStyle=root.style.cssText;
  const report=appendReportTotals(await captureCompleteReport({root,title:'Clienti B2B',system:'Workspace',visual:true}));
  const rows=report.blocks.filter(block=>block.type==='table').flatMap(block=>block.rows);
  report.visualPages=await renderVisualPages(report);
  const blob=buildReportXlsx(report);
  const zip=new PizZip(await blob.arrayBuffer());
  const workbook=zip.file('xl/workbook.xml').asText();
  const worksheets=Object.keys(zip.files).filter(name=>/^xl\\/worksheets\\/sheet\\d+\\.xml$/.test(name)).map(name=>zip.file(name).asText()).join('');
  return{legacyError,pages:report.visualPages.length,width:report.visualPages[0].width,height:report.visualPages[0].height,
   bytes:blob.size,visualSheet:workbook.includes('Schermata'),dataSheet:workbook.includes('Dati completi'),
   image:zip.file('xl/media/screen0.png')?.asUint8Array().length||0,
   clients:rows.filter(row=>row[0]?.startsWith('Cliente Test')).map(row=>row[0]),
   hasFullData:worksheets.includes('Cliente Test 40'),hasAmounts:worksheets.includes('123,45'),
   liveStyleUnchanged:root.style.cssText===liveStyle,renderHosts:document.querySelectorAll('[data-report-export]').length};
 }
 run().then(result=>fetch('/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(result)}))
 .catch(error=>fetch('/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({error:error.stack||error.message})}));
 `);
 const built=await build({configFile:false,logLevel:'silent',build:{write:false,minify:false,target:'es2022',lib:{entry,formats:['iife'],name:'ExportColorTest'}}});
 const script=(Array.isArray(built)?built[0]:built).output.find(item=>item.type==='chunk').code;
 const html=`<!doctype html><html><head><meta charset="utf-8"><style>
 body{margin:0;font:14px Arial;background:color(srgb 1 1 1)}
 main{width:720px;color:color(srgb .08 .15 .25);background:#fff}
 h1{padding:14px;background:linear-gradient(90deg,color(display-p3 .05 .2 .6),oklch(45% .12 250));color:white}
 .card{padding:12px;background:oklch(94% .02 240);border:2px solid color-mix(in srgb,#126bff 50%,white);box-shadow:0 2px 6px color(srgb 0 0 0 / .15)}
 table{width:100%;border-collapse:collapse}th,td{padding:8px;border:1px solid oklab(85% 0 0)}th{background:color(display-p3 .1 .25 .5);color:white}
 </style></head><body><main><h1>Clienti B2B</h1><div class="card">Fatturato netto <strong>4.938,00 €</strong></div>
 <table><thead><tr><th>Cliente</th><th>Ordinato</th></tr></thead><tbody>${Array.from({length:40},(_,i)=>`<tr><td>Cliente Test ${i+1}</td><td>123,45 €</td></tr>`).join('')}</tbody></table></main><script src="/fixture.js"></script></body></html>`;
 let resolveResult,rejectResult;
 const resultPromise=new Promise((resolve,reject)=>{resolveResult=resolve;rejectResult=reject;});
 const server=createServer((request,response)=>{
  if(request.url==='/result'&&request.method==='POST'){
   let body='';request.on('data',chunk=>{body+=chunk;if(body.length>20000)request.destroy();});
   request.on('end',()=>{try{resolveResult(JSON.parse(body));response.end('ok');}catch(error){rejectResult(error);response.statusCode=400;response.end();}});return;
  }
  response.setHeader('content-type',request.url==='/fixture.js'?'text/javascript':'text/html; charset=utf-8');
  response.end(request.url==='/fixture.js'?script:html);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const profile=await mkdtemp(fileURLToPath(new URL('../.tmp/export-color-browser-',import.meta.url)));
 const child=spawn(browserPath,['--headless=new','--disable-gpu','--disable-background-networking','--no-first-run','--no-default-browser-check',`--user-data-dir=${profile}`,`http://127.0.0.1:${server.address().port}/`],{stdio:'ignore',windowsHide:true});
 child.on('error',rejectResult);
 const timer=setTimeout(()=>rejectResult(new Error('Browser export did not finish in 45 seconds')),45000);
 try{
  const result=await resultPromise;
  assert.equal(result.error,undefined,result.error);
  assert.match(result.legacyError,/unsupported color function/);
  assert.ok(result.pages>=2);assert.ok(result.width>100);assert.ok(result.height>100);
  assert.ok(result.visualSheet);assert.ok(result.dataSheet);assert.ok(result.image>1000);assert.ok(result.bytes>5000);
  assert.equal(result.clients.length,40);assert.ok(result.hasFullData);assert.ok(result.hasAmounts);
  assert.ok(result.liveStyleUnchanged);assert.equal(result.renderHosts,0);
 }finally{clearTimeout(timer);child.kill();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
