export const workedImportDecisions=['Confirm mapped associate worked','Mark absent','Assign actual worker','Reopen saved update'] as const;
export function workedImportEntries(edits:any[]) {
 const selected=edits.filter(e=>e.decision);
 if(!selected.length||selected.length>200)throw Error('Choose 1–200 day updates. Leave other decisions blank.');
 const seen=new Set<string>();
 return selected.map((e,i)=>{
  const r=e.record,fail=(message:string):never=>{throw Error(`Row ${i+1} (${r?.date||'unknown date'}): ${message}`);};
  if(!r?.workerId||!r.stationId||!/^\d{4}-\d{2}-\d{2}$/.test(r.date))return fail('Download a fresh template.');
  if(r.lockReason)return fail(r.lockReason);
  if(typeof e.reason!=='string'||e.reason.trim().length<3||e.reason.length>1800)return fail('Enter a verification note (3–1800 characters).');
  const code=workedImportDecisions.indexOf(e.decision);
  if(code<0)return fail('Choose a decision from the dropdown.');
  let target=r,decision=['confirmed_work','not_worked','worked','reopened'][code];
  if(code===2){
   target=r.candidates.find((c:any)=>c.label===e.person);
   if(!target)return fail('Select an eligible actual worker from this date’s dropdown.');
   if(target.workerId===r.workerId)decision='confirmed_work';
   else if(!['Yes','No'].includes(e.ownerWorked))return fail('Choose whether the mapped associate also worked.');
  }
  const key=target.workerId+'|'+r.date;if(seen.has(key))return fail('This actual worker/date is selected twice. Combine the work in individual review.');seen.add(key);
  const sources=decision==='worked'?(r.sources||[]).filter((s:any)=>s.remaining>0).map((s:any)=>({id:s.id,counts:s.counts,ownerWorked:e.ownerWorked==='Yes'})):[];
  if(decision==='worked'&&!sources.length)return fail('No unassigned deliveries remain. Refresh the case.');
  return {workerId:target.workerId,stationId:target.stationId,date:r.date,version:target.version,decision,reason:e.reason.trim(),shares:[],sources};
 });
}
