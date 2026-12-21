import {
  withPayoutReviewStatuses,
  withPayoutPaymentSummaries,
  withPayoutSourcePaymentHolds
} from "@/lib/workforce-payout-row-enrichment";
import { validPayoutPublicationPeriod, validPayoutSelectionPeriod, PAYOUT_SELECTION_PERIOD_ERROR } from "@/lib/payout-publication-period";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { PageHead } from "@/components/page-head";
import { WorkforcePayoutBulkUpload } from "@/components/workforce-payout-bulk-upload";
import { WorkforcePayoutUploadHistory } from "@/components/workforce-payout-upload-history";
import {
  WorkforcePayoutTable,
  type WorkforcePayoutMappingUnlock,
  type WorkforcePayoutRow
} from "@/components/workforce-payout-table";
import { WorkforcePayoutPeriodFilter } from "@/components/workforce-payout-period-filter";
import { WorkforcePayoutPublicationSelfHeal } from "@/components/workforce-payout-publication-self-heal";
import { currentAdminAccessSurface } from "@/lib/access-surface";
import { hasPermission, requirePagePermission } from "@/lib/authorization";
import { chunkedValues, mapWithConcurrency } from "@/lib/bounded-concurrency";
import { requireCompanyId } from "@/lib/company-scope";
import { loadHelperPayoutRows } from "@/lib/helper-payout-loader";
import { todayKolkata } from "@/lib/ops-pulse/cod";
import { supabaseAdmin } from "@/lib/supabase-admin";
import {
  isProvisionalPayoutDependencyHash,
  loadStablePayoutWorksheet
} from "@/lib/stable-payout-worksheet";
import { workforcePayoutDependencyHash } from "@/lib/workforce-payout-dependency";
import { loadWorkforcePayoutRows } from "@/lib/workforce-payout-loader";
import { providerMappingPageCodeForCurrentHost } from "@/lib/provider-mapping-access";
import type { SourceChecks } from "@/lib/workforce-payment-readiness";
import { WorkforcePayoutChecks } from "@/components/workforce-payout-checks";
import {
  mergeWorkforcePayoutPaymentState,
  workforcePayoutPublicationRefreshPending
} from "@/lib/workforce-payout-payment-summary";
import { readAllRows } from "@/lib/supabase-pagination";

type ReportPeriod = { mode: "monthly" | "daily" | "range"; month: string; day: string; from: string; to: string };

function today() { return todayKolkata(); }
function currentMonth() { return today().slice(0, 7); }
function validDate(value?: string) { return /^\d{4}-\d{2}-\d{2}$/.test(value ?? "") ? value! : ""; }
function validMonth(value?: string) { return /^\d{4}-\d{2}$/.test(value ?? "") ? value! : ""; }

function resolvePeriod(params: Record<string, string | string[] | undefined>): ReportPeriod & { fromDate: string; toDate: string; title: string } {
  const mode = params.period === "daily" || params.period === "range" ? params.period : "monthly";
  const month = validMonth(typeof params.month === "string" ? params.month : "") || currentMonth();
  const day = validDate(typeof params.day === "string" ? params.day : "") || today();
  const from = validDate(typeof params.from === "string" ? params.from : "") || `${month}-01`;
  const to = validDate(typeof params.to === "string" ? params.to : "") || today();
  if (mode === "daily") return { mode, month, day, from, to, fromDate: day, toDate: day, title: `Daily payout worksheet · ${day}` };
  if (mode === "range") return { mode, month, day, from, to, fromDate: from, toDate: to, title: `Payout worksheet · ${from} to ${to}` };
  const end = new Date(`${month}-01T00:00:00Z`); end.setUTCMonth(end.getUTCMonth() + 1); end.setUTCDate(0);
  const monthFrom = `${month}-01`;
  const monthTo = end.toISOString().slice(0, 10);
  return { mode, month, day, from: monthFrom, to: monthTo, fromDate: monthFrom, toDate: monthTo, title: `Monthly payout worksheet · ${month}` };
}

async function loadOpenMappingUnlocks(companyId: string, fromDate: string, toDate: string) {
  if (!supabaseAdmin) return {
    unlocks: [] as WorkforcePayoutMappingUnlock[],
    impactedWorkforceIds: new Set<string>(),
    error: null as string | null
  };
  const result = await supabaseAdmin
    .from("workforce_payout_mapping_unlocks")
    .select("id,workforce_id,reason,unlocked_at")
    .eq("company_id", companyId)
    .eq("period_start", fromDate)
    .eq("period_end", toDate)
    .eq("status", "open")
    .order("unlocked_at", { ascending: true })
    .order("id", { ascending: true });
  if (result.error) return {
    unlocks: [] as WorkforcePayoutMappingUnlock[],
    impactedWorkforceIds: new Set<string>(),
    error: result.error.message
  };
  const openRows = (result.data ?? []) as Array<{
    id: string;
    workforce_id: string;
    reason: string;
    unlocked_at: string;
  }>;
  if (!openRows.length) return {
    unlocks: [] as WorkforcePayoutMappingUnlock[],
    impactedWorkforceIds: new Set<string>(),
    error: null as string | null
  };

  const sourceIds = [...new Set(openRows.map((row) => String(row.workforce_id)))];
  const admin = supabaseAdmin;
  const [people, impacted] = await Promise.all([
    supabaseAdmin
      .from("workforce")
      .select("id,dropx_id,full_name")
      .eq("company_id", companyId)
      .in("id", sourceIds),
    mapWithConcurrency(openRows, 4, async (row) => admin.rpc("workforce_payout_mapping_unlock_impacted_ids", {
      p_company_id: companyId,
      p_period_start: fromDate,
      p_period_end: toDate,
      p_unlock_ids: [row.id]
    }))
  ]);
  if (people.error) return {
    unlocks: [] as WorkforcePayoutMappingUnlock[],
    impactedWorkforceIds: new Set<string>(),
    error: people.error.message
  };
  const impactedError = impacted.find((entry) => entry.error)?.error;
  if (impactedError) return {
    unlocks: [] as WorkforcePayoutMappingUnlock[],
    impactedWorkforceIds: new Set<string>(),
    error: impactedError.message
  };
  const personById = new Map((people.data ?? []).map((person) => [String(person.id), person]));
  return {
    unlocks: openRows.map((row, index) => {
      const person = personById.get(String(row.workforce_id));
      return {
        id: String(row.id),
        workforceId: String(row.workforce_id),
        impactedWorkforceIds: Array.isArray(impacted[index]?.data) ? impacted[index].data.map(String) : [],
        dropxId: String(person?.dropx_id ?? ""),
        name: String(person?.full_name ?? "Workforce member"),
        reason: String(row.reason ?? ""),
        unlockedAt: String(row.unlocked_at ?? "")
      };
    }),
    impactedWorkforceIds: new Set([...sourceIds, ...impacted.flatMap(({ data }) => Array.isArray(data) ? data.map(String) : [])]),
    error: null as string | null
  };
}

type WorkforcePayoutBank = {
  id: string;
  bankCode: string;
  displayName: string;
  accountNo: string;
  fileType: string;
};

async function loadWorkforcePayoutBanks(companyId: string, enabled: boolean) {
  if (!enabled || !supabaseAdmin) return { banks: [] as WorkforcePayoutBank[], error: null as string | null };
  const result = await supabaseAdmin
    .from("payment_banks")
    .select("id,bank_code,display_name,account_no")
    .eq("company_id", companyId)
    .eq("is_active", true)
    .eq("bank_code", "FEDERAL_BANK")
    .order("display_name")
    .order("id");
  if (result.error) return { banks: [] as WorkforcePayoutBank[], error: result.error.message };
  return {
    banks: (result.data ?? []).map((bank) => ({
      id: String(bank.id),
      bankCode: String(bank.bank_code ?? ""),
      displayName: String(bank.display_name ?? "Bank"),
      accountNo: String(bank.account_no ?? ""),
      fileType: String(bank.bank_code ?? "").trim().toUpperCase() === "FEDERAL_BANK" ? "fedone" : ""
    })),
    error: null as string | null
  };
}

export const dynamic = "force-dynamic";
// Closed months run worksheet + review + payment preview in one request.
// Keep enough headroom so enrichment can degrade instead of blanking the page.
export const maxDuration = 120;

function enrichmentFallback<T>(fallback: T, label: string, detail: string) {
  console.error(`[workforce-payouts] ${label}:`, detail);
  if (fallback && typeof fallback === "object" && "error" in (fallback as object)) {
    return { ...(fallback as object), error: `${label} unavailable. ${detail}` } as T;
  }
  return fallback;
}

async function settleEnrichment<T>(work: Promise<T>, fallback: T, label: string, timeoutMs = 0) {
  // Always absorb late failures. A timed-out race winner must not leave the
  // original work able to reject the request after the page has moved on.
  const guarded = work.then(
    (value) => value,
    (caught) => enrichmentFallback(
      fallback,
      label,
      caught instanceof Error ? caught.message : "unexpected failure"
    )
  );
  if (timeoutMs <= 0) return guarded;
  return Promise.race([
    guarded,
    new Promise<T>((resolve) => {
      setTimeout(() => {
        resolve(enrichmentFallback(
          fallback,
          label,
          `timed out after ${timeoutMs}ms. Showing the worksheet without that enrichment.`
        ));
      }, timeoutMs);
    })
  ]);
}

export default async function WorkforcePayoutsPage({ searchParams = {} }: { searchParams?: Record<string, string | string[] | undefined> }) {
  const period = resolvePeriod(searchParams);
  if (period.mode === "monthly" && (
    (typeof searchParams.from === "string" ? searchParams.from : "") !== period.from
    || (typeof searchParams.to === "string" ? searchParams.to : "") !== period.to
  )) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(searchParams)) {
      if (Array.isArray(value)) value.forEach((item) => query.append(key, item));
      else if (typeof value === "string") query.set(key, value);
    }
    query.set("period", "monthly");
    query.set("month", period.month);
    query.set("from", period.from);
    query.set("to", period.to);
    redirect(`/payments/workforce-payouts?${query.toString()}`);
  }
  const audience = searchParams.audience === "helpers" ? "helpers" : "workforce";
  const initialSearch = typeof searchParams.q === "string" ? searchParams.q.trim() : "";
  const accessSurface = currentAdminAccessSurface();
  const pageCode = accessSurface === "ops" ? "ops_workforce_payouts" : "workforce_payouts";
  const authorization = await requirePagePermission(pageCode, "access");
  const companyId = requireCompanyId(authorization);
  if (!validPayoutSelectionPeriod(period.fromDate, period.toDate)) return <AppShell active="Workforce Payouts" pageCode={pageCode}>
    <PageHead title="Workforce & Helper Payments" />
    <section className="panel"><WorkforcePayoutPeriodFilter audience={audience} mode={period.mode} month={period.month} day={period.day} from={period.from} to={period.to} title="Choose payout period" />
      <div className="panel-body" role="alert">{PAYOUT_SELECTION_PERIOD_ERROR}</div></section>
  </AppShell>;
  const canEdit = hasPermission(authorization, pageCode, "edit");
  // Ops has its own Workforce Payouts page permission and does not expose the
  // Finance-only Payment Process page. Keep that extra permission on the other
  // surfaces, while allowing Ops editors to use the mirrored payment actions.
  const canUsePaymentActions = accessSurface === "ops"
    || hasPermission(authorization, "payment_process", "edit");
  // Payout rows and every submitted row identity are already restricted to the
  // signed-in user's locations. Location scope must not turn a page editor into
  // a viewer; the mutation endpoints independently recheck the same boundary.
  const canProcessPayments = validPayoutPublicationPeriod(period.fromDate, period.toDate)
    && canEdit
    && canUsePaymentActions
    && !authorization.readOnly;
  // Payment lifecycle is read-only worksheet data. Every authorised viewer
  // must see Paid / Partially Paid / Processing, while the sensitive action
  // identifiers below remain restricted by includeProcessingActionDetails.
  const canLoadPaymentSummaries = validPayoutPublicationPeriod(period.fromDate, period.toDate);
  const canManageMappingLocks = audience === "workforce"
    && canEdit
    && authorization.hasAllLocationAccess
    && validPayoutPublicationPeriod(period.fromDate, period.toDate);
  const emptyUnlocks = {
    unlocks: [] as WorkforcePayoutMappingUnlock[],
    impactedWorkforceIds: new Set<string>(),
    error: null as string | null
  };
  const withReadiness = audience === "workforce" && period.mode === "monthly";
  const mappingPage = withReadiness ? providerMappingPageCodeForCurrentHost() : null;
  const canMap = Boolean(mappingPage && hasPermission(authorization, mappingPage, "access"));
  async function checkSources(): Promise<SourceChecks | null> {
    if (!withReadiness || !supabaseAdmin) return null;
    const { data, error } = await supabaseAdmin.rpc("workforce_payout_readiness_sources", {
      p_company: companyId, p_month: period.fromDate,
      p_stations: authorization.hasAllLocationAccess ? null : authorization.locationScopeIds
    });
    if (error) throw new Error(error.message);
    if (!Array.isArray(data?.gaps) || typeof data.clearanceOff !== "boolean") return null;
    return data as SourceChecks;
  }
  const [loaded, mappingLocks, bankResult, sources] = await Promise.all([
    settleEnrichment(
      audience === "helpers"
        ? loadHelperPayoutRows(companyId, authorization, period.fromDate, period.toDate)
          .then((result) => ({ ...result, dependencyHash: "" as string | null }))
        : loadStablePayoutWorksheet({
          loadRows: () => loadWorkforcePayoutRows(companyId, authorization, period.fromDate, period.toDate, { includeReadiness: withReadiness }),
          loadDependency: () => workforcePayoutDependencyHash(companyId, period.fromDate, period.toDate),
          allowProvisionalOnChurn: true
        }),
      { rows: [] as WorkforcePayoutRow[], error: "Payout worksheet unavailable.", dependencyHash: null as string | null },
      "Worksheet"
    ),
    settleEnrichment(
      canManageMappingLocks
        ? loadOpenMappingUnlocks(companyId, period.fromDate, period.toDate)
        : Promise.resolve(emptyUnlocks),
      emptyUnlocks,
      "Mapping unlocks"
    ),
    settleEnrichment(
      loadWorkforcePayoutBanks(companyId, canProcessPayments),
      { banks: [] as Awaited<ReturnType<typeof loadWorkforcePayoutBanks>>["banks"], error: null as string | null },
      "Bank catalogue"
    ),
    settleEnrichment(checkSources(), null, "Readiness sources", 12000)
  ]);
  const provisional = audience === "workforce"
    && isProvisionalPayoutDependencyHash(loaded.dependencyHash);
  const loadError = loaded.error || mappingLocks.error || (audience === "workforce" && !loaded.dependencyHash)
    ? loaded.error || mappingLocks.error || "Payout worksheet version is unavailable."
    : null;
  const [reviewed, paymentEnriched] = await Promise.all([
    settleEnrichment(
      loadError
        ? Promise.resolve({ rows: loaded.rows, error: loadError })
        : withPayoutReviewStatuses(
          companyId,
          audience,
          period.fromDate,
          period.toDate,
          loaded.rows,
          audience === "workforce" ? loaded.dependencyHash ?? "" : "",
          mappingLocks.impactedWorkforceIds
        ),
      { rows: loaded.rows, error: loadError || "Review status unavailable." },
      "Review status",
      25000
    ),
    settleEnrichment(
      loadError || !canLoadPaymentSummaries || loaded.rows.length > 250
        ? Promise.resolve({
          rows: loaded.rows,
          // Large Workforce worksheets load compact payment previews in the
          // client after rendering; this intentional deferral is not an error.
          error: loadError || (audience === "helpers" && loaded.rows.length > 250
            ? "Payment status is unavailable for this large Helper worksheet." : null)
        })
        : withPayoutPaymentSummaries(companyId, audience, period.fromDate, period.toDate, loaded.rows, {
          // Exact processing-item actions are optional enrichment.
          includeProcessingActionDetails: canProcessPayments
        }),
      { rows: loaded.rows, error: loadError || "Payment status unavailable." },
      "Payment status",
      25000
    )
  ]);
  const paymentByRowId = new Map(paymentEnriched.rows.map((row) => [row.id, row]));
  const publicationSelfHealRows = audience === "workforce"
    && validPayoutPublicationPeriod(period.fromDate, period.toDate)
    && canEdit
    && !authorization.readOnly
    && !provisional
    && !loadError
    && !reviewed.error
      ? [...new Map(reviewed.rows.flatMap((row) => {
          if (!row.reviewSubjectId || !row.locationId || !workforcePayoutPublicationRefreshPending(
            audience,
            row.publicationLockState,
            row.netAmount,
            row.publicationTargetAmount
          )) return [];
          const workforceId = row.reviewSubjectId.toLowerCase();
          const stationId = row.locationId.toLowerCase();
          return [[`${workforceId}|${stationId}`, { workforceId, stationId }] as const];
        })).values()]
      : [];
  const reviewedPaymentRows = reviewed.rows.map((row) => {
    const paymentRow = paymentByRowId.get(row.id);
    return paymentRow?.paymentSummary
      ? mergeWorkforcePayoutPaymentState(row, paymentRow, audience)
      : row;
  });
  const sourceHeld = await settleEnrichment(
    loadError || !canLoadPaymentSummaries || reviewedPaymentRows.length > 250
      ? Promise.resolve({
        rows: reviewedPaymentRows,
        error: loadError
      })
      : withPayoutSourcePaymentHolds(
        companyId, audience, period.fromDate, period.toDate, reviewedPaymentRows
      ),
    { rows: reviewedPaymentRows, error: loadError || "Source payment holds unavailable." },
    "Source holds",
    15000
  );
  const rows = sourceHeld.rows;
  // Worksheet rows are required. Review/payment/bank enrichment must degrade to a
  // warning when they fail so a heavy closed month cannot blank the page.
  const error = loaded.rows.length ? null : (loadError || reviewed.error);
  const lifecycleWarning = [
    loaded.rows.length ? reviewed.error : null,
    paymentEnriched.error,
    sourceHeld.error,
    bankResult.error
  ]
    .filter((message): message is string => Boolean(message))
    .filter((message, index, list) => list.indexOf(message) === index)
    .join(" ");
  const advancePageCode = accessSurface === "ops" ? "ops_workforce_advances" : "workforce_advances";
  const canDeductAdvances = audience === "workforce"
    && canEdit
    && hasPermission(authorization, advancePageCode, "edit");
  const paymentReleaseHref = `${accessSurface === "ops" ? "/team-ops/losses/payment-release" : "/payments/loss-clearance"}?month=${period.month}&scope=${audience}`;
  const audienceHref = (nextAudience: "workforce" | "helpers") => {
    const params = new URLSearchParams({
      audience: nextAudience,
      period: period.mode,
      month: period.month,
      day: period.day,
      from: period.from,
      to: period.to
    });
    return `/payments/workforce-payouts?${params.toString()}`;
  };
  const subjectLabel = audience === "helpers" ? "Helper" : "Workforce";

  return <AppShell active="Workforce Payouts" pageCode={pageCode}>
    <div className="workforce-payout-page">
      <div className="payout-page-titlebar">
        <PageHead title="Workforce & Helper Payments" />
        <Link href={paymentReleaseHref}>Review payment release</Link>
        <nav aria-label="Payment population" className="performance-tabs">
          <Link className={audience === "workforce" ? "active" : undefined} href={audienceHref("workforce")}>Workforce</Link>
          <Link className={audience === "helpers" ? "active" : undefined} href={audienceHref("helpers")}>Helpers</Link>
        </nav>
      </div>
      {!error && publicationSelfHealRows.length
        ? <WorkforcePayoutPublicationSelfHeal periodStart={period.fromDate} periodEnd={period.toDate} rows={publicationSelfHealRows} />
        : null}
      {audience === "workforce" ? <WorkforcePayoutUploadHistory fromDate={period.fromDate} /> : null}
      {canEdit ? <WorkforcePayoutBulkUpload audience={audience} fromDate={period.fromDate} toDate={period.toDate} /> : null}
      {provisional && !error
        ? <section className="panel message-panel warn"><div className="panel-body"><strong>Live payout updates are in progress</strong><p className="subtle">The latest worksheet is shown. Every selected payout will be rechecked before its notification is sent.</p></div></section>
        : null}
      {error
        ? <section className="panel message-panel error"><div className="panel-body"><strong>Unable to load {subjectLabel} payouts</strong><p className="subtle">{error}</p></div></section>
        : <>
            {lifecycleWarning ? <section className="panel message-panel warn" role="status">
              <div className="panel-body">
                <strong>Worksheet loaded with limited payment status</strong>
                <p className="subtle">{lifecycleWarning}</p>
              </div>
            </section> : null}
            <section className="panel">
              <WorkforcePayoutPeriodFilter audience={audience} mode={period.mode} month={period.month} day={period.day} from={period.from} to={period.to} title={period.title} />
              {period.mode === "monthly" && audience === "helpers" ? <div style={{ padding: "0 16px" }}><WorkforcePayoutChecks rows={rows} /></div> : null}
              <WorkforcePayoutTable key={`${audience}-${period.fromDate}-${period.toDate}`}
                audience={audience}
                readiness={withReadiness ? { sources, canMap, limited: Boolean(lifecycleWarning || provisional || loadError) } : undefined}
                banks={bankResult.banks}
                canDeductAdvances={false && canDeductAdvances}
                canEdit={canEdit}
                canManageMappingLocks={canManageMappingLocks}
                canProcessPayments={canProcessPayments}
                canPublishNotifications={canEdit}
                hasAllLocationAccess={authorization.hasAllLocationAccess}
                initialSearch={initialSearch}
                mappingUnlocks={mappingLocks.unlocks}
                periodStart={period.fromDate}
                periodEnd={period.toDate}
                rows={rows}
              />
            </section>
          </>}
    </div>
  </AppShell>;
}

