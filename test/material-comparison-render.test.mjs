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
 }finally{await server.close();}
});
