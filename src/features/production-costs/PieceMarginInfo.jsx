import {pieceMarginInformation} from './piece-margin-info.js';
export default function PieceMarginInfo({data}){
 return pieceMarginInformation(data).map(line=><p key={line}>{line}</p>);
}
