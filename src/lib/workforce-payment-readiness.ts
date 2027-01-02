import type { WorkforcePayoutRow as Row } from "../components/workforce-payout-table";
import { workforcePayoutFacetValues } from "./workforce-payout-filters.ts";
import { DAY_RATE_CEILING } from "./workforce-payout-checks.ts";
import { isKilometreField } from "./workforce-route-distance.ts";
import { workforcePayoutPaymentEligibilityLabel, workforcePayoutTargetAmountsMatch } from "./workforce-payout-payment-summary.ts";

export type SourceGap = {
  station: string; provider: string; day: string | null; member: string | null;
  kind: "prior" | "detail" | "excluded"; units: number | null;
};
export type SourceChecks = { gaps: SourceGap[]; clearanceOff: boolean };
export type ReadinessOptions = { sources: SourceChecks | null; limited: boolean; canMap: boolean };
type Issue = { reason: string; action: string; link?: "mapping" | "review" };
const cents = (value: number) => Math.round((value + Number.EPSILON) * 100);

function evidence(row: Row) {
  const earned = new Map<string, number>();
  const excluded = new Set<string>();
  const mismatched = new Set<string>();
  for (const day of row.dailyBreakdown) {
    if (day.exclusion) excluded.add(day.date);
    for (const line of day.lines) {
      if (line.componentType !== "production" || isKilometreField(line.code)) continue;
      // A manual inclusion may restore part of an otherwise excluded day.
      if (day.exclusion && line.inclusionBaseCount == null) continue;
      if (line.count > 0 && line.rate > 0 && cents(line.amount) !== cents(line.count * line.rate)) {
        mismatched.add(day.date);
        continue;
      }
      if (line.count > 0 && line.rate > 0 && line.amount > 0) {
        earned.set(day.date, (earned.get(day.date) ?? 0) + line.amount);
      }
    }
  }
  const amount = [...earned.values()].reduce((sum, value) => sum + cents(value), 0);
  const backed = amount > 0 && amount === cents(row.grossPayment) && amount === cents(row.baseAmount)
    && !row.additions && !row.incentiveAmount && !mismatched.size;
  return { dates: [...earned.keys()].sort(), amount: amount / 100, backed,
    mismatched: [...mismatched].sort(), excluded: [...excluded].sort() };
}

function inspect(row: Row & { bankFileStatus?: string }, earnedElsewhere: boolean, gaps: SourceGap[], limited: boolean) {
  const proof = evidence(row);
  const issues: Issue[] = [];
  const add = (reason: string, action: string, link?: Issue["link"]) => issues.push({ reason, action, link });
  const { paymentSummary: bank, netAmount: net, grossPayment: gross, workDays: days } = row;
  const status = row.publicationCalculationStatus ?? row.status;
  const nil = /^nill? mapped$/i.test(row.mappingStatus);
  const setup = row.mappingStatus === "Payment setup conflict";
  const published = row.publicationTargetAmount;
  const changed = published != null && !workforcePayoutTargetAmountsMatch(net, published);
  const paid = bank?.paidAmount ?? 0, processing = bank?.processingAmount ?? 0;
  const outstanding = cents(net) > cents(paid + processing);
  const hasPreview = Boolean(bank && bank.eligible != null);
  const previewMismatch = bank?.eligible && !changed && published != null &&
    (!workforcePayoutTargetAmountsMatch(bank.availableToPay, net - paid - processing)
      || (bank.currentNetAmount != null && !workforcePayoutTargetAmountsMatch(bank.currentNetAmount, net)));
  const code = bank?.eligibilityCode;
  const incomplete = limited || ((Boolean(row.reviewSubjectId) || net > 0) && !hasPreview);

  if (cents(paid) > Math.max(0, cents(net)))
    add("Paid above target", "Reconcile settled instructions against the revised net.");
  else if (processing > 0 && cents(paid + processing) > Math.max(0, cents(net)))
    add("Processing above balance", "Check bank status before another instruction.");
  if (changed) add("Net changed", "Compare with the published amount and refresh the review.");
  if (bank?.status === "Payment Failed" && outstanding) add("Bank failure", "Reconcile the failed attempt before retrying.");
  const gate = bank && workforcePayoutPaymentEligibilityLabel(bank);
  if (gate && code !== "publication_missing" && !(changed && code === "publication_refresh_pending")
      && (outstanding || code === "payment_on_hold" || code === "payout_dispute_open"))
    add(gate, bank?.eligibilityMessage || "Review the payment restriction before release.");
  if (code !== "payment_on_hold" && /^(payment )?on hold$/i.test(row.status))
    add("Payment on hold", "Verify the source hold before release.");
  if (previewMismatch || (outstanding && processing <= 0 && code === "no_positive_balance" && !changed))
    add("Balance mismatch", "Reconcile the current net with the bank ledger.");
  if (outstanding && bank?.eligible && row.bankFileStatus === "Blocked")
    add("Worksheet restriction", "Check profile, PAN, hold and publication lock before payment.");
  if (row.crossStationPay?.dates.length)
    add("Fixed and per-packet pay", "The same ID earns both at different stations. Verify the agreed rates before release.", "mapping");
  if (row.crossStationPay?.pendingDates.length)
    add("Per-packet pay with attendance pending", "Check the ID and pay terms at both stations before confirming attendance.", "review");
  if ((setup || status === "Configuration incomplete") && row.readinessDates?.length && row.reportUnits == null)
    add("Station decision", "Check the flagged dates in Worked ID Review and recalculate the month.", "review");
  else if (setup || row.mappingStatus === "Mapping conflict" || row.mappingStatus === "ID not mapped")
    add(row.mappingStatus, "Verify the provider ID, owner and effective dates.", "mapping");
  else if (status === "Configuration incomplete" || status === "Payment method not allocated" || status === "Route distance pending")
    add(status, "Check the effective payment method and missing inputs.", "mapping");
  else if (net > 0 && !row.paymentDetailsAvailable)
    add("Pay setup missing", "Verify the payment configuration.", "mapping");

  if (gaps.length && (days > 0 || gross > 0 || row.reportUnits || row.deductions > 0))
    add("Check imports", "Compare the station feed with delivery detail or last month before relying on totals.");
  if (proof.mismatched.length) add("Rate mismatch", "Compare daily units × rate with the calculated amount.");
  if (/unavailable/i.test(row.workDaysSource) && !proof.backed && gross > 0)
    add("Days unavailable", "Verify the attendance source and pay basis.");
  else if (days <= 0 && (net > 0 || gross > 0) && !proof.backed)
    add("Pay without verified days", "Check fixed pay, additions and credited production.");
  if (days > 0 && gross <= 0)
    add("Work with zero gross", earnedElsewhere ? "Gross exists on another row. Verify the allocation."
      : nil ? "Confirm the NIL agreement." : "Check duty, exclusions and the assigned ID.", "mapping");
  if (row.deductions > 0 && cents(row.deductions) > cents(gross))
    add("Deductions above gross", row.deductionBreakdown.some(d => d.code === "ADVANCE_RECOVERY")
      ? "Reconcile the advance and remaining balance." : "Reconcile deductions and recoveries.");
  const basis = proof.backed ? proof.dates.length : days;
  if (basis > 0 && gross / basis > DAY_RATE_CEILING)
    add("High daily average", "Check rates and units above ₹2,500 per earning day.");
  const state = issues.length ? "Needs attention" : incomplete ? "Incomplete"
    : outstanding && (code === "publication_missing" || published == null) ? "Awaiting publish"
    : processing > 0 ? "Processing" : paid > 0 && !outstanding ? "Paid"
    : outstanding && bank?.eligible && bank.availableToPay > 0 ? "Bank preview eligible"
    : outstanding ? "Incomplete" : "No balance";
  return { row, issues, proof, state, incomplete, paid, processing, gaps };
}

export function paymentReadiness(rows: Row[], options: ReadinessOptions) {
  const earningSubjects = new Set(rows.filter(r => r.grossPayment > 0 && r.reviewSubjectId).map(r => r.reviewSubjectId));
  const feeds = new Map<string, SourceGap[]>();
  for (const gap of options.sources?.gaps ?? []) {
    if (gap.kind === "excluded") continue;
    const key = gap.station + "|" + gap.provider.toLowerCase();
    const list = feeds.get(key) ?? [];
    list.push(gap);
    feeds.set(key, list);
  }
  const results = rows.map(row => inspect(row, earningSubjects.has(row.reviewSubjectId),
    workforcePayoutFacetValues(row.provider).flatMap(name => feeds.get(row.location + "|" + name.toLowerCase()) ?? []),
    options.limited || !options.sources));
  const attention = results.filter(entry => entry.issues.length);
  return { results, attention: attention.length,
    incomplete: results.filter(entry => entry.incomplete || entry.state === "Incomplete").length,
    flaggedNet: attention.reduce((sum, entry) => sum + cents(entry.row.netAmount), 0) / 100 };
}
