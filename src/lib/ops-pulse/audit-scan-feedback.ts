export type AuditScanTone = "success" | "error" | "queued";

export function auditScanFeedback(event: { tracking_id: string; duplicate?: boolean }, expected: { tid: string }[]) {
  if (event.duplicate) return { tone: "error" as const, message: "Already scanned · duplicate ignored" };
  if (!expected.some((r) => r.tid === event.tracking_id))
    return { tone: "error" as const, message: "Unexpected shipment · saved as extra, check this parcel" };
  return { tone: "success" as const, message: "Matched · saved" };
}

// frequency, duration and delay in seconds; distinct even on small speakers.
export const auditScanTones: Record<AuditScanTone, readonly (readonly [number, number, number])[]> = {
  success: [[1046, .11, 0]],
  error: [[240, .16, 0], [160, .2, .21]],
  queued: [[520, .08, 0], [520, .08, .14]],
};
