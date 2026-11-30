import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'vite';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {fixture} from './material-comparison-fixture.mjs';
import {calculateRecord} from '../src/features/production-costs/cost-engine.js';

test('materials popup renders one table with comparison columns, row sources and currency-only subtotals',async()=>{
 const server=await createServer({configFile:false,cacheDir:'.tmp/material-render',server:{middlewareMode:true},esbuild:{jsx:'automatic'}});
 try{
  const {default:MaterialsComparison}=await server.ssrLoadModule('/src/features/production-costs/MaterialsComparison.jsx');
  const e=fixture();e.historicalMaterials.find(m=>m.code==='PK-BOTTLE').quantity=5100;
  const html=renderToStaticMarkup(createElement(MaterialsComparison,{record:calculateRecord(e)}));
  assert.equal((html.match(/<table\b/g)||[]).length,1);
  for(const label of ['Quantità prevista','Quantità utilizzata','Importo preventivo','Importo consuntivo','Scostamento €','Fonti e lotti','Subtotale MP','Subtotale packaging','Totale materiali'])assert.ok(html.includes(label),label);
  assert.ok(html.includes('pc-material-overrun'));assert.ok(html.includes('5.100'));assert.ok(html.includes('-28,00'));
  assert.ok(html.includes('Non disponibile'));assert.ok(html.includes('MP-A'));assert.ok(html.includes('PK-A'));
  assert.equal((html.match(/<tfoot>/g)||[]).length,1);assert.equal(html.includes('Totale pagina'),false);
  const clean=calculateRecord(fixture()),cleanHtml=renderToStaticMarkup(createElement(MaterialsComparison,{record:clean}));
  assert.ok(cleanHtml.includes('Nessuna differenza sulle MP valorizzate.'));
  const stale={...clean,actualMaterialSummary:{...clean.actualMaterialSummary,value:3462.54}};
  assert.ok(renderToStaticMarkup(createElement(MaterialsComparison,{record:stale})).includes('Il riepilogo contiene importi non allineati'));
  const partial=fixture();partial.baseline.materials.push({code:'ONLY-PLANNED',quantity:10,unit:'KG',unitCost:2});
  const partialHtml=renderToStaticMarkup(createElement(MaterialsComparison,{record:calculateRecord(partial)}));
  assert.ok(partialHtml.includes('Le righe MP confrontabili non presentano differenze.'));
  assert.ok(partialHtml.includes('non da un maggior consumo dimostrato'));
  const laborHtml=renderToStaticMarkup(createElement(MaterialsComparison,{record:{...clean,plannedLabor:1284.28,actualLabor:1548.75}}));
  assert.ok(laborHtml.includes('Altre voci del riepilogo con scostamenti: Personale -264,47'));
 }finally{await server.close();}
});
