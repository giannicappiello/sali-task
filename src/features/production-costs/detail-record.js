// Keep the modal on the latest report snapshot while preserving the selected tab
// and any form draft. A background refresh must not leave its summary frozen.
export function currentDetailRecord(selected,records) {
 if(!selected)return null;
 return records.find(r=>String(r.id)===String(selected.id))||selected;
}
