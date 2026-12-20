import CostInfo from "./CostInfo";
import {subscribeCostConfigurationChanges} from './configuration-events.js';
import CostTotals from "./CostTotals";
import PrivateReportTable,{PrivateInvoiceCells as InvoiceCells,PrivateInvoiceHeaders as InvoiceHeaders,PrivateBalance} from './PrivateReportTable';
import {hasNegativePrivateBalance,matchesPrivateDates} from './private-report';
import PrivateCostSummaryCards from "./PrivateCostSummaryCards";
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {useAuth} from '../../contexts/AuthContext';
import {action,money,quantity,date} from './client';
import {Modal} from './common';
import {syncCostHistory,syncCostHistoryOnOpen} from './history-sync.js';
import './production-costs.css';
export default function PrivateProductionCostReports(){
 const {session}=useAuth(),token=session?.access_token;
 const [records,setRecords]=useState([]),[query,setQuery]=useState(''),[selected,setSelected]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[invoiceState,setInvoiceState]=useState('all'),[month,setMonth]=useState(''),[from,setFrom]=useState(''),[to,setTo]=useState('');
 const [busy,setBusy]=useState(false),[progress,setProgress]=useState('');
 const mounted=useRef(true),sequence=useRef(0),manualAbort=useRef(null);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;manualAbort.current?.abort();};},[]);
 const load=useCallback(async signal=>{
  const current=++sequence.current;setLoading(true);
  try{const r=await action(token,'private-list',{},{signal,timeoutMs:90000});if(mounted.current&&current===sequence.current){setRecords(r.records);setError('');setSelected(selected=>selected?r.records.find(row=>row.id===selected.id&&hasNegativePrivateBalance(row))||null:null);}}
  finally{if(mounted.current&&current===sequence.current)setLoading(false);}
 },[token]);
 const sync=useCallback(signal=>syncCostHistory({request:(_op,body,options)=>action(token,'private-sync',body,options),refresh:()=>load(signal),signal,recoverDocuments:false,onProgress:message=>{if(mounted.current)setProgress(message);}}),[token,load]);
 useEffect(()=>{
  if(!token)return;let active=true;
  const opening=syncCostHistoryOnOpen({onError:error=>{if(active)setError(error.message);},run:async signal=>{
   setBusy(true);
   try{await load(signal);await sync(signal);if(active)setProgress('Storico MES aggiornato all’apertura. Per aggiornare nuovamente premi “Aggiorna storico MES”.');}
   finally{if(active)setBusy(false);}
  }});
  return()=>{active=false;opening.dispose();};
 },[token,load,sync]);
 useEffect(()=>subscribeCostConfigurationChanges(()=>{if(token)load().catch(error=>{if(mounted.current)setError(error.message);});}),[token,load]);
 async function refreshHistory(){
  const controller=new AbortController();manualAbort.current=controller;setBusy(true);setError('');
  try{const result=await sync(controller.signal);if(mounted.current)setProgress(`Storico MES aggiornato: ${result.imported} ordini.`);}
  catch(error){if(mounted.current){setError(error.message);await load().catch(()=>{});}}
  finally{if(manualAbort.current===controller)manualAbort.current=null;if(mounted.current)setBusy(false);}
 }
 const filtered=useMemo(()=>records.filter(r=>r.state==='Conclusa'&&matchesPrivateDates(r,{month,from,to})&&(invoiceState==='all'||(invoiceState==='available'?r.invoiceValue!=null:r.invoiceValue==null))&&[r.order,r.customer,r.articleCode,r.description,...r.octReferences,...(r.invoiceReferences||[])].join(' ').toLocaleLowerCase('it-IT').includes(query.toLocaleLowerCase('it-IT'))),[records,query,invoiceState,month,from,to]);
 const rows=filtered.filter(r=>!r.isSali),saliRows=filtered.filter(r=>r.isSali);
 const negativeRows=rows.filter(hasNegativePrivateBalance);
 const searchCard=<section className="pc-panel pc-private-search"><div className="pc-private-filter-row"><label className="pc-field"><span>Ricerca OC, cliente, prodotto o fattura</span><input value={query} onChange={e=>setQuery(e.target.value)}/></label><label className="pc-field"><span>Mese (avvio / ordine)</span><input type="month" value={month} onChange={e=>setMonth(e.target.value)}/></label><label className="pc-field"><span>Dal</span><input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label className="pc-field"><span>Al</span><input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label><label className="pc-field"><span>Stato fatture</span><select value={invoiceState} onChange={e=>setInvoiceState(e.target.value)}><option value="all">Tutte</option><option value="available">Disponibili</option><option value="missing">Non disponibili</option></select></label><button disabled={loading||busy} onClick={refreshHistory}>{busy?'Aggiornamento…':'Aggiorna storico MES'}</button></div>{progress&&<p role="status">{progress}</p>}</section>;
 return <div className="pc-page pc-private-report">{searchCard}<PrivateCostSummaryCards rows={rows} saliRows={saliRows}/>

 {error&&<p role="alert">{error}</p>}{loading?<p role="status">Caricamento consuntivi…</p>:<>
 <section className="pc-panel"><h2>Produzioni concluse · {quantity(negativeRows.length)}</h2><PrivateReportTable rows={negativeRows} onDetail={setSelected}/></section></>}

 {selected?.detail&&<Modal data-report-total-policy="explicit" className="pc-private-report" title={`Costi consuntivi · ${selected.octReferences.join(' · ')||selected.order}`} onClose={()=>setSelected(null)}><p>{selected.articleCode} · {selected.description}</p><p>Quantità lavorata: {quantity(selected.detail.workedQuantity)} {selected.detail.unit}</p><div className="pc-detail-info">Informazioni sul dettaglio costi<CostInfo title="Dettaglio costi e margini"><p>I costi consuntivi comprendono i margini per pezzo, aggiunti una sola volta. I valori parziali restano segnalati.</p></CostInfo></div><table className="pc-private-cost-detail"><thead><tr><th>Voce</th><th>Valore netto OC</th><th>Costi consuntivi</th><th>OC − costi consuntivi</th><InvoiceHeaders/></tr></thead><tbody><tr><td>Lavorazione</td><td>{money(selected.workedOct)}</td><td>{money(selected.comparisonTotal)}</td><td><PrivateBalance left={selected.workedOct} right={selected.comparisonTotal}/></td><InvoiceCells invoice={selected.invoiceValue} oc={selected.workedOct} actual={selected.comparisonTotal} references={selected.invoiceReferences}/></tr></tbody><CostTotals leadingColumns={2} values={[{value:selected.comparisonTotal,partial:selected.actualPartial}]} trailingColumns={4}/></table><h3>Lavorazioni</h3><div className="pc-table-wrap"><table><thead><tr><th>Fase</th><th>Inizio</th><th>Fine</th><th>Ore effettive</th><th>Quantità</th></tr></thead><tbody>{selected.detail.phases.map(p=><tr key={p.id}><td>{p.phase}</td><td>{date(p.start)}</td><td>{date(p.end)}</td><td>{quantity(p.hours)}</td><td>{quantity(p.quantity)}</td></tr>)}</tbody></table></div></Modal>}
 </div>;
}
