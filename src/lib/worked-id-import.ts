export const workedImportDecisions=['Confirm mapped associate worked','Mark absent','Assign actual worker','Reopen saved update'] as const;
export const punchImportDecisions=['Worked using another ID','Mark absent','Confirm mapped associate worked','Reopen saved update'] as const;
export const workedImportOptions=(scope:string)=>scope==='exceptions'?punchImportDecisions:workedImportDecisions;

function uniqueChoice(options:any[],label:string) {
 const matches=options?.filter(option=>option.label===label);
 return matches?.length===1?matches[0]:undefined;
}

function validReport(s:any,r:any) {
 const keys=Object.keys(s?.counts||{});
 return !!(s?.id&&s.ownerId&&s.client&&s.providerId&&s.date===r.date&&s.stationId===r.stationId&&
  s.counts?.total_delivery>0&&keys.length===Object.keys(s.remaining||{}).length&&
  keys.every(k=>Number.isSafeInteger(s.counts[k])&&Number.isSafeInteger(s.remaining[k])&&
    s.remaining[k]>=0&&s.remaining[k]<=s.counts[k]));
}

function sameReport(before:any,after:any,r:any) {
 return validReport(before,r)&&validReport(after,r)&&
  before.id===after.id&&before.ownerId===after.ownerId&&before.providerId===after.providerId&&before.client===after.client&&
  Object.keys(before.counts).length===Object.keys(after.counts).length&&
  Object.keys(before.counts).every(k=>before.counts[k]===after.counts[k]&&before.remaining[k]===after.remaining[k]);
}

// Match a selection against fresh data on upload, preview and apply. A name
// or dropdown label alone cannot identify a payment recipient or shipment.
export function refreshWorkedImportEdits(edits:any[],rows:any[]) {
 const key=(r:any)=>[r.workerId,r.stationId,r.date].join('|');
 const byDay=new Map(rows.map(r=>[key(r),r]));
 return edits.map(edit=>{
  const old=edit.record,current=byDay.get(key(old));
  const fail=(what:string):never=>{throw Error(`${old.dropxId||'Associate'} · ${old.date}: ${what}. Download a fresh template before updating.`);};
  if(!current||old.version!==current.version||old.decision!==current.decision||
     (old.scope||'delivery_without_punch')!==current.scope)fail('This decision changed');
  if(old.punches!==current.punches||old.deliveries!==current.deliveries||
     old.cReturn!==current.cReturn||old.mfn!==current.mfn)fail('The attendance or shipment totals changed');
  if(edit.decision==='Worked using another ID') {
   const before=uniqueChoice(old.alternativeSources,edit.person),after=uniqueChoice(current.alternativeSources,edit.person);
   if(!sameReport(before,after,current))fail('The selected ID, owner, report or remaining work could not be verified');
  } else if(edit.decision==='Assign actual worker') {
   const before=uniqueChoice(old.candidates,edit.person),after=uniqueChoice(current.candidates,edit.person);
   if(!before||!after||before.workerId!==after.workerId||before.stationId!==after.stationId||before.version!==after.version)
    fail('The actual worker, pay station or saved decision changed');
   const reports=new Map((old.sources||[]).map((s:any)=>[s.id,s]));
   if(reports.size!==old.sources?.length||reports.size!==current.sources?.length||
      current.sources.some((s:any)=>!sameReport(reports.get(s.id),s,current)))
    fail('The report, owner or remaining work could not be verified');
  }
  return {...edit,record:current};
 });
}

export function workedImportEntries(edits:any[]) {
 const selected=edits.filter(e=>e.decision);
 if(!selected.length||selected.length>200)throw Error('Choose 1–200 day updates. Leave other decisions blank.');
 const seen=new Set<string>();
 return selected.map((e,i)=>{
  const r=e.record,fail=(message:string):never=>{throw Error(`Update ${i+1} (${[r?.dropxId,r?.date||'unknown date'].filter(Boolean).join(' · ')}): ${message}`);};
  if(!r?.workerId||!r.stationId||!/^\d{4}-\d{2}-\d{2}$/.test(r.date))return fail('Download a fresh template.');
  if(r.lockReason)return fail(r.lockReason);
  if(r.reviewElsewhere)return fail(`This day was reviewed at ${r.reviewElsewhere}. Open that station to amend it.`);
  // A day save replaces the recipient's complete share set. The spreadsheet
  // only supports one alternative ID and cannot safely edit a saved split.
  if(r.decision==='worked')return fail('This day already has an ID allocation. Use individual review to check or reopen its shares.');
  if(typeof e.reason!=='string'||e.reason.trim().length<3||e.reason.length>1800)return fail('Enter a verification note (3–1800 characters).');
  if(r.scope==='exceptions'){
   if(!punchImportDecisions.includes(e.decision))return fail('Choose a decision from the dropdown.');
   const key=r.workerId+'|'+r.date;if(seen.has(key))return fail('This associate/date is selected twice. Keep one row for that day.');seen.add(key);
   const decision=e.decision==='Worked using another ID'?'worked':e.decision==='Mark absent'?'not_worked':e.decision==='Reopen saved update'?'reopened':'confirmed_work';
   if(decision==='confirmed_work'&&!(r.deliveries>0))return fail('No own-ID deliveries are recorded. Use the individual review to verify the work before changing attendance.');
   if(['not_worked','confirmed_work'].includes(decision)&&r.bulkPeriods?.length)return fail('This day has an uploaded attendance total. Open individual review to choose its day-count adjustment.');
   const shares=[];
   if(decision==='worked'){
    const source=uniqueChoice(r.alternativeSources,e.person);
    if(!source)return fail('Select a uniquely identified provider ID from this date’s dropdown. Refresh if the ID appears twice.');
    if(!['Yes','No'].includes(e.ownerWorked))return fail('Choose whether the ID owner also worked.');
    if(!validReport(source,r)||source.ownerId===r.workerId)return fail('The selected ID or owner could not be verified. Download a fresh template.');
    if(!(source.remaining.total_delivery>0))return fail('No unassigned deliveries remain on this ID. Refresh the case.');
    shares.push({source_shipment_id:source.id,source_counts:source.counts,quantities:source.remaining,owner_worked:e.ownerWorked==='Yes',
     expected_owner:source.ownerId,expected_report_station:source.stationId,expected_provider:source.providerId,expected_client:source.client});
   }
   return {workerId:r.workerId,stationId:r.stationId,date:r.date,version:r.version,decision,reason:e.reason.trim(),shares,sources:[]};
  }
  const code=workedImportDecisions.indexOf(e.decision);
  if(code<0)return fail('Choose a decision from the dropdown.');
  let target=r,decision=['confirmed_work','not_worked','worked','reopened'][code];
  if(code===2){
   target=uniqueChoice(r.candidates,e.person);
   if(!target)return fail('Select an eligible actual worker from this date’s dropdown.');
   if(target.workerId===r.workerId)decision='confirmed_work';
   else if(!['Yes','No'].includes(e.ownerWorked))return fail('Choose whether the mapped associate also worked.');
  }
  const key=target.workerId+'|'+r.date;if(seen.has(key))return fail('This actual worker/date is selected twice. Combine the work in individual review.');seen.add(key);
  if(decision==='worked'&&r.sources?.some((s:any)=>!validReport(s,r)||s.ownerId!==r.workerId))
   return fail('The dated report or owner could not be verified. Download a fresh template.');
  const sources=decision==='worked'?(r.sources||[]).filter((s:any)=>s.remaining.total_delivery>0)
   .map((s:any)=>({id:s.id,counts:s.counts,expectedOwner:s.ownerId,available:s.remaining,ownerWorked:e.ownerWorked==='Yes'})):[];
  if(decision==='worked'&&!sources.length)return fail('No unassigned deliveries remain. Refresh the case.');
  return {workerId:target.workerId,stationId:target.stationId,date:r.date,version:target.version,decision,reason:e.reason.trim(),shares:[],sources};
 });
}
