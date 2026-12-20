import {useMemo} from "react";
import {materialComparison} from "./material-comparison";
import {money,quantity,signedMoney,date,unitMoney} from "./client";
import CostInfo from "./CostInfo";

function Amount({value,partial=false,signed=false}) {
 return <><span className={signed&&value<0?"pc-balance-negative":signed&&value>0?"pc-balance-positive":undefined}>{(signed?signedMoney:money)(value)}</span>{partial&&value!=null&&<small className="pc-partial">Parziale</small>}</>;
}
function Sources({row}) {
 return <details className="pc-material-sources"><summary>Fonti e lotti</summary>{[["Preventivo",row.plannedRows],["Consuntivo",row.actualRows]].map(([side,rows])=><div key={side}><strong>{side}</strong>{rows.length?<ul>{rows.map((m,i)=><li key={i}>{m.source||m.valuationSource||(side==="Preventivo"?"Formula / distinta MES":"Dato registrato")} · {m.quantity==null?"Quantità non disponibile":quantity(m.quantity)} {m.unit||row.unit}{m.lot||m.lotId?` · Lotto ${m.lot||m.lotId}`:""}{m.document?` · ${m.document}`:""}{m.withdrawnAt||m.date||m.consumedAt?` · ${date(m.withdrawnAt||m.date||m.consumedAt)}`:""} · Costo unitario: {unitMoney(m.sourceUnitCost??m.unitCost)}</li>)}</ul>:<p>{side==="Preventivo"&&row.planned.quantity===0?"Materiale non previsto nella distinta completa.":"Dato non disponibile nelle fonti acquisite."}</p>}</div>)}</details>;
}
function VarianceExplanation({data,record}) {
 const raw=data.raw,zero=raw.variance!==null&&Math.abs(raw.variance)<.005;
 const unpaired=Math.abs(raw.unmatchedPlanned)>=.005||Math.abs(raw.unmatchedActual)>=.005;
 const matchedZero=raw.comparableVariance!==null&&Math.abs(raw.comparableVariance)<.005;
 const otherDifferences=[["Packaging",data.packaging.planned.amount,data.packaging.actual.amount],["Personale",record.plannedLabor,record.actualLabor],["Lavaggi",record.plannedWash,record.actualWash],["Perdite componenti SL",0,record.lossCost]]
  .filter(([,planned,actual])=>planned!=null&&actual!=null&&Math.abs(planned-actual)>=.005);
 return <div className="pc-material-explanation" role="status">
 {(matchedZero||raw.comparableVariance===null)&&unpaired?<p><strong>{matchedZero?"Le righe MP confrontabili non presentano differenze.":"Mancano righe MP confrontabili."}</strong> Lo scostamento {signedMoney(raw.variance)} deriva dalle righe con importo disponibile solo nel preventivo ({money(raw.unmatchedPlanned)}) o solo nel consuntivo ({money(raw.unmatchedActual)}), non da un maggior consumo dimostrato.</p>
  :zero&&matchedZero&&raw.changedRows===0?<p><strong>Nessuna differenza sulle MP valorizzate.</strong> Preventivo {money(raw.planned.amount)} e consuntivo {money(raw.actual.amount)} coincidono: scostamento {signedMoney(0)}.</p>
  :zero&&raw.changedRows>0?<p><strong>Gli scostamenti MP si compensano.</strong> {raw.changedRows} materiali con differenze; scostamento netto {signedMoney(0)}.</p>
  :raw.variance!==null?<p><strong>Scostamento MP: {signedMoney(raw.variance)}.</strong> {raw.changedRows} materiali confrontabili con differenze; le relative righe riportano gli importi che contribuiscono allo scostamento.</p>
  :<p>Scostamento MP non calcolabile con i dati disponibili.</p>}
 {raw.incompleteRows>0&&<p>Confronto parziale: {raw.incompleteRows} materiali MP con quantità o importi mancanti. I dati mancanti non sono considerati zero.</p>}
 {zero&&otherDifferences.length>0&&<p>Altre voci del riepilogo con scostamenti: {otherDifferences.map(([label,planned,actual])=>`${label} ${signedMoney(planned-actual)}`).join("; ")}.</p>}
 {data.summaryMismatch&&<p className="pc-error">Il riepilogo contiene importi non allineati a questo dettaglio. L’aggiornamento automatico riallinea il popup ai dati più recenti; questo scostamento non è attribuibile alle righe MP visualizzate.</p>}
 </div>;
}
export default function MaterialsComparison({record}) {
 const data=useMemo(()=>materialComparison(record),[record]);
 return <section className="pc-material-comparison"><h3>Materiali<CostInfo title="Confronto materiali"><p>Un confronto per materiale e unità di misura. I lotti della stessa fonte vengono sommati; SL, prelievi e impegni alternativi non si sommano fra loro. Il packaging resta separato dalle MP e il bulk trasferito non viene addebitato di nuovo.</p><p>Quantità utilizzate da SL, poi da prelievi MES scaricati; gli impegni sono una ricostruzione quando manca una fonte effettiva. «Non disponibile» è diverso da zero. Scostamento = preventivo − consuntivo: negativo indica maggior costo. Le somme parziali includono solo i valori disponibili.</p></CostInfo></h3>
 <VarianceExplanation data={data} record={record}/><div className="pc-table-wrap"><table className="pc-materials-table" aria-label="Confronto materiali: costi impostati e costi consuntivi"><thead><tr><th>Materiale</th><th>Tipo</th><th>U.M.</th><th>Quantità prevista</th><th>Quantità utilizzata</th><th>Costi impostati</th><th>Costi consuntivi</th><th>Scostamento €</th></tr></thead><tbody>
 {data.rows.map(row=><tr key={row.key} className={row.variance<0?"pc-material-overrun":undefined}><td><strong>{row.code}</strong><small>{row.description}</small><Sources row={row}/></td><td>{row.kind==="Raw"?"MP":row.kind==="Packaging"?"Packaging":"Da classificare"}</td><td>{row.unit||"—"}</td><td>{row.planned.quantity==null?"Non disponibile":quantity(row.planned.quantity)}</td><td>{row.actual.quantity==null?"Non disponibile":quantity(row.actual.quantity)}</td><td><Amount value={row.planned.amount} partial={row.planned.partial}/></td><td><Amount value={row.actual.amount} partial={row.actual.partial}/></td><td><Amount value={row.variance} partial={row.planned.partial||row.actual.partial} signed/></td></tr>)}
 {!data.rows.length&&<tr><td colSpan={8}>Materiali non disponibili nelle fonti acquisite.</td></tr>}
 </tbody><tfoot>{[["Subtotale MP",data.raw],["Subtotale packaging",data.packaging],["Totale materiali",data.total]].map(([label,total])=><tr key={label} className="pc-total-row"><th colSpan={5} scope="row">{label}</th><td><Amount value={total.planned.amount} partial={total.planned.partial}/></td><td><Amount value={total.actual.amount} partial={total.actual.partial}/></td><td><Amount value={total.variance} partial={total.planned.partial||total.actual.partial} signed/></td></tr>)}</tfoot></table></div></section>;
}
