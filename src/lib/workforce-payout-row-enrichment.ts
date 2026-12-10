import { loadPayoutWhatsappResendStates } from "@/lib/payout-whatsapp-resends";
import { payoutWhatsappState, canResendPayoutWhatsapp, payoutWhatsappCohortStatus } from "@/lib/payout-whatsapp-status";
import { loadPayoutProcessingInstructions, loadPayoutOverlappingProcessing } from "@/lib/payout-processing-instructions";
import { withOverlappingProcessing } from "@/lib/payout-overlapping-processing";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { chunkedValues, mapWithConcurrency } from "@/lib/bounded-concurrency";
import { helperPayoutPublicationSnapshotHash } from "@/lib/helper-payout-publication";
import { buildHelperPayoutPublicationSnapshot } from "@/lib/helper-payout-publication-snapshot";
import { loadPayoutPaymentPreviews } from "@/lib/payout-payment-preview-batching";
import {
  mergeWorkforcePayoutPaymentState,
  workforcePayoutPublicationRefreshPending,
  type WorkforcePayoutPaymentSummary
} from "@/lib/workforce-payout-payment-summary";
import {
  workforcePayoutRowSourceIdentities,
  workforcePayoutSourceIdentityKey
} from "@/lib/workforce-payout-source-hold";
import { readAllRows } from "@/lib/supabase-pagination";
import { isWorkforcePayoutCalculationPublishable } from "@/lib/workforce-payout-publication-eligibility";
import {
  workforcePayoutCalculationHash,
  workforcePayoutPublicationSnapshotHash
} from "@/lib/workforce-payout-publication";
import { buildWorkforcePayoutPublicationSnapshot } from "@/lib/workforce-payout-publication-snapshot";
import {
  createWorkforcePayoutReviewToken,
  payoutReviewPresentation,
  workforcePayoutLocationSetHash
} from "@/lib/workforce-payout-review-token";
import type { WorkforcePayoutRow } from "@/components/workforce-payout-table";

export async function withPayoutReviewStatuses(
  companyId: string,
  audience: "workforce" | "helpers",
  fromDate: string,
  toDate: string,
  rows: WorkforcePayoutRow[],
  dependencyHash: string,
  unlockedWorkforceIds: ReadonlySet<string>
): Promise<{ rows: WorkforcePayoutRow[]; error: string | null }> {
  if (!supabaseAdmin) return { rows, error: null };
  const admin = supabaseAdmin;
  const subjectType = audience === "helpers" ? "helper" : "workforce";
  const ids = [...new Set(rows.flatMap((row) => row.reviewSubjectId ? [row.reviewSubjectId] : []))];
  if (!ids.length) return { rows, error: null };
  const submissions: Array<{ subject_id: string; location_id: string; status: string }> = [];
  const publications: Array<{
    subject_id: string;
    station_id: string;
    notification_status: string;
    id: string; published_at: string; whatsapp_enabled: boolean | null;
    version_hash: string | null;
    dependency_hash: string | null;
    source_change_id: string | null;
    target_amount: number | null;
  }> = [];
  const reviewChunks = await mapWithConcurrency(chunkedValues(ids, 100), 4, async (idChunk) => {
    const [result, publicationResult] = await Promise.all([
      readAllRows(admin
        .from("workforce_payout_review_submissions")
        .select("subject_id,location_id,status")
        .eq("company_id", companyId)
        .eq("subject_type", subjectType)
        .eq("period_start", fromDate)
        .eq("period_end", toDate)
        .in("subject_id", idChunk)
        .order("subject_id")
        .order("location_id")),
      audience === "workforce"
        ? readAllRows(admin
          .from("workforce_payout_publications")
          .select("id,published_at,whatsapp_enabled:notification_config_snapshot->>whatsapp_notification_enabled,workforce_id,station_id,notification_status,dependency_hash,target_amount:snapshot->item->>net_amount")
          .eq("company_id", companyId)
          .eq("publication_kind", "worksheet")
          .eq("period_start", fromDate)
          .eq("period_end", toDate)
          .in("workforce_id", idChunk)
          .order("workforce_id")
          .order("station_id")
          .order("revision", { ascending: false })
          .order("published_at", { ascending: false })
          .order("id", { ascending: false }))
        : readAllRows(admin
          .from("helper_payout_publications")
          .select("id,published_at,whatsapp_enabled:notification_config_snapshot->>whatsapp_notification_enabled,helper_id,station_id,notification_status,snapshot_hash,payout_dependency_hash,payout_source_change_id")
          .eq("company_id", companyId)
          .eq("period_start", fromDate)
          .eq("period_end", toDate)
          .in("helper_id", idChunk)
          .order("helper_id")
          .order("station_id")
          .order("revision", { ascending: false })
          .order("published_at", { ascending: false })
          .order("id", { ascending: false }))
    ]);
    return { result, publicationResult };
  });
  for (const chunk of reviewChunks) {
    if (chunk.result.error) return { rows, error: chunk.result.error.message };
    if (chunk.publicationResult.error) return { rows, error: chunk.publicationResult.error.message };
    submissions.push(...((chunk.result.data ?? []) as Array<{ subject_id: string; location_id: string; status: string }>));
    publications.push(...((chunk.publicationResult.data ?? []).map((entry) => {
      const publication = entry as Record<string, unknown>;
      return {
        subject_id: String(audience === "helpers" ? publication.helper_id : publication.workforce_id),
        station_id: String(publication.station_id),
        notification_status: String(publication.notification_status),
        id: String(publication.id), published_at: String(publication.published_at), whatsapp_enabled: publication.whatsapp_enabled == null ? null : String(publication.whatsapp_enabled) === "true",
        version_hash: publication[audience === "helpers" ? "snapshot_hash" : "dependency_hash"] == null
          ? null
          : String(publication[audience === "helpers" ? "snapshot_hash" : "dependency_hash"]),
        dependency_hash: audience === "helpers" && publication.payout_dependency_hash != null
          ? String(publication.payout_dependency_hash)
          : null,
        source_change_id: audience === "helpers" && publication.payout_source_change_id != null
          ? String(publication.payout_source_change_id)
          : null,
        target_amount: audience === "workforce"
          ? (() => {
              if (publication.target_amount === null || publication.target_amount === undefined || publication.target_amount === "") return null;
              const amount = Number(publication.target_amount);
              return Number.isFinite(amount) ? amount : null;
            })()
          : null
      };
    })));
  }
  const currentHelperDependencyBySubject = new Map<string, {
    dependencyHash: string;
    sourceChangeId: string;
  }>();
  if (audience === "helpers") {
    const helperIdentityRows = [...new Map(rows.flatMap((row) => row.reviewSubjectId && row.locationId
      ? [[`${row.reviewSubjectId.toLowerCase()}|${row.locationId.toLowerCase()}`, {
        helper_id: row.reviewSubjectId,
        station_id: row.locationId
      }] as const]
      : [])).values()];
    const dependencyChunks = await mapWithConcurrency(
      chunkedValues(helperIdentityRows, 250),
      4,
      async (identityChunk) => admin.rpc("helper_payout_dependency_state", {
        p_company_id: companyId,
        p_period_start: fromDate,
        p_period_end: toDate,
        p_rows: identityChunk
      })
    );
    for (const dependencyChunk of dependencyChunks) {
      if (dependencyChunk.error) return { rows, error: dependencyChunk.error.message };
      for (const entry of dependencyChunk.data ?? []) {
        const dependency = entry as Record<string, unknown>;
        const helperId = String(dependency.helper_id ?? "");
        const stationId = String(dependency.station_id ?? "");
        const depHash = String(dependency.payout_dependency_hash ?? "");
        const sourceChangeId = String(dependency.payout_source_change_id ?? "");
        if (!helperId || !stationId || !depHash || !sourceChangeId) continue;
        currentHelperDependencyBySubject.set(`${helperId}|${stationId}`, {
          dependencyHash: depHash,
          sourceChangeId
        });
      }
    }
  }
  const statusBySubject = new Map(submissions.map((entry) => [`${String(entry.subject_id)}|${String(entry.location_id)}`, String(entry.status)]));
  const resendStates = await loadPayoutWhatsappResendStates(companyId, audience, publications.map(p => p.id));
  const publicationBySubject = new Map<string, {
    id: string; publishedAt: string; enabled: boolean | null;
    status: string;
    versionHash: string | null;
    dependencyHash: string | null;
    sourceChangeId: string | null;
    targetAmount: number | null;
  }>();
  const cohortStates = new Map<string, string[]>();
  const visiblePublicationLocations = new Set(rows.flatMap(row => row.locationId ? [row.locationId] : []));
  for (const p of publications) { if (!visiblePublicationLocations.has(p.station_id)) continue; const key = `${p.subject_id}|${p.published_at}`; cohortStates.set(key, [...(cohortStates.get(key) ?? []), p.notification_status]); }
  const publishedSubjectIds = new Set<string>();
  publications.forEach((entry) => {
    publishedSubjectIds.add(String(entry.subject_id));
    const key = `${String(entry.subject_id)}|${String(entry.station_id)}`;
    if (!publicationBySubject.has(key)) {
      publicationBySubject.set(key, {
        id: entry.id, publishedAt: entry.published_at, enabled: entry.whatsapp_enabled,
        status: String(entry.notification_status),
        versionHash: entry.version_hash,
        dependencyHash: entry.dependency_hash,
        sourceChangeId: entry.source_change_id,
        targetAmount: entry.target_amount
      });
    }
  });
  const publishedStatus = (status: string | undefined) => status === "pending" || status === "sending"
    ? "Notification queued"
    : status === "sent" || status === "superseded" || status === "disabled"
      ? "Payment published"
      : status === "failed"
        ? "Notification failed"
        : status === "uncertain"
          ? "Delivery needs review"
          : null;
  const publishableLocationsBySubject = new Map<string, Array<{ id: string; label: string }>>();
  const paymentRowsBySubject = new Map<string, WorkforcePayoutRow[]>();
  rows.forEach((row) => {
    const subjectId = String(row.reviewSubjectId ?? "");
    const locationId = String(row.locationId ?? "");
    if (!subjectId || !locationId) return;
    paymentRowsBySubject.set(subjectId, [...(paymentRowsBySubject.get(subjectId) ?? []), row]);
    if (!row.paymentDetailsAvailable || !isWorkforcePayoutCalculationPublishable(row.status)) return;
    const locations = publishableLocationsBySubject.get(subjectId) ?? [];
    if (!locations.some((location) => location.id === locationId)) {
      locations.push({ id: locationId, label: row.location || "Unassigned location" });
    }
    publishableLocationsBySubject.set(subjectId, locations);
  });
  const helperSubjectsNeedingPublication = new Set<string>();
  const helperPublicationMatchesCurrent = (key: string, snapshotHash: string) => {
    const publication = publicationBySubject.get(key);
    const dependency = currentHelperDependencyBySubject.get(key);
    return publication?.versionHash === snapshotHash
      && publication.dependencyHash === dependency?.dependencyHash
      && publication.sourceChangeId === dependency?.sourceChangeId;
  };
  if (audience === "helpers") {
    paymentRowsBySubject.forEach((paymentRows, subjectId) => {
      const publishableRows = paymentRows.filter((row) => row.paymentDetailsAvailable
        && isWorkforcePayoutCalculationPublishable(row.status));
      const hasExistingReview = publishableRows.some((row) => {
        const key = `${subjectId}|${String(row.locationId)}`;
        return ["under_review", "approved"].includes(String(statusBySubject.get(key) ?? ""));
      });
      const hasMissingOrChangedPublication = publishableRows.some((row) => {
        const key = `${subjectId}|${String(row.locationId)}`;
        const currentHash = helperPayoutPublicationSnapshotHash(
          buildHelperPayoutPublicationSnapshot(row, fromDate, toDate)
        );
        return !helperPublicationMatchesCurrent(key, currentHash);
      });
      if (publishableRows.length && hasExistingReview && hasMissingOrChangedPublication) {
        helperSubjectsNeedingPublication.add(subjectId);
      }
    });
  }
  const paymentReadySubjectIds = new Set<string>();
  paymentRowsBySubject.forEach((paymentRows, subjectId) => {
    if (paymentRows.length && paymentRows.every((row) => {
      const key = `${subjectId}|${String(row.locationId)}`;
      const publication = publicationBySubject.get(key);
      const expectedVersionHash = audience === "workforce"
        ? dependencyHash
        : helperPayoutPublicationSnapshotHash(buildHelperPayoutPublicationSnapshot(row, fromDate, toDate));
      const publicationIsCurrent = audience === "workforce"
        ? publication?.versionHash === expectedVersionHash
        : helperPublicationMatchesCurrent(key, expectedVersionHash);
      return publicationIsCurrent
        && row.paymentDetailsAvailable
        && isWorkforcePayoutCalculationPublishable(row.status)
        && ["under_review", "approved"].includes(String(statusBySubject.get(key) ?? ""));
    })) paymentReadySubjectIds.add(subjectId);
  });
  return {
    rows: rows.map((row) => {
      const subjectKey = row.reviewSubjectId && row.locationId
        ? `${row.reviewSubjectId}|${row.locationId}`
        : null;
      const reviewStatus = subjectKey ? statusBySubject.get(subjectKey) : null;
      const presentation = payoutReviewPresentation(row.status, reviewStatus, subjectType);
      const workforceId = String(row.reviewSubjectId ?? "");
      const mappingUnlocked = audience === "workforce" && unlockedWorkforceIds.has(workforceId);
      const publication = subjectKey ? publicationBySubject.get(subjectKey) : null;
      const whatsappDelivery = publication ? resendStates.get(publication.id) ?? payoutWhatsappCohortStatus(cohortStates.get(`${workforceId}|${publication.publishedAt}`) ?? [publication.status]) : "";
      const publicationLockState: WorkforcePayoutRow["publicationLockState"] = mappingUnlocked
        ? "unlocked"
        : publishedSubjectIds.has(workforceId)
          ? "locked"
          : null;
      const workforcePublicationRefreshPending = workforcePayoutPublicationRefreshPending(
        audience,
        publicationLockState,
        row.netAmount,
        publication?.targetAmount
      );
      const helperNeedsPublication = audience === "helpers"
        && helperSubjectsNeedingPublication.has(workforceId)
        && isWorkforcePayoutCalculationPublishable(row.status)
        && row.paymentDetailsAvailable;
      const status = mappingUnlocked
        ? "Mapping unlocked"
        : workforcePublicationRefreshPending
          ? "Publication refresh pending"
          : helperNeedsPublication
            ? "Ready for review"
            : presentation.status === "Under Review" && subjectKey
              ? publishedStatus(publication?.status) ?? presentation.status
              : presentation.status;
      const publicationSnapshotHash = audience === "workforce"
        ? workforcePayoutPublicationSnapshotHash(
          buildWorkforcePayoutPublicationSnapshot(row, fromDate, toDate, dependencyHash)
        )
        : helperPayoutPublicationSnapshotHash(
          buildHelperPayoutPublicationSnapshot(row, fromDate, toDate)
        );
      const tokenStatus = helperNeedsPublication ? "Ready for review" : presentation.tokenStatus;
      const reviewToken = row.reviewSubjectId && row.reviewSubjectType && row.locationId
        && tokenStatus
        ? createWorkforcePayoutReviewToken({
          companyId,
          subjectType: row.reviewSubjectType,
          subjectId: row.reviewSubjectId,
          locationId: row.locationId,
          periodStart: fromDate,
          periodEnd: toDate,
          status: tokenStatus,
          dependencyHash,
          calculationHash: audience === "workforce"
            ? workforcePayoutCalculationHash(row, fromDate, toDate)
            : null,
          publicationSnapshotHash,
          locationSetHash: workforcePayoutLocationSetHash((publishableLocationsBySubject.get(String(row.reviewSubjectId)) ?? []).map((location) => location.id))
        })
        : null;
      return {
        ...row,
        status,
        publicationLockState,
        whatsappPublicationId: publication && ["under_review", "approved"].includes(String(reviewStatus)) ? publication.id : null,
        whatsappStatus: publication && ["under_review", "approved"].includes(String(reviewStatus)) ? payoutWhatsappState(whatsappDelivery, publication.enabled) : null,
        whatsappCanResend: Boolean(publication && ["under_review", "approved"].includes(String(reviewStatus)) && canResendPayoutWhatsapp(whatsappDelivery)),
        publicationPaymentReady: paymentReadySubjectIds.has(workforceId),
        publicationTargetAmount: audience === "workforce" ? publication?.targetAmount ?? null : null,
        reviewToken,
        publicationDependencyHash: audience === "workforce" ? dependencyHash : null,
        publicationCalculationStatus: audience === "workforce" ? row.status : undefined,
        publicationLocations: publishableLocationsBySubject.get(String(row.reviewSubjectId)) ?? []
      };
    }),
    error: null
  };
}

export async function withPayoutPaymentSummaries(
  companyId: string,
  audience: "workforce" | "helpers",
  fromDate: string,
  toDate: string,
  rows: WorkforcePayoutRow[],
  { includeProcessingActionDetails = false }: { includeProcessingActionDetails?: boolean } = {}
): Promise<{ rows: WorkforcePayoutRow[]; error: string | null }> {
  if (!supabaseAdmin) return { rows, error: null };
  const admin = supabaseAdmin;
  const payoutRows = [...new Map(rows.flatMap((row) => row.reviewSubjectId && row.locationId
    ? [[`${row.reviewSubjectId.toLowerCase()}|${row.locationId.toLowerCase()}`, {
      workforce_id: row.reviewSubjectId,
      station_id: row.locationId,
      ...(audience === "helpers" ? {
        current_target_amount: row.netAmount,
        current_snapshot_hash: helperPayoutPublicationSnapshotHash(
          buildHelperPayoutPublicationSnapshot(row, fromDate, toDate)
        )
      } : {})
    }] as const]
    : [])).values()];
  if (!payoutRows.length) return { rows, error: null };
  type PaymentPreview = {
    workforce_id: string;
    station_id: string;
    current_target_amount: number | string;
    paid_amount: number | string;
    processing_amount: number | string;
    balance_payable: number | string;
    available_to_pay: number | string;
    history_count: number;
    payment_status: WorkforcePayoutPaymentSummary["status"];
    eligible: boolean;
    eligibility_code: string;
    eligibility_message: string;
  };
  const [previewResult, processingItemByPayoutRow, overlappingProcessing] = await Promise.all([
    loadPayoutPaymentPreviews<Record<string, unknown>, PaymentPreview, { code?: string; message: string; details?: string; hint?: string }>({
      rows: payoutRows,
      loadBatch: async (payoutChunk) => admin.rpc(audience === "helpers"
        ? "helper_preview_payout_payment_rows"
        : "workforce_preview_payout_payment_rows", {
          p_company_id: companyId,
          p_period_start: fromDate,
          p_period_end: toDate,
          p_rows: payoutChunk
        })
    }),
    includeProcessingActionDetails
      ? loadPayoutProcessingInstructions(admin, companyId, audience, fromDate, toDate, payoutRows)
      : Promise.resolve(new Map<string, { id: string; instructionAmount: number }>()),
    loadPayoutOverlappingProcessing(admin, companyId, audience, fromDate, toDate, payoutRows)
  ]);
  if (previewResult.error) return { rows, error: previewResult.error.message };
  const previews = previewResult.data.map(preview => withOverlappingProcessing(preview,
    overlappingProcessing.get(`${String(preview.workforce_id).toLowerCase()}|${String(preview.station_id).toLowerCase()}`)));
  const previewByPayoutRow = new Map(previews.map((preview) => [
    `${String(preview.workforce_id).toLowerCase()}|${String(preview.station_id).toLowerCase()}`,
    preview
  ]));
  return {
    rows: rows.map((row) => {
      const preview = row.reviewSubjectId && row.locationId
        ? previewByPayoutRow.get(`${row.reviewSubjectId.toLowerCase()}|${row.locationId.toLowerCase()}`)
        : undefined;
      const currentNetAmount = Number(preview?.current_target_amount ?? 0);
      const paidAmount = Number(preview?.paid_amount ?? 0);
      const payoutRowKey = row.reviewSubjectId && row.locationId
        ? `${row.reviewSubjectId.toLowerCase()}|${row.locationId.toLowerCase()}`
        : "";
      const processingInstruction = processingItemByPayoutRow.get(payoutRowKey);
      const summary: WorkforcePayoutPaymentSummary | undefined = preview ? {
        processingPaymentItemId: processingInstruction?.id ?? null,
        processingInstructionAmount: processingInstruction?.instructionAmount ?? null,
        currentNetAmount,
        paidAmount,
        processingAmount: Number(preview.processing_amount ?? 0),
        balancePayable: Number(preview.balance_payable ?? 0),
        availableToPay: Number(preview.available_to_pay ?? 0),
        overpaidAmount: Math.max(0, Math.round((paidAmount - currentNetAmount) * 100) / 100),
        historyCount: Number(preview.history_count ?? 0),
        status: preview.payment_status ?? null,
        eligible: preview.eligible === true,
        eligibilityCode: String(preview.eligibility_code ?? "").trim() || null,
        eligibilityMessage: String(preview.eligibility_message ?? "").trim() || null
      } : undefined;
      return {
        ...row,
        publicationPaymentReady: preview?.eligible === true,
        paymentSummary: summary,
        status: summary?.status ?? row.status
      };
    }),
    error: null
  };
}

export async function withPayoutSourcePaymentHolds(
  companyId: string,
  audience: "workforce" | "helpers",
  fromDate: string,
  toDate: string,
  rows: WorkforcePayoutRow[]
): Promise<{ rows: WorkforcePayoutRow[]; error: string | null }> {
  if (audience !== "workforce" || !supabaseAdmin) {
    return { rows, error: null };
  }
  const sourceKeys = new Set(rows.flatMap((row) =>
    workforcePayoutRowSourceIdentities(row).map(workforcePayoutSourceIdentityKey)
  ).filter(Boolean));
  if (!sourceKeys.size) return { rows, error: null };

  const result = await readAllRows(supabaseAdmin
    .from("workforce_payout_source_payment_hold_events")
    .select("id,station_id,provider_identity_key,provider_member_id_key,action,created_at")
    .eq("company_id", companyId)
    .eq("period_start", fromDate)
    .eq("period_end", toDate)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false }));
  if (result.error) return { rows, error: result.error.message };

  const latestActionBySource = new Map<string, string>();
  for (const event of result.data ?? []) {
    const key = workforcePayoutSourceIdentityKey({
      stationId: String(event.station_id ?? ""),
      providerIdentity: String(event.provider_identity_key ?? ""),
      providerMemberId: String(event.provider_member_id_key ?? "")
    });
    if (key && sourceKeys.has(key) && !latestActionBySource.has(key)) {
      latestActionBySource.set(key, String(event.action ?? ""));
    }
  }

  return {
    rows: rows.map((row) => {
      const sourceHeld = workforcePayoutRowSourceIdentities(row).some((source) =>
        latestActionBySource.get(workforcePayoutSourceIdentityKey(source)) === "hold"
      );
      if (!sourceHeld) return row;
      const paymentSummary = row.paymentSummary ? {
        ...row.paymentSummary,
        availableToPay: 0,
        status: "On Hold" as const,
        eligible: false,
        eligibilityCode: "payment_on_hold",
        eligibilityMessage: "This provider payout source is On Hold. Release the hold before creating a bank payment."
      } : undefined;
      return {
        ...row,
        publicationPaymentReady: false,
        paymentSummary,
        status: "On Hold"
      };
    }),
    error: null
  };
}
