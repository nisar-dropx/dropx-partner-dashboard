export type FinalOutcome = {action:'won'|'lost';note:string;outcome_on:string;recovery_month:string;tt_reference:string;response_attachment_id?:string};
export function finalOutcomeError(value:FinalOutcome, today=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'})) {
 if(!['won','lost'].includes(value.action))return 'Choose Recoverable or Non-recoverable.';
 if(value.response_attachment_id&&!/^[0-9a-f-]{36}$/i.test(value.response_attachment_id))return 'Invalid response attachment.';
 if(value.note.trim().length<10||value.note.length>4000)return 'Enter the final Amazon response / reason (10–4000 characters).';
 if(value.tt_reference && (value.tt_reference.trim().length<3||value.tt_reference.length>160))return 'Ticket ID must be 3–160 characters when supplied.';
 if(!/^\d{4}-\d{2}-\d{2}$/.test(value.outcome_on)||!Number.isFinite(Date.parse(value.outcome_on))||new Date(value.outcome_on).toISOString().slice(0,10)!==value.outcome_on||value.outcome_on>today)return 'Enter a valid final response date, not in the future.';
 const max=`${Number(today.slice(0,4))+1}${today.slice(4,7)}`;
 if(value.action==='lost'&&value.recovery_month&&(!/^\d{4}-(0[1-9]|1[0-2])$/.test(value.recovery_month)||value.recovery_month>max))return 'Use a valid eligible recovery month, or leave blank for automatic selection.';
 return '';
}
export const FINAL_OUTCOME_COLUMNS=['Loss month','Shipment ID','Final outcome','Amazon response date','Final response / reason'];
export const STATION_OUTCOME_COLUMNS=['Station','Loss month','Shipment ID','Current status','Final outcome','Amazon response date','Final response / reason'];
export const REFERENCE_OUTCOME_COLUMNS=['Station','Loss month','Shipment ID','Current status','Shipment value (₹)','Loss reason','Final outcome','Amazon response date','Final response / reason'];
const LEGACY_COLUMNS=['Loss month','Shipment ID','LSC ticket ID','Final outcome','Amazon response date','Recovery month','Final response / reason'];
export function parseFinalOutcomeRows(rows:unknown[][]) {
 if(rows.length<2)throw Error('Include the template header and at least one shipment row.');
 if(rows.length>10001)throw Error('Upload up to 10,000 shipments per file.');
 const matches=(headers:string[])=>headers.every((h,i)=>String(rows[0]?.[i]||'').trim()===h);
 const referenceFormat=matches(REFERENCE_OUTCOME_COLUMNS),stationFormat=matches(STATION_OUTCOME_COLUMNS),legacy=matches(LEGACY_COLUMNS);
 if(!referenceFormat&&!stationFormat&&!legacy&&!matches(FINAL_OUTCOME_COLUMNS)){
  const header=rows[0].map(v=>String(v??'').trim());
  const score=(cols:string[])=>cols.reduce((sum,v,i)=>sum+Number(header[i]===v),0);
  const closest=[REFERENCE_OUTCOME_COLUMNS,STATION_OUTCOME_COLUMNS,LEGACY_COLUMNS,FINAL_OUTCOME_COLUMNS].sort((a,b)=>score(b)-score(a))[0];
  const col=closest.findIndex((v,i)=>header[i]!==v);
  throw Error(`Check template column ${String.fromCharCode(65+col)}1. Expected “${closest[col]}”, found “${header[col]?.slice(0,60)||'blank'}”. Download outcomes for the correct headers and order.`);
 }
 const seen=new Set<string>();
 const parsed=rows.slice(1).flatMap((row,i)=>{
  const values=row.map(v=>String(v??'').trim());
  const [month,tid,tt_reference,outcome,outcome_on,recovery_month,note]=referenceFormat?[values[1],values[2],'',values[6],values[7],'',values[8]]:stationFormat?[values[1],values[2],'',values[4],values[5],'',values[6]]:legacy?values:[values[0],values[1],'',values[2],values[3],'',values[4]];
  if(!outcome||/^(?:dispute\s+)?pending$/i.test(outcome))return []; // Blank outcomes deliberately leave the shipment unchanged.
  const action=outcome.toLowerCase()==='recoverable'?'lost':outcome.toLowerCase()==='non-recoverable'?'won':'';
  const details={action,note:note||'',outcome_on:outcome_on||'',recovery_month:recovery_month||'',tt_reference:tt_reference||''} as FinalOutcome;
  const key=`${month}|${tid}`;
  const inputError= !/^\d{4}-(0[1-9]|1[0-2])$/.test(month||'')||!tid?'Enter loss month and Shipment ID.':seen.has(key)?'Duplicate shipment in the same loss month.':!action?'Choose Recoverable or Non-recoverable.':'';
  const error=inputError||finalOutcomeError(details);
  seen.add(key);return [{sourceRow:i+2,rawOutcome:outcome,hasStation:referenceFormat||stationFormat,month:month||'',tid:tid||'',station:referenceFormat||stationFormat?values[0]||'':'',...details,inputError,error:error?`Row ${i+2}: ${error}`:''}];
 });
 if(!parsed.length)throw Error('No final outcomes entered. Blank and pending outcomes stay unchanged. Enter Recoverable or Non-recoverable to update a shipment.');
 return parsed;
}

/** Only a submitted response or a previously reviewed case can receive a final decision.
 * The transition also checks identity, period, saved evidence and row version under lock. */
export function outcomeStateError(w:{enabled:boolean;workflow_status?:string}) {
 if(!w.enabled) return 'This redispute is closed or disabled.';
 switch(w.workflow_status){
  case 'awaiting_review':
  case 'approved':
  case 'with_vendor': return '';
  case 'returned': return 'Wait for the corrected station response.';
  default: return 'Wait for the station to submit its evidence.';
 }
}

// Do not infer consent to reverse an existing decision from a workbook.
export function isLaterApproval(w:{enabled:boolean;workflow_status?:string;outcome_on?:string;recovery_month?:string},
  report:string|undefined, value:FinalOutcome,today:string) {
 return report==='nl' && !w.enabled && w.workflow_status==='lost' && !w.recovery_month &&
  !!w.outcome_on && value.action==='won' && value.outcome_on>w.outcome_on && value.outcome_on<=today;
}
