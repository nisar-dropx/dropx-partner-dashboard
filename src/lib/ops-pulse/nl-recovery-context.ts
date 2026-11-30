import { assertLossPeriodOpen, loadLossPeriodClosures } from "./loss-period-close";
import "server-only";
import { hasFinalLossOutcome } from "./loss-recovery-controls";
import { getAuthorization, hasPermission } from "@/lib/authorization";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { nlStationScope } from "./nl-loss";
import { isRecoverable, canonicalNlCaseKey } from "./nl-loss-policy";
export async function recoveryContext(
  month: string,
  key: string,
  edit: boolean,
  allowPending = false,
  allowUnavailable = false,
  allowLateOutcome = false,
) {
  const auth = await getAuthorization();
  if (
    !auth ||
    !hasPermission(auth, "ops_losses", edit ? "edit" : "access") ||
    (edit && auth.readOnly)
  )
    throw Error("Access denied.");
  if (
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
    !key ||
    key.length > 300 ||
    !supabaseAdmin
  )
    throw Error("Invalid recovery case.");
  const scope = await nlStationScope(auth);
  const settings = await supabaseAdmin
    .from("nl_loss_sources")
    .select(
      "recoverable_statuses,include_inactive_people,recovery_policy,updated_at",
    )
    .eq("company_id", scope.company)
    .maybeSingle();
  if (settings.error) throw Error("Recovery settings could not be loaded. Retry before updating this case.");
  let row = await supabaseAdmin
    .from("nl_loss_month_cases")
    .select("*")
    .eq("company_id", scope.company)
    .eq("month", month)
    .eq("case_key", key)
    .maybeSingle();
  const canonicalKey = canonicalNlCaseKey(key);
  if (!row.error && !row.data?.source_present && canonicalKey !== key) {
    row = await supabaseAdmin
      .from("nl_loss_month_cases")
      .select("*")
      .eq("company_id", scope.company)
      .eq("month", month)
      .eq("case_key", canonicalKey)
      .maybeSingle();
  }
  const station = scope.stations.find(
    (s) => s.source_code === row.data?.station_code,
  );
  if (
    row.error ||
    !station ||
    (!allowUnavailable && !row.data?.source_present) ||
    // SLP recovery files only list amounts Amazon is recovering.
    // Station claims are recoverable once their cluster manager approved them.
    (!allowUnavailable && row.data.report === "station" && row.data.source_status !== "Approved") ||
    (row.data.report === "nl" && !allowPending &&
      !isRecoverable(
        row.data.source_status,
        settings.data?.recoverable_statuses ?? [],
      ))
  )
    throw Error("Case is unavailable or outside your station access.");
  if (!allowPending && row.data.report === "nl" && !hasFinalLossOutcome(true, row.data.source_status, row.data.details?.case_status, row.data.details?.extra?.current_sla_stage))
    throw Error("Recovery is available after the final source outcome. This case is still in Initial.");
  if (edit && !allowLateOutcome) await assertLossPeriodOpen(scope.company, month, row.data.case_key);
  const closures = await loadLossPeriodClosures(scope.company, row.data.report, [station.source_code]);
  const periodClosed = closures.some(c=>c.period===(row.data.report === "slp" ? row.data.details?.period || month : month));
  return {
    auth,
    periodClosed,
    scope,
    station,
    settings: settings.data,
    caseKey: row.data.case_key,
    amount: row.data.amount,
    report: (row.data.report === "slp" ? "slp" : row.data.report === "station" ? "station" : "nl") as "nl" | "slp" | "station",
    finalSeenAt: (row.data.final_seen_at ?? null) as string | null,
  };
}
