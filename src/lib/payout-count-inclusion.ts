import type { WorkforcePayoutLine, WorkforcePayoutRow } from "../components/workforce-payout-table";

type Day = WorkforcePayoutRow["dailyBreakdown"][number];
export type CountInclusion = { work_date: string; field_code: string; rate: number; source_key: string; included_units: number };

// Bind overrides to the original exclusion, not just a date that may later change owner or rate.
export function countInclusionSource(day: Day, line: WorkforcePayoutLine) {
  const source = day.exclusion?.production.find(p => p.code === line.code && Number(p.rate) === Number(line.rate));
  return JSON.stringify([line.code, Number(line.rate), day.exclusion ? null : line.schedule ?? null,
    day.exclusion?.reason ?? "threshold", day.exclusion?.reference ?? null,
    source?.count ?? line.reportedCount ?? null, day.exclusion ? null : line.thresholdPeriod ?? null, day.exclusion ? null : line.thresholdMinimum ?? null]);
}

export function applyCountInclusions(day: Day, templates: WorkforcePayoutLine[], overrides: CountInclusion[]): Day {
  let delta = 0;
  const lines = [...day.lines];
  for (const template of templates) {
    const source = day.exclusion?.production.find(p => p.code === template.code && Number(p.rate) === Number(template.rate));
    const index = lines.findIndex(p => p.componentType === "production" && p.code === template.code && p.rate === template.rate);
    const original = index < 0 ? undefined : lines[index];
    const maximum = day.exclusion ? source?.count : original?.reportedCount;
    if (maximum == null || (!day.exclusion && !original?.thresholdDeducted)) continue;
    const override = overrides.find(p => p.work_date === day.date && p.field_code === template.code && Number(p.rate) === Number(template.rate)
      && p.source_key === countInclusionSource(day, original ?? template));
    if (!override) continue;
    const count = Number(override.included_units);
    const minimum = day.exclusion ? 0 : original?.count ?? 0;
    if (!Number.isFinite(count) || count < minimum || count > maximum) continue;
    const amount = Math.round(count * template.rate * 100) / 100;
    const replacement = { ...(original ?? template), count, amount, inclusionBaseCount: minimum,
      ...(day.exclusion ? {} : { thresholdDeducted: maximum - count }) };
    delta += amount - (original?.amount ?? 0);
    if (index < 0) lines.push(replacement); else lines[index] = replacement;
  }
  return delta === 0 ? { ...day, lines } : { ...day, lines, baseAmount: Math.round((day.baseAmount + delta) * 100) / 100,
    methodAmounts: day.methodAmounts.map((m, i) => i === 0 ? { ...m, amount: Math.round((m.amount + delta) * 100) / 100 } : m) };
}
