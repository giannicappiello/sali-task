import {money,quantity,unitMoney} from './client.js';
export function pieceMarginSummary(record){
 if(!record.phases?.some(p=>['Confezionamento','Astucciatura'].includes(p.phase)))return null;
 const filling=record.phases.filter(p=>p.phase==='Confezionamento');
 const total=key=>filling.length&&filling.every(p=>p[key]!=null)?filling.reduce((sum,p)=>sum+Number(p[key]),0):null;
 return {fillingRate:record.pieceMarginRates?.filling??null,cartoningRate:record.pieceMarginRates?.cartoning??null,hasCartoning:Boolean(record.hasCartoning),cartoningSource:record.cartoningEvidence?.source??null,cartoningMaterials:record.cartoningEvidence?.materialCodes||[],configuredQuantity:total('plannedLaborPieces'),goodQuantity:total('actualLaborPieces'),configuredAmount:record.plannedPieceMargin??null,actualAmount:record.actualPieceMargin??null};
}
export function pieceMarginInformation(data){
 if(!data)return [];
 const rate=data.fillingRate==null||data.hasCartoning&&data.cartoningRate==null?null:data.fillingRate+(data.hasCartoning?data.cartoningRate:0);
 return [
  ...(data.hasCartoning&&data.cartoningSource==='packaging'?[`Astucciatura prevista dalla distinta packaging${data.cartoningMaterials?.length?" ("+data.cartoningMaterials.join(", ")+")":""}, integrata nel confezionamento. Quantità buona finale dalla chiusura del confezionamento.`]:[]),
  `Margine riempimento: ${unitMoney(data.fillingRate)}/pz. Margine astucciatura: ${unitMoney(data.cartoningRate)}/pz (${data.hasCartoning?'applicato':'non previsto per questa lavorazione'}).`,
  `Costi impostati: ${unitMoney(rate)}/pz × ${quantity(data.configuredQuantity)} pezzi previsti = ${money(data.configuredAmount)}.`,
  `Costi consuntivi: ${unitMoney(rate)}/pz × ${quantity(data.goodQuantity)} pezzi buoni finali = ${money(data.actualAmount)}.`,
  'Con astucciatura si sommano i due margini unitari. Il costo medio/pz è conteggiato una sola volta nella manodopera; i margini vengono aggiunti una sola volta al totale complessivo. I dati mancanti restano non disponibili.',
 ];
}
