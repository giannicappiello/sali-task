import {useEffect, useMemo, useState} from 'react';
import {useAuth} from '../../contexts/AuthContext';
import {action, date, quantity, unitMoney} from './client';
import {estimateColumns, filterEstimates, estimateProfitability} from './estimates.js';
import {subscribeCostConfigurationChanges} from './configuration-events.js';
import CostInfo from './CostInfo';
import EstimateDetail from './EstimateDetail';
import EstimateCalculator from './EstimateCalculator';
import './production-costs.css';
import './production-estimates.css';

const labels = {customer: 'Cliente', articleCode: 'Codice', description: 'Descrizione', cost: 'Costo preventivo', price: 'Prezzo applicato', difference: 'Differenza'};
const EMPTY_ROWS = [];
function EstimateTable({unit, rows, filters, setFilters, sort, setSort, expanded, setExpanded, onDetail}) {
  const suffix = unit === 'KG' ? '€/kg' : '€/pz';
  return <details className="pc-panel pc-estimates-section" data-column-controls="off" data-report-total-policy="explicit" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary><h2>{unit === 'KG' ? 'Semilavorati' : 'Prodotti finiti'} · {quantity(rows.length)} <small>{suffix}</small></h2></summary>
    <div className="pc-table-wrap"><table className="pc-estimates-table"><thead><tr>{estimateColumns.map(key => <th key={key} scope="col" aria-sort={sort.key !== key ? 'none' : sort.direction === 'asc' ? 'ascending' : 'descending'}>
      <button type="button" className="pc-estimate-sort" aria-label={`Ordina ${labels[key]} ${suffix}`} onClick={() => setSort({key, direction: sort.key === key && sort.direction === 'asc' ? 'desc' : 'asc'})}>{labels[key]} <span aria-hidden="true">{sort.key === key && sort.direction === 'desc' ? '↓' : '↑'}</span></button>
      <input aria-label={`Filtra ${labels[key]} ${suffix}`} placeholder="Filtra" value={filters[key] || ''} onChange={event => setFilters({...filters, [key]: event.target.value})}/>
    </th>)}<th scope="col">Dettaglio</th></tr></thead><tbody>{rows.map(row => <tr key={row.id}>
      <td>{row.customer}<small>{row.customerCode}</small></td><td>{row.articleCode}</td><td>{row.description}</td>
      <td>{unitMoney(row.cost)} <CostInfo title={`Preventivo ${row.articleCode}`}><p>Distinta della produzione {row.sourceProduction || 'non identificata'}; quantità base: {quantity(row.quantity)} {row.unit}. Valorizzazione ai costi aggiornati disponibili, lavorazioni e margini configurati.</p>{row.issues.map(issue => <p key={issue}>{issue}</p>)}</CostInfo></td>
      <td>{unitMoney(row.price)}<small>{row.priceSource==='article'?'Anagrafica articolo Mexal · listino 1':row.orderReference}{row.orderDate ? ` · ${date(row.orderDate)}` : ''}{row.orderArchived ? ' · OC storico archiviato' : ''}</small></td>
      <td className={row.difference < 0 ? 'pc-balance-negative' : ''}>{unitMoney(row.difference)}</td>
      <td><button type="button" aria-label={`Apri dettaglio preventivo ${row.articleCode}`} onClick={()=>onDetail(row.id)}>Apri</button></td>
    </tr>)}</tbody></table></div>{!rows.length && <p>Nessun prodotto per i filtri impostati.</p>}
  </details>;
}
export default function ProductionEstimates() {
  const {session} = useAuth(), token = session?.access_token;
  const [response, setResponse] = useState(null), [search, setSearch] = useState(''), [customer, setCustomer] = useState('');
  const [filters, setFilters] = useState({}), [sort, setSort] = useState({key: 'customer', direction: 'asc'});
  const [expanded, setExpanded] = useState({KG:false, PZ:false});
  const [selectedId,setSelectedId] = useState(null);
  const [calculatorOpen,setCalculatorOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const ready = response?.token === token && response?.revision === revision;
  const rows = ready ? response.rows : EMPTY_ROWS, loading = !ready, error = ready ? response.error : '', source = ready ? response.source : '';
  useEffect(() => subscribeCostConfigurationChanges(() => {if (token) setRevision(value => value + 1);}), [token]);
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    action(token, 'estimates', {}, {signal: controller.signal, timeoutMs: 300000}).then(result => {
      if (!controller.signal.aborted) setResponse({token, revision, rows: result.rows || [], source: result.valuationSource || '', error: ''});
    }).catch(reason => {if (!controller.signal.aborted) setResponse({token, revision, rows: [], source: '', error: reason.message});});
    return () => controller.abort();
  }, [token, revision]);
  const customers = useMemo(() => [...new Map(rows.map(row => [row.customerCode, row.customer])).entries()].sort((a, b) => a[1].localeCompare(b[1], 'it')), [rows]);
  const filtered = useMemo(() => filterEstimates(rows, {search, customer, filters, sort: sort.key, direction: sort.direction}), [rows, search, customer, filters, sort]);
  const profitability = useMemo(() => estimateProfitability(filtered), [filtered]);
  const selected = rows.find(row=>row.id===selectedId);
  return <div className="pc-page pc-private-report pc-estimates">
    <section className="pc-panel pc-estimates-search"><label className="pc-field"><span>Ricerca rapida totale</span><input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Cliente, codice, descrizione, OC o importo…"/></label>
      <label className="pc-field"><span>Cliente</span><select value={customer} onChange={event => setCustomer(event.target.value)}><option value="">Tutti i clienti</option>{customers.map(([code, name]) => <option key={code} value={code}>{name} · {code}</option>)}</select></label>
      <button type="button" disabled={loading} onClick={() => setRevision(value => value + 1)}>Aggiorna</button><button type="button" onClick={()=>setCalculatorOpen(true)}>Elabora Preventivo</button><button type="button" onClick={() => {setSearch(''); setCustomer(''); setFilters({});}}>Azzera filtri</button>
    </section>
    <section className="pc-panel pc-estimates-kpi" aria-label="Redditività"><h2>Redditività <CostInfo title="Redditività"><p>Somma delle differenze prezzo applicato meno costo preventivo sulle sole righe filtrate. Il prezzo viene dall’ultimo OC del cliente e prodotto; in assenza di OC si usa il listino 1 dell’anagrafica articolo Mexal nella stessa unità. I valori €/kg e €/pz sono mantenuti distinti. Non è un margine totale di fatturato.</p></CostInfo></h2>
      <div><span>Semilavorati · €/kg</span><strong className={profitability.bulk < 0 ? 'pc-balance-negative' : ''}>{loading ? '—' : unitMoney(profitability.bulk)}</strong></div>
      <div><span>Prodotti finiti · €/pz</span><strong className={profitability.finished < 0 ? 'pc-balance-negative' : ''}>{loading ? '—' : unitMoney(profitability.finished)}</strong></div>
      <small>{profitability.comparable} prodotti confrontabili · {profitability.excluded} esclusi per dati mancanti</small>
    </section>
    {error && <p role="alert">{error}</p>}{loading ? <p role="status">Calcolo preventivi…</p> : <>
      {['KG','PZ'].map(unit => <EstimateTable key={unit} unit={unit} rows={filtered.filter(row => row.unit === unit)} filters={filters} setFilters={setFilters} sort={sort} setSort={setSort} expanded={expanded[unit]} setExpanded={value => setExpanded(previous => previous[unit] === value ? previous : {...previous, [unit]:value})} onDetail={setSelectedId}/>)}
      <p className="pc-muted">{source}</p>
    </>}
    {selected && <EstimateDetail row={selected} onClose={()=>setSelectedId(null)}/>}
    {calculatorOpen&&<EstimateCalculator token={token} onClose={()=>setCalculatorOpen(false)}/>}
  </div>;
}
