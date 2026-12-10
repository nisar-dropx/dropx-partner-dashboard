import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./workforce-payout-table.tsx", import.meta.url), "utf8");
const pageSource = readFileSync(new URL("../app/payments/workforce-payouts/page.tsx", import.meta.url), "utf8");
const enrichmentSource = readFileSync(new URL("../lib/workforce-payout-row-enrichment.ts", import.meta.url), "utf8");

test("payout worksheet has its own location filter and omits the station Finance panel", () => {
  assert.match(pageSource, /<WorkforcePayoutTable/);
  assert.doesNotMatch(pageSource, /WorkforcePayoutStationBoard|loadWorkforceStationFinanceRequests|loadWorkforceStationReleaseStates/);
  assert.match(source, /const locations = controlledLocations \?\? uncontrolledLocations/);
  assert.match(source, /label="Location" onChange=\{\(values\) => \{ setLocations\(values\)/);
});

test("payout breakup identifies an aggregate attendance value by quantity and effective range", () => {
  assert.match(source, /Uploaded attendance range/);
  assert.match(source, /range\.quantity/);
  assert.match(source, /range\.effectiveFrom/);
  assert.match(source, /range\.effectiveTo/);
});

test("notification submit sends the signed page snapshot instead of requesting a full worksheet recalculation", () => {
  assert.match(enrichmentSource, /const publicationSnapshotHash = audience === ["']workforce["'][\s\S]*?workforcePayoutPublicationSnapshotHash\(/);
  assert.match(enrichmentSource, /publicationSnapshotHash,/);
  assert.match(enrichmentSource, /locationSetHash:[\s\S]*?workforcePayoutLocationSetHash/);
  assert.match(enrichmentSource, /publicationDependencyHash:\s*audience\s*===\s*["']workforce["']\s*\?\s*dependencyHash/);
  assert.match(source, /calculationSnapshot:\s*audience === ["']workforce["'][\s\S]*?\?\s*buildWorkforcePayoutPublicationSnapshot\(/);
  assert.match(source, /row\.publicationDependencyHash\s*\?\?\s*["']["']/);
});

test("notification submit names missing locations even when payout filters hide their rows", () => {
  assert.match(enrichmentSource, /publicationLocations:[\s\S]*?publishableLocationsBySubject/);
  assert.match(source, /missingPayoutNotificationLocations\(rows,\s*reviewSelectedRows,\s*audience\)/);
  assert.match(source, /selectedRow\.publicationLocations/);
  assert.match(source, /Missing locations:[\s\S]*?Clear or change the filters/);
});

test("Publish Payment uses an explicit confirmation dialog with WhatsApp opt-in disabled by default", () => {
  assert.match(source, /const \[publishDialogOpen, setPublishDialogOpen\] = useState\(false\)/);
  assert.match(source, /const \[sendWhatsAppNotification, setSendWhatsAppNotification\] = useState\(false\)/);
  assert.match(source, /setSendWhatsAppNotification\(false\)[\s\S]*?setPublishDialogOpen\(true\)/);
  assert.match(source, /`Publish Payment\$\{reviewSelectedRows\.length/);
  assert.match(source, /role="alertdialog"[\s\S]*?Publish Payment[\s\S]*?Send WhatsApp Notification/);
  assert.match(source, /type="checkbox"/);
  assert.match(source, /checked=\{sendWhatsAppNotification\}/);
  assert.match(source, /onChange=\{\(event\) => setSendWhatsAppNotification\(event\.target\.checked\)\}/);
  assert.match(source, /<button[^>]*>Cancel<\/button>[\s\S]*?<button[^>]*>\{reviewState\.busy \? "Publishing…" : "Publish Payment"\}<\/button>/);
});

test("publication sends the explicit WhatsApp choice without changing the payout payload", () => {
  assert.match(source, /body:\s*JSON\.stringify\(\{[\s\S]*?periodStart,[\s\S]*?periodEnd,[\s\S]*?sendWhatsAppNotification,[\s\S]*?items:/);
  assert.match(source, /calculationSnapshot:\s*audience === ["']workforce["'][\s\S]*?buildHelperPayoutPublicationSnapshot/);
  assert.doesNotMatch(source, /async function sendNotification\(\)[\s\S]{0,2200}window\.confirm/);
});

test("every selected-period viewer receives payment status while bank action details stay permission-gated", () => {
  assert.match(pageSource, /const canLoadPaymentSummaries = validPayoutPublicationPeriod\(period\.fromDate, period\.toDate\)/);
  assert.match(pageSource, /loadWorkforcePayoutBanks\(companyId, canProcessPayments\)/);
  assert.match(pageSource, /loadError \|\| !canLoadPaymentSummaries[\s\S]*?withPayoutPaymentSummaries\([\s\S]*?includeProcessingActionDetails: canProcessPayments/);
  assert.match(enrichmentSource, /includeProcessingActionDetails[\s\S]*?\? loadPayoutProcessingInstructions\(/);
  assert.match(source, /row\.paymentSummary\?\.status !== ["']Payment Processing["']/);
});

test("payout workspace keeps search and every filter directly visible while grouping secondary actions", () => {
  assert.match(source, /className="payout-search-strip"[\s\S]*?type="search"/);
  assert.match(source, /className="payout-filter-panel"[\s\S]*?label="Location"[\s\S]*?label="Designation"[\s\S]*?label="Provider"[\s\S]*?label="Payment method"[\s\S]*?label="Mapping status"[\s\S]*?label="Review status"/);
  assert.match(source, /<PayoutActionMenu label="Bank & payment">/);
  assert.match(source, /className="payout-selection-bar"/);
  assert.match(source, /className="payout-selection-hint"/);
});

test("a dispute payout-editor link seeds and keeps the DropX ID search", () => {
  assert.match(pageSource, /const initialSearch = typeof searchParams\.q === "string" \? searchParams\.q\.trim\(\) : ""/);
  assert.match(pageSource, /<WorkforcePayoutTable[\s\S]*?initialSearch=\{initialSearch\}/);
  assert.match(source, /initialSearch = ""/);
  assert.match(source, /const \[search, setSearch\] = useState\(initialSearch\)/);
  assert.match(source, /useEffect\(\(\) => \{\s*setSearch\(initialSearch\);\s*setPage\(1\);\s*\}, \[initialSearch\]\)/);
});

test("global payout actions are hidden without payout edit permission", () => {
  assert.match(source, /\{canEdit \? <div className="payout-global-actions">[\s\S]*?Export full CSV[\s\S]*?<\/div> : null\}/);
});

test("payout overview consolidates columns and exposes payment history directly when a processing row cannot be selected", () => {
  assert.match(source, /const tableColumnCount = showSelection \? 11 : 10/);
  assert.match(source, />Assignment<\/th>/);
  assert.match(source, />Gross \/ deductions<\/th>/);
  assert.match(source, /className="payout-row-open-cell"[\s\S]*?expanded \? "Close" : "Breakup"/);
  assert.match(source, /className="payout-detail-header"[\s\S]*?PaymentAllocationHistoryButton[\s\S]*?WorkforcePayoutBulkHold[\s\S]*?\{useProcessingPaymentHistory \? null : paymentHistory\}/);
  assert.match(source, /const useProcessingPaymentHistory = Boolean\(paymentHistory\)\s*&& canProcessPayments\s*&& isPayoutProcessing\(row\)\s*&& !canCancelProcessingPayment\(row\)/);
  assert.match(source, /className="payout-row-open-cell">\{useProcessingPaymentHistory \? paymentHistory : null\}/);
  assert.match(source, /canViewPaymentHistory && row\.reviewSubjectId && row\.locationId && row\.paymentSummary[\s\S]*?canManageStatus=\{canProcessPayments\}/);
});

test("individual hold and unhold live beside row history instead of inside payment history", () => {
  assert.match(source, /const canManageIndividualHold = canProcessPayments[\s\S]*?canViewPaymentHistory[\s\S]*?canChangePayoutHold\(row\)[\s\S]*?!individualHoldBlockedByProcessing/);
  assert.match(source, /canManageIndividualHold \? <WorkforcePayoutBulkHold[\s\S]*?mode="single"/);
  assert.match(source, /holdItems=\{isPayoutOnHold\(row\) \|\| !individualHoldTarget \? \[\] : \[individualHoldTarget\]\}/);
  assert.match(source, /releaseItems=\{isPayoutOnHold\(row\) && individualHoldTarget \? \[individualHoldTarget\] : \[\]\}/);
});
