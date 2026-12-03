/**
 * Message policy (mute / quiet hours / cooldown) managed from the portal's "Policies" tab, shared with PPI.
 * If Supabase is unreachable or the irt_* policy rows do not exist yet, the built-in defaults apply
 * (enabled, immediate, no quiet hours) so alerts are never silently lost.
 */
import {
  decideDsMessageSend,
  fetchDsMessagePolicy,
  fetchLastDsMessageSentAt,
  recordDsMessageSendRest,
} from "./ds-message-policy-rest.mjs";

export const IRT_MESSAGE_TYPES = ["irt_recon_status", "irt_action_needed", "irt_iol_ageing", "irt_stow_pendency"];

export function irtFallbackPolicy(messageType) {
  return {
    messageType,
    version: 0,
    urgency: messageType === "irt_stow_pendency" ? "high" : "normal",
    frequency: "immediate",
    cooldownMinutes: 0,
    quietStartMinute: null,
    quietEndMinute: null,
    thresholdSeconds: null,
    enabled: true,
  };
}

export function supabaseConfig(env) {
  return {
    url: (env.SUPABASE_URL || "https://uimajyffojydenqsegjv.supabase.co").replace(/\/$/, ""),
    key: env.SUPABASE_SERVICE_KEY || env.COMPANY_SUPABASE_SERVICE_ROLE_KEY || "",
    companyId: env.COMPANY_ID || "43866344-b550-4e8a-9a2d-9d23f3d8a997",
  };
}

/** @returns {Promise<{allowSend: boolean, reason: string, policyVersion: number}>} */
export async function checkPolicy(sb, messageType, store, nowMs) {
  const policy = (await fetchDsMessagePolicy({ ...sb, messageType })) ?? irtFallbackPolicy(messageType);
  const needsLast = policy.frequency === "cooldown" || policy.frequency === "digest";
  const lastSentAtMs = needsLast ? await fetchLastDsMessageSentAt({ ...sb, messageType, stationCode: store }) : null;
  return decideDsMessageSend({ policy, lastSentAtMs, nowMs });
}

export function recordSend(sb, { messageType, store, policyVersion, dedupeKey, meta }) {
  return recordDsMessageSendRest({ ...sb, messageType, stationCode: store, policyVersion, dedupeKey, meta });
}
