export type PayoutWhatsappState = "Sent" | "Skipped" | null;
export function payoutWhatsappState(status: string, enabled?: boolean | null): PayoutWhatsappState {
  if (["sent","delivered","read"].includes(status)) return "Sent";
  if (["disabled","skipped"].includes(status) || (status === "superseded" && enabled === false)) return "Skipped";
  return null;
}
export function canResendPayoutWhatsapp(status: string) {
  return ["sent","delivered","read","disabled","skipped","failed","superseded"].includes(status);
}
/** A publication batch sends once per person, even when several locations publish. */
export function payoutWhatsappCohortStatus(statuses: readonly string[]) {
  for(const state of ['sent','sending','uncertain','pending','failed'])if(statuses.includes(state))return state;
  return statuses.includes('disabled')?'disabled':statuses[0]??'';
}
