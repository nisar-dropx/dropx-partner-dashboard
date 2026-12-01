export type FinalOutcome = {action:'won'|'lost';note:string;outcome_on:string;recovery_month:string;tt_reference:string;response_attachment_id?:string};
export function finalOutcomeError(value:FinalOutcome, today=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'})) {
 if(!['won','lost'].includes(value.action))return 'Choose Recoverable or Non-recoverable.';
 if(value.response_attachment_id&&!/^[0-9a-f-]{36}$/i.test(value.response_attachment_id))return 'Invalid response attachment.';
 if((value.note.trim().length<10&&!(value.response_attachment_id&&!value.note.trim()))||value.note.length>4000)return 'Enter the final Amazon response / reason (10–4000 characters).';
 if(value.tt_reference && (value.tt_reference.trim().length<3||value.tt_reference.length>160))return 'Ticket ID must be 3–160 characters when supplied.';
 if(!/^\d{4}-\d{2}-\d{2}$/.test(value.outcome_on)||!Number.isFinite(Date.parse(value.outcome_on))||new Date(value.outcome_on).toISOString().slice(0,10)!==value.outcome_on||value.outcome_on>today)return 'Enter a valid final response date, not in the future.';
 const max=`${Number(today.slice(0,4))+1}${today.slice(4,7)}`;
 if(value.action==='lost'&&value.recovery_month&&(!/^\d{4}-(0[1-9]|1[0-2])$/.test(value.recovery_month)||value.recovery_month>max))return 'Use a valid eligible recovery month, or leave blank for automatic selection.';
 return '';
}
export const FINAL_OUTCOME_COLUMNS=['Loss month','Shipment ID','Final outcome','Amazon response date','Final response / reason'];
const LEGACY_COLUMNS=['Loss month','Shipment ID','LSC ticket ID','Final outcome','Amazon response date','Recovery month','Final response / reason'];
export function parseFinalOutcomeRows(rows:unknown[][]) {
 if(rows.length<2||rows.length>101)throw Error('Upload 1–100 shipments per file.');
 const legacy=LEGACY_COLUMNS.every((h,i)=>String(rows[0]?.[i]||'').trim()===h);
 if(!legacy&&FINAL_OUTCOME_COLUMNS.some((h,i)=>String(rows[0]?.[i]||'').trim()!==h))throw Error('Use the final-outcome template columns.');
 const seen=new Set<string>();
 return rows.slice(1).map((row,i)=>{
  const values=row.map(v=>String(v??'').trim());
  const [month,tid,tt_reference,outcome,outcome_on,recovery_month,note]=legacy?values:[values[0],values[1],'',values[2],values[3],'',values[4]];
  const action=outcome?.toLowerCase()==='recoverable'?'lost':outcome?.toLowerCase()==='non-recoverable'?'won':'';
  const details={action,note:note||'',outcome_on:outcome_on||'',recovery_month:recovery_month||'',tt_reference:tt_reference||''} as FinalOutcome;
  const key=`${month}|${tid}`;
  const inputError= !/^\d{4}-(0[1-9]|1[0-2])$/.test(month||'')||!tid?'Enter loss month and Shipment ID.':seen.has(key)?'Duplicate shipment in the same loss month.':'';
  const error=inputError||finalOutcomeError(details);
  seen.add(key);return {month:month||'',tid:tid||'',...details,inputError,error:error?`Row ${i+2}: ${error}`:''};
 });
}
