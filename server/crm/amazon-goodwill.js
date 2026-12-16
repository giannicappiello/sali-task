import assert from 'node:assert/strict';

const cents=value=>Math.round(Number(value)*100);

// Goodwill can also represent tax-only or other concessions. Only an explicitly
// classified financial event may inherit VAT from its verified original sale.
export function commercialGoodwillItem(item,product,lineId,order,eventKey,rules={}){
 const rule=rules[eventKey];
 assert(rule?.kind==='commercial_discount'&&rule.no_physical_return===true&&rule.approval_reference,'Goodwill Amazon: classificazione commerciale e assenza di reso da confermare.');
 assert.equal(rule.amazon_order_id,order,'Ordine goodwill diverso dalla conferma.');
 assert.equal(rule.line_id,String(lineId),'Riga goodwill diversa dalla conferma.');
 assert.equal(rule.sku,String(product.sku),'SKU goodwill diverso dalla conferma.');
 assert.equal(Number(product.quantityShipped),1,'Goodwill con quantità non verificata.');
 assert.equal(item.breakdowns?.length,1,'Goodwill con altre componenti: riconciliazione richiesta.');
 const other=item.breakdowns[0],parts=other.breakdowns;
 assert(other.breakdownType==='Other'&&parts?.length===1&&parts[0].breakdownType==='GoodwillPrincipal'&&!parts[0].breakdowns?.length,'Componente Other non riconosciuta come goodwill commerciale.');
 const money=value=>{assert(value?.currencyCode==='EUR'&&Number.isFinite(value.currencyAmount),'Valuta goodwill non verificata.');return cents(value.currencyAmount);};
 const amount=money(parts[0].breakdownAmount);
 assert(amount<0&&money(other.breakdownAmount)===amount&&money(item.totalAmount)===amount&&-amount===rule.gross_cents,'Importo goodwill diverso dalla conferma.');
 assert(Number.isInteger(rule.vat_rate)&&rule.vat_rate>0&&rule.vat_rate<=100&&String(rule.vat_rate)===rule.vat_code,'IVA goodwill non verificata.');
 assert(Number.isSafeInteger(rule.original_gross_cents)&&Number.isSafeInteger(rule.original_net_cents)&&rule.original_gross_cents>=-amount,'Importi vendita originale non verificati.');
 assert.equal(Math.round(rule.original_gross_cents*100/(100+rule.vat_rate)),rule.original_net_cents,'IVA diversa dalla vendita originale.');
 const net=Math.round(-amount*100/(100+rule.vat_rate)),tax=-amount-net;
 return {line_id:String(lineId),sku:String(product.sku),asin:product.asin||null,quantity:1,gross:-amount/100,net:net/100,tax:tax/100,adjustment_kind:'commercial_goodwill',vat_code:rule.vat_code};
}

export function verifyCommercialGoodwill(refund,order,lines,rules={}){
 const adjusted=refund.items.filter(item=>item.adjustment_kind==='commercial_goodwill');
 if(!adjusted.length)return;
 const rule=rules[refund.event_key];assert(rule?.kind==='commercial_discount'&&rule.no_physical_return===true&&rule.approval_reference,'Conferma goodwill non disponibile.');
 assert.equal(rule.amazon_order_id,refund.amazon_order_id);
 assert(!order.raw_summary?.tax_collection,'Goodwill con regime marketplace facilitator: revisione richiesta.');
 assert.equal(adjusted.length,1);
 const item=adjusted[0],matches=lines.filter(line=>line.external_line_id===item.line_id&&line.external_sku===item.sku);
 assert.equal(matches.length,1,'Riga originale goodwill non univoca.');
 const nets=(order.raw_summary?.net_line_amounts||[]).filter(line=>line.external_line_id===item.line_id);
 assert.equal(nets.length,1,'Imponibile originale goodwill non univoco.');
 assert(nets[0].net_amount!==null&&matches[0].line_revenue!==null,'Importi originali goodwill assenti.');
 assert.equal(cents(matches[0].line_revenue),rule.original_gross_cents,'Lordo originale goodwill cambiato.');
 assert.equal(cents(nets[0].net_amount),rule.original_net_cents,'Imponibile originale goodwill cambiato.');
 assert.equal(cents(item.gross),rule.gross_cents);assert.equal(item.vat_code,rule.vat_code);
}
