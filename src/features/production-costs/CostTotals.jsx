import {money} from './client';
import {phaseCostRows,monetaryTotal} from './detail-cost-totals.js';
import CostVarianceCells from './CostVarianceCells';
export default function CostTotals({label='Totale costi',leadingColumns=1,trailingColumns=0,values,comparison}){
 return <tfoot><tr className="pc-total-row"><th colSpan={leadingColumns} scope="row">{label}</th>{values.map(({value,partial},i)=><td key={i} className="pc-cost-total-cell">{money(value)}{value!=null&&partial&&<small className="pc-partial">Parziale</small>}</td>)}{comparison&&<CostVarianceCells {...comparison}/>}{Array.from({length:trailingColumns},(_,i)=><td key={'empty-'+i}>—</td>)}</tr></tfoot>;
}
export function PhaseCostRows({phase}){
 return phaseCostRows(phase).map(row=><tr key={row.label}><td>{row.label}</td><td>{money(row.planned)}</td><td>{money(row.actual)}</td></tr>);
}
export function PhaseCostTotals({phase}){
 const rows=phaseCostRows(phase);
 return <CostTotals label="Totale costi fase (esclusi materiali)" values={[monetaryTotal(rows.map(r=>r.planned)),monetaryTotal(rows.map(r=>r.actual))]}/>;
}
