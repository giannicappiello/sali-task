import {formulaObjectiveBasis} from './station-objective.js';
const numeric=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))&&Number(v)>=0?Number(v):null;
export const isStationMachine=m=>['TurboEmulsore','Miscelatore'].includes(m.type);
export function stationTurnTarget(evidence,machineId,machine){
 const frozen=evidence.baseline?.stationObjectives?.find(x=>Number(x.machineId)===Number(machineId));
 const rate=numeric(machine?.gainPerShift??machine?.gainPerWork??frozen?.objectivePerShift??frozen?.objectivePerWork);
 return {rate,...formulaObjectiveBasis(evidence,machineId)};
}
export function pieceMarginRates(settings){
 return {filling:numeric(settings?.pieceMargins?.filling===undefined?0:settings.pieceMargins.filling),cartoning:numeric(settings?.pieceMargins?.cartoning===undefined?0:settings.pieceMargins.cartoning)};
}
export function fillingPolicyContext(policy,history){
 return {policy:policy?{id:policy.id,effective_from:policy.effective_from,settings:{laborHourly:policy.settings.laborHourly,laborRules:policy.settings.laborRules,pieceMargins:policy.settings.pieceMargins}}:null,history};
}
