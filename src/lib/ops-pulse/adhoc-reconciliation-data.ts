import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { readAllRows } from '../supabase-pagination';
import { loadPostgrestInFilterBatches } from '../postgrest-in-filter-batching';
import { auditWorkDate, buildAdhocAudit, validAuditDates, type AdhocAuditPayment, type AuditStation } from './adhoc-reconciliation';

export async function loadAdhocAudit(db: SupabaseClient, companyId: string, stations: AuditStation[], from: string, to: string) {
  if(!validAuditDates(from,to)) throw new Error('Choose a valid date range of up to 366 days.');
  if(!stations.length) return [];
  const heads=await readAllRows(db.from('payment_heads').select('id,name,code,delivery_identity_policy').eq('company_id',companyId).order('id'));
  if(heads.error) throw new Error('Payment heads could not be loaded.');
  const headIds=(heads.data||[]).filter(h=>['legacy_adhoc_da','paid_associate_day','van_execution'].includes(h.delivery_identity_policy)||/ad.?hoc/i.test(`${h.code} ${h.name}`)).map(h=>h.id);
  const allDates=`and(delivery_work_date.gte.${from},delivery_work_date.lte.${to}),and(adhoc_work_date.gte.${from},adhoc_work_date.lte.${to}),and(adhoc_deployment_date.gte.${from},adhoc_deployment_date.lte.${to}),and(work_date.gte.${from},work_date.lte.${to})`;
  const kinds=`delivery_identity_confirmed.eq.true,source_system.like.OPS_ADHOC%,adhoc_reason_key.not.is.null${headIds.length?`,payment_head_id.in.(${headIds.join(',')})`:''}`;
  const payments=await loadPostgrestInFilterBatches({values:stations.map(s=>s.id),loadBatch:ids=>readAllRows(db.from('payment_requests')
    .select('id,request_no,location_id,payment_head_id,work_date,adhoc_deployment_date,amount,amount_requested,amount_approved,bank_paid_amount,bank_status,status,source_system,adhoc_client,adhoc_provider_employee_id,adhoc_da_name,adhoc_work_date,adhoc_workforce_id,adhoc_adjustment_id,adhoc_payout_policy,delivery_performer_mode,delivery_identity_confirmed,delivery_provider_employee_id,delivery_performer_workforce_id,delivery_performer_name,delivery_work_date,delivery_payout_station_ids,adhoc_payout_effect,adhoc_finance_payout_effect,adhoc_reason_key,adhoc_vehicle_snapshot,created_at,updated_at,processed_at,paid_at,remarks')
    .eq('company_id',companyId).in('location_id',ids).or(kinds).or(allDates).order('id'))});
  if(payments.error) throw new Error('Ad hoc requests could not be loaded. Retry.');
  const records=(payments.data as AdhocAuditPayment[]).filter(p=>auditWorkDate(p)>=from&&auditWorkDate(p)<=to);
  const ids=[...new Set(records.flatMap(p=>[p.delivery_performer_workforce_id,p.adhoc_workforce_id]).filter((s):s is string=>Boolean(s)))];
  const query=(table:string,select:string)=>loadPostgrestInFilterBatches({values:ids,loadBatch:batch=>readAllRows(db.from(table).select(select).eq('company_id',companyId).in('workforce_id',batch).gte('work_date',from).lte('work_date',to).order('workforce_id').order('work_date'))});
  const [workers,publications,absences,reviewed,corrections,reviews,reasons]=await Promise.all([
    loadPostgrestInFilterBatches({values:ids,loadBatch:batch=>readAllRows(db.from('workforce').select('id,full_name,dropx_id').eq('company_id',companyId).in('id',batch).order('id'))}),
    loadPostgrestInFilterBatches({values:ids,loadBatch:batch=>readAllRows(db.from('workforce_payout_publications').select('id,workforce_id,station_id,period_start,period_end,published_at,daily:snapshot->worksheet->daily_breakdown').eq('company_id',companyId).in('workforce_id',batch).in('station_id',stations.map(s=>s.id)).lte('period_start',to).gte('period_end',from).order('id'))}),
    loadPostgrestInFilterBatches({values:ids,loadBatch:batch=>readAllRows(db.from('payment_adhoc_driver_absences').select('workforce_id,work_date,request_no').eq('company_id',companyId).in('workforce_id',batch).eq('active',true).gte('work_date',from).lte('work_date',to).order('request_id'))}),
    query('workforce_worked_id_absent_days','workforce_id,work_date'),
    loadPostgrestInFilterBatches({values:records.map(p=>p.id),loadBatch:batch=>readAllRows(db.from('payment_delivery_payout_corrections').select('request_id,original_mode,reason,created_at').eq('company_id',companyId).in('request_id',batch).order('id'))}),
    loadPostgrestInFilterBatches({values:records.map(p=>p.id),loadBatch:batch=>readAllRows(db.from('payment_adhoc_finance_reviews').select('request_id,effect,reason,created_at').eq('company_id',companyId).in('request_id',batch).order('id'))}),
    readAllRows(db.from('fleet_adhoc_reason_rules').select('reason_key,label').eq('company_id',companyId).order('reason_key'))
  ]);
  if([workers,publications,absences,reviewed,corrections,reviews,reasons].some(r=>r.error)) throw new Error('Payout evidence could not be loaded. Retry before using this report.');
  return buildAdhocAudit({payments:records,stations,reviews:reviews.data,reasons:reasons.data||[],corrections:corrections.data,heads:heads.data||[],workers:workers.data,publications:publications.data,absences:absences.data,reviewedAbsences:reviewed.data});
}
