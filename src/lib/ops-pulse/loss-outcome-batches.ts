type Identity={month:string;case_key:string};
export type OutcomeBatchResult<W extends Identity> = Identity & {ok:boolean;window?:W;error?:string};
/** Stop on an ambiguous response: it may have saved, so never automatically retry it. */
export async function submitOutcomeBatches<T extends Identity,W extends Identity>(rows:T[],send:(rows:T[])=>Promise<{results:OutcomeBatchResult<W>[];payroll_sync?:{message?:string}}>,onSaved:(windows:W[])=>void) {
 const results:OutcomeBatchResult<W>[]=[],messages=new Set<string>();
 for(let offset=0;offset<rows.length;offset+=100){
  const batch=rows.slice(offset,offset+100);
  try {
   const body=await send(batch);
   const expected=new Set(batch.map(r=>`${r.month}|${r.case_key}`));
   if(!Array.isArray(body.results)||body.results.length!==batch.length||new Set(body.results.map(r=>`${r.month}|${r.case_key}`)).size!==batch.length||body.results.some(r=>!expected.has(`${r.month}|${r.case_key}`)||(r.ok&&(!r.window||r.window.month!==r.month||r.window.case_key!==r.case_key))))throw Error('Saved status could not be confirmed.');
   results.push(...body.results);
   onSaved(body.results.flatMap(r=>r.ok&&r.window?[r.window]:[]));
   if(body.payroll_sync?.message)messages.add(body.payroll_sync.message);
  } catch(error) {
   const message=error instanceof Error?error.message:'Unable to confirm saved status.';
   results.push(...rows.slice(offset).map((r,i)=>({...r,ok:false,error:i<batch.length?`${message} Refresh before retrying; this batch may have saved.`:'Not submitted. Refresh before retrying.'})));
   break;
  }
 }
 return {results,messages:[...messages]};
}
