import {adhocFinanceReviewAccess} from '@/lib/finance/adhoc-review-access';
import {PaymentTracker} from '@/components/payment-tracker';
import { AppShell } from '@/components/app-shell';
import { PageHead } from '@/components/page-head';
import { requirePagePermission } from '@/lib/authorization';
import { requireCompanyId } from '@/lib/company-scope';
import { loadCodLocations } from '@/lib/ops-pulse/cod';
import { resolveReportScope } from '@/lib/ops-pulse/report-scope';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { loadAdhocAudit } from '@/lib/ops-pulse/adhoc-reconciliation-data';
import { validAuditDates, type AuditRow } from '@/lib/ops-pulse/adhoc-reconciliation';
import { AdhocReconciliationReport } from '@/app/ops-pulse/reports/adhoc-reconciliation/report';
export const dynamic='force-dynamic';
export const maxDuration=300;
export default async function Page({searchParams}:{searchParams?:Record<string,string|string[]|undefined>}) {
  const auth=await requirePagePermission('payment_reports','access'); const companyId=requireCompanyId(auth); const reviewAccess=await adhocFinanceReviewAccess(auth);
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
  const from=typeof searchParams?.from==='string'?searchParams.from:today.slice(0,7)+'-01';
  const to=typeof searchParams?.to==='string'?searchParams.to:today;
  const locations=await loadCodLocations(companyId,auth.locationScopeIds,auth.hasAllLocationAccess);
  const scope=resolveReportScope(locations.locations);
  let error=locations.error || (scope.workspace!=='lm'?'This report is available in Last Mile.':'') || (!validAuditDates(from,to)?'Choose a valid date range of up to 366 days.':'');
  let rows:AuditRow[]=[];
  if(!error)try {if(!supabaseAdmin)throw new Error('Database unavailable.');rows=await loadAdhocAudit(supabaseAdmin,companyId,scope.locations,from,to);}catch(e){error=e instanceof Error?e.message:'Report could not be loaded.';}
  return <AppShell active="Reports" pageCode="payment_reports"><PageHead eyebrow="Finance · Reports" title="Ad hoc payout review" subtitle="Delivery ID, selected performer, payout treatment and published evidence for each request." action={<PaymentTracker/>}/><AdhocReconciliationReport finance canCorrect={reviewAccess.allowed} rows={rows} from={from} to={to} loadedAt={new Date().toISOString()} error={error||null}/></AppShell>;
}
