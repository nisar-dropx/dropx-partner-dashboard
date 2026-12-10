import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildWorkforcePayoutBankSelectionIndex,
  buildWorkforcePayoutPreliminaryBalanceIndex,
  chunkPayoutRowsBySubject,
  duplicateAdvanceWorkforceIds,
  resolveWorkforcePayoutBankSelection,
  selectedWorkforcePayoutBankRows,
  workforcePayoutMappingLockSelectionIds,
  selectedWorkforcePayoutMappingUnlocks
} from "./workforce-payout-action-selection.ts";

const payoutTable = readFileSync(new URL("../components/workforce-payout-table.tsx", import.meta.url), "utf8");
const payoutPage = readFileSync(new URL("../app/payments/workforce-payouts/page.tsx", import.meta.url), "utf8");
const payoutRowEnrichment = readFileSync(new URL("./workforce-payout-row-enrichment.ts", import.meta.url), "utf8");
const payoutLoader = readFileSync(new URL("./workforce-payout-loader.ts", import.meta.url), "utf8");
const payoutPreviewBatching = readFileSync(new URL("./payout-payment-preview-batching.ts", import.meta.url), "utf8");
const postgrestInFilterBatching = readFileSync(new URL("./postgrest-in-filter-batching.ts", import.meta.url), "utf8");

test("relock targets only selected unlocked Workforce among all open corrections", () => {
  const unlocks = Array.from({ length: 44 }, (_, i) => ({ id: `unlock-${i}`, workforceId: `worker-${i}` }));
  assert.deepEqual(selectedWorkforcePayoutMappingUnlocks([], unlocks), []);
  const remap = { ...unlocks[0], impactedWorkforceIds: ["recipient"] };
  assert.deepEqual(selectedWorkforcePayoutMappingUnlocks([
    { reviewSubjectId: "recipient", publicationLockState: "unlocked" }
  ], [remap, unlocks[1]]), [remap]);
  const selected = [
    { reviewSubjectId: "worker-6", publicationLockState: "unlocked" },
    { reviewSubjectId: "worker-6", publicationLockState: "unlocked" },
    { reviewSubjectId: "worker-7", publicationLockState: "locked" },
    { reviewSubjectId: "worker-99", publicationLockState: "unlocked" }
  ];
  assert.deepEqual(selectedWorkforcePayoutMappingUnlocks(selected, unlocks), [unlocks[6]]);
  assert.deepEqual(selectedWorkforcePayoutMappingUnlocks([
    ...selected, { reviewSubjectId: "worker-20", publicationLockState: "unlocked" }
  ], unlocks).map((entry) => entry.id), ["unlock-6", "unlock-20"]);
  assert.match(payoutTable, /selectedWorkforcePayoutMappingUnlocks\(selectedRows, mappingUnlocks\)/);
  assert.match(payoutTable, /Relock &amp; republish selected/);
  assert.match(payoutTable, /className="payout-selection-actions"[\s\S]*?canManageLocks && relockTargets.length \? <button[\s\S]*?Relock &amp; republish selected/);
  assert.match(payoutTable, /relockTargets.map\(\(entry\) => entry.id\)/);
  assert.doesNotMatch(payoutTable, /const relockTargets = mappingUnlocks/);
});

test("payment setup conflict rows are excluded from every payout mutation", () => {
  assert.match(payoutTable, /function canManuallyEditPayout[\s\S]*?row\.mappingStatus !== "Payment setup conflict"/);
  assert.match(payoutTable, /function canDeductAdvanceFromPayout[\s\S]*?row\.paymentDetailsAvailable/);
  assert.match(payoutTable, /function canChangePayoutHold[\s\S]*?row\.mappingStatus !== "Payment setup conflict"/);
  assert.match(payoutTable, /function canCreateBankPayment[\s\S]*?row\.paymentDetailsAvailable/);
  assert.match(payoutTable, /row\.mappingStatus === "Payment setup conflict"[\s\S]*?>Payment setup conflict</);
  assert.match(payoutLoader, /if \(row\.mappingStatus === "Payment setup conflict"\) return row/);
  assert.doesNotMatch(payoutLoader, /if \(providerAttendanceConflict\) return \{ rows: \[\]/);
});

test("attendance loading and ownership retain the station identity", () => {
  assert.match(payoutLoader, /workforce_payout_attendance_facts"\)[\s\S]*?\.select\("id,workforce_id,employee_id,contractor_id,field_executive_id,location_id,station_code,punch_date/);
  assert.match(payoutLoader, /providerAttendanceLocationKey\(canonicalWorkforceId, stationId, row\.punch_date\)/);
  assert.match(payoutLoader, /attendanceOwnerOn\(String\(worker\.id\), String\(mapping\.station_id\), date\)/);
});

test("advance selection detects a Workforce member repeated across payout locations", () => {
  const duplicates = duplicateAdvanceWorkforceIds([
    { reviewSubjectId: "workforce-1", locationId: "station-a" },
    { reviewSubjectId: "workforce-2", locationId: "station-a" },
    { reviewSubjectId: "workforce-1", locationId: "station-b" }
  ]);

  assert.deepEqual([...duplicates], ["workforce-1"]);
});

test("advance selection also rejects duplicate loader rows for the same Workforce and location", () => {
  const duplicates = duplicateAdvanceWorkforceIds([
    { reviewSubjectId: "workforce-1", locationId: "station-a" },
    { reviewSubjectId: "workforce-1", locationId: "station-a" },
    { reviewSubjectId: "", locationId: "station-a" },
    { reviewSubjectId: null, locationId: "station-b" }
  ]);

  assert.deepEqual([...duplicates], ["workforce-1"]);
});

test("mapping unlock selection keeps one published locked entry per Workforce in first-seen order", () => {
  const rows = [
    { reviewSubjectId: " workforce-2 ", publicationLockState: "locked", locationId: "station-a" },
    { reviewSubjectId: "workforce-1", publicationLockState: "locked", locationId: "station-a" },
    { reviewSubjectId: "workforce-2", publicationLockState: "locked", locationId: "station-b" },
    { reviewSubjectId: "workforce-3", publicationLockState: "unlocked", locationId: "station-a" },
    { reviewSubjectId: "workforce-unpublished", publicationLockState: null, locationId: "station-a" },
    { reviewSubjectId: "workforce-without-publication" }
  ];

  assert.deepEqual(workforcePayoutMappingLockSelectionIds(rows, "locked"), ["workforce-2", "workforce-1"]);
});

test("mapping relock selection filters for unlocked publications and ignores missing Workforce IDs", () => {
  const rows = [
    { reviewSubjectId: "workforce-3", publicationLockState: "unlocked", locationId: "station-a" },
    { reviewSubjectId: "", publicationLockState: "unlocked", locationId: "station-a" },
    { reviewSubjectId: null, publicationLockState: "unlocked", locationId: "station-b" },
    { publicationLockState: "unlocked", locationId: "station-c" },
    { reviewSubjectId: "workforce-1", publicationLockState: "locked", locationId: "station-a" },
    { reviewSubjectId: "workforce-3", publicationLockState: "unlocked", locationId: "station-b" },
    { reviewSubjectId: "workforce-2", publicationLockState: "unlocked", locationId: "station-c" },
    { reviewSubjectId: "workforce-unpublished", publicationLockState: null, locationId: "station-a" }
  ];
  const originalRows = structuredClone(rows);

  assert.deepEqual(workforcePayoutMappingLockSelectionIds(rows, "unlocked"), ["workforce-3", "workforce-2"]);
  assert.deepEqual(rows, originalRows);
});

test("unlimited UI selections are divided into safe action requests without splitting a profile", () => {
  const rows = [
    ...Array.from({ length: 49 }, (_, index) => ({ id: `a-${index}`, reviewSubjectId: `worker-${index}` })),
    { id: "shared-a", reviewSubjectId: "shared-worker" },
    { id: "shared-b", reviewSubjectId: "shared-worker" },
    ...Array.from({ length: 51 }, (_, index) => ({ id: `b-${index}`, reviewSubjectId: `later-${index}` }))
  ];
  const chunks = chunkPayoutRowsBySubject(rows, 50);

  assert.equal(chunks.flat().length, rows.length);
  assert.ok(chunks.every((chunk) => chunk.length <= 50));
  assert.equal(chunks.filter((chunk) => chunk.some((row) => row.reviewSubjectId === "shared-worker")).length, 1);
  assert.deepEqual(chunks.flat().map((row) => row.id), rows.map((row) => row.id));
});

test("large bank selections use one indexed pass and preserve every checked location row", () => {
  const rows = Array.from({ length: 12_000 }, (_, index) => ({
    id: `row-${index}`,
    reviewSubjectId: `worker-${Math.floor(index / 2)}`,
    locationId: `station-${index}`,
    eligible: true,
    availableToPay: Math.floor(index / 2) + 1
  }));
  let eligibilityChecks = 0;
  let amountReads = 0;
  const index = buildWorkforcePayoutBankSelectionIndex(
    rows,
    (row) => {
      eligibilityChecks += 1;
      return row.eligible;
    },
    (row) => {
      amountReads += 1;
      return row.availableToPay;
    }
  );
  const selectedRowIds = new Set(rows.map((row) => row.id));
  const selection = resolveWorkforcePayoutBankSelection(index, selectedRowIds);

  assert.equal(eligibilityChecks, rows.length);
  assert.equal(amountReads, 12_000);
  assert.equal(index.size, 12_000);
  assert.equal(selection.payoutRows.length, 12_000);
  assert.equal(selection.totalAmount, 36_006_000);
  assert.deepEqual(index.get("row-0"), {
    workforceId: "worker-0",
    stationId: "station-0",
    availableToPay: 1
  });

  selectedRowIds.delete("row-9");
  const partialSelection = resolveWorkforcePayoutBankSelection(index, selectedRowIds);
  assert.equal(partialSelection.payoutRows.some((row) => row.workforceId === "worker-4" && row.stationId === "station-9"), false);
  assert.equal(partialSelection.payoutRows.length, 11_999);

  selectedRowIds.delete("row-8");
  const profileRemovedSelection = resolveWorkforcePayoutBankSelection(index, selectedRowIds);
  assert.equal(profileRemovedSelection.payoutRows.some((row) => row.workforceId === "worker-4"), false);
  assert.equal(profileRemovedSelection.payoutRows.length, 11_998);
});

test("one checked T1013 row selects only that location balance", () => {
  const rows = [
    {
      id: "t1013-production-klza",
      reviewSubjectId: "t1013-workforce",
      locationId: "klza",
      netAmount: 71_125.56,
      bankActionable: true,
      paymentSummary: { paidAmount: 0, processingAmount: 0 }
    },
    {
      id: "t1013-kbwe",
      reviewSubjectId: "t1013-workforce",
      locationId: "kbwe",
      netAmount: 474.01,
      bankActionable: true,
      paymentSummary: { paidAmount: 0, processingAmount: 0 }
    },
    {
      id: "manual-only-row",
      reviewSubjectId: "manual-only-workforce",
      locationId: "manual-station",
      netAmount: 500,
      bankActionable: false,
      paymentSummary: { paidAmount: 0, processingAmount: 0 }
    }
  ];
  const rowBalances = buildWorkforcePayoutPreliminaryBalanceIndex(rows);
  assert.equal(rowBalances.get("t1013-production-klza"), 71_125.56);
  assert.equal(rowBalances.get("t1013-kbwe"), 474.01);
  const index = buildWorkforcePayoutBankSelectionIndex(
    rows,
    (row) => row.bankActionable,
    (row) => rowBalances.get(row.id) ?? 0
  );
  const productionSelectedRows = [rows[0], rows[2]];
  const productionSelections = selectedWorkforcePayoutBankRows(
    productionSelectedRows,
    (row) => row.bankActionable
  );
  assert.deepEqual(productionSelections, [{ workforceId: "t1013-workforce", stationId: "klza" }]);

  const productionRowSelection = resolveWorkforcePayoutBankSelection(
    index,
    new Set(productionSelectedRows.map((row) => row.id))
  );
  assert.deepEqual(productionRowSelection, {
    payoutRows: [{ workforceId: "t1013-workforce", stationId: "klza" }],
    totalAmount: 71_125.56
  });

  const kbweRowSelection = resolveWorkforcePayoutBankSelection(
    index,
    new Set([rows[1].id])
  );
  assert.deepEqual(kbweRowSelection, {
    payoutRows: [{ workforceId: "t1013-workforce", stationId: "kbwe" }],
    totalAmount: 474.01
  });
});

test("multi-row bank selection keeps each eligible payout identity once", () => {
  const index = buildWorkforcePayoutBankSelectionIndex(
    [
      { id: "worker-a-primary", reviewSubjectId: "worker-a", locationId: "station-a", availableToPay: 1_250 },
      { id: "worker-a-secondary", reviewSubjectId: "worker-a", locationId: "station-a", availableToPay: 1_250 },
      { id: "worker-b", reviewSubjectId: "worker-b", locationId: "station-b", availableToPay: 875 },
      { id: "worker-c-ineligible", reviewSubjectId: "worker-c", locationId: "station-c", availableToPay: 600, eligible: false }
    ],
    (row) => row.eligible !== false,
    (row) => row.availableToPay
  );

  const selection = resolveWorkforcePayoutBankSelection(
    index,
    new Set(["worker-a-primary", "worker-a-secondary", "worker-b", "worker-c-ineligible"])
  );

  assert.deepEqual(selection, {
    payoutRows: [
      { workforceId: "worker-a", stationId: "station-a" },
      { workforceId: "worker-b", stationId: "station-b" }
    ],
    totalAmount: 2_125
  });
});

test("pending-publication bank selection keeps preliminary balances per location row", () => {
  const balances = buildWorkforcePayoutPreliminaryBalanceIndex([
    {
      id: "worker-1|station-a",
      reviewSubjectId: "worker-1",
      locationId: "station-a",
      netAmount: 800,
      paymentSummary: { paidAmount: 250, processingAmount: 0 }
    },
    {
      id: "worker-1|station-b",
      reviewSubjectId: "worker-1",
      locationId: "station-b",
      netAmount: 450.25,
      paymentSummary: { paidAmount: 250, processingAmount: 0 }
    },
    {
      id: "worker-1|station-b",
      reviewSubjectId: "worker-1",
      locationId: "station-b",
      netAmount: 450.25,
      paymentSummary: { paidAmount: 250, processingAmount: 0 }
    },
    {
      id: "worker-2|station-a",
      reviewSubjectId: "worker-2",
      locationId: "station-a",
      netAmount: 100,
      paymentSummary: { paidAmount: 25, processingAmount: 75 }
    },
    { id: "unmapped", reviewSubjectId: null, netAmount: 9_999 }
  ]);

  assert.equal(balances.get("worker-1|station-a"), 550);
  assert.equal(balances.get("worker-1|station-b"), 200.25);
  assert.equal(balances.get("worker-2|station-a"), 0);
  assert.equal(balances.has("unmapped"), false);
});

test("payout UI allows selected Workforce locations without showing advance warnings for publication", () => {
  assert.match(payoutTable, /import\s*\{\s*isWorkforcePayoutDisplayPublishable\s*\}\s*from\s*["']@\/lib\/workforce-payout-publication-eligibility["']/);
  assert.match(
    payoutTable,
    /function\s+canSendPayoutForReview\(row:[^)]+,\s*audience:[^)]+\)[\s\S]*?isWorkforcePayoutDisplayPublishable\(row\.status\)/,
    "Workforce and Helper notification selection must use the shared zero-payout eligibility rule."
  );
  assert.match(payoutTable, /advanceSelectionConflictIds\s*=\s*useMemo\(\(\)\s*=>\s*duplicateAdvanceWorkforceIds\(advanceSelectedRows\)/);
  assert.match(payoutTable, /if\s*\(hasAdvanceSelectionConflict\)[\s\S]*?Select one location row per Workforce member[\s\S]*?return;/);
  assert.match(payoutTable, /disabled=\{!advanceSelectedRows\.length\s*\|\|\s*hasAdvanceSelectionConflict/);
  assert.match(payoutTable, /title=\{hasAdvanceSelectionConflict\s*\?\s*["']Select one location row per Workforce member to deduct pending advances\./);
  assert.doesNotMatch(payoutTable, /advance-deduction-selection-help|Publish Payment requires every publishable location row/i);
  assert.match(payoutTable, /const missingLocations = audience === "helpers"\s*\? missingPayoutNotificationLocations\(rows, reviewSelectedRows, audience\)\s*: \[\]/);
  assert.doesNotMatch(payoutTable, /maxActionSelection|actionSelectionLimitReached|actionSelectionTarget/);
  assert.match(payoutTable, /setSelected\(new Set\(selectable\.map\(\(row\)\s*=>\s*row\.id\)\)\)/);
  assert.match(payoutTable, /selectedRows\.filter\(\(row\)\s*=>\s*canSendPayoutForReview\(row,\s*audience\)\)/);
  assert.match(payoutTable, /chunkPayoutRowsBySubject\(reviewSelectedRows,\s*MAX_WORKFORCE_PAYOUT_NOTIFICATION_SELECTION\)/);
  assert.match(payoutTable, /items:\s*chunk\.map/);
  assert.doesNotMatch(payoutTable, /bankWorkforceIds[\s\S]{0,400}\.slice\(0,\s*50\)/);
  assert.match(payoutTable, /buildWorkforcePayoutBankSelectionIndex\(\s*rows,\s*\(row\) => bankActionableIds\.has\(row\.id\)/);
  assert.match(payoutTable, /resolveWorkforcePayoutBankSelection\(\s*bankSelectionIndex,\s*selected\s*\)/);
  assert.match(payoutTable, /const selectedBankUnavailableCount = selectedRows\.length - selectedBankEligibleRowCount/);
  assert.match(payoutTable, /Eligible rows remain available and are not blocked by the excluded selection/);
  assert.doesNotMatch(payoutTable, /const bankWorkforceIds/);
});

test("publication-refresh-pending rows remain explicit preliminary bank candidates", () => {
  assert.match(payoutTable, /eligibilityCode\?\.trim\(\)\.toLowerCase\(\) === "publication_refresh_pending"/);
  assert.match(
    payoutTable,
    /const canRefreshCandidate = audience === "workforce"[\s\S]*?publicationRefreshPending\(row\)[\s\S]*?preliminaryAvailableToPay > 0/
  );
  assert.match(payoutTable, /hasActiveWorkforceProfileStatus/);

  assert.match(payoutTable, /audience === "helpers" \|\| row\.panAadhaarStatus !== "NOT LINKED"/);
  assert.match(payoutTable, /visibleStatus === "payment processing"/);
  assert.match(payoutTable, /visibleStatus === "payment on hold"/);
  assert.match(payoutTable, /audience === "workforce" && visibleStatus === "pan not linked"/);
  assert.match(payoutTable, /bankActionableIds\.has\(row\.id\)/);
  assert.match(payoutTable, /Refresh before bank file · eligibility rechecked/);
  assert.match(payoutTable, /No stale publication will be paid/);

  assert.doesNotMatch(payoutTable, /Bank file: Active profiles only/);
});

test("published and mapping-unlocked payouts remain available for manual input editing", () => {
  assert.match(payoutTable, /function canManuallyEditPayout[\s\S]*?paymentSummary\?\.status !== "Payment Processing"/);
  const manualGuard = payoutTable.match(/function canManuallyEditPayout[\s\S]*?\n\}/)?.[0] ?? "";
  assert.doesNotMatch(manualGuard, /publicationLockState/);
  assert.match(payoutTable, /\|\| \(canManuallyEdit && canManuallyEditPayout\(row\)\)/);
});

test("selected-month enrichment and high-cardinality loader reads use bounded parallel batches", () => {
  assert.match(payoutRowEnrichment, /mapWithConcurrency\(chunkedValues\(ids, 100\), 4/);
  assert.match(payoutRowEnrichment, /loadPayoutPaymentPreviews<[^>]+>/);
  assert.match(payoutPreviewBatching, /PAYOUT_PAYMENT_PREVIEW_BATCH_SIZE = 50/);
  assert.match(payoutPreviewBatching, /PAYOUT_PAYMENT_PREVIEW_CONCURRENCY = 3/);
  assert.match(payoutPreviewBatching, /loadPreviewBatchWithTimeoutSplit/);
  assert.match(payoutLoader, /mapWithConcurrency\(chunkedValues\(payoutInputWorkforceIds, 100\), 3/);
  assert.match(payoutLoader, /mapWithConcurrency\(jobs, 4/);
  assert.match(postgrestInFilterBatching, /POSTGREST_IN_FILTER_BATCH_SIZE = 100/);
  assert.match(payoutLoader, /values: sourceIds,[\s\S]*?in\("source_profile_id", sourceIdChunk\)/);
  assert.match(payoutLoader, /values: sourceIds,[\s\S]*?in\("id", sourceIdChunk\)/);
  assert.match(payoutLoader, /values: workforceIds,[\s\S]*?in\("account_id", workforceIdChunk\)/);
});

test("published mapping corrections are audited, company-wide and explicitly relocked", () => {
  assert.match(payoutPage, /from\("workforce_payout_mapping_unlocks"\)/);
  assert.match(payoutPage, /rpc\("workforce_payout_mapping_unlock_impacted_ids"/);
  assert.match(payoutPage, /authorization\.hasAllLocationAccess/);
  assert.match(payoutPage, /canManageMappingLocks\s*\?\s*loadOpenMappingUnlocks\(/);
  assert.ok(
    payoutPage.indexOf("const canManageMappingLocks") < payoutPage.indexOf("? loadOpenMappingUnlocks("),
    "The all-location edit gate must run before service-role open-correction data is loaded."
  );
  assert.match(payoutPage, /publicationLockState/);
  assert.match(payoutTable, /Unlock mapping \(/);
  assert.match(payoutTable, /Relock &amp; republish/);
  assert.match(payoutTable, /\/api\/payments\/workforce-payouts\/mapping-locks/);
  assert.match(payoutTable, /role="alertdialog"/);
  assert.match(payoutTable, /crypto\.randomUUID\(\)/);
  assert.match(payoutTable, /last stable payout remains in DropX One as revising/i);
  assert.match(payoutTable, /silent payout revision in Dashboard and DropX One/i);
});

test('only Active Workforce statuses can select an otherwise eligible bank balance',async()=>{
 const ts=await import('typescript');
 const fn=payoutTable.match(/function canCreateBankPayment[\s\S]*?\n}/)[0];
 const compiled=ts.transpileModule(fn,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const canCreate=new Function('publicationRefreshPending','isPayoutOnHoldStatus','hasActiveWorkforceProfileStatus',compiled+';return canCreateBankPayment;')(()=>false,s=>['on hold','payment on hold'].includes(s),r=>r.dropxStatus==='Active');
 const row={dropxStatus:'Active',reviewSubjectId:'worker',paymentDetailsAvailable:true,publicationPaymentReady:true,publicationLockState:'locked',panAadhaarStatus:'LINKED',paymentSummary:{eligible:true,availableToPay:7177.5,status:'Payment Published'}};
 assert.equal(canCreate({...row,dropxStatus:'Active'},'workforce'),true);
 for(const dropxStatus of ['Returned','Pending','Inactive','Offboarded','Resignation Pending']) assert.equal(canCreate({...row,dropxStatus},'workforce'),false,dropxStatus);
 assert.equal(canCreate({...row,panAadhaarStatus:'NOT LINKED'},'workforce'),false);
 assert.equal(canCreate({...row,paymentSummary:{eligible:false,availableToPay:0,status:'Payment On Hold'}},'workforce'),false);
 assert.equal(canCreate({...row,publicationLockState:'unlocked'},'workforce'),false);
});
