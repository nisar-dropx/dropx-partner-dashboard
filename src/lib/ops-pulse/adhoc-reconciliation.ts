import { deliveryModeEffect, deliveryPayoutStations, paidAdhocDays, type AdhocPaidDay } from '../adhoc-paid-days.ts';
import { adhocPaidDayKey } from '../adhoc-da-identity.ts';
import { facetRows } from '../dependent-filters.ts';

export const performerLabels: Record<string, string> = {
  bike_da: 'Separate DA delivered', van_driver: 'Van driver delivered',
  existing_odcd: 'Existing ODCD DA delivered', standalone_odcd: 'Standalone ODCD',
  legacy: 'Legacy ad hoc DA', unrecorded: 'Not recorded'
};
export const effectLabels: Record<string, string> = { none: 'Retain normal DA pay', full_day: 'Exclude full day', base_only: 'Exclude rent/base only' };
export type AdhocAuditPayment = AdhocPaidDay & {
  adhoc_reason_key?: string | null; adhoc_vehicle_snapshot?: Record<string,any> | null;
  id: string; work_date: string | null; adhoc_deployment_date?: string | null; payment_head_id: string | null;
  amount: number | string | null; amount_requested: number | string | null; amount_approved: number | string | null;
  bank_paid_amount?: number | string | null; bank_status?: string | null;
  adhoc_workforce_id?: string | null; adhoc_da_name?: string | null; delivery_performer_name?: string | null;
  source_system?: string | null; adhoc_adjustment_id?: string | null;
  created_at: string; updated_at: string; processed_at?: string | null; paid_at?: string | null; remarks?: string | null;
};
export type AuditStation = { id: string; station_code: string; region?: string | null; cluster?: string | null; station_name?: string | null };
export type AuditPublication = { id: string; workforce_id: string; station_id: string; period_start: string; period_end: string; published_at: string; daily: unknown };
export type AuditAbsence = { workforce_id: string; work_date: string; request_no?: string | null };
export type AuditRow = {
  id: string; updatedAt: string; correctable: boolean; reason: string; vehicle: string; vendor: string; review: string; reviewAt: string; effect: string; request: string; date: string; month: string; station: string; region: string; cluster: string; head: string;
  mode: string; provider: string; providerId: string; da: string; dropxId: string; workforceId: string;
  status: string; bankStatus: string; requested: number | null; amount: number | null; settled: number | null;
  treatment: string; applied: string; related: string; payoutStations: string; attention: string; notes: string;
  published: string; publishedAmount: number | null; publishedAt: string; createdAt: string; processedAt: string; remarks: string;
};
const numberOrNull = (value: unknown) => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
const object = (v: unknown): Record<string, any> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {};
export function auditWorkDate(p: AdhocAuditPayment) { return p.delivery_work_date || p.adhoc_work_date || p.adhoc_deployment_date || p.work_date || ''; }
export function validAuditDates(from: string, to: string) {
  const date = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s;
  return date(from) && date(to) && from <= to && (Date.parse(to)-Date.parse(from))/86400000 <= 366;
}
export function buildAdhocAudit(input: {
  payments: AdhocAuditPayment[]; stations: AuditStation[]; heads: { id: string; name: string }[];
  workers: { id: string; full_name: string; dropx_id: string }[];
  reasons?: {reason_key:string;label:string}[];
  reviews?: {request_id:string;effect:string;reason:string;created_at:string}[];
  corrections?: {request_id:string;original_mode:string;reason:string;created_at:string}[];
  publications: AuditPublication[]; absences: AuditAbsence[]; reviewedAbsences: AuditAbsence[];
}) {
  const stations = new Map(input.stations.map(s=>[s.id,s]));
  const heads = new Map(input.heads.map(h=>[h.id,h.name]));
  const workers = new Map(input.workers.map(w=>[w.id,w]));
  const malformed = new Set<string>();
  const valid = input.payments.filter(p=>{
    if (!p.delivery_identity_confirmed) return true;
    const expected = deliveryModeEffect(p.delivery_performer_mode);
    const okay = p.adhoc_finance_payout_effect != null || (expected !== null && expected === p.adhoc_payout_effect);
    if (!okay) malformed.add(p.id);
    return okay;
  });
  const paid = paidAdhocDays(valid);
  const absent = new Map(input.absences.map(a=>[`${a.workforce_id}|${a.work_date}`,a.request_no || 'Driver replacement']));
  const reviewed = new Set(input.reviewedAbsences.map(a=>`${a.workforce_id}|${a.work_date}`));
  const publications = new Map<string, AuditPublication[]>();
  for (const p of input.publications) {
    const key = `${p.workforce_id}|${p.station_id}`;
    const values = publications.get(key) || []; values.push(p); publications.set(key,values);
  }
  for (const rows of publications.values()) rows.sort((a,b)=>b.published_at.localeCompare(a.published_at)||b.id.localeCompare(a.id));
  return input.payments.filter(p=>stations.has(p.location_id)).map((p): AuditRow=>{
    const station=stations.get(p.location_id)!; const date=auditWorkDate(p);
    const workerId=p.delivery_performer_workforce_id || p.adhoc_workforce_id || '';
    const worker=workers.get(workerId); const providerId=p.delivery_provider_employee_id || p.adhoc_provider_employee_id || '';
    const scope=deliveryPayoutStations(p).filter(id=>stations.has(id));
    const mode=p.delivery_performer_mode || (p.source_system === 'OPS_ADHOC_DA' ? 'legacy' : 'unrecorded');
    const effect=p.adhoc_finance_payout_effect ?? (p.delivery_identity_confirmed ? p.adhoc_payout_effect : p.adhoc_payout_policy === 'work_day' ? 'full_day' : 'none');
    const legacyRecovery=!p.delivery_identity_confirmed && p.adhoc_payout_policy==='cash_recovery' && p.source_system==='OPS_ADHOC_DA';
    const treatment=legacyRecovery?'Legacy cash recovery':effectLabels[String(effect)] || 'Not recorded';
    const isPaid=['paid','processed'].includes(p.status.toLowerCase());
    const requestEffect=effect && effect!=='none' ? (isPaid?effectLabels[effect]:'Not active · awaiting payment') : 'No exclusion from this request';
    const dayEffects=scope.flatMap(id=>{
      const found=providerId && p.adhoc_client ? paid.get(adhocPaidDayKey(id,p.adhoc_client,providerId,date)):undefined;
      return found?[`${stations.get(id)!.station_code}: ${effectLabels[found.effect]} · ${found.requestNo}`]:[];
    });
    const notes:string[]=[]; const flags:string[]=[];
    const correction=input.corrections?.find(c=>c.request_id===p.id);
    const review=input.reviews?.filter(r=>r.request_id===p.id).sort((a,b)=>b.created_at.localeCompare(a.created_at))[0];
    if(review) notes.push(`Finance reviewed ${review.created_at}: ${review.reason}`);
    if(correction) notes.push(`Corrected from ${performerLabels[correction.original_mode]||correction.original_mode} on ${correction.created_at}: ${correction.reason}`);
    if (!review && !correction && mode==='van_driver' && /separate.*DA/i.test(heads.get(p.payment_head_id||'')||'')) { flags.push('Head / performer differ'); notes.push('The payment head says separate DA, but the saved performer is van driver: full-day exclusion applies. Confirm the actual performer before any correction.'); }
    if (malformed.has(p.id)) { flags.push('Selection mismatch'); notes.push('Saved delivery option and exclusion rule disagree; payout calculation requires correction.'); }
    const absenceKey=`${workerId}|${date}`;
    if (reviewed.has(absenceKey)) { flags.push('Reviewed absence'); notes.push('Worked ID review marks the mapped ID owner absent, including an alternative-worker allocation. Separate DA selection does not reverse that review.'); }
    if (absent.has(absenceKey)) { flags.push('Driver replacement absence'); notes.push(`Driver replacement absence: ${absent.get(absenceKey)}.`); }
    if (dayEffects.some(s=>!s.endsWith(`· ${p.request_no}`))) { flags.push('Other ad hoc exclusion'); notes.push('Another paid request affects this same provider ID/date.'); }
    if (!providerId && !workerId) { flags.push('ID not recorded'); notes.push('Historical request has no captured DA identity; do not infer an exclusion.'); }
    const evidence:string[]=[]; const amounts:number[]=[]; const dates:string[]=[];
    let unpublished=0; let stale=false;
    for (const id of scope) {
      const publication=(publications.get(`${workerId}|${id}`)||[]).find(row=>row.period_start<=date&&row.period_end>=date);
      const days=Array.isArray(publication?.daily)?publication!.daily.filter(d=>object(d).date===date):[];
      if (!publication || !days.length) { unpublished++; continue; }
      dates.push(publication.published_at);
      const labels=new Set<string>();
      for (const raw of days) {
        const day=object(raw); const lines=Array.isArray(day.lines)?day.lines.map(object):[];
        const amount=numberOrNull(day.baseAmount); if(amount!==null) amounts.push(amount);
        if(lines.some(l=>l.code==='ADHOC_PAID_DAY')) labels.add('Full day excluded');
        else if(lines.some(l=>l.code==='ADHOC_BASE_EXCLUDED')) labels.add('Rent/base excluded');
        else if(/absent/i.test(String(day.attendanceSource))) labels.add('Absent');
        else labels.add(amount===0?'Zero earnings · inspect breakup':'No ad hoc exclusion marker');
      }
      evidence.push(`${stations.get(id)!.station_code}: ${[...labels].join(', ')}`);
      if(p.processed_at && p.processed_at>publication.published_at && effect!=='none') stale=true;
      if(mode==='bike_da' && [...labels].some(l=>/excluded/.test(l))) { flags.push('Published exclusion to check'); notes.push('Published payout contains an exclusion marker; compare its source request and publication time.'); }
    }
    if(stale) { flags.push('Publication predates payment'); notes.push('Latest publication predates the ad hoc processing date; refresh through the normal payout workflow.'); }
    if(unpublished) notes.push(`${unpublished} linked station(s) have no published daily line for this date.`);
    if(legacyRecovery) notes.push(p.adhoc_adjustment_id?`Legacy cash deduction reference: ${p.adhoc_adjustment_id}`:'Legacy recovery has no linked adjustment recorded.');
    return {id:p.id,updatedAt:p.updated_at,correctable:Boolean(workerId&&date&&!p.adhoc_adjustment_id&&(p.delivery_identity_confirmed||(p.source_system==='OPS_ADHOC_DA'&&['work_day','retain_pay'].includes(p.adhoc_payout_policy||'')))&&['approved','processed','paid'].includes(p.status.toLowerCase())),reason:input.reasons?.find(r=>r.reason_key===p.adhoc_reason_key)?.label||p.adhoc_reason_key?.replaceAll('_',' ')||'Not recorded',vehicle:String(p.adhoc_vehicle_snapshot?.number||p.adhoc_vehicle_snapshot?.vehicle_number||''),vendor:String(p.adhoc_vehicle_snapshot?.partner||''),review:review||correction?'Reviewed':'Pending review',reviewAt:review?.created_at||correction?.created_at||'',effect:effect||'none',request:p.request_no,date,month:date.slice(0,7),station:station.station_code,region:station.region||'Unassigned',cluster:station.cluster||'Unassigned',head:heads.get(p.payment_head_id||'')||'Unspecified',
      mode:performerLabels[mode]||mode,provider:p.adhoc_client||'Unrecorded',providerId,da:p.delivery_performer_name||p.adhoc_da_name||worker?.full_name||'Not recorded',dropxId:worker?.dropx_id||'',workforceId:workerId,
      status:p.status,bankStatus:p.bank_status||'Unrecorded',requested:numberOrNull(p.amount_requested),amount:numberOrNull(p.amount??p.amount_approved),settled:numberOrNull(p.bank_paid_amount),
      treatment,applied:malformed.has(p.id)?'Selection mismatch':legacyRecovery?'Cash recovery · see reference':requestEffect,
      related:[...dayEffects,...(reviewed.has(absenceKey)?['Worked ID absence']:[]),...(absent.has(absenceKey)?[`Driver absence · ${absent.get(absenceKey)}`]:[])].join('; ')||'No separate exclusion found',
      payoutStations:scope.map(id=>stations.get(id)!.station_code).join(', '),attention:[...new Set(flags)].join('; ')||'No exception found',notes:notes.join(' '),
      published:evidence.join('; ')||'Not published',publishedAmount:amounts.length?Math.round(amounts.reduce((a,b)=>a+b,0)*100)/100:null,publishedAt:dates.sort().at(-1)||'',createdAt:p.created_at,processedAt:p.processed_at||p.paid_at||'',remarks:p.remarks||''};
  });
}
export const auditDimensions = ['region','cluster','station','head','mode','daIdentity','provider','status','bankStatus','treatment','applied','attention','reason','review'] as const;
export type AuditDimension=typeof auditDimensions[number];
export type AuditFilters=Partial<Record<AuditDimension,string[]>>;
export function auditDaIdentity(row: AuditRow) {
  return [row.da, row.dropxId, row.providerId ? `${row.provider}: ${row.providerId}` : row.workforceId].filter(Boolean).join(' · ');
}
export function filterAdhocAudit(rows: AuditRow[], filters: AuditFilters, search='') {
  const dimensions=Object.fromEntries(auditDimensions.map(k=>[k,{selected:filters[k]||[],values:(r:AuditRow)=>k==='attention'?r.attention.split('; '):k==='daIdentity'?auditDaIdentity(r):r[k]}])) as Record<AuditDimension,{selected:string[];values:(r:AuditRow)=>string|string[]}>;
  const needle=search.trim().toLowerCase();
  return facetRows(rows,dimensions,r=>!needle||[r.request,r.providerId,r.da,r.dropxId,r.station,r.notes,r.remarks].join(' ').toLowerCase().includes(needle));
}
export function adhocAuditExport(rows: AuditRow[]) {
  return rows.map(r=>({'Work date':r.date,'Month':r.month,'Region':r.region,'Cluster / AOM':r.cluster,'Station':r.station,'Request ID':r.request,'Payment head':r.head,'Deployment reason':r.reason,'Vehicle':r.vehicle,'Vendor / partner':r.vendor,'Finance review':r.review,'Reviewed at':r.reviewAt,'Delivery performer':r.mode,'Provider':r.provider,'ID used':r.providerId,'DA name':r.da,'DropX ID':r.dropxId,'Requested amount':r.requested,'Expense amount':r.amount,'Bank paid amount (recorded)':r.settled,'Payment status':r.status,'Bank status':r.bankStatus,'Selected treatment':r.treatment,'This request effect now':r.applied,'Linked payout stations':r.payoutStations,'Other / effective day exclusion sources':r.related,'Latest publication evidence':r.published,'Published daily earnings (not additive)':r.publishedAmount,'Published at':r.publishedAt,'Attention':r.attention,'Explanation':r.notes,'Created at':r.createdAt,'Processed / paid at':r.processedAt,'Remarks':r.remarks}));
}
export function adhocAuditSummary(rows:AuditRow[]) {
  const groups=new Map<string,{Station:string;Month:string;Requests:number;'Expense amount':number;'Full-day exclusions':number;'Base-only exclusions':number;'Retain DA pay':number;'Need checking':number}>();
  for(const r of rows){const key=`${r.station}|${r.month}`;const g=groups.get(key)||{Station:r.station,Month:r.month,Requests:0,'Expense amount':0,'Full-day exclusions':0,'Base-only exclusions':0,'Retain DA pay':0,'Need checking':0};g.Requests++;g['Expense amount']+=r.amount||0;if(r.applied==='Exclude full day')g['Full-day exclusions']++;if(r.applied==='Exclude rent/base only')g['Base-only exclusions']++;if(r.treatment==='Retain normal DA pay')g['Retain DA pay']++;if(r.attention!=='No exception found')g['Need checking']++;groups.set(key,g);}
  return [...groups.values()].map(g=>({...g,'Expense amount':Math.round(g['Expense amount']*100)/100}));
}
