import type { NlCase } from "./nl-loss-policy";
import type { LedgerLine } from "./nl-recovery-ledger-view";
import { indiaMonth, recoveryQueueState, RECOVERY_QUEUE_LABELS } from "./loss-recovery-queue-policy.ts";
import { redisputeStatus } from "./loss-redispute-queue.ts";

function decision(w: NonNullable<NlCase["redispute"]>) {
  const state = w.workflow_status || w.followup_status || "";
  if (state === "lost") return "Rejected";
  if (state === "won") return "Approved · non-recoverable";
  if (w.enabled && ["filed", "with_vendor"].includes(state)) return "Awaiting Amazon response";
  if (w.enabled && state === "approved") return "Ready to raise TT";
  return redisputeStatus({ ...w, followup_status: state }) || "Unrecorded";
}

const keyOf = (row: NlCase | LedgerLine) => row.month + "|" + row.case_key;

// Join only onto visible case windows. One case can have multiple payroll lines,
// multiple designations and a separate occurrence in a different loss month.
export function redisputeRows(cases: NlCase[], lines: LedgerLine[], period = indiaMonth()) {
  const ledger = new Map<string, Map<string, LedgerLine>>();
  for (const line of lines) {
    const key = keyOf(line);
    if (!ledger.has(key)) ledger.set(key, new Map());
    ledger.get(key)!.set(line.employee_ref, line);
  }
  const seen = new Set<string>();
  return cases.flatMap(row => {
    const key = keyOf(row), w = row.redispute;
    if (!w || seen.has(key)) return [];
    seen.add(key);
    const entries = Array.from(ledger.get(key)?.values() ?? []);
    const plan = row.recovery?.is_deleted ? null : row.recovery;
    const roles = Array.from(new Set([...(plan?.allocations || []), ...entries]
      .map(person => person.designation?.trim()).filter((role): role is string => !!role))).sort();
    const s = recoveryQueueState(row, entries, period);
    const received = s.verifiedReceipt ? Number(plan?.recovery_details?.received_amount || 0) : 0;
    const recovered = Math.max(s.deducted, received);
    let recovery = RECOVERY_QUEUE_LABELS[s.status] || "Needs review";
    if (s.status === "redispute_won" && recovered > 0) recovery = "Review earlier deductions";
    else if (s.status === "update" && !plan && !recovered) recovery = "Allocation required";
    else if (s.status === "recovered" && (!recovered || recovered !== row.amount)) recovery = "Needs review";
    else if (s.outstanding > 0 && recovered > 0 && !w.enabled && s.status !== "review") recovery = "Partially recovered";
    return [{
      key, month: row.month, station: row.station_code || "Unmapped",
      tid: row.details.tid || row.case_key, ticket: w.tt_reference || "",
      roles: roles.length ? roles : ["No role recorded"], status: decision(w),
      recovery, amount: row.amount, recovered, outstanding: s.outstanding, waived: s.waived,
      updated: w.updated_at || "",
    }];
  });
}
export type StatusRow = ReturnType<typeof redisputeRows>[number];
export const dimensions = ["month", "roles", "station", "status", "recovery"] as const;
export type Dimension = typeof dimensions[number];
export type StatusFilters = Record<Dimension, string[]>;
export const initialFilters = (month: string[] = []): StatusFilters =>
  ({ month, roles: [], station: [], status: [], recovery: [] });

export function statusResults(rows: StatusRow[], query: string, filters: StatusFilters) {
  const term = query.trim().toLowerCase();
  const facets = { month: new Set(filters.month), roles: new Set(filters.roles),
    station: new Set(filters.station), status: new Set(filters.status), recovery: new Set(filters.recovery) };
  const matches = rows.filter(row => {
    if (term && ![row.tid, row.ticket, row.station].join(" ").toLowerCase().includes(term)) return false;
    const values = (d: Dimension) => d === "roles" ? row.roles : [row[d]];
    const failed = dimensions.filter(d => filters[d].length && !values(d).some(v => filters[d].includes(v)));
    // Each menu ignores only its own selection, including when there are no matches.
    if (failed.length <= 1) {
      for (const d of failed.length ? failed : dimensions) for (const v of values(d)) facets[d].add(v);
    }
    return failed.length === 0;
  });
  return { matches, facets };
}

// Store amounts as integer paise. Outcomes use the case value, collections
// use actual receipts/deductions, including partial recoveries.
export type StatusAmount = { count: number; paise: number };
export function statusSummary(rows: StatusRow[]) {
  const empty = (): StatusAmount => ({ count: 0, paise: 0 });
  const summary = () => ({
    cases: empty(), outcomes: new Map<string, StatusAmount>(), full: empty(),
    collected: empty(), balance: empty(),
  });
  const total = summary();
  const months = new Map<string, ReturnType<typeof summary>>();
  const add = (bucket: StatusAmount, rupees: number) => {
    bucket.count++;
    bucket.paise += Math.round(rupees * 100);
  };
  for (const row of rows) {
    const month = months.get(row.month) ?? summary();
    months.set(row.month, month);
    for (const group of [total, month]) {
      add(group.cases, row.amount);
      const outcome = group.outcomes.get(row.status) ?? empty();
      add(outcome, row.amount);
      group.outcomes.set(row.status, outcome);
      if (row.recovery === "Recovered") add(group.full, row.recovered);
      if (row.recovered > 0) add(group.collected, row.recovered);
      if (row.outstanding > 0) add(group.balance, row.outstanding);
    }
  }
  const outcomes = [...new Set(["Awaiting Amazon response", "Approved · non-recoverable", "Rejected",
    ...[...total.outcomes.keys()].sort()])];
  const monthly = [...months.entries()].sort(([a], [b]) => b.localeCompare(a));
  return { total, outcomes, monthly };
}
