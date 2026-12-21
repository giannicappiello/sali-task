import {useEffect,useRef,useState} from 'react';
import {Modal,Field} from './common';
import {action,money,quantity,unitMoney} from './client';
import EstimateDetail from './EstimateDetail';

const empty={articleCode:'',kg:'',pieces:'',formulaCost:'',thermal:'',turns:'',gramsPerPiece:'',volumeMl:'',packCost:'',cartoning:false};
export default function EstimateCalculator({token,onClose}){
 const [existing,setExisting]=useState({...empty}),[fresh,setFresh]=useState({...empty}),[source,setSource]=useState('fp'),[type,setType]=useState('bulk');
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[result,setResult]=useState(null);
 const controller=useRef(null),resultRef=useRef(null);useEffect(()=>()=>controller.current?.abort(),[]);
 useEffect(()=>{if(result)resultRef.current?.scrollIntoView({block:'start',behavior:'smooth'});},[result]);
 const edit=(setter,key,value)=>{setter(previous=>({...previous,[key]:value}));setResult(null);setError('');};
 const numeric=(label,key,values,setter,props={})=><Field label={label}><input aria-label={label} type="number" min="0" step="any" value={values[key]} onChange={event=>edit(setter,key,event.target.value)} {...props}/></Field>;
 async function calculate(event,mode){
  event.preventDefault();controller.current?.abort();const abort=new AbortController();controller.current=abort;setBusy(true);setError('');setResult(null);
  const input=mode==='existing'?{...existing,mode}:{...fresh,mode,articleCode:source==='fp'?fresh.articleCode:'',formulaCost:source==='cost'?fresh.formulaCost:'',kg:type==='bulk'?fresh.kg:'',pieces:type==='finished'?fresh.pieces:''};
  try{const response=await action(token,'calculate-estimate',{input},{signal:abort.signal,timeoutMs:300000});if(!abort.signal.aborted)setResult(response.row);}
  catch(reason){if(!abort.signal.aborted)setError(reason.message);}
  finally{if(controller.current===abort)setBusy(false);}
 }
 return <Modal title="Elabora Preventivo" onClose={onClose} className="pc-estimate-calculator" data-report-total-policy="explicit">
  <details className="pc-panel pc-estimates-section"><summary><h2>Prodotto Esistente</h2></summary>
   <form onSubmit={event=>calculate(event,'existing')}><fieldset disabled={busy} className="pc-calculator-fields pc-calculator-existing">
    <Field label="Codice Prodotto"><input required maxLength={30} value={existing.articleCode} onChange={event=>edit(setExisting,'articleCode',event.target.value)}/></Field>
    {numeric('Quantità in kg','kg',existing,setExisting,{disabled:existing.pieces!==''})}
    {numeric('Quantità in pz','pieces',existing,setExisting,{disabled:existing.kg!=='',step:1})}
    <p>Compila una sola quantità: kg per il semilavorato oppure pezzi per il prodotto finito.</p>
    <button className="pc-primary" type="submit">Elabora preventivo</button>
   </fieldset></form>
  </details>
  <details className="pc-panel pc-estimates-section"><summary><h2>Nuovo Prodotto</h2></summary>
   <form onSubmit={event=>calculate(event,'new')}><fieldset disabled={busy} className="pc-calculator-fields pc-calculator-new">
    <div className="pc-calculator-row-scroll"><div className="pc-calculator-new-row" style={{'--pc-calculator-columns':(source==='fp'?2:4)+(type==='bulk'?2:6)}}>
    <Field label="Base formula"><select value={source} onChange={event=>{setSource(event.target.value);setResult(null);setError('');}}><option value="fp">FP esistente</option><option value="cost">Costo formula</option></select></Field>
    {source==='fp'?<Field label="Codice FP esistente"><input required maxLength={30} value={fresh.articleCode} onChange={event=>edit(setFresh,'articleCode',event.target.value)}/></Field>:<>
     {numeric('Costo formula (€/kg)','formulaCost',fresh,setFresh,{required:true})}
     <Field label="Lavorazione"><select required value={fresh.thermal} onChange={event=>edit(setFresh,'thermal',event.target.value)}><option value="">Seleziona…</option><option value="hot">A caldo · TurboEmulsore</option><option value="cold">A freddo · Miscelatore</option></select></Field>
     {numeric('Turni ipotizzati semilavorato per lotto','turns',fresh,setFresh,{required:true,min:.001,max:100})}
    </>}
    <Field label="Tipo prodotto"><select value={type} onChange={event=>{setType(event.target.value);setResult(null);setError('');}}><option value="bulk">Semilavorato</option><option value="finished">Prodotto finito</option></select></Field>
    {type==='bulk'?numeric('Quantità semilavorato (kg)','kg',fresh,setFresh,{required:true,min:.001}):<>
     {numeric('Numero pezzi','pieces',fresh,setFresh,{required:true,min:1,step:1})}
     {numeric('Peso netto per pezzo (g)','gramsPerPiece',fresh,setFresh,{required:true,min:.001})}
     {numeric('Volume di riempimento per pezzo (ml)','volumeMl',fresh,setFresh,{required:true,min:.001})}
     {numeric('Costo pack completo (€/pz)','packCost',fresh,setFresh,{required:true})}
     <label className="pc-calculator-check"><input type="checkbox" checked={fresh.cartoning} onChange={event=>edit(setFresh,'cartoning',event.target.checked)}/>È prevista astucciatura</label>
    </>}
    </div></div>
    {type==='finished'&&<p>Il peso determina i kg di formula; il volume serve a scegliere la linea compatibile. Il costo pack comprende anche l’astuccio, quando previsto.</p>}
    <button className="pc-primary" type="submit">Elabora preventivo</button>
   </fieldset></form>
  </details>
  {busy&&<p role="status">Elaborazione preventivo…</p>}{error&&<p role="alert">{error}</p>}
  {result&&<div className="pc-calculator-result" ref={resultRef}><h2>Risultato preventivo</h2><p><strong>Totale {money(result.detail.total)} · {unitMoney(result.cost)} {result.unit==='KG'?'€/kg':'€/pz'}</strong></p>
   <p>STATION {result.selection.station} · {quantity(result.selection.kg)} kg · Lotti: {quantity(result.selection.lots)} da {quantity(result.selection.kgPerLot)} kg · Turni per lotto: {quantity(result.selection.turnsPerLot)}.</p>
   <p>{result.selection.rule}</p><EstimateDetail row={result} embedded/>
  </div>}
 </Modal>;
}
