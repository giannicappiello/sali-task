import test from 'node:test';import assert from 'node:assert/strict';
import {monetaryTotal,phaseCostRows} from '../src/features/production-costs/detail-cost-totals.js';
test('phase total includes monetary components once and never indicators or precomputed totals',()=>{
 const rows=phaseCostRows({phase:'Semilavorato',plannedLabor:273.23,actualLabor:136.62,plannedWash:0,actualWash:null,plannedGain:1250,actualGain:625,plannedHours:18,actualHours:28.875,mixingOperatorsCount:3,plannedTotal:5000,actualTotal:6000});
 assert.deepEqual(monetaryTotal(rows.map(r=>r.planned)),{value:1523.23,partial:false});
 assert.deepEqual(monetaryTotal(rows.map(r=>r.actual)),{value:761.62,partial:true});
});
test('piece phase margins are included once, unknown costs and zero remain distinct',()=>{
 const rows=phaseCostRows({phase:'Confezionamento',plannedLabor:100,actualLabor:80,plannedWash:0,actualWash:0,plannedPieceMargin:20,actualPieceMargin:16,goodQuantity:5000});
 assert.equal(monetaryTotal(rows.map(r=>r.actual)).value,96);
 assert.deepEqual(monetaryTotal([null,undefined,'']),{value:null,partial:true});
 assert.deepEqual(monetaryTotal([0,0]),{value:0,partial:false});
});
