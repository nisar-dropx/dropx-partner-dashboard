type Day = { workerId: string; date: string; stationCode: string };
/** One punch anywhere on the same work date is presence, not a missing punch. */
export function unpunchedDeliveryDays(delivered: Day[], presence: ReadonlySet<string>) {
  const seen = new Set<string>();
  return delivered.filter(d => {
    const key = `${d.stationCode}|${d.workerId}|${d.date}`;
    if (presence.has(`${d.workerId}|${d.date}`) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
