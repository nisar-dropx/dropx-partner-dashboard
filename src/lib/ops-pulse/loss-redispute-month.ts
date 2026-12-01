/** Source months are already permission-scoped by the workspace loader. */
export function latestNlLossMonth(rows: {month:string;report?:string}[], windows:{month:string}[]) {
 const valid=(month:string)=>/^\d{4}-(0[1-9]|1[0-2])$/.test(month);
 const source=rows.filter(r=>r.report==='nl'&&valid(r.month)).map(r=>r.month);
 return (source.length?source:windows.map(w=>w.month).filter(valid)).sort().at(-1)||'';
}
export function initialRedisputeMonths(latest:string, explicit:string|null) {
 if(explicit==='all')return [];
 return explicit&&/^\d{4}-(0[1-9]|1[0-2])$/.test(explicit)?[explicit]:latest?[latest]:[];
}
