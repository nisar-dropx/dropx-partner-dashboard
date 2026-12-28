export type RegularizationMarkers = {
  in_source?: string | null;
  out_source?: string | null;
  manual_in_request_id?: string | null;
  manual_out_request_id?: string | null;
  remark?: string | null;
};

/** An approved regularization owns the day: no rebuild from raw punches may overwrite it. */
export function isManualRegularizationDay(row: RegularizationMarkers) {
  return row.in_source === "manual_regularization"
    || row.out_source === "manual_regularization"
    || Boolean(row.manual_in_request_id || row.manual_out_request_id)
    || /attendance regularized/i.test(String(row.remark ?? ""));
}

/**
 * Punches that count for an approved day. A complete in/out pair is at least two;
 * a day still missing one side is a single punch, so it needs review instead of
 * being scored on zero minutes and shown as Absent.
 */
export function regularizedPunchCount(storedCount: number, inTime: string | null | undefined, outTime: string | null | undefined) {
  if (inTime && outTime) return Math.max(storedCount, 2);
  return inTime || outTime ? 1 : storedCount;
}
