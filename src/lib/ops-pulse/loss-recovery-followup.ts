import type {NlCase} from './nl-loss-policy';
import type {LedgerLine} from './nl-recovery-ledger-view';
import {recoveryQueueState,RECOVERY_QUEUE_LABELS} from './loss-recovery-queue-policy';
import {redisputeStatus} from './loss-redispute-queue';
const cents=(n:number)=>Math.round(Number(n||0)*100);
export type RecoveryFollowup = {
 key:string;caseKey:string;tid:string;station:string;month:string;reason:string;amount:number;
 recovered:number;draft:number;waived:number;outstanding:number;paused:number;cleared:number;
 status:string;statusLabel:string;redispute:string;redisputeActive:boolean;finalNote:string;outcomeOn:string;ticket:string;
 recoveryCycleMonth:string;payrollMonth:string;originalPayrollMonth:string;unassigned:boolean;earlier:boolean;needsAction:boolean;
};
/** One row per NL loss; allocations and ledger lines are never counted as separate cases. */
export function recoveryFollowup(rows:NlCase[],lines:LedgerLine[],period:string):RecoveryFollowup[] {
 const ledger=new Map<string,LedgerLine[]>(),seenLines=new Set<string>();
 for(const l of lines){const k=`${l.month}|${l.case_key}`,id=`${k}|${l.employee_ref}`;if(seenLines.has(id))continue;seenLines.add(id);ledger.set(k,[...(ledger.get(k)||[]),l]);}
 const seen=new Set<string>();
 return rows.flatMap(row=>{
  const key=`${row.month}|${row.case_key}`;if((row.report&&row.report!=='nl')||seen.has(key))return [];seen.add(key);
  const entries=ledger.get(key)||[],s=recoveryQueueState(row,entries,period),plan=row.recovery&&!row.recovery.is_deleted?row.recovery:null,w=row.redispute;
  const unassigned=s.outstanding>0&&!plan;
  const payrollMonth=s.nextDue||'';
  const recovered=s.verifiedReceipt?Math.max(s.deducted,Number(plan?.recovery_details?.received_amount||0)):s.deducted;
  const reviewPrior=w?.workflow_status==='won'&&s.deducted>0;
  const statusLabel=reviewPrior?'Redispute won · review earlier deductions':unassigned&&!w?.enabled?'Allocation required':RECOVERY_QUEUE_LABELS[s.status]||s.status;
  return [{key,caseKey:row.case_key,tid:row.details.tid||row.case_key,station:row.station_code,month:row.month,
   reason:[row.details.category,row.details.sub_category].filter(Boolean).join(' · ')||row.source_status,
   amount:row.amount,recovered,draft:entries.reduce((sum,l)=>sum+cents(l.in_payroll),0)/100,waived:s.waived,outstanding:s.outstanding,
   paused:w?.enabled?s.outstanding:0,cleared:w?.workflow_status==='won'||row.source_final_nonrecoverable?Math.max(0,row.amount-recovered-s.waived):0,
   status:s.status,statusLabel,redisputeActive:!!w?.enabled,redispute:w?.workflow_status==='lost'?`${row.month} loss · redispute rejected`:w?redisputeStatus({enabled:w.enabled,workflow_status:w.workflow_status,followup_status:w.followup_status||''}):'No redispute',
   finalNote:w?.final_note||'',outcomeOn:w?.outcome_on||'',ticket:w?.tt_reference||'',recoveryCycleMonth:w?.recovery_cycle_month||'',payrollMonth,originalPayrollMonth:plan?.deduction_month||'',unassigned,
   earlier:row.month<(payrollMonth||period),needsAction:s.outstanding>0||s.status==='review'||reviewPrior,
  }];
 }).sort((a,b)=>b.outstanding-a.outstanding||a.key.localeCompare(b.key));
}
export function totalRecoveryFollowup(rows:RecoveryFollowup[]) {
 const sum=(f:'amount'|'recovered'|'draft'|'waived'|'outstanding'|'paused'|'cleared')=>rows.reduce((n,r)=>n+cents(r[f]),0)/100;
 return {cases:rows.length,amount:sum('amount'),recovered:sum('recovered'),draft:sum('draft'),waived:sum('waived'),outstanding:sum('outstanding'),paused:sum('paused'),cleared:sum('cleared'),redisputes:rows.filter(r=>r.redisputeActive).length,unassigned:rows.filter(r=>r.unassigned).length};
}
export function monthlyRecoveryFollowup(rows:RecoveryFollowup[],through:string,mode:'month'|'ytd') {
 const months=mode==='month'?[through]:Array.from({length:Number(through.slice(5,7))},(_,i)=>`${through.slice(0,4)}-${String(i+1).padStart(2,'0')}`);
 return months.map(month=>({month,...totalRecoveryFollowup(rows.filter(r=>r.month===month))}));
}
