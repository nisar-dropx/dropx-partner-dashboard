import "server-only";
import type { AuthorizationContext } from "@/lib/authorization";
import { todayKolkata, type CodLocationRow } from "@/lib/ops-pulse/cod";
import { darkStoreScope } from "@/lib/ops-pulse/dark-store";
import { decideDsMessageSend, istMinuteOfDay } from "@/lib/ops-pulse/ds-message-policy";
import {
  getDsMessagePolicy,
  lastDsMessageSentAt,
  recordDsMessageSend
} from "@/lib/ops-pulse/ds-message-policy-store";
import {
  renderNetworkIntegrityCardPng,
  renderStoreOfflineCardPng
} from "@/lib/ops-pulse/ds-network-alert-card";
import {
  DEFAULT_NETWORK_THRESHOLDS,
  evaluateNetworkIntegrity,
  formatNetworkIntegrityCaption,
  formatNetworkIntegrityWhatsApp,
  NETWORK_STALE_AFTER_MINUTES,
  snapshotAgeMinutes,
  type DeviceAllowlistRule,
  type DeviceCategory,
  type NetworkHealthIncoming,
  type NetworkIntegrityEvaluation,
  type NetworkStatus,
  type ShiftHeadcountContext
} from "@/lib/ops-pulse/ds-network-integrity";
import { loadOpsStationManpower } from "@/lib/ops-pulse/station-manpower";
import { loadReportBotSettings, reportBotDb } from "@/lib/report-bot/settings";
import { workerRequest } from "@/lib/report-bot/worker-client";
import { supabaseAdmin } from "@/lib/supabase-admin";

/** DropX production company, same default the VM/store workers use. */
export const NETWORK_DEFAULT_COMPANY_ID = "43866344-b550-4e8a-9a2d-9d23f3d8a997";
const DARK_STORE_TESTING_GROUP_JID = "120363429732355530@g.us";
const CHANGEOVER_WINDOW_MINUTES = 15;
const DEFAULT_SHIFT_BOUNDARY_MINUTES = [360, 840, 1320]; // 06:00, 14:00, 22:00 IST
const AGENT_ONLINE_WINDOW_MINUTES = 20;
const HEALTHY_FAILOVER_GRACE_MS = 10 * 60_000;
const HISTORY_DEDUPE_WINDOW_MS = 150_000; // 2.5 minutes across redundant PCs at same store

export type NetworkAgentRow = {
  agentId: string;
  agentHost: string | null;
  agentIp: string | null;
  agentVersion: string | null;
  routerReachable: boolean;
  routerSerial: string | null;
  lastSeenAt: string;
  ageMinutes: number;
  online: boolean;
  lastError: string | null;
};

export type StoreDeviceTagRow = {
  id: string;
  stationCode: string | null;
  mac: string | null;
  hostnamePrefix: string | null;
  category: DeviceCategory;
  label: string;
  createdAt: string;
};

export type NetworkHistoryRow = {
  checkedAt: string;
  agentId: string | null;
  status: Exclude<NetworkStatus, "offline">;
  score: number;
  wanUpCount: number;
  wanTotal: number;
  downloadMbps: number | null;
  uploadMbps: number | null;
  pingAvgMs: number | null;
  lossPct: number | null;
  bufferbloatMs: number | null;
  liveDevices: number;
  liveNonInfra: number;
  livePersonal: number;
  shiftHc: number | null;
  allowedLimit: number | null;
  issueCodes: string[];
};

export type NetworkStoreRow = {
  stationCode: string;
  stationName: string;
  city: string | null;
  checkedAt: string | null;
  ageMinutes: number | null;
  status: NetworkStatus;
  score: number | null;
  agentId: string | null;
  agentHost: string | null;
  agentIp: string | null;
  routerSerial: string | null;
  agents: NetworkAgentRow[];
  onlineAgentCount: number;
  totalAgentCount: number;
  snapshot: NetworkHealthIncoming | null;
  evaluation: NetworkIntegrityEvaluation | null;
  headcount: ShiftHeadcountContext | null;
};

export type NetworkHealthDashboardPayload = {
  generatedAt: string;
  staleAfterMinutes: number;
  summary: {
    totalStores: number;
    healthy: number;
    warning: number;
    critical: number;
    offline: number;
    neverReported: number;
    degradedRedundancy: number;
    flaggedDeviceStores: number;
  };
  alerts: {
    missingDataStores: Array<{
      stationCode: string;
      stationName: string;
      ageMinutes: number | null;
      lastCheckedAt: string | null;
      totalAgents: number;
    }>;
    degradedAgentStores: Array<{
      stationCode: string;
      onlineAgents: number;
      totalAgents: number;
      offlineAgents: string[];
    }>;
  };
  stores: NetworkStoreRow[];
  tags: StoreDeviceTagRow[];
};

export type NetworkIngestResult = {
  stationCode: string;
  agentId: string;
  status: Exclude<NetworkStatus, "offline">;
  score: number;
  issueCount: number;
  failoverKeptHealthy: boolean;
  lastSpeedTestAt: string | null;
  headcount: ShiftHeadcountContext | null;
  alert: {
    triggered: boolean;
    messageType: string | null;
    sent: boolean;
    reason: string;
    targetGroup?: string | null;
    format?: "png_card" | "text";
  };
};

function isNearShiftBoundary(nowMs: number, extraBoundariesMin: number[]): boolean {
  const minute = istMinuteOfDay(nowMs);
  const boundaries = new Set([...DEFAULT_SHIFT_BOUNDARY_MINUTES, ...extraBoundariesMin]);
  for (const b of boundaries) {
    const diff = Math.abs(minute - b);
    const wrapped = Math.min(diff, 1440 - diff);
    if (wrapped <= CHANGEOVER_WINDOW_MINUTES) return true;
  }
  return false;
}

/**
 * Resolve live shift headcount for a single dark store from DropX People/Ops manpower data.
 * Uses max(punchedInWorking, rosteredOnShift) so neither missed punches nor unrostered workers
 * produce false-positive device flags.
 */
export async function resolveStoreShiftHeadcount(
  companyId: string,
  stationCode: string,
  nowMs = Date.now()
): Promise<{
  location: { id: string; station_code: string; station_name: string | null; city: string | null } | null;
  headcount: ShiftHeadcountContext;
}> {
  const businessDate = todayKolkata();
  const allowedBuffer = Math.max(
    0,
    Number(process.env.NETWORK_ALLOWED_DEVICE_BUFFER ?? DEFAULT_NETWORK_THRESHOLDS.allowedDeviceBuffer) || 15
  );
  const unavailable: ShiftHeadcountContext = {
    businessDate,
    evaluatedAt: new Date(nowMs).toISOString(),
    punchedInWorking: 0,
    rosteredOnShift: 0,
    rosteredToday: 0,
    effectiveHeadcount: null,
    allowedBuffer,
    allowedLimit: null,
    isShiftChangeover: isNearShiftBoundary(nowMs, []),
    source: "unavailable"
  };

  if (!supabaseAdmin) return { location: null, headcount: unavailable };

  const stationRes = await supabaseAdmin
    .from("stations")
    .select("id,station_code,station_name,city,state,is_ho,hide_from_location_list")
    .eq("company_id", companyId)
    .ilike("station_code", stationCode)
    .limit(1)
    .maybeSingle();

  if (stationRes.error || !stationRes.data) {
    return { location: null, headcount: unavailable };
  }

  const loc = stationRes.data as unknown as CodLocationRow;
  const locationMeta = {
    id: loc.id,
    station_code: String(loc.station_code ?? stationCode).toUpperCase(),
    station_name: loc.station_name ?? null,
    city: loc.city ?? null
  };

  try {
    const manpower = await loadOpsStationManpower(companyId, [loc], businessDate);
    let punchedInWorking = 0;
    let rosteredOnShift = 0;
    let rosteredToday = 0;
    const shiftBoundaries: number[] = [];

    for (const person of manpower.people) {
      if (person.availability === "Working") punchedInWorking++;
      if (person.today?.approvedLeave || person.availability === "On leave" || person.availability === "Roster off") {
        continue;
      }
      const startMs = person.today?.shiftStartsAt ? Date.parse(person.today.shiftStartsAt) : NaN;
      const endMs = person.today?.shiftEndsAt ? Date.parse(person.today.shiftEndsAt) : NaN;
      if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
        rosteredToday++;
        shiftBoundaries.push(istMinuteOfDay(startMs), istMinuteOfDay(endMs));
        if (nowMs >= startMs - 15 * 60_000 && nowMs <= endMs + 15 * 60_000) {
          rosteredOnShift++;
        }
      }
    }

    const effectiveHeadcount =
      punchedInWorking > 0 || rosteredOnShift > 0
        ? Math.max(punchedInWorking, rosteredOnShift)
        : null;

    return {
      location: locationMeta,
      headcount: {
        businessDate,
        evaluatedAt: new Date(nowMs).toISOString(),
        punchedInWorking,
        rosteredOnShift,
        rosteredToday,
        effectiveHeadcount,
        allowedBuffer,
        allowedLimit: effectiveHeadcount != null ? effectiveHeadcount + allowedBuffer : null,
        isShiftChangeover: isNearShiftBoundary(nowMs, shiftBoundaries),
        source: effectiveHeadcount != null ? "manpower_live" : "unavailable"
      }
    };
  } catch (err) {
    console.warn(`[network-health] headcount lookup failed for ${stationCode}:`, err);
    return { location: locationMeta, headcount: unavailable };
  }
}

async function loadAllowlist(companyId: string, stationCode: string): Promise<DeviceAllowlistRule[]> {
  if (!supabaseAdmin) return [];
  const res = await supabaseAdmin
    .from("ds_network_device_allowlist")
    .select("mac,hostname_prefix,category,label,station_code")
    .eq("company_id", companyId)
    .eq("enabled", true)
    .or(`station_code.is.null,station_code.eq.${stationCode}`);
  if (res.error) {
    console.warn(`[network-health] allowlist load failed:`, res.error.message);
    return [];
  }
  return (res.data ?? []).map((r) => ({
    mac: (r.mac as string | null) ?? null,
    hostnamePrefix: (r.hostname_prefix as string | null) ?? null,
    category: (r.category as DeviceAllowlistRule["category"]) ?? "infrastructure",
    label: (r.label as string | null) ?? null
  }));
}

async function resolveRouterBinding(
  companyId: string,
  stationCode: string,
  routerSerial: string | null,
  routerSystemId: string | null,
  nowIso: string
): Promise<{ expectedStoreCode: string; routerSerial: string } | null> {
  if (!supabaseAdmin || !routerSerial) return null;
  const serial = routerSerial.trim().toUpperCase();
  if (!serial) return null;

  const existing = await supabaseAdmin
    .from("ds_network_store_routers")
    .select("station_code")
    .eq("company_id", companyId)
    .eq("router_serial", serial)
    .maybeSingle();

  if (existing.error) {
    // Table may not be migrated yet in older environments — fail open safely
    return null;
  }

  if (!existing.data) {
    await supabaseAdmin.from("ds_network_store_routers").insert({
      company_id: companyId,
      router_serial: serial,
      router_system_id: routerSystemId,
      station_code: stationCode,
      first_seen_at: nowIso,
      last_seen_at: nowIso
    });
    return null;
  }

  const boundCode = String(existing.data.station_code).trim().toUpperCase();
  if (boundCode === stationCode) {
    await supabaseAdmin
      .from("ds_network_store_routers")
      .update({ last_seen_at: nowIso, router_system_id: routerSystemId })
      .eq("company_id", companyId)
      .eq("router_serial", serial);
    return null;
  }

  return { expectedStoreCode: boundCode, routerSerial: serial };
}

function selectAlertMessageType(evaluation: NetworkIntegrityEvaluation): string | null {
  const hasDeviceFlag = evaluation.issues.some(
    (i) => i.code === "EXCESS_PERSONAL_DEVICES" || i.code === "EXCESS_CONNECTED_DEVICES"
  );
  const hasNonDeviceCritical = evaluation.issues.some(
    (i) => i.severity === "critical" && i.category !== "devices"
  );
  if (hasNonDeviceCritical) return "ds_network_critical";
  if (hasDeviceFlag) return "ds_network_device_flag";
  if (evaluation.criticalCount > 0) return "ds_network_critical";
  if (evaluation.warningCount > 0) return "ds_network_warning";
  return null;
}

async function resolveStoreWarRoomGroup(stationId: string | null, forceTest: boolean): Promise<string | null> {
  // Safety gate: route ALL Load Balancer alerts ONLY to the Dark Store Testing group until
  // NETWORK_ALERTS_LIVE_GROUPS=1 is explicitly enabled in production.
  const liveGroupsEnabled = process.env.NETWORK_ALERTS_LIVE_GROUPS === "1";
  if (forceTest || !liveGroupsEnabled) return DARK_STORE_TESTING_GROUP_JID;
  if (!stationId) return null;
  const botDb = reportBotDb();
  if (!botDb) return null;
  const grp = await botDb
    .from("report_bot_groups")
    .select("wa_group_id,group_name")
    .eq("workspace", "dark_store")
    .eq("is_enabled", true)
    .eq("location_id", stationId)
    .not("wa_group_id", "is", null)
    .limit(1)
    .maybeSingle();
  if (!grp.error && grp.data?.wa_group_id) {
    return String(grp.data.wa_group_id);
  }
  return null;
}

/**
 * Send WhatsApp integrity alert through Report Bot worker `/send` — exact same PNG card + caption
 * pattern used by Dark Store PPI and IRT alerters, with policy gate & text fallback.
 */
async function dispatchWhatsAppAlert(input: {
  companyId: string;
  stationCode: string;
  stationId: string | null;
  stationName: string | null;
  snapshot: NetworkHealthIncoming;
  evaluation: NetworkIntegrityEvaluation;
  headcount: ShiftHeadcountContext | null;
}): Promise<NetworkIngestResult["alert"]> {
  const messageType = selectAlertMessageType(input.evaluation);
  if (!messageType) {
    return { triggered: false, messageType: null, sent: false, reason: "Healthy — no alert required" };
  }

  const policy = await getDsMessagePolicy(input.companyId, messageType).catch(() => null);
  const lastSent = await lastDsMessageSentAt(input.companyId, messageType, input.stationCode).catch(() => null);
  const decision = decideDsMessageSend({ policy, lastSentAtMs: lastSent });
  if (!decision.allowSend) {
    return { triggered: true, messageType, sent: false, reason: decision.reason };
  }

  const forceTest = Boolean(input.snapshot.testMode || process.env.NETWORK_MONITOR_TEST_MODE === "1");
  const targetGroup = await resolveStoreWarRoomGroup(input.stationId, forceTest);

  if (!targetGroup) {
    return {
      triggered: true,
      messageType,
      sent: false,
      reason: "No enabled dark_store WhatsApp group mapped for this station"
    };
  }

  const fullText = formatNetworkIntegrityWhatsApp({
    storeCode: input.stationCode,
    stationName: input.stationName,
    snapshot: input.snapshot,
    evaluation: input.evaluation,
    headcount: input.headcount
  });
  const caption = formatNetworkIntegrityCaption({
    storeCode: input.stationCode,
    stationName: input.stationName,
    snapshot: input.snapshot,
    evaluation: input.evaluation
  });
  const imgB64 = await renderNetworkIntegrityCardPng({
    storeCode: input.stationCode,
    stationName: input.stationName,
    snapshot: input.snapshot,
    evaluation: input.evaluation,
    headcount: input.headcount
  });

  // Idempotent client_ref (must match /^[A-Za-z0-9_-]{8,64}$/)
  const slot = Math.floor(Date.now() / (5 * 60_000));
  const codeSlug = input.stationCode.replace(/[^A-Z0-9]/g, "").slice(0, 10);
  const clientRef = `net-${codeSlug}-${messageType.replace("ds_network_", "").slice(0, 8)}-${slot}`;

  try {
    const settings = await loadReportBotSettings(input.companyId);
    await workerRequest<{ id: string }>(settings, "/send", {
      method: "POST",
      body: imgB64
        ? { to: targetGroup, image_base64: imgB64, mime: "image/png", caption, client_ref: clientRef }
        : { to: targetGroup, text: fullText, client_ref: clientRef },
      timeoutMs: 18_000
    });
    if (policy) {
      await recordDsMessageSend(input.companyId, messageType, input.stationCode, policy.version, clientRef, {
        status: input.evaluation.status,
        score: input.evaluation.score,
        issueCodes: input.evaluation.issues.map((i) => i.code),
        format: imgB64 ? "png_card" : "text",
        testMode: forceTest
      }).catch((err) => console.warn("[network-health] recordDsMessageSend failed:", err));
    }
    return {
      triggered: true,
      messageType,
      sent: true,
      reason: "Sent via Report Bot",
      targetGroup,
      format: imgB64 ? "png_card" : "text"
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "WhatsApp send failed";
    return { triggered: true, messageType, sent: false, reason: msg, targetGroup };
  }
}

/**
 * Ingest telemetry from a Dark Store PC (supports 1, 2, or 3 redundant PCs per store):
 * - Always records the PC's heartbeat in `ds_network_health_agents`.
 * - Active-standby protection: if one PC loses local Wi-Fi to the router while a sibling PC at
 *   the same store reported healthy router telemetry within 10 minutes, preserves the healthy snapshot.
 * - Verifies router hardware serial against `ds_network_store_routers` to catch mis-tagged stores.
 * - Preserves recent speed/load test readings across 5-minute ticks & coordinates speedtests across PCs.
 * - Dispatches Report Bot PNG card + caption alerts governed by `ds_message_policies`.
 */
export async function ingestNetworkHealthSnapshot(
  companyId: string,
  incoming: NetworkHealthIncoming
): Promise<NetworkIngestResult> {
  if (!supabaseAdmin) throw new Error("Data is temporarily unavailable.");

  const stationCode = incoming.storeCode.trim().toUpperCase();
  const agentId = (incoming.agentId || incoming.agentHost || incoming.agentIp || "store-pc").trim().slice(0, 120);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const routerSerial = incoming.router.system?.serialNumber?.trim().toUpperCase() || null;
  const routerSystemId = incoming.router.system?.systemId?.trim().toUpperCase() || null;

  // 1. Always record this PC's heartbeat in multi-PC agent registry
  const firstRouterErr = Object.values(incoming.router.errors ?? {})[0] ?? null;
  await supabaseAdmin
    .from("ds_network_health_agents")
    .upsert(
      {
        company_id: companyId,
        station_code: stationCode,
        agent_id: agentId,
        agent_host: incoming.agentHost ?? null,
        agent_ip: incoming.agentIp ?? null,
        agent_version: incoming.agentVersion ?? null,
        router_reachable: Boolean(incoming.router.reachable),
        router_serial: routerSerial,
        last_seen_at: incoming.checkedAt,
        last_error: incoming.router.reachable ? null : firstRouterErr || "Router unreachable",
        updated_at: nowIso
      },
      { onConflict: "company_id,station_code,agent_id" }
    )
    .then(({ error }) => {
      if (error) console.warn("[network-health] agent heartbeat upsert failed:", error.message);
    });

  // 2. Load existing store snapshot for multi-PC failover + speed/load test preservation
  const existingRes = await supabaseAdmin
    .from("ds_network_health_snapshots")
    .select("checked_at,agent_id,status,score,snapshot,evaluation,headcount")
    .eq("company_id", companyId)
    .eq("station_code", stationCode)
    .maybeSingle();

  const prevRow = existingRes.data as {
    checked_at: string;
    agent_id: string | null;
    status: Exclude<NetworkStatus, "offline">;
    score: number;
    snapshot: NetworkHealthIncoming;
    evaluation: NetworkIntegrityEvaluation;
    headcount: ShiftHeadcountContext | null;
  } | null;

  const prevCheckedMs = prevRow?.checked_at ? Date.parse(prevRow.checked_at) : NaN;
  const prevIsFresh = Number.isFinite(prevCheckedMs) && nowMs - prevCheckedMs <= HEALTHY_FAILOVER_GRACE_MS;

  // Multi-PC failover guard: if THIS PC can't reach the router, but a DIFFERENT PC at this store
  // reached the router within the last 10 minutes, do NOT overwrite good store telemetry!
  if (
    !incoming.router.reachable &&
    prevRow &&
    prevIsFresh &&
    prevRow.snapshot?.router?.reachable &&
    prevRow.agent_id &&
    prevRow.agent_id !== agentId
  ) {
    return {
      stationCode,
      agentId,
      status: prevRow.status,
      score: prevRow.score,
      issueCount: prevRow.evaluation?.issues?.length ?? 0,
      failoverKeptHealthy: true,
      lastSpeedTestAt: prevRow.snapshot?.speedTest?.testedAt ?? null,
      headcount: prevRow.headcount ?? null,
      alert: {
        triggered: false,
        messageType: null,
        sent: false,
        reason: `Active sibling PC (${prevRow.agent_id}) is healthy — local PC error recorded without false store outage`
      }
    };
  }

  // Merge prior speedTest / loadTest if this tick skipped heavy tests (preserve up to 6 hours)
  const prevSnap = prevRow?.snapshot ?? null;
  const SIX_HOURS_MS = 6 * 3600_000;
  const prevSpeedFresh =
    prevSnap?.speedTest?.testedAt && nowMs - Date.parse(prevSnap.speedTest.testedAt) <= SIX_HOURS_MS;
  const prevLoadFresh =
    prevSnap?.loadTest?.testedAt && nowMs - Date.parse(prevSnap.loadTest.testedAt) <= SIX_HOURS_MS;

  const mergedSnapshot: NetworkHealthIncoming = {
    ...incoming,
    agentId,
    speedTest: incoming.speedTest ?? (prevSpeedFresh ? prevSnap!.speedTest : null),
    loadTest: incoming.loadTest ?? (prevLoadFresh ? prevSnap!.loadTest : null)
  };

  // 3. Resolve headcount, store allowlist, and router serial binding in parallel
  const [{ location, headcount }, allowlist, routerSerialMismatch] = await Promise.all([
    resolveStoreShiftHeadcount(companyId, stationCode, nowMs),
    loadAllowlist(companyId, stationCode),
    resolveRouterBinding(companyId, stationCode, routerSerial, routerSystemId, nowIso)
  ]);

  const excludeScanners = process.env.NETWORK_EXCLUDE_SCANNERS_FROM_CAP === "1";
  const evaluation = evaluateNetworkIntegrity({
    snapshot: mergedSnapshot,
    headcount,
    allowlist,
    routerSerialMismatch,
    thresholds: {
      allowedDeviceBuffer: headcount.allowedBuffer,
      excludeWorkScannersFromCap: excludeScanners
    }
  });

  // 4. Upsert latest store snapshot
  const upsertRes = await supabaseAdmin.from("ds_network_health_snapshots").upsert(
    {
      company_id: companyId,
      station_code: stationCode,
      checked_at: mergedSnapshot.checkedAt,
      status: evaluation.status,
      score: evaluation.score,
      agent_id: agentId,
      agent_host: mergedSnapshot.agentHost ?? null,
      agent_ip: mergedSnapshot.agentIp ?? null,
      router_serial: routerSerial,
      router_system_id: routerSystemId,
      snapshot: mergedSnapshot,
      evaluation,
      headcount,
      updated_at: nowIso
    },
    { onConflict: "company_id,station_code" }
  );
  if (upsertRes.error) throw new Error(upsertRes.error.message);

  // 5. Append compact history row (deduplicated across 2–3 redundant PCs within 2.5m window)
  const shouldInsertHistory =
    !prevRow ||
    !Number.isFinite(prevCheckedMs) ||
    nowMs - prevCheckedMs >= HISTORY_DEDUPE_WINDOW_MS ||
    prevRow.status !== evaluation.status ||
    Boolean(incoming.speedTest);

  if (shouldInsertHistory) {
    const configuredWans = (mergedSnapshot.router.network?.wans ?? []).filter(
      (w) => w.mode && w.mode.toUpperCase() !== "DISABLE"
    );
    const wanUpCount = configuredWans.filter((w) => w.state.toUpperCase() === "UP").length;
    const internetPing = mergedSnapshot.pings.find(
      (p) => (p.label === "internet" || p.target === "1.1.1.1" || p.target === "8.8.8.8") && p.reachable
    );

    await supabaseAdmin
      .from("ds_network_health_history")
      .insert({
        company_id: companyId,
        station_code: stationCode,
        checked_at: mergedSnapshot.checkedAt,
        agent_id: agentId,
        status: evaluation.status,
        score: evaluation.score,
        wan_up_count: wanUpCount,
        wan_total: configuredWans.length,
        download_mbps: mergedSnapshot.speedTest?.downloadMbps ?? null,
        upload_mbps: mergedSnapshot.speedTest?.uploadMbps ?? null,
        ping_avg_ms: internetPing?.avgMs ?? null,
        loss_pct: internetPing?.lossPct ?? null,
        bufferbloat_ms: mergedSnapshot.loadTest?.bufferbloatMs ?? null,
        live_devices: evaluation.deviceCompliance.liveTotal,
        live_non_infra: evaluation.deviceCompliance.liveNonInfra,
        live_personal: evaluation.deviceCompliance.livePersonalAndUnknown,
        shift_hc: evaluation.deviceCompliance.effectiveHeadcount,
        allowed_limit: evaluation.deviceCompliance.allowedLimit,
        issue_codes: evaluation.issues.map((i) => i.code)
      })
      .then(({ error }) => {
        if (error) console.warn("[network-health] history insert failed:", error.message);
      });
  }

  // 6. Policy-gated WhatsApp alert via Report Bot (PNG card + caption)
  const alert = await dispatchWhatsAppAlert({
    companyId,
    stationCode,
    stationId: location?.id ?? null,
    stationName: location?.station_name ?? null,
    snapshot: mergedSnapshot,
    evaluation,
    headcount
  });

  return {
    stationCode,
    agentId,
    status: evaluation.status,
    score: evaluation.score,
    issueCount: evaluation.issues.length,
    failoverKeptHealthy: false,
    lastSpeedTestAt: mergedSnapshot.speedTest?.testedAt ?? null,
    headcount,
    alert
  };
}

/** Permission-scoped dashboard read for Dark Store Operations. */
export async function loadNetworkHealthSnapshots(
  authorization: AuthorizationContext
): Promise<NetworkHealthDashboardPayload> {
  const scope = await darkStoreScope(authorization);
  const codes = scope.locations.map((l) => l.station_code);
  const nowMs = Date.now();

  type DbSnap = {
    station_code: string;
    checked_at: string;
    status: Exclude<NetworkStatus, "offline">;
    score: number;
    agent_id: string | null;
    agent_host: string | null;
    agent_ip: string | null;
    router_serial: string | null;
    snapshot: NetworkHealthIncoming;
    evaluation: NetworkIntegrityEvaluation;
    headcount: ShiftHeadcountContext | null;
  };

  type DbAgent = {
    station_code: string;
    agent_id: string;
    agent_host: string | null;
    agent_ip: string | null;
    agent_version: string | null;
    router_reachable: boolean;
    router_serial: string | null;
    last_seen_at: string;
    last_error: string | null;
  };

  const rowsByCode = new Map<string, DbSnap>();
  const agentsByCode = new Map<string, NetworkAgentRow[]>();
  const tags: StoreDeviceTagRow[] = [];

  if (codes.length) {
    const [snapRes, agentRes, tagRes] = await Promise.all([
      scope.db
        .from("ds_network_health_snapshots")
        .select("station_code,checked_at,status,score,agent_id,agent_host,agent_ip,router_serial,snapshot,evaluation,headcount")
        .eq("company_id", scope.companyId)
        .in("station_code", codes),
      scope.db
        .from("ds_network_health_agents")
        .select("station_code,agent_id,agent_host,agent_ip,agent_version,router_reachable,router_serial,last_seen_at,last_error")
        .eq("company_id", scope.companyId)
        .in("station_code", codes)
        .order("last_seen_at", { ascending: false }),
      scope.db
        .from("ds_network_device_allowlist")
        .select("id,station_code,mac,hostname_prefix,category,label,created_at")
        .eq("company_id", scope.companyId)
        .eq("enabled", true)
        .order("created_at", { ascending: false })
    ]);

    if (snapRes.error) throw new Error(`Network health snapshots could not be loaded. ${snapRes.error.message}`);
    for (const r of (snapRes.data ?? []) as unknown as DbSnap[]) {
      rowsByCode.set(String(r.station_code).toUpperCase(), r);
    }

    if (!agentRes.error) {
      for (const a of (agentRes.data ?? []) as unknown as DbAgent[]) {
        const code = String(a.station_code).toUpperCase();
        const age = snapshotAgeMinutes(a.last_seen_at, nowMs) ?? 9999;
        const list = agentsByCode.get(code) ?? [];
        list.push({
          agentId: a.agent_id,
          agentHost: a.agent_host,
          agentIp: a.agent_ip,
          agentVersion: a.agent_version,
          routerReachable: Boolean(a.router_reachable),
          routerSerial: a.router_serial,
          lastSeenAt: a.last_seen_at,
          ageMinutes: age,
          online: age <= AGENT_ONLINE_WINDOW_MINUTES,
          lastError: a.last_error
        });
        agentsByCode.set(code, list);
      }
    }

    if (!tagRes.error) {
      const codeSet = new Set(codes.map((c) => c.toUpperCase()));
      for (const t of tagRes.data ?? []) {
        const sc = t.station_code ? String(t.station_code).toUpperCase() : null;
        if (sc && !codeSet.has(sc)) continue;
        tags.push({
          id: String(t.id),
          stationCode: sc,
          mac: (t.mac as string | null) ?? null,
          hostnamePrefix: (t.hostname_prefix as string | null) ?? null,
          category: (t.category as DeviceCategory) ?? "infrastructure",
          label: String(t.label ?? ""),
          createdAt: String(t.created_at ?? "")
        });
      }
    }
  }

  const stores: NetworkStoreRow[] = scope.locations
    .map((loc) => {
      const code = String(loc.station_code).toUpperCase();
      const row = rowsByCode.get(code);
      const agents = agentsByCode.get(code) ?? [];
      const ageMinutes = row ? snapshotAgeMinutes(row.checked_at, nowMs) : null;
      const isOffline = !row || (ageMinutes != null && ageMinutes > NETWORK_STALE_AFTER_MINUTES);
      const status: NetworkStatus = isOffline ? "offline" : row.status;

      return {
        stationCode: code,
        stationName: loc.station_name ?? code,
        city: loc.city ?? null,
        checkedAt: row?.checked_at ?? null,
        ageMinutes,
        status,
        score: row?.score ?? null,
        agentId: row?.agent_id ?? null,
        agentHost: row?.agent_host ?? null,
        agentIp: row?.agent_ip ?? null,
        routerSerial: row?.router_serial ?? row?.snapshot?.router?.system?.serialNumber ?? null,
        agents,
        onlineAgentCount: agents.filter((a) => a.online).length,
        totalAgentCount: agents.length,
        snapshot: row?.snapshot ?? null,
        evaluation: row?.evaluation ?? null,
        headcount: row?.headcount ?? null
      };
    })
    .sort((a, b) => {
      const order: Record<NetworkStatus, number> = { critical: 0, warning: 1, offline: 2, healthy: 3 };
      if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status];
      return a.stationCode.localeCompare(b.stationCode);
    });

  const missingDataStores = stores
    .filter((s) => s.status === "offline")
    .map((s) => ({
      stationCode: s.stationCode,
      stationName: s.stationName,
      ageMinutes: s.ageMinutes,
      lastCheckedAt: s.checkedAt,
      totalAgents: s.totalAgentCount
    }));

  const degradedAgentStores = stores
    .filter((s) => s.totalAgentCount >= 2 && s.onlineAgentCount > 0 && s.onlineAgentCount < s.totalAgentCount)
    .map((s) => ({
      stationCode: s.stationCode,
      onlineAgents: s.onlineAgentCount,
      totalAgents: s.totalAgentCount,
      offlineAgents: s.agents.filter((a) => !a.online).map((a) => a.agentId)
    }));

  return {
    generatedAt: new Date(nowMs).toISOString(),
    staleAfterMinutes: NETWORK_STALE_AFTER_MINUTES,
    summary: {
      totalStores: stores.length,
      healthy: stores.filter((s) => s.status === "healthy").length,
      warning: stores.filter((s) => s.status === "warning").length,
      critical: stores.filter((s) => s.status === "critical").length,
      offline: stores.filter((s) => s.status === "offline").length,
      neverReported: stores.filter((s) => !s.checkedAt).length,
      degradedRedundancy: degradedAgentStores.length,
      flaggedDeviceStores: stores.filter(
        (s) =>
          s.evaluation &&
          (s.evaluation.deviceCompliance.overBy > 0 || s.evaluation.deviceCompliance.personalOverBy > 0)
      ).length
    },
    alerts: {
      missingDataStores,
      degradedAgentStores
    },
    stores,
    tags
  };
}

/** Permission-scoped recent history for a single dark store. */
export async function loadStoreNetworkHistory(
  authorization: AuthorizationContext,
  stationCode: string,
  limit = 24
): Promise<NetworkHistoryRow[]> {
  const scope = await darkStoreScope(authorization);
  const code = stationCode.trim().toUpperCase();
  if (!scope.locations.some((l) => l.station_code.toUpperCase() === code)) {
    throw new Error("This store is outside your authorized access.");
  }

  const res = await scope.db
    .from("ds_network_health_history")
    .select(
      "checked_at,agent_id,status,score,wan_up_count,wan_total,download_mbps,upload_mbps,ping_avg_ms,loss_pct,bufferbloat_ms,live_devices,live_non_infra,live_personal,shift_hc,allowed_limit,issue_codes"
    )
    .eq("company_id", scope.companyId)
    .eq("station_code", code)
    .order("checked_at", { ascending: false })
    .limit(Math.min(100, Math.max(1, limit)));

  if (res.error) throw new Error(res.error.message);

  return (res.data ?? []).map((r) => ({
    checkedAt: String(r.checked_at),
    agentId: (r.agent_id as string | null) ?? null,
    status: r.status as Exclude<NetworkStatus, "offline">,
    score: Number(r.score ?? 0),
    wanUpCount: Number(r.wan_up_count ?? 0),
    wanTotal: Number(r.wan_total ?? 0),
    downloadMbps: r.download_mbps != null ? Number(r.download_mbps) : null,
    uploadMbps: r.upload_mbps != null ? Number(r.upload_mbps) : null,
    pingAvgMs: r.ping_avg_ms != null ? Number(r.ping_avg_ms) : null,
    lossPct: r.loss_pct != null ? Number(r.loss_pct) : null,
    bufferbloatMs: r.bufferbloat_ms != null ? Number(r.bufferbloat_ms) : null,
    liveDevices: Number(r.live_devices ?? 0),
    liveNonInfra: Number(r.live_non_infra ?? 0),
    livePersonal: Number(r.live_personal ?? 0),
    shiftHc: r.shift_hc != null ? Number(r.shift_hc) : null,
    allowedLimit: r.allowed_limit != null ? Number(r.allowed_limit) : null,
    issueCodes: Array.isArray(r.issue_codes) ? (r.issue_codes as string[]) : []
  }));
}

/** Save a store-scoped (or company-wide) device tag / allowlist entry. */
export async function saveStoreDeviceTag(
  authorization: AuthorizationContext,
  input: {
    stationCode: string | null;
    mac?: string | null;
    hostnamePrefix?: string | null;
    category: DeviceCategory;
    label: string;
  }
): Promise<StoreDeviceTagRow> {
  const scope = await darkStoreScope(authorization);
  const stationCode = input.stationCode?.trim() ? input.stationCode.trim().toUpperCase() : null;
  if (stationCode && !scope.locations.some((l) => l.station_code.toUpperCase() === stationCode)) {
    throw new Error("This store is outside your authorized access.");
  }
  const mac = input.mac?.trim() ? input.mac.trim().toUpperCase().replace(/-/g, ":") : null;
  const hostnamePrefix = input.hostnamePrefix?.trim() || null;
  if (!mac && !hostnamePrefix) throw new Error("Provide a MAC address or hostname prefix.");
  if (mac && !/^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)) {
    throw new Error("Invalid MAC address format (expected AA:BB:CC:DD:EE:FF).");
  }
  const label = input.label.trim().slice(0, 80);
  if (!label) throw new Error("Label is required.");

  const res = await scope.db
    .from("ds_network_device_allowlist")
    .insert({
      company_id: scope.companyId,
      station_code: stationCode,
      mac,
      hostname_prefix: hostnamePrefix,
      category: input.category,
      label,
      enabled: true
    })
    .select("id,station_code,mac,hostname_prefix,category,label,created_at")
    .single();
  if (res.error) throw new Error(res.error.message);

  return {
    id: String(res.data.id),
    stationCode: (res.data.station_code as string | null) ?? null,
    mac: (res.data.mac as string | null) ?? null,
    hostnamePrefix: (res.data.hostname_prefix as string | null) ?? null,
    category: res.data.category as DeviceCategory,
    label: String(res.data.label),
    createdAt: String(res.data.created_at)
  };
}

/** Delete a store device tag within the user's authorized company/store scope. */
export async function deleteStoreDeviceTag(
  authorization: AuthorizationContext,
  id: string
): Promise<void> {
  const scope = await darkStoreScope(authorization);
  const existing = await scope.db
    .from("ds_network_device_allowlist")
    .select("id,station_code")
    .eq("company_id", scope.companyId)
    .eq("id", id)
    .maybeSingle();
  if (existing.error) throw new Error(existing.error.message);
  if (!existing.data) throw new Error("Device tag not found.");
  const sc = existing.data.station_code ? String(existing.data.station_code).toUpperCase() : null;
  if (sc && !scope.locations.some((l) => l.station_code.toUpperCase() === sc)) {
    throw new Error("This store is outside your authorized access.");
  }
  const del = await scope.db
    .from("ds_network_device_allowlist")
    .delete()
    .eq("company_id", scope.companyId)
    .eq("id", id);
  if (del.error) throw new Error(del.error.message);
}

/**
 * Cron worker: detect enrolled stores whose monitoring PCs ALL stopped reporting (> 25 minutes)
 * and raise a policy-gated WhatsApp PNG alert via Report Bot.
 */
export async function checkAndAlertOfflineStores(
  companyId: string,
  options?: { staleMinutes?: number; testMode?: boolean }
): Promise<{ checked: number; offline: number; alerted: string[]; skipped: string[] }> {
  if (!supabaseAdmin) throw new Error("Supabase admin not configured.");
  const staleMin = options?.staleMinutes ?? 25;
  const forceTest = Boolean(options?.testMode || process.env.NETWORK_MONITOR_TEST_MODE === "1");
  const nowMs = Date.now();

  const [snapsRes, agentsRes, stationsRes] = await Promise.all([
    supabaseAdmin
      .from("ds_network_health_snapshots")
      .select("station_code,checked_at")
      .eq("company_id", companyId),
    supabaseAdmin
      .from("ds_network_health_agents")
      .select("station_code,agent_id,agent_ip,last_seen_at")
      .eq("company_id", companyId),
    supabaseAdmin
      .from("stations")
      .select("id,station_code,station_name")
      .eq("company_id", companyId)
  ]);

  if (snapsRes.error) throw new Error(snapsRes.error.message);
  const snaps = snapsRes.data ?? [];
  const stationByCode = new Map(
    (stationsRes.data ?? []).map((s) => [
      String(s.station_code).toUpperCase(),
      { id: String(s.id), name: (s.station_name as string | null) ?? String(s.station_code) }
    ])
  );

  const agentsByStore = new Map<string, Array<{ agentId: string; agentIp: string | null; lastSeenAt: string }>>();
  for (const a of agentsRes.data ?? []) {
    const code = String(a.station_code).toUpperCase();
    const list = agentsByStore.get(code) ?? [];
    list.push({
      agentId: String(a.agent_id),
      agentIp: (a.agent_ip as string | null) ?? null,
      lastSeenAt: String(a.last_seen_at)
    });
    agentsByStore.set(code, list);
  }

  const policy = await getDsMessagePolicy(companyId, "ds_network_critical").catch(() => null);
  const settings = await loadReportBotSettings(companyId);

  const alerted: string[] = [];
  const skipped: string[] = [];
  let offlineCount = 0;

  for (const row of snaps) {
    const code = String(row.station_code).toUpperCase();
    const age = snapshotAgeMinutes(String(row.checked_at), nowMs);
    if (age == null || age < staleMin) continue;
    offlineCount++;

    const lastSent = await lastDsMessageSentAt(companyId, "ds_network_critical", code).catch(() => null);
    const decision = decideDsMessageSend({ policy, lastSentAtMs: lastSent, nowMs });
    if (!decision.allowSend) {
      skipped.push(`${code}: ${decision.reason}`);
      continue;
    }

    const stMeta = stationByCode.get(code) ?? null;
    const targetGroup = await resolveStoreWarRoomGroup(stMeta?.id ?? null, forceTest);
    if (!targetGroup) {
      skipped.push(`${code}: no WhatsApp group mapped`);
      continue;
    }

    const agents = agentsByStore.get(code) ?? [];
    const imgB64 = await renderStoreOfflineCardPng({
      storeCode: code,
      stationName: stMeta?.name ?? code,
      lastCheckedAt: String(row.checked_at),
      silentMinutes: age,
      agents
    });
    const caption = [
      `*${code}${stMeta?.name && stMeta.name !== code ? ` (${stMeta.name})` : ""} · Monitor Heartbeat Missing*`,
      `• No update from ${code} Router monitor for ${age} min (${agents.length || 1} PC${agents.length === 1 ? "" : "s"} silent).`,
      `• Check ${code} Router, store internet, or store PC background scheduler.`
    ].join("\n");

    const slot = Math.floor(nowMs / (15 * 60_000));
    const clientRef = `netoff-${code.replace(/[^A-Z0-9]/g, "").slice(0, 10)}-${slot}`;

    try {
      await workerRequest<{ id: string }>(settings, "/send", {
        method: "POST",
        body: imgB64
          ? { to: targetGroup, image_base64: imgB64, mime: "image/png", caption, client_ref: clientRef }
          : { to: targetGroup, text: caption, client_ref: clientRef },
        timeoutMs: 30_000
      });
      if (policy) {
        await recordDsMessageSend(companyId, "ds_network_critical", code, policy.version, clientRef, {
          reason: "store_offline",
          silentMinutes: age,
          testMode: forceTest
        }).catch(() => {});
      }
      alerted.push(`${code} (${age}m silent)`);
    } catch (err) {
      skipped.push(`${code}: ${err instanceof Error ? err.message : "send error"}`);
    }
  }

  return { checked: snaps.length, offline: offlineCount, alerted, skipped };
}
