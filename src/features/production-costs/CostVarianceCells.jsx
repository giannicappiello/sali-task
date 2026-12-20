import {costVariance,costVariancePercent} from './cost-engine.js';
import {signedMoney,signedPercent} from './client';
export default function CostVarianceCells({planned,actual,partial=false}){
 const value=costVariance(actual,planned);
 return <><td><span className={value>0?'pc-balance-positive':value<0?'pc-balance-negative':undefined}>{signedMoney(value)}</span>{partial&&value!=null&&<small className="pc-partial">Parziale</small>}</td><td>{signedPercent(costVariancePercent(actual,planned))}</td></>;
}
