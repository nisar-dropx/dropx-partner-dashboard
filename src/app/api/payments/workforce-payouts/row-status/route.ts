import { validPayoutPublicationPeriod } from "@/lib/payout-publication-period";
import { currentAdminAccessSurface } from "@/lib/access-surface";
import { getAuthorization, hasPermission } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { workforcePayoutDependencyHash } from "@/lib/workforce-payout-dependency";
import {
  withPayoutReviewStatuses,
  withPayoutPaymentSummaries,
  withPayoutSourcePaymentHolds
} from "@/lib/workforce-payout-row-enrichment";
import type { WorkforcePayoutRow } from "@/components/workforce-payout-table";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const headers = { "Cache-Control": "private, no-store" };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  const authorization = await getAuthorization();
  if (!authorization) return Response.json({ error: "Sign in to view payout status." }, { status: 401, headers });
  const accessSurface = currentAdminAccessSurface();
  const pageCode = accessSurface === "ops" ? "ops_workforce_payouts" : "workforce_payouts";
  if (!hasPermission(authorization, pageCode, "access")) return Response.json({ error: "Workforce Payouts access is required." }, { status: 403, headers });
  if (!supabaseAdmin) return Response.json({ error: "Payout status is temporarily unavailable." }, { status: 503, headers });

  try {
    const body = await request.json();
    const { audience, periodStart, periodEnd, dependencyHash: clientDependencyHash } = body;
    if ((audience !== "workforce" && audience !== "helpers")
      || typeof periodStart !== "string" || typeof periodEnd !== "string"
      || !validPayoutPublicationPeriod(periodStart, periodEnd)
      || !Array.isArray(body.rows) || !body.rows.length || body.rows.length > 100) {
      return Response.json({ error: "Choose a valid payout date range, audience, and up to 100 payout rows." }, { status: 400, headers });
    }

    const companyId = requireCompanyId(authorization);
    const scope = new Set(authorization.locationScopeIds.map((id: string) => String(id).toLowerCase()));

    const validatedRows: Array<{ rowId: string; subjectId: string; stationId: string; netAmount: number }> = [];
    for (const row of body.rows) {
      if (!row || typeof row.rowId !== "string" || typeof row.subjectId !== "string" || typeof row.stationId !== "string"
        || !uuid.test(row.subjectId) || !uuid.test(row.stationId)) {
        return Response.json({ error: "Invalid payout row identity." }, { status: 400, headers });
      }
      if (!authorization.hasAllLocationAccess && !scope.has(row.stationId.toLowerCase())) {
        return Response.json({ error: "This payout location is outside your access." }, { status: 403, headers });
      }
      validatedRows.push({
        rowId: row.rowId,
        subjectId: row.subjectId,
        stationId: row.stationId,
        netAmount: typeof row.netAmount === "number" ? row.netAmount : 0
      });
    }

    // Resolve dependency hash: for workforce the client passes its current hash;
    // for helpers there is none. We trust the client value since it only controls
    // snapshot token generation, not database reads or authorization.
    let dependencyHash = typeof clientDependencyHash === "string" ? clientDependencyHash : "";
    if (audience === "workforce" && !dependencyHash) {
      const dep = await workforcePayoutDependencyHash(companyId, periodStart, periodEnd);
      if (dep.hash) dependencyHash = dep.hash;
    }

    // Load unlocked workforce IDs (mapping unlocks) for the subject IDs in the request
    const subjectIds = [...new Set(validatedRows.map(r => r.subjectId))];
    const admin = supabaseAdmin;
    const unlockResult = audience === "workforce" ? await admin
      .from("workforce_payout_mapping_unlocks")
      .select("workforce_id")
      .eq("company_id", companyId)
      .eq("period_start", periodStart)
      .eq("period_end", periodEnd)
      .eq("status", "open")
      .in("workforce_id", subjectIds) : null;
    const unlockedWorkforceIds = new Set<string>(
      (unlockResult?.data ?? []).map((row: { workforce_id: string }) => String(row.workforce_id))
    );

    // Build minimal stub rows — just enough for the enrichment functions.
    // Use rowId (the real mapping row ID) so the returned id matches the client's row.id.
    const stubRows: WorkforcePayoutRow[] = validatedRows.map((r) => ({
      id: r.rowId,
      reviewSubjectId: r.subjectId,
      reviewSubjectType: audience === "helpers" ? "helper" : "workforce",
      locationId: r.stationId,
      netAmount: r.netAmount,
      paymentDetailsAvailable: true,
      status: "",
      // Required fields for WorkforcePayoutRow — empty/zero for enrichment stubs
      dropxId: "",
      dropxStatus: "",
      name: "",
      designation: "",
      providerMemberId: "",
      providerMemberName: "",
      location: "",
      provider: "",
      model: "",
      paymentMethod: "",
      mappingStatus: "",
      workDays: 0,
      workDaysSource: "",
      production: 0,
      paymentMethodBreakdown: [],
      history: [],
      productionBreakdown: [],
      dailyBreakdown: [],
      baseAmount: 0,
      additions: 0,
      grossPayment: 0,
      deductions: 0,
      deductionBreakdown: [],
      panAadhaarStatus: ""
    }));

    let enriched = await withPayoutReviewStatuses(companyId, audience, periodStart, periodEnd, stubRows, dependencyHash, unlockedWorkforceIds);
    if (!enriched.error) {
      const withPayment = await withPayoutPaymentSummaries(companyId, audience, periodStart, periodEnd, enriched.rows);
      if (!withPayment.error) {
        const withHolds = await withPayoutSourcePaymentHolds(companyId, audience, periodStart, periodEnd, withPayment.rows);
        if (!withHolds.error) enriched = withHolds;
      }
    }

    // Return only the fields that change after a mutation
    const result = enriched.rows.map((row) => ({
      id: row.id,
      status: row.status,
      publicationLockState: row.publicationLockState ?? null,
      whatsappPublicationId: row.whatsappPublicationId ?? null,
      whatsappStatus: row.whatsappStatus ?? null,
      whatsappCanResend: row.whatsappCanResend ?? false,
      reviewToken: row.reviewToken ?? null,
      publicationPaymentReady: row.publicationPaymentReady ?? false,
      publicationTargetAmount: row.publicationTargetAmount ?? null,
      publicationLocations: row.publicationLocations ?? [],
      publicationDependencyHash: row.publicationDependencyHash ?? null,
      paymentSummary: row.paymentSummary ?? null
    }));

    return Response.json({ rows: result }, { headers });
  } catch {
    return Response.json({ error: "Payout status could not load. Please retry." }, { status: 400, headers });
  }
}
