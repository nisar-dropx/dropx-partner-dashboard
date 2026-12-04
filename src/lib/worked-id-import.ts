export const workedImportDecisions=['Confirm mapped associate worked','Mark absent','Assign actual worker','Reopen saved update'] as const;
export const punchImportDecisions=['Worked using another ID','Mark absent','Confirm mapped associate worked','Reopen saved update'] as const;
export const workedImportOptions=(scope:string)=>scope==='exceptions'?punchImportDecisions:workedImportDecisions;
export function workedImportEntries(edits:any[]) {
 const selected=edits.filter(e=>e.decision);
 if(!selected.length||selected.length>200)throw Error('Choose 1–200 day updates. Leave other decisions blank.');
 const seen=new Set<string>();
 return selected.map((e,i)=>{
  const r=e.record,fail=(message:string):never=>{throw Error(`Update ${i+1} (${[r?.dropxId,r?.date||'unknown date'].filter(Boolean).join(' · ')}): ${message}`);};
  if(!r?.workerId||!r.stationId||!/^\d{4}-\d{2}-\d{2}$/.test(r.date))return fail('Download a fresh template.');
  if(r.lockReason)return fail(r.lockReason);
  if(r.reviewElsewhere)return fail(`This day was reviewed at ${r.reviewElsewhere}. Open that station to amend it.`);
  if(typeof e.reason!=='string'||e.reason.trim().length<3||e.reason.length>1800)return fail('Enter a verification note (3–1800 characters).');
  if(r.scope==='exceptions'){
   if(!punchImportDecisions.includes(e.decision))return fail('Choose a decision from the dropdown.');
   const key=r.workerId+'|'+r.date;if(seen.has(key))return fail('This associate/date is selected twice. Keep one row for that day.');seen.add(key);
   const decision=e.decision==='Worked using another ID'?'worked':e.decision==='Mark absent'?'not_worked':e.decision==='Reopen saved update'?'reopened':'confirmed_work';
   if(decision==='confirmed_work'&&!(r.deliveries>0))return fail('No own-ID deliveries are recorded. Use the individual review to verify the work before changing attendance.');
   if(['not_worked','confirmed_work'].includes(decision)&&r.bulkPeriods?.length)return fail('This day has an uploaded attendance total. Open individual review to choose its day-count adjustment.');
   const shares=[];
   if(decision==='worked'){
    const matches=r.alternativeSources?.filter((s:any)=>s.label===e.person)||[],source=matches[0];
    if(matches.length!==1)return fail('Select a uniquely identified provider ID from this date’s dropdown. Refresh if the ID appears twice.');
    if(!['Yes','No'].includes(e.ownerWorked))return fail('Choose whether the ID owner also worked.');
    if(!(source.remaining.total_delivery>0))return fail('No unassigned deliveries remain on this ID. Refresh the case.');
    shares.push({source_shipment_id:source.id,source_counts:source.counts,quantities:source.remaining,owner_worked:e.ownerWorked==='Yes'});
   }
   return {workerId:r.workerId,stationId:r.stationId,date:r.date,version:r.version,decision,reason:e.reason.trim(),shares,sources:[]};
  }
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
