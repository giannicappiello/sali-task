import {Modal} from './common';
import {date, money, quantity, unitMoney} from './client';

const count = value => value == null ? 'Non disponibile' : quantity(value);
function laborBasis(phase) {
  if (phase.laborIncluded) return 'Inclusa nel costo medio di riempimento';
  if (phase.laborUnitCost != null) return `${count(phase.pieces)} pz × ${unitMoney(phase.laborUnitCost)}/pz`;
  if (phase.laborPerTurn != null) return `${count(phase.laborTurns)} turni × ${unitMoney(phase.laborPerTurn)}/turno`;
  return `${count(phase.personHours)} ore/uomo × ${unitMoney(phase.hourlyRate)}/ora`;
}
export default function EstimateDetail({row,onClose,embedded=false}) {
  const d=row.detail,unit=row.unit==='KG'?'€/kg':'€/pz';
  const content=<>
    <p>{row.customer} · {row.description}</p>
    <p>{row.selection?'Base di calcolo':'Produzione di riferimento'}: {row.sourceProduction || 'Non disponibile'} · Formula: {row.formulaRevision || 'Non disponibile'} · Quantità prevista: <strong>{count(row.quantity)} {row.unit}</strong></p>
    {d && <p>Costi aggiornati al {date(d.valuationDate)} · Configurazione costi: {d.configurationDate?date(d.configurationDate):'corrente'}. Tutti gli importi sono IVA esclusa.</p>}
    {row.issues?.length>0 && <div className="pc-estimate-issues"><h3>Dati da verificare</h3><ul>{row.issues.map(issue=><li key={issue}>{issue}</li>)}</ul></div>}
    {!d ? <p>Dettaglio non disponibile: distinta, quantità base o configurazione costi mancanti.</p> : <>
      <h3>Materie prime e packaging</h3>
      <div className="pc-table-wrap"><table><thead><tr><th>Articolo / descrizione</th><th>Tipo</th><th>Quantità prevista</th><th>Costo unitario aggiornato</th><th>Importo</th></tr></thead><tbody>
        {d.materials.map((m,i)=><tr key={`${m.kind}-${m.code}-${i}`}><td>{m.code}<small>{m.description}</small></td><td>{m.kind}</td><td>{count(m.quantity)} {m.unit}</td><td>{unitMoney(m.unitCost)}</td><td>{money(m.amount)}</td></tr>)}
      </tbody><tfoot><tr><th colSpan="4">Totale materie prime</th><td>{money(d.materialCost)}</td></tr><tr><th colSpan="4">Totale packaging</th><td>{money(d.packagingCost)}</td></tr></tfoot></table></div>
      <h3>Lavorazioni e lavaggi</h3>
      <p>La manodopera è valorizzata secondo il criterio configurato. I turni preventivi STATION sono quelli della formula × numero di lotti; ogni turno formula corrisponde a 8 ore produttive. Le ore previste seguono gli orari di apertura e possono differire. L’astucciatura inclusa nel costo medio per pezzo non viene conteggiata due volte.</p>
      <div className="pc-table-wrap"><table><thead><tr><th>Fase / impianto</th><th>Ore previste</th><th>Calcolo manodopera</th><th>Costo lavorazione</th><th>Calcolo lavaggi</th><th>Costo lavaggi</th></tr></thead><tbody>
        {d.phases.map((p,i)=><tr key={i}><td>{p.phase} · {p.machine}</td><td>{count(p.hours)}</td><td>{laborBasis(p)}</td><td>{money(p.labor)}</td><td>{count(p.washes)} × {unitMoney(p.washRate)}</td><td>{money(p.wash)}</td></tr>)}
      </tbody><tfoot><tr><th colSpan="3">Totali</th><td>{money(d.labor)}</td><td></td><td>{money(d.wash)}</td></tr></tfoot></table></div>
      <h3>Margini</h3>
      <div className="pc-table-wrap"><table><thead><tr><th>Voce</th><th>Base prevista</th><th>Importo impostato</th><th>Importo calcolato</th></tr></thead><tbody>
        {d.phases.filter(p=>p.phase==='Semilavorato').map((p,i)=><tr key={`station-${i}`}><td>Obiettivo STATION · {p.machine}</td><td>{count(p.objectiveTurns)} turni</td><td>{unitMoney(p.objectiveRate)}/turno</td><td>{money(p.objective)}</td></tr>)}
        {d.margins.map(m=><tr key={m.kind}><td>Margine {m.kind==='filling'?'riempimento':'astucciatura'}</td><td>{count(m.quantity)} pz</td><td>{unitMoney(m.rate)}/pz</td><td>{money(m.amount)}</td></tr>)}
      </tbody><tfoot><tr><th colSpan="3">Totale margine STATION</th><td>{money(d.stationMargin)}</td></tr><tr><th colSpan="3">Totale margini per pezzo</th><td>{money(d.pieceMargin)}</td></tr></tfoot></table></div>
      <h3>Riepilogo preventivo</h3>
      <div className="pc-table-wrap"><table className="pc-estimate-detail-summary"><thead><tr><th>Voce</th><th>Importo</th></tr></thead><tbody>
        {[['Materie prime',d.materialCost],['Packaging',d.packagingCost],['Lavorazioni',d.labor],['Lavaggi',d.wash],['Subtotale costi',d.subtotal],['Margine obiettivo STATION',d.stationMargin],['Margini riempimento / astucciatura',d.pieceMargin]].map(([label,value])=><tr key={label}><td>{label}</td><td>{money(value)}</td></tr>)}
      </tbody><tfoot><tr><th>Totale preventivo</th><td>{money(d.total)}</td></tr><tr><th>Quantità prevista</th><td>{count(row.quantity)} {row.unit}</td></tr><tr><th>Costo preventivo ({unit})</th><td>{unitMoney(row.cost)}</td></tr></tfoot></table></div>
      <p>Calcolo unitario: {unitMoney(d.total)} ÷ {count(row.quantity)} {row.unit} = <strong>{unitMoney(row.cost)} {unit}</strong>.</p>
    </>}
  </>;
  return embedded?<section className="pc-estimate-detail" data-report-total-policy="explicit">{content}</section>:<Modal title={`Calcolo preventivo · ${row.articleCode}`} onClose={onClose} className="pc-estimate-detail" data-report-total-policy="explicit">{content}</Modal>;
}
