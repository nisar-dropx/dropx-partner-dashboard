import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { sendPaymentApprovalReminder, sendPaymentLocationNotification } from "@/lib/payment-email-notifications";
import { isEddCronHost } from "@/lib/ops-pulse/edd-cron-scope";
import { isPendingPaymentApproval } from "@/lib/payment-stage-policy";
import { isPaymentProcessingStage } from "@/lib/payment-mail-delivery";
import { reconcilePendingPaymentApprovers } from "@/lib/payment-approver-reconciliation";
import { reconcilePendingRosterApprovers } from "@/lib/roster-approver-reconciliation";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function unauthorized() {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

/**
 * Fires the 90-minute reminder for any payment (advance) request still
 * awaiting a decision, threaded onto the same email conversation as the
 * initial email - never a fresh, separate message. Each request's own
 * email_next_reminder_at column (set by sendPaymentNotification /
 * sendPaymentAdvanceRequestNotification after every send) is the schedule;
 * this cron only polls for rows whose time has passed.
 */
export async function GET(request: Request) {
  return processReminders(request, false);
}

// Explicit authenticated one-off catch-up, never part of the regular cron URL.
export async function POST(request: Request) {
  return processReminders(request, true);
}

async function processReminders(request: Request, catchUp: boolean) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return unauthorized();
  if (secret) {
    const auth = request.headers.get("authorization") ?? "";
    if (auth !== `Bearer ${secret}`) return unauthorized();
  }
  if (!isEddCronHost(new URL(request.url).hostname)) return NextResponse.json({ skipped: "Payment reminders run on OpsPulse only" });
  if (!supabaseAdmin) return NextResponse.json({ error: "Supabase service role key is not configured." }, { status: 500 });

  // People is the routing source of truth. Repair still-pending assignments
  // before selecting reminder recipients so a manager change cannot leave an
  // old manager receiving mail while the current manager sees an empty inbox.
  const [reconciliation, rosterReconciliation] = await Promise.all([
    reconcilePendingPaymentApprovers(),
    reconcilePendingRosterApprovers()
  ]);
  // Reference-only DAs must not block payments. Resolve paid/unmatched
  // recoveries when their authoritative provider mapping becomes available.
  const recovery = await supabaseAdmin.rpc("reconcile_adhoc_da_recoveries");
  if (recovery.error) console.error("Adhoc DA recovery reconciliation failed", recovery.error.message);

  const [paymentDue, stationDue] = await Promise.all([
    supabaseAdmin.from("payment_requests").select("id, company_id, status, approval_status, current_approver_role_id, current_approver_role_ids, payment_process_role_ids")
      .not("current_approver_user_id", "is", null)
      .not("status", "in", "(approved,processed,processing,returned,rejected,cancelled)")
      .or(`email_next_reminder_at.is.null,email_next_reminder_at.lte.${new Date().toISOString()}`)
      .order("email_next_reminder_at", { ascending: true, nullsFirst: true }).limit(200),
    supabaseAdmin.rpc("due_station_payment_mail")
  ]);
  if (paymentDue.error || stationDue.error) {
    return NextResponse.json({ error: paymentDue.error?.message ?? stationDue.error?.message }, { status: 500 });
  }

  // Advance reminders are owned by the shared People approval mail queue.
  // Interleave payment approval, beneficiary details and processed receipts.
  const queue: Array<{ kind: "payment" | "details" | "processed"; companyId: string; requestId: string }> = [];
  const payments = (paymentDue.data ?? []).filter(row =>
    isPendingPaymentApproval(row.status, row.approval_status) && !isPaymentProcessingStage(row)
  );
  const stationRequests: { kind: "details" | "processed"; company_id: string; id: string }[] = stationDue.data ?? [];
  for (let index = 0; index < Math.max(payments.length, stationRequests.length); index += 1) {
    const station = stationRequests[index];
    if (station) queue.push({ kind: station.kind, companyId: station.company_id, requestId: station.id });
    if (payments[index]) queue.push({ kind: "payment", companyId: payments[index].company_id, requestId: payments[index].id });
  }

  let sent = 0;
  let skipped = 0;
  const results: { requestId: string; sent: boolean; reason?: string }[] = [];
  const deadline = Date.now() + 225_000; // Leave headroom under maxDuration for the response itself.
  for (const item of queue) {
    if (Date.now() > deadline) break;
    const result = item.kind === "payment"
      ? await sendPaymentApprovalReminder(item.companyId, item.requestId, { catchUp })
      : await sendPaymentLocationNotification({
          companyId: item.companyId,
          eventType: item.kind === "processed" ? "payment_processed" : "payment_details_required",
          requestId: item.requestId
        });
    if (result.sent) sent += 1; else skipped += 1;
    results.push({ requestId: item.requestId, sent: result.sent, ...(!result.sent ? { reason: result.reason } : {}) });
  }

  console.info("Payment reminders completed", JSON.stringify({ sent, skipped, queued: queue.length, catchUp, reconciliation, rosterReconciliation, results }));
  return NextResponse.json({ sent, skipped, queued: queue.length, total: queue.length, reconciliation, rosterReconciliation, recovery: recovery.error ? { error: recovery.error.message } : recovery.data, results });
}
