export function monetaryTotal(values){
 const known=values.filter(v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))).map(Number);
 return {value:known.length?known.reduce((sum,v)=>sum+v,0):null,partial:known.length<values.length};
}
export function phaseCostRows(phase){
 return [
  {label:'Manodopera (€)',planned:phase.plannedLabor,actual:phase.actualLabor},
  {label:'Lavaggi (€)',planned:phase.plannedWash,actual:phase.actualWash},
  phase.phase==='Semilavorato'
   ?{label:'Margine obiettivo STATION (€)',planned:phase.plannedGain,actual:phase.actualGain}
   :{label:'Margini riempimento / astucciatura (€)',planned:phase.plannedPieceMargin,actual:phase.actualPieceMargin},
 ];
}
