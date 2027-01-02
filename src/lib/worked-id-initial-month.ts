/** Reviews follow yesterday's station reports. Daily usage follows today's punches. */
export function workedIdInitialMonth(month: string | undefined, review: boolean, todayIST: string) {
  if (typeof month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return month;
  if (!review) return todayIST.slice(0, 7);

  const reportDate = new Date(todayIST + "T00:00:00Z");
  reportDate.setUTCDate(reportDate.getUTCDate() - 1);
  return reportDate.toISOString().slice(0, 7);
}
