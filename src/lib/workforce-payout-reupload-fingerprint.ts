import { createHash } from "node:crypto";

// A revoked file may be submitted again. Active uploads retain content-based
// idempotency, including concurrent retries of the same replacement operation.
export async function resolveRevokedPayoutFingerprint(
  initial: string,
  find: (fingerprint: string) => Promise<{ id: string; revoked: boolean; excludedAttendanceOnly?: boolean } | null>
) {
  let fingerprint = initial;
  for (let attempt = 0; attempt < 100; attempt++) {
    const batch = await find(fingerprint);
    if (!batch || (!batch.revoked && !batch.excludedAttendanceOnly)) return fingerprint;
    fingerprint = createHash("sha256").update(fingerprint).update("\0after-revoke:").update(batch.id).digest("hex");
  }
  throw new Error("This file has too many replacement cycles. Download a fresh template and preview again.");
}
