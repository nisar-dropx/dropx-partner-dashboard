import type { WorkforcePayoutLine, WorkforcePayoutRow } from "../components/workforce-payout-table";

function identity(line: WorkforcePayoutLine) {
  return JSON.stringify([line.code.trim().toUpperCase(), line.componentType, line.schedule ?? "unspecified", Number(line.rate), line.reportedCount === undefined ? "standard" : [line.thresholdPeriod ?? "unknown", line.thresholdMinimum ?? "missing", line.thresholdConfigurationMissing === true]]);
}

export function payoutDailyAttendance(days: WorkforcePayoutRow["dailyBreakdown"], item: WorkforcePayoutLine) {
  const key=identity(item);
  return days.map(day=>{
    const lines=day.lines.filter(line=>identity(line)===key);
    return {date:day.date,attendance:day.workDayUnits,source:day.attendanceSource,
      available:lines.length>0,count:lines.reduce((sum,line)=>sum+line.count,0),
      range:day.attendanceRange,exclusion:day.exclusion?.reason};
  }).sort((a,b)=>a.date.localeCompare(b.date));
}

export function payoutDailyCounts(days: WorkforcePayoutRow["dailyBreakdown"], item: WorkforcePayoutLine) {
  const key = identity(item);
  return days.map(day => {
    const lines = day.lines.filter(line => day.exclusion
      ? line.componentType === "production" && line.code === item.code && Number(line.rate) === Number(item.rate)
      : identity(line) === key);
    const excludedSource = day.exclusion?.production.filter(line => line.code.trim().toUpperCase() === item.code.trim().toUpperCase() && Number(line.rate) === Number(item.rate));
    return {
      date: day.date,
      sourceDay: day,
      sourceLine: lines[0] ?? item,
      minimumCount: lines.reduce((sum, line) => sum + (line.inclusionBaseCount ?? line.count), 0),
      available: lines.length > 0,
      count: lines.reduce((sum, line) => sum + line.count, 0),
      reported: lines.reduce((sum, line) => sum + (line.reportedCount ?? line.count), 0),
      excluded: lines.reduce((sum, line) => sum + (line.thresholdDeducted ?? 0), 0),
      ...(day.exclusion ? { exclusion: {
        reason: day.exclusion.reason,
        reference: day.exclusion.reference,
        paymentStatus: day.exclusion.paymentStatus,
        sourceCount: excludedSource?.length && excludedSource.every(line => line.count !== null) ? excludedSource.reduce((sum, line) => sum + (line.count ?? 0), 0) : null
      } } : {})
    };
  }).sort((left, right) => left.date.localeCompare(right.date));
}
