import { getAuthorization, hasPermission } from "@/lib/authorization";
import { mayViewLossApprovals, mayViewRedisputeBreakdown } from "@/lib/ops-pulse/loss-recovery-controls";
import { loadRecoveryWorkspace } from "@/lib/ops-pulse/loss-recovery-workspace";
import { loadRecoveryLedger } from "@/lib/ops-pulse/nl-recovery-ledger";
import { redisputeRows } from "@/lib/ops-pulse/loss-redispute-status";

export const dynamic = "force-dynamic";
export const maxDuration = 120;
const reply = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET() {
  try {
    const auth = await getAuthorization();
    if (!auth || !hasPermission(auth, "ops_losses", "access") ||
        !mayViewLossApprovals(auth) || !mayViewRedisputeBreakdown(auth)) {
      return reply({ error: "Redispute status access denied." }, 403);
    }
    // The Exceptions workspace includes closed cases but omits the ledger.
    // Load both under the viewer's station scope only when the table opens.
    const [view, ledger] = await Promise.all([loadRecoveryWorkspace(auth, true), loadRecoveryLedger(auth)]);
    if (!ledger.ready) return reply({ error: "Recovery data is unavailable. Please retry." }, 503);
    return reply({ rows: redisputeRows(view.rows, ledger.lines) });
  } catch {
    return reply({ error: "Could not load all redispute and recovery records. Please retry." }, 503);
  }
}
