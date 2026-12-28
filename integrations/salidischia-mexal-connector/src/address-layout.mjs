const fail=message=>{throw Error(message);};

// Keep the established layout for existing orders. When the delivery notes
// alone exceed their two verified fields, use the spare address-line space
// and retain every remaining word in the notes; never shorten the source.
export function layoutAddress(address,limit){
 const full=[address.address_1,address.address_2].filter(Boolean).join(', ');
 if(!limit||full.length<=limit)return {address,notes:[],overflow:''};
 let street=address.address_1,overflow=address.address_2;
 if(street.length>limit||overflow.length>64){
  const cut=full.lastIndexOf(' ',limit);
  if(cut<=0)fail('Indirizzo non suddivisibile nei campi Mexal senza perdere dati.');
  street=full.slice(0,cut);overflow=full.slice(cut+1);
 }
 if(street.length>limit||overflow.length>64)fail('Indirizzo troppo lungo per i campi Mexal verificati.');
 const chunks=overflow.match(/.{1,32}/gu)||[];
 return {address:{...address,address_1:street,address_2:''},notes:chunks.map((part,i)=>[i+1,`SDI:${part}`]),overflow};
}
