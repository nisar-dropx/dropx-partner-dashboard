import type { WorkforcePayoutLine, WorkforcePayoutRow } from "../components/workforce-payout-table";

function identity(line: WorkforcePayoutLine) {
  return JSON.stringify([line.code.trim().toUpperCase(), line.componentType, line.schedule ?? "unspecified", Number(line.rate), line.reportedCount === undefined ? "standard" : [line.thresholdPeriod ?? "unknown", line.thresholdMinimum ?? "missing", line.thresholdConfigurationMissing === true]]);
}

export function payoutDailyCounts(days: WorkforcePayoutRow["dailyBreakdown"], item: WorkforcePayoutLine) {
  const key = identity(item);
  return days.map(day => {
    const lines = day.lines.filter(line => identity(line) === key);
    return {
      date: day.date,
      available: lines.length > 0,
      count: lines.reduce((sum, line) => sum + line.count, 0),
      reported: lines.reduce((sum, line) => sum + (line.reportedCount ?? line.count), 0),
      excluded: lines.reduce((sum, line) => sum + (line.thresholdDeducted ?? 0), 0)
    };
  }).sort((left, right) => left.date.localeCompare(right.date));
}
