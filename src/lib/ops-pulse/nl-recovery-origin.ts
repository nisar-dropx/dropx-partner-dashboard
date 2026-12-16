/** Compare each shipment's own loss month to its effective NL cycle, even across multiple cycles. */
type Row = {month:string; recoveryMonth?:string|null; redispute?:boolean|{recovery_cycle_month?:string|null}|null};
export function recoveryOrigin(row: Row) {
  const cycle=row.recoveryMonth || (typeof row.redispute==='object' && row.redispute?.recovery_cycle_month) || row.month;
  return cycle>row.month ? row.month : "current";
}

export function originBreakdown(rows: (Row & {amount:number;recoverable:boolean})[]) {
  const groups=new Map<string,{origin:string;count:number;paise:number;total:number}>();
  for(const row of rows){
    const origin=recoveryOrigin(row);
    const group=groups.get(origin)||{origin,count:0,paise:0,total:0};
    group.total++;
    if(row.recoverable){
      group.count++;
      group.paise+=Math.round(row.amount*100);
    }
    groups.set(origin,group);
  }
  return [...groups.values()].sort((a,b)=>b.origin.localeCompare(a.origin));
}
export function selectedOrigins(value?:string) {
  if(!value||value==='all')return [];
  return [...new Set(String(value).split(',').filter(s=>s==='current'||/^\d{4}-(0[1-9]|1[0-2])$/.test(s)))];
}
export function toggleOrigin(keys:string[],selection:string[],id:string) {
  const selected=selection.length?selection:keys;
  const next=selected.includes(id)?selected.filter(k=>k!==id):[...selected,id];
  return next.length===keys.length&&keys.every(k=>next.includes(k))?[]:next;
}
export function originLink(href:string,selected:string[]) {
  const [path,query]=href.split('?');
  const q=new URLSearchParams(query);
  if(selected.length)q.set('origin',selected.join(','));
  else q.delete('origin');
  return path+'?'+q;
}
