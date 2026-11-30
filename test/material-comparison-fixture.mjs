export const fixture=()=>{
 const packaging=[{code:"PK-BOX",description:"Imballo di prova",quantity:415,unit:"PZ",unitCost:.3},{code:"PK-BOTTLE",description:"Flacone di prova",quantity:5000,unit:"PZ",unitCost:.28},{code:"PK-CAP",description:"Capsula di prova",quantity:5000,unit:"PZ",unitCost:.0354},{code:"PK-LABEL",description:"Etichetta di prova",quantity:5000,unit:"PZ",unitCost:.04}];
 return {id:1,orderNumber:"TEST-ORDER",articleName:"Prodotto di prova 500ml",quantity:5000,unit:"PZ",date:"2026-11-27",
  baseline:{materialsComplete:true,materials:[{code:"MP1",description:"Materie prime valorizzate (fixture)",quantity:2500,unit:"KG",unitCost:.624416},{code:"RAW-WATER",description:"Acqua",quantity:100,unit:"KG",unitCost:null}],packaging},
  historicalPackaging:{bulkCode:"TEST-BULK",packaging},
  historicalMaterials:[{code:"MP1",quantity:2500,unit:"KG",currentUnitCost:.624416,lot:"MP-A",withdrawnAt:"2026-11-27"},...packaging.map(m=>({...m,currentUnitCost:m.unitCost,lot:"PK-A",withdrawnAt:"2026-11-27"}))],
  historicalProductConsumption:[{code:"TEST-BULK",kind:"Bulk",quantity:0,currentUnitCost:.65,consumedAt:"2026-11-27"},...packaging.map(m=>({...m,kind:"Packaging",quantity:0,currentUnitCost:m.unitCost,consumedAt:"2026-11-27"}))],
  works:[{id:1,phase:"Semilavorato",state:"Terminato",machineId:7,goodQuantity:2600,personnel:[]},{id:2,phase:"Confezionamento",state:"Terminato",machineId:15,goodQuantity:5099,personnel:[]}]};
};
