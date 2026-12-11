/**
 * Dark Store Network & Load Balancer Integrity Engine — pure TypeScript (no I/O)
 * so it can be unit-tested directly with `node --experimental-strip-types --test`.
 *
 * Covers:
 * - Load balancer (NJ1600G) reachability, WAN redundancy, failover vs load-balance config,
 *   Ethernet port speed negotiation, syslog flapping, router RAM/uptime/license
 * - Speed test (Download/Upload Mbps), latency, jitter, packet loss, DNS health
 * - Controlled load test (concurrent stream errors & bufferbloat delta)
 * - DHCP pool utilization & lease hygiene
 * - Connected device classification & shift headcount compliance (`headcount + 5` rule)
 * - Actionable WhatsApp alert formatting for Dark Store war rooms
 */

export type NetworkSeverity = "critical" | "warning" | "info";
export type NetworkStatus = "healthy" | "warning" | "critical" | "offline";
export type DeviceCategory = "infrastructure" | "work_scanner" | "personal_device" | "unknown";

export type NetworkWanLink = {
  name: string;
  mode: string | null;
  type: string | null;
  ip: string | null;
  netmask: string | null;
  gateway: string | null;
  priority: number | null;
  state: "UP" | "DOWN" | string;
};

export type NetworkEthPort = {
  index: number;
  name: string;
  mac: string | null;
  linkUp: boolean;
  hardwarePresent: boolean;
  speedMbps: number | null;
  duplex: string | null;
};

export type NetworkRouterSnapshot = {
  adapter?: string | null;
  reachable: boolean;
  authFailed: boolean;
  routerUrl?: string | null;
  errors?: Record<string, string>;
  system?: {
    model?: string | null;
    systemName?: string | null;
    systemTime?: string | null;
    uptimeText?: string | null;
    uptimeSeconds?: number | null;
    softwareVersion?: string | null;
    buildDate?: string | null;
    boardId?: string | null;
    systemId?: string | null;
    licenseStatus?: string | null;
    serialNumber?: string | null;
    supportLicenseValidTill?: string | null;
    supportLicenseDaysLeft?: number | null;
  } | null;
  network?: {
    maxWanPorts?: number;
    wans: NetworkWanLink[];
    lan?: { name?: string; mode?: string | null; ip?: string | null; netmask?: string | null; state?: string } | null;
    defaultGateway?: { raw?: string | null; gatewayIp?: string | null; iface?: string | null } | null;
    ports?: NetworkEthPort[];
  } | null;
  loadBalance?: {
    method: "balance" | "failover" | "unknown";
    checkIntervalSec: number | null;
  } | null;
  statistics?: {
    memoryTotalKb?: number | null;
    memoryFreeKb?: number | null;
    memoryUsedPct?: number | null;
    interfaces?: Array<{
      name: string;
      rxPackets: number;
      rxBytes: number;
      txPackets: number;
      txBytes: number;
    }>;
  } | null;
  lanConfig?: {
    lanIp?: string | null;
    lanNetmask?: string | null;
    dhcpStart?: string | null;
    dhcpEnd?: string | null;
    dhcpPoolSize?: number | null;
    dhcpLeaseSec?: number | null;
    dhcpPrimaryDns?: string | null;
    dhcpSecondaryDns?: string | null;
  } | null;
  graphs?: Record<
    string,
    {
      minuteSamples?: number;
      hourSamples?: number;
      avg15mRxMbps?: number | null;
      avg15mTxMbps?: number | null;
      peakMinuteRxMbps?: number | null;
      peakMinuteTxMbps?: number | null;
      lastHourTotalMb?: number | null;
      last24hTotalGb?: number | null;
    }
  >;
  syslog?: {
    totalLines?: number;
    multiwanTriggers?: number;
    linkDownEvents?: number;
    linkUpEvents?: number;
    dhcpErrors?: number;
    recentEvents?: string[];
  } | null;
};

export type NetworkPingResult = {
  target: string;
  label?: string;
  reachable: boolean;
  sent: number;
  received: number;
  lossPct: number;
  minMs: number | null;
  avgMs: number | null;
  maxMs: number | null;
  jitterMs: number | null;
};

export type NetworkDnsResult = {
  allOk: boolean;
  failedCount: number;
  avgLatencyMs: number | null;
  probes: Array<{
    host: string;
    ok: boolean;
    latencyMs: number | null;
    resolvedIp: string | null;
    error: string | null;
  }>;
};

export type NetworkSpeedTest = {
  testedAt: string;
  provider?: string | null;
  downloadMbps: number | null;
  uploadMbps: number | null;
  ttfbMs?: number | null;
  downloadBytes?: number;
  uploadBytes?: number;
  downloadError?: string | null;
  uploadError?: string | null;
};

export type NetworkLoadTest = {
  testedAt: string;
  concurrency: number;
  succeededStreams: number;
  failedStreams: number;
  errorRatePct: number;
  aggregateMbps: number | null;
  totalBytes?: number;
  elapsedMs?: number;
  idleLatencyMs: number | null;
  loadedLatencyMs: number | null;
  loadedLossPct: number | null;
  bufferbloatMs: number | null;
};

export type NetworkDeviceEntry = {
  ip: string;
  mac: string;
  hostname: string | null;
  category: DeviceCategory;
  classificationReason?: string | null;
  vendorHint?: string | null;
  isRandomizedMac: boolean;
  activeLease: boolean;
  expiresIn?: string | null;
  expiresInSec?: number | null;
  inArp: boolean;
  isLiveNow: boolean;
  source?: string | null;
};

export type NetworkDeviceCounts = {
  total: number;
  infrastructure: number;
  workScanners: number;
  personalDevices: number;
  unknownDevices: number;
  randomizedMacs: number;
};

export type NetworkDeviceInventory = {
  presenceMethod: "arp_verified" | "dhcp_active_fallback";
  arpEntryCount: number;
  dhcpTotalRows: number;
  dhcpActiveLeases: number;
  dhcpExpiredLeases: number;
  liveCounts: NetworkDeviceCounts;
  allLeaseCounts?: NetworkDeviceCounts;
  devices: NetworkDeviceEntry[];
};

export type ShiftHeadcountContext = {
  businessDate: string;
  evaluatedAt: string;
  punchedInWorking: number;
  rosteredOnShift: number;
  rosteredToday: number;
  effectiveHeadcount: number | null;
  allowedBuffer: number;
  allowedLimit: number | null;
  isShiftChangeover: boolean;
  source: "manpower_live" | "unavailable";
};

export type DeviceAllowlistRule = {
  mac?: string | null;
  hostnamePrefix?: string | null;
  category?: DeviceCategory;
  label?: string | null;
};

export type NetworkIntegrityIssue = {
  code: string;
  severity: NetworkSeverity;
  category: "load_balancer" | "wan" | "speed" | "load_test" | "devices" | "dhcp" | "agent";
  title: string;
  detail: string;
  metric?: string;
};

export type NetworkThresholds = {
  allowedDeviceBuffer: number;
  minDownloadWarnMbps: number;
  minDownloadCritMbps: number;
  minUploadWarnMbps: number;
  minUploadCritMbps: number;
  maxLatencyWarnMs: number;
  maxLatencyCritMs: number;
  maxJitterWarnMs: number;
  maxLossWarnPct: number;
  maxLossCritPct: number;
  maxDnsWarnMs: number;
  maxBufferbloatWarnMs: number;
  maxBufferbloatCritMs: number;
  dhcpActiveWarnPct: number;
  dhcpActiveCritPct: number;
  dhcpTableWarnPct: number;
  expectedPortSpeedMbps: number;
  routerMemoryWarnPct: number;
  licenseExpiryWarnDays: number;
  maxLinkCheckIntervalSec: number;
  /** When true, work scanners (e.g. PM86) are excluded from the HC+5 cap and only personal+unknown devices count. */
  excludeWorkScannersFromCap: boolean;
};

export const DEFAULT_NETWORK_THRESHOLDS: NetworkThresholds = {
  allowedDeviceBuffer: 15,
  minDownloadWarnMbps: 40,
  minDownloadCritMbps: 15,
  minUploadWarnMbps: 15,
  minUploadCritMbps: 5,
  maxLatencyWarnMs: 100,
  maxLatencyCritMs: 250,
  maxJitterWarnMs: 30,
  maxLossWarnPct: 2,
  maxLossCritPct: 10,
  maxDnsWarnMs: 250,
  maxBufferbloatWarnMs: 100,
  maxBufferbloatCritMs: 250,
  dhcpActiveWarnPct: 75,
  dhcpActiveCritPct: 90,
  dhcpTableWarnPct: 85,
  expectedPortSpeedMbps: 1000,
  routerMemoryWarnPct: 85,
  licenseExpiryWarnDays: 30,
  maxLinkCheckIntervalSec: 30,
  excludeWorkScannersFromCap: false
};

export type NetworkHealthIncoming = {
  storeCode: string;
  checkedAt: string;
  agentId?: string | null;
  agentHost?: string | null;
  agentIp?: string | null;
  agentVersion?: string | null;
  testMode?: boolean;
  router: NetworkRouterSnapshot;
  pings: NetworkPingResult[];
  dns?: NetworkDnsResult | null;
  speedTest?: NetworkSpeedTest | null;
  loadTest?: NetworkLoadTest | null;
  inventory?: NetworkDeviceInventory | null;
};

export type NetworkIntegrityEvaluation = {
  status: Exclude<NetworkStatus, "offline">;
  score: number;
  criticalCount: number;
  warningCount: number;
  infoCount: number;
  issues: NetworkIntegrityIssue[];
  deviceCompliance: {
    evaluated: boolean;
    status: "ok" | "warning" | "critical" | "headcount_unavailable" | "no_inventory";
    presenceMethod: "arp_verified" | "dhcp_active_fallback" | null;
    effectiveHeadcount: number | null;
    allowedBuffer: number;
    allowedLimit: number | null;
    liveTotal: number;
    liveInfrastructure: number;
    liveWorkScanners: number;
    livePersonal: number;
    liveUnknown: number;
    livePersonalAndUnknown: number;
    liveNonInfra: number;
    countedDevices: number;
    overBy: number;
    personalOverBy: number;
    isShiftChangeover: boolean;
    flaggedDevices: NetworkDeviceEntry[];
  };
  dhcpUtilization: {
    poolSize: number | null;
    activeLeases: number;
    expiredLeases: number;
    totalRows: number;
    activePct: number | null;
    tablePct: number | null;
    leaseSec: number | null;
  };
};

export const NETWORK_STALE_AFTER_MINUTES = 30;
const MAX_DEVICES = 500;
const MAX_PINGS = 20;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function finiteOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function strOrNull(v: unknown, maxLen = 200): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s.slice(0, maxLen) : null;
}

/** Validate and sanitize incoming store agent payload before saving or evaluating. */
export function validateNetworkHealthPayload(
  body: unknown
): { ok: true; value: NetworkHealthIncoming } | { ok: false; error: string } {
  if (!isObject(body)) return { ok: false, error: "Body must be a JSON object." };

  const storeCode = String(body.storeCode ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9_-]{2,16}$/.test(storeCode)) {
    return { ok: false, error: `Invalid storeCode "${storeCode}".` };
  }

  const checkedAtRaw = String(body.checkedAt ?? "");
  const checkedMs = Date.parse(checkedAtRaw);
  if (!Number.isFinite(checkedMs)) {
    return { ok: false, error: "checkedAt must be a valid ISO timestamp." };
  }

  if (!isObject(body.router)) {
    return { ok: false, error: "router snapshot object is required." };
  }

  const rawPings = Array.isArray(body.pings) ? body.pings.slice(0, MAX_PINGS) : [];
  const pings: NetworkPingResult[] = [];
  for (const p of rawPings) {
    if (!isObject(p)) continue;
    const target = strOrNull(p.target, 120);
    if (!target) continue;
    pings.push({
      target,
      label: strOrNull(p.label, 60) ?? undefined,
      reachable: Boolean(p.reachable),
      sent: Math.max(0, Math.min(100, Number(p.sent ?? 0) || 0)),
      received: Math.max(0, Math.min(100, Number(p.received ?? 0) || 0)),
      lossPct: Math.max(0, Math.min(100, finiteOrNull(p.lossPct) ?? 100)),
      minMs: finiteOrNull(p.minMs),
      avgMs: finiteOrNull(p.avgMs),
      maxMs: finiteOrNull(p.maxMs),
      jitterMs: finiteOrNull(p.jitterMs)
    });
  }

  let inventory: NetworkDeviceInventory | null = null;
  if (isObject(body.inventory)) {
    const rawDevices = Array.isArray(body.inventory.devices)
      ? body.inventory.devices.slice(0, MAX_DEVICES)
      : [];
    const devices: NetworkDeviceEntry[] = [];
    for (const d of rawDevices) {
      if (!isObject(d)) continue;
      const ip = strOrNull(d.ip, 45);
      const mac = strOrNull(d.mac, 32)?.toUpperCase() ?? null;
      if (!ip || !mac) continue;
      const cat = String(d.category ?? "unknown");
      const category: DeviceCategory =
        cat === "infrastructure" || cat === "work_scanner" || cat === "personal_device"
          ? cat
          : "unknown";
      devices.push({
        ip,
        mac,
        hostname: strOrNull(d.hostname, 120),
        category,
        classificationReason: strOrNull(d.classificationReason, 80),
        vendorHint: strOrNull(d.vendorHint, 80),
        isRandomizedMac: Boolean(d.isRandomizedMac),
        activeLease: Boolean(d.activeLease),
        expiresIn: strOrNull(d.expiresIn, 20),
        expiresInSec: finiteOrNull(d.expiresInSec),
        inArp: Boolean(d.inArp),
        isLiveNow: Boolean(d.isLiveNow),
        source: strOrNull(d.source, 30)
      });
    }

    const live = devices.filter((d) => d.isLiveNow);
    const liveCounts: NetworkDeviceCounts = {
      total: live.length,
      infrastructure: live.filter((d) => d.category === "infrastructure").length,
      workScanners: live.filter((d) => d.category === "work_scanner").length,
      personalDevices: live.filter((d) => d.category === "personal_device").length,
      unknownDevices: live.filter((d) => d.category === "unknown").length,
      randomizedMacs: live.filter((d) => d.isRandomizedMac).length
    };

    inventory = {
      presenceMethod:
        body.inventory.presenceMethod === "arp_verified" ? "arp_verified" : "dhcp_active_fallback",
      arpEntryCount: Math.max(0, Number(body.inventory.arpEntryCount ?? 0) || 0),
      dhcpTotalRows: Math.max(0, Number(body.inventory.dhcpTotalRows ?? devices.length) || 0),
      dhcpActiveLeases: Math.max(
        0,
        Number(body.inventory.dhcpActiveLeases ?? devices.filter((d) => d.activeLease).length) || 0
      ),
      dhcpExpiredLeases: Math.max(0, Number(body.inventory.dhcpExpiredLeases ?? 0) || 0),
      liveCounts,
      devices
    };
  }

  return {
    ok: true,
    value: {
      storeCode,
      checkedAt: new Date(checkedMs).toISOString(),
      agentId: strOrNull(body.agentId, 120) ?? strOrNull(body.agentHost, 120),
      agentHost: strOrNull(body.agentHost, 120),
      agentIp: strOrNull(body.agentIp, 45),
      agentVersion: strOrNull(body.agentVersion, 32),
      testMode: Boolean(body.testMode),
      router: body.router as NetworkRouterSnapshot,
      pings,
      dns: isObject(body.dns) ? (body.dns as NetworkDnsResult) : null,
      speedTest: isObject(body.speedTest) ? (body.speedTest as NetworkSpeedTest) : null,
      loadTest: isObject(body.loadTest) ? (body.loadTest as NetworkLoadTest) : null,
      inventory
    }
  };
}

/** Apply server-side store/company allowlist rules onto an incoming device inventory. */
export function applyDeviceAllowlist(
  inventory: NetworkDeviceInventory | null | undefined,
  allowlist: DeviceAllowlistRule[]
): NetworkDeviceInventory | null {
  if (!inventory) return null;
  if (!allowlist.length) return inventory;

  const devices = inventory.devices.map((d) => {
    const mac = d.mac.toUpperCase();
    const host = (d.hostname ?? "").toLowerCase();
    for (const rule of allowlist) {
      const ruleMac = rule.mac ? rule.mac.trim().toUpperCase().replace(/-/g, ":") : null;
      if (ruleMac && ruleMac === mac) {
        return {
          ...d,
          category: rule.category ?? "infrastructure",
          classificationReason: `allowlist:${rule.label || ruleMac}`,
          vendorHint: rule.label || d.vendorHint || null
        };
      }
      const prefix = rule.hostnamePrefix ? rule.hostnamePrefix.trim().toLowerCase() : null;
      if (prefix && host && host.startsWith(prefix)) {
        return {
          ...d,
          category: rule.category ?? "infrastructure",
          classificationReason: `allowlist:${rule.label || rule.hostnamePrefix}`,
          vendorHint: rule.label || d.vendorHint || null
        };
      }
    }
    return d;
  });

  const live = devices.filter((d) => d.isLiveNow);
  return {
    ...inventory,
    devices,
    liveCounts: {
      total: live.length,
      infrastructure: live.filter((d) => d.category === "infrastructure").length,
      workScanners: live.filter((d) => d.category === "work_scanner").length,
      personalDevices: live.filter((d) => d.category === "personal_device").length,
      unknownDevices: live.filter((d) => d.category === "unknown").length,
      randomizedMacs: live.filter((d) => d.isRandomizedMac).length
    }
  };
}

/**
 * Core integrity evaluation — deterministic & pure.
 * Never reports "healthy" when router telemetry is missing or unreachable!
 */
export function evaluateNetworkIntegrity(input: {
  snapshot: NetworkHealthIncoming;
  headcount: ShiftHeadcountContext | null;
  allowlist?: DeviceAllowlistRule[];
  thresholds?: Partial<NetworkThresholds>;
  routerSerialMismatch?: { expectedStoreCode: string; routerSerial: string } | null;
}): NetworkIntegrityEvaluation {
  const t: NetworkThresholds = { ...DEFAULT_NETWORK_THRESHOLDS, ...(input.thresholds ?? {}) };
  const snap = input.snapshot;
  const router = snap.router;
  const inventory = applyDeviceAllowlist(snap.inventory, input.allowlist ?? []);
  const issues: NetworkIntegrityIssue[] = [];

  // --- 0. Router serial store-tag verification ---
  if (input.routerSerialMismatch) {
    issues.push({
      code: "ROUTER_STORE_MISMATCH",
      severity: "critical",
      category: "agent",
      title: "Load balancer tagged to wrong store",
      detail: `Router serial ${input.routerSerialMismatch.routerSerial} is registered to ${input.routerSerialMismatch.expectedStoreCode}, but this PC reported STORE_CODE=${snap.storeCode}. Fix .env.local on ${snap.agentHost ?? "this PC"}.`,
      metric: input.routerSerialMismatch.expectedStoreCode
    });
  }

  // --- 1. Load balancer reachability & partial read failures ---
  if (!router.reachable) {
    issues.push({
      code: router.authFailed ? "ROUTER_AUTH_FAILED" : "ROUTER_UNREACHABLE",
      severity: "critical",
      category: "load_balancer",
      title: router.authFailed ? "Load balancer login rejected" : "Load balancer unreachable",
      detail: router.authFailed
        ? `Authentication failed for ${router.routerUrl ?? "load balancer"} — update ROUTER_USER/ROUTER_PASS.`
        : `Could not reach ${router.routerUrl ?? "load balancer"} from store PC (${snap.agentHost ?? "unknown host"}).`
    });
  } else {
    const errKeys = Object.keys(router.errors ?? {}).filter((k) => k !== "router_arp" && !k.startsWith("graph_"));
    if (errKeys.length > 0) {
      issues.push({
        code: "ROUTER_PARTIAL_READ",
        severity: "warning",
        category: "load_balancer",
        title: "Partial load balancer telemetry",
        detail: `Some router pages failed to load: ${errKeys.join(", ")}.`
      });
    }
  }

  // --- 2. WAN links, redundancy & load balancing ---
  const wans = router.network?.wans ?? [];
  const configuredWans = wans.filter((w) => w.mode && w.mode.toUpperCase() !== "DISABLE");
  const upWans = configuredWans.filter((w) => w.state.toUpperCase() === "UP");
  const downWans = configuredWans.filter((w) => w.state.toUpperCase() !== "UP");

  if (router.reachable && configuredWans.length > 0) {
    if (upWans.length === 0) {
      issues.push({
        code: "ALL_WANS_DOWN",
        severity: "critical",
        category: "wan",
        title: "All WAN links DOWN",
        detail: `No active WAN links (${configuredWans.map((w) => w.name).join(", ")} all DOWN).`
      });
    } else if (downWans.length > 0) {
      const downList = downWans
        .map((w) => `${w.name}${w.ip ? ` (${w.ip} -> gw ${w.gateway ?? "?"})` : ""}`)
        .join(", ");
      const upList = upWans.map((w) => `${w.name} (${w.gateway ?? "?"})`).join(", ");
      issues.push({
        code: "WAN_LINK_DOWN",
        severity: "critical",
        category: "wan",
        title: `${downWans.map((w) => w.name).join(", ")} DOWN — No Redundancy`,
        detail: `${downList} is DOWN. Store running on single ISP: ${upList}.`,
        metric: `${upWans.length}/${configuredWans.length} WAN UP`
      });
    }
  }

  if (router.reachable && router.loadBalance) {
    if (configuredWans.length >= 2 && router.loadBalance.method === "failover") {
      issues.push({
        code: "LOAD_BALANCE_FAILOVER_ONLY",
        severity: "warning",
        category: "load_balancer",
        title: "Load balancer set to Failover Only",
        detail: `Method is "failover" instead of "balance" (Load Balance and Failover) with ${configuredWans.length} WANs configured.`,
        metric: "failover"
      });
    }
    if (
      router.loadBalance.checkIntervalSec != null &&
      router.loadBalance.checkIntervalSec > t.maxLinkCheckIntervalSec
    ) {
      issues.push({
        code: "SLOW_FAILOVER_CHECK_INTERVAL",
        severity: "warning",
        category: "load_balancer",
        title: "Slow WAN link check interval",
        detail: `Link State Check Interval is ${router.loadBalance.checkIntervalSec}s (recommended <= ${t.maxLinkCheckIntervalSec}s for fast ISP failover).`,
        metric: `${router.loadBalance.checkIntervalSec}s`
      });
    }
  }

  // --- 3. Ethernet port speeds, router memory, uptime, syslog & support license ---
  const activePorts = (router.network?.ports ?? []).filter((p) => p.linkUp);
  const tenMbpsPorts = activePorts.filter((p) => p.speedMbps != null && p.speedMbps <= 10);
  const hundredMbpsPorts = activePorts.filter(
    (p) => p.speedMbps != null && p.speedMbps > 10 && p.speedMbps < t.expectedPortSpeedMbps
  );
  if (tenMbpsPorts.length > 0) {
    issues.push({
      code: "PORT_SPEED_10M",
      severity: "critical",
      category: "load_balancer",
      title: "Ethernet port negotiated at 10 Mbps",
      detail: `Bad cable or port negotiation on ${tenMbpsPorts.map((p) => `${p.name} (${p.speedMbps}M)`).join(", ")}.`,
      metric: "10 Mbps"
    });
  } else if (hundredMbpsPorts.length > 0 && t.expectedPortSpeedMbps >= 1000) {
    issues.push({
      code: "PORT_SPEED_DEGRADED",
      severity: "warning",
      category: "load_balancer",
      title: "Ethernet ports running at 100 Mbps (not 1 Gbps)",
      detail: `Active ports at 100M: ${hundredMbpsPorts.map((p) => p.name).join(", ")}. Check Cat5e/Cat6 cables or upstream ONU/switch ports.`,
      metric: "100 Mbps"
    });
  }

  if (router.statistics?.memoryUsedPct != null && router.statistics.memoryUsedPct >= t.routerMemoryWarnPct) {
    issues.push({
      code: "ROUTER_HIGH_MEMORY",
      severity: "warning",
      category: "load_balancer",
      title: "High router memory usage",
      detail: `${snap.storeCode} Router RAM usage is ${router.statistics.memoryUsedPct}% (${router.statistics.memoryFreeKb ?? "?"} kB free).`,
      metric: `${router.statistics.memoryUsedPct}%`
    });
  }

  if (router.system?.uptimeSeconds != null && router.system.uptimeSeconds < 3600) {
    issues.push({
      code: "ROUTER_RECENT_REBOOT",
      severity: "info",
      category: "load_balancer",
      title: "Load balancer recently rebooted",
      detail: `Uptime is only ${router.system.uptimeText ?? `${Math.round(router.system.uptimeSeconds / 60)} min`} — check power stability/UPS.`
    });
  }

  if (
    router.system?.supportLicenseDaysLeft != null &&
    router.system.supportLicenseDaysLeft <= t.licenseExpiryWarnDays
  ) {
    const expired = router.system.supportLicenseDaysLeft < 0;
    issues.push({
      code: "SUPPORT_LICENSE_EXPIRING",
      severity: expired ? "warning" : "info",
      category: "load_balancer",
      title: expired ? "Router support license expired" : "Router support license expiring soon",
      detail: `Support license valid till ${router.system.supportLicenseValidTill ?? "unknown"} (${router.system.supportLicenseDaysLeft} days).`
    });
  }

  if (router.syslog) {
    if ((router.syslog.linkDownEvents ?? 0) >= 3) {
      issues.push({
        code: "WAN_PORT_FLAPPING",
        severity: "warning",
        category: "wan",
        title: "Physical Ethernet link flapping in syslog",
        detail: `${router.syslog.linkDownEvents} "Link is Down" events recorded in router syslog.`,
        metric: `${router.syslog.linkDownEvents} flaps`
      });
    }
    if ((router.syslog.multiwanTriggers ?? 0) >= 12) {
      issues.push({
        code: "MULTIWAN_RESCAN_CHURN",
        severity: "info",
        category: "wan",
        title: "Repeated multi-WAN gateway rescans",
        detail: `Router logged ${router.syslog.multiwanTriggers} multiwan_exe events (typically caused by a persistently DOWN WAN link).`,
        metric: `${router.syslog.multiwanTriggers} events`
      });
    }
    if ((router.syslog.dhcpErrors ?? 0) > 0) {
      issues.push({
        code: "DHCP_SYSLOG_ERRORS",
        severity: "warning",
        category: "dhcp",
        title: "DHCP errors detected in router syslog",
        detail: `${router.syslog.dhcpErrors} DHCP failure/exhaustion messages in syslog.`
      });
    }
  }

  // --- 4. Latency, packet loss, jitter & DNS ---
  const internetPings = snap.pings.filter(
    (p) => p.label === "internet" || p.target === "1.1.1.1" || p.target === "8.8.8.8"
  );
  const gatewayPing = snap.pings.find((p) => p.label === "gateway");

  if (gatewayPing && (!gatewayPing.reachable || gatewayPing.lossPct >= t.maxLossWarnPct)) {
    issues.push({
      code: "LAN_GATEWAY_PACKET_LOSS",
      severity: !gatewayPing.reachable || gatewayPing.lossPct >= t.maxLossCritPct ? "critical" : "warning",
      category: "load_balancer",
      title: "LAN/Wi-Fi packet loss to load balancer",
      detail: `Ping to gateway ${gatewayPing.target}: ${gatewayPing.lossPct}% loss (avg ${gatewayPing.avgMs ?? "—"} ms). Indicates local Wi-Fi interference or switch/cable fault.`,
      metric: `${gatewayPing.lossPct}% loss`
    });
  }

  if (internetPings.length > 0) {
    const worstLoss = Math.max(...internetPings.map((p) => p.lossPct));
    const reachableInternet = internetPings.filter((p) => p.reachable && p.avgMs != null);
    const bestAvgLatency =
      reachableInternet.length > 0 ? Math.min(...reachableInternet.map((p) => p.avgMs!)) : null;
    const worstJitter =
      reachableInternet.length > 0
        ? Math.max(...reachableInternet.map((p) => p.jitterMs ?? 0))
        : null;

    if (reachableInternet.length === 0) {
      issues.push({
        code: "INTERNET_UNREACHABLE",
        severity: "critical",
        category: "wan",
        title: "Internet ICMP unreachable",
        detail: `All internet probes (${internetPings.map((p) => p.target).join(", ")}) had 100% packet loss.`
      });
    } else {
      if (worstLoss >= t.maxLossCritPct) {
        issues.push({
          code: "HIGH_PACKET_LOSS",
          severity: "critical",
          category: "speed",
          title: "Severe internet packet loss",
          detail: `Packet loss reached ${worstLoss}% across internet probes.`,
          metric: `${worstLoss}% loss`
        });
      } else if (worstLoss >= t.maxLossWarnPct) {
        issues.push({
          code: "MODERATE_PACKET_LOSS",
          severity: "warning",
          category: "speed",
          title: "Internet packet loss detected",
          detail: `Packet loss of ${worstLoss}% detected on internet probes.`,
          metric: `${worstLoss}% loss`
        });
      }

      if (bestAvgLatency != null && bestAvgLatency >= t.maxLatencyCritMs) {
        issues.push({
          code: "HIGH_LATENCY",
          severity: "critical",
          category: "speed",
          title: "Critical internet latency",
          detail: `Best internet ping is ${bestAvgLatency} ms (threshold ${t.maxLatencyCritMs} ms).`,
          metric: `${bestAvgLatency} ms`
        });
      } else if (bestAvgLatency != null && bestAvgLatency >= t.maxLatencyWarnMs) {
        issues.push({
          code: "ELEVATED_LATENCY",
          severity: "warning",
          category: "speed",
          title: "Elevated internet latency",
          detail: `Internet ping is ${bestAvgLatency} ms (threshold ${t.maxLatencyWarnMs} ms).`,
          metric: `${bestAvgLatency} ms`
        });
      }

      if (worstJitter != null && worstJitter >= t.maxJitterWarnMs) {
        issues.push({
          code: "HIGH_JITTER",
          severity: "warning",
          category: "speed",
          title: "High network jitter",
          detail: `Jitter reached ${worstJitter} ms (threshold ${t.maxJitterWarnMs} ms) — causes scanner & app stalls.`,
          metric: `${worstJitter} ms`
        });
      }
    }
  }

  if (snap.dns) {
    if (snap.dns.failedCount > 0) {
      issues.push({
        code: "DNS_FAILURE",
        severity: snap.dns.failedCount >= snap.dns.probes.length ? "critical" : "warning",
        category: "speed",
        title: "DNS resolution failures",
        detail: `${snap.dns.failedCount}/${snap.dns.probes.length} DNS lookups failed (${snap.dns.probes
          .filter((p) => !p.ok)
          .map((p) => p.host)
          .join(", ")}).`
      });
    } else if (snap.dns.avgLatencyMs != null && snap.dns.avgLatencyMs >= t.maxDnsWarnMs) {
      issues.push({
        code: "DNS_SLOW",
        severity: "warning",
        category: "speed",
        title: "Slow DNS resolution",
        detail: `Average DNS lookup took ${snap.dns.avgLatencyMs} ms (threshold ${t.maxDnsWarnMs} ms).`,
        metric: `${snap.dns.avgLatencyMs} ms`
      });
    }
  }

  // --- 5. Speed test & controlled Load / Bufferbloat test ---
  if (snap.speedTest) {
    const st = snap.speedTest;
    if (st.downloadMbps == null) {
      issues.push({
        code: "SPEEDTEST_DOWNLOAD_FAILED",
        severity: "warning",
        category: "speed",
        title: "Download speed test failed",
        detail: st.downloadError ?? "Unable to measure download speed."
      });
    } else if (st.downloadMbps < t.minDownloadCritMbps) {
      issues.push({
        code: "SLOW_DOWNLOAD_CRITICAL",
        severity: "critical",
        category: "speed",
        title: "Critical low download speed",
        detail: `Download speed is ${st.downloadMbps} Mbps (critical threshold < ${t.minDownloadCritMbps} Mbps).`,
        metric: `${st.downloadMbps} Mbps`
      });
    } else if (st.downloadMbps < t.minDownloadWarnMbps) {
      issues.push({
        code: "SLOW_DOWNLOAD_WARNING",
        severity: "warning",
        category: "speed",
        title: "Degraded download speed",
        detail: `Download speed is ${st.downloadMbps} Mbps (warning threshold < ${t.minDownloadWarnMbps} Mbps).`,
        metric: `${st.downloadMbps} Mbps`
      });
    }

    if (st.uploadMbps != null) {
      if (st.uploadMbps < t.minUploadCritMbps) {
        issues.push({
          code: "SLOW_UPLOAD_CRITICAL",
          severity: "critical",
          category: "speed",
          title: "Critical low upload speed",
          detail: `Upload speed is ${st.uploadMbps} Mbps (critical threshold < ${t.minUploadCritMbps} Mbps).`,
          metric: `${st.uploadMbps} Mbps`
        });
      } else if (st.uploadMbps < t.minUploadWarnMbps) {
        issues.push({
          code: "SLOW_UPLOAD_WARNING",
          severity: "warning",
          category: "speed",
          title: "Degraded upload speed",
          detail: `Upload speed is ${st.uploadMbps} Mbps (warning threshold < ${t.minUploadWarnMbps} Mbps).`,
          metric: `${st.uploadMbps} Mbps`
        });
      }
    }
  }

  if (snap.loadTest) {
    const lt = snap.loadTest;
    if (lt.errorRatePct >= 25) {
      issues.push({
        code: "LOAD_TEST_FAILURE",
        severity: "critical",
        category: "load_test",
        title: "Network failed under concurrent load",
        detail: `${lt.failedStreams}/${lt.concurrency} concurrent streams failed (${lt.errorRatePct}% error rate, aggregate ${lt.aggregateMbps ?? 0} Mbps).`,
        metric: `${lt.errorRatePct}% errors`
      });
    } else if (lt.failedStreams > 0) {
      issues.push({
        code: "LOAD_TEST_PARTIAL_ERRORS",
        severity: "warning",
        category: "load_test",
        title: "Stream drops under concurrent load",
        detail: `${lt.failedStreams}/${lt.concurrency} concurrent streams failed during load test.`,
        metric: `${lt.failedStreams}/${lt.concurrency} failed`
      });
    }

    if (lt.bufferbloatMs != null) {
      if (lt.bufferbloatMs >= t.maxBufferbloatCritMs) {
        issues.push({
          code: "SEVERE_BUFFERBLOAT",
          severity: "critical",
          category: "load_test",
          title: "Severe bufferbloat under load",
          detail: `Latency spiked +${lt.bufferbloatMs} ms under load (idle ${lt.idleLatencyMs} ms -> loaded ${lt.loadedLatencyMs} ms). Enable QoS/SQM or curb bandwidth hogs.`,
          metric: `+${lt.bufferbloatMs} ms`
        });
      } else if (lt.bufferbloatMs >= t.maxBufferbloatWarnMs) {
        issues.push({
          code: "MODERATE_BUFFERBLOAT",
          severity: "warning",
          category: "load_test",
          title: "Bufferbloat detected under load",
          detail: `Latency rose +${lt.bufferbloatMs} ms under load (idle ${lt.idleLatencyMs} ms -> loaded ${lt.loadedLatencyMs} ms).`,
          metric: `+${lt.bufferbloatMs} ms`
        });
      }
    }

    if (lt.loadedLossPct != null && lt.loadedLossPct >= t.maxLossCritPct) {
      issues.push({
        code: "LOAD_TEST_PACKET_LOSS",
        severity: "critical",
        category: "load_test",
        title: "Packet loss spike under load",
        detail: `Loaded ping packet loss hit ${lt.loadedLossPct}% during concurrency stress test.`,
        metric: `${lt.loadedLossPct}% loss`
      });
    }
  }

  // --- 6. DHCP pool exhaustion & lease hygiene ---
  const poolSize = router.lanConfig?.dhcpPoolSize ?? null;
  const leaseSec = router.lanConfig?.dhcpLeaseSec ?? null;
  const activeLeases = inventory?.dhcpActiveLeases ?? 0;
  const expiredLeases = inventory?.dhcpExpiredLeases ?? 0;
  const totalRows = inventory?.dhcpTotalRows ?? 0;
  const activePct = poolSize && poolSize > 0 ? Math.round((activeLeases / poolSize) * 1000) / 10 : null;
  const tablePct = poolSize && poolSize > 0 ? Math.round((totalRows / poolSize) * 1000) / 10 : null;

  if (activePct != null) {
    if (activePct >= t.dhcpActiveCritPct) {
      issues.push({
        code: "DHCP_POOL_CRITICAL",
        severity: "critical",
        category: "dhcp",
        title: "DHCP IP pool nearly exhausted",
        detail: `${activeLeases}/${poolSize} (${activePct}%) active DHCP leases in ${router.lanConfig?.dhcpStart}–${router.lanConfig?.dhcpEnd}. New scanners/PCs may fail to get an IP.`,
        metric: `${activePct}%`
      });
    } else if (activePct >= t.dhcpActiveWarnPct) {
      issues.push({
        code: "DHCP_POOL_HIGH",
        severity: "warning",
        category: "dhcp",
        title: "High DHCP IP pool utilization",
        detail: `${activeLeases}/${poolSize} (${activePct}%) active DHCP leases (pool size ${poolSize}). Expand range or reduce lease time.`,
        metric: `${activePct}%`
      });
    } else if (
      tablePct != null &&
      tablePct >= t.dhcpTableWarnPct &&
      leaseSec != null &&
      leaseSec >= 43200 &&
      poolSize != null &&
      poolSize <= 120
    ) {
      issues.push({
        code: "DHCP_LONG_LEASE_SMALL_POOL",
        severity: "warning",
        category: "dhcp",
        title: "24h DHCP lease on small IP pool",
        detail: `Pool has only ${poolSize} IPs (${totalRows} table rows = ${tablePct}% occupancy, ${activeLeases} active + ${expiredLeases} expired) with ${Math.round(leaseSec / 3600)}h lease. Reduce lease to 2–4h or expand pool (.50–.240).`,
        metric: `${activeLeases}/${poolSize} active`
      });
    }
  }

  // --- 7. Connected Devices vs Shift Headcount (`headcount + 5` rule) ---
  const hc = input.headcount;
  const allowedBuffer = hc?.allowedBuffer ?? t.allowedDeviceBuffer;
  const effectiveHeadcount = hc?.effectiveHeadcount ?? null;
  const allowedLimit = effectiveHeadcount != null ? effectiveHeadcount + allowedBuffer : null;
  const isShiftChangeover = Boolean(hc?.isShiftChangeover);

  let deviceCompliance: NetworkIntegrityEvaluation["deviceCompliance"];
  if (!inventory) {
    deviceCompliance = {
      evaluated: false,
      status: "no_inventory",
      presenceMethod: null,
      effectiveHeadcount,
      allowedBuffer,
      allowedLimit,
      liveTotal: 0,
      liveInfrastructure: 0,
      liveWorkScanners: 0,
      livePersonal: 0,
      liveUnknown: 0,
      livePersonalAndUnknown: 0,
      liveNonInfra: 0,
      countedDevices: 0,
      overBy: 0,
      personalOverBy: 0,
      isShiftChangeover,
      flaggedDevices: []
    };
  } else {
    const c = inventory.liveCounts;
    const livePersonalAndUnknown = c.personalDevices + c.unknownDevices;
    const liveNonInfra = c.workScanners + livePersonalAndUnknown;
    const countedDevices = t.excludeWorkScannersFromCap ? livePersonalAndUnknown : liveNonInfra;
    const livePersonalAndUnknownDevices = inventory.devices.filter(
      (d) => d.isLiveNow && (d.category === "personal_device" || d.category === "unknown")
    );

    if (effectiveHeadcount == null || allowedLimit == null) {
      issues.push({
        code: "HEADCOUNT_UNAVAILABLE",
        severity: "info",
        category: "devices",
        title: "Shift headcount unavailable for device audit",
        detail: `${liveNonInfra} live non-infra devices (${c.workScanners} scanners, ${livePersonalAndUnknown} personal/unknown), but no active shift roster/punches found to verify HC+${allowedBuffer} limit.`
      });
      deviceCompliance = {
        evaluated: false,
        status: "headcount_unavailable",
        presenceMethod: inventory.presenceMethod,
        effectiveHeadcount: null,
        allowedBuffer,
        allowedLimit: null,
        liveTotal: c.total,
        liveInfrastructure: c.infrastructure,
        liveWorkScanners: c.workScanners,
        livePersonal: c.personalDevices,
        liveUnknown: c.unknownDevices,
        livePersonalAndUnknown,
        liveNonInfra,
        countedDevices,
        overBy: 0,
        personalOverBy: 0,
        isShiftChangeover,
        flaggedDevices: livePersonalAndUnknownDevices
      };
    } else {
      const overBy = Math.max(0, countedDevices - allowedLimit);
      const personalOverBy = Math.max(0, livePersonalAndUnknown - allowedLimit);
      const presenceTag =
        inventory.presenceMethod === "arp_verified" ? "ARP-verified live" : "active DHCP lease";

      let compStatus: "ok" | "warning" | "critical" = "ok";

      if (personalOverBy > 0) {
        const sev: NetworkSeverity = isShiftChangeover ? "warning" : "critical";
        compStatus = sev === "critical" ? "critical" : "warning";
        issues.push({
          code: "EXCESS_PERSONAL_DEVICES",
          severity: sev,
          category: "devices",
          title: `Unauthorized/excess phones exceed shift limit (+${personalOverBy} over HC+${allowedBuffer})`,
          detail: `${livePersonalAndUnknown} personal/unknown devices (${presenceTag}) vs shift HC ${effectiveHeadcount} (allowed ${allowedLimit} = ${effectiveHeadcount}+${allowedBuffer}). Also ${c.workScanners} scanners + ${c.infrastructure} infra online.${isShiftChangeover ? " [Shift changeover window]" : ""}`,
          metric: `${livePersonalAndUnknown}/${allowedLimit} personal`
        });
      } else if (overBy > 0) {
        const sev: NetworkSeverity = isShiftChangeover ? "info" : "warning";
        compStatus = sev === "info" ? "warning" : "warning";
        issues.push({
          code: "EXCESS_CONNECTED_DEVICES",
          severity: sev,
          category: "devices",
          title: `Connected devices exceed shift limit (+${overBy} over HC+${allowedBuffer})`,
          detail: `${countedDevices} non-infra devices (${c.workScanners} scanners + ${c.personalDevices} personal phones + ${c.unknownDevices} unknown; ${presenceTag}) exceed shift HC ${effectiveHeadcount} + ${allowedBuffer} = ${allowedLimit}.${isShiftChangeover ? " [Shift changeover window]" : ""}`,
          metric: `${countedDevices}/${allowedLimit} devices`
        });
      }

      deviceCompliance = {
        evaluated: true,
        status: compStatus,
        presenceMethod: inventory.presenceMethod,
        effectiveHeadcount,
        allowedBuffer,
        allowedLimit,
        liveTotal: c.total,
        liveInfrastructure: c.infrastructure,
        liveWorkScanners: c.workScanners,
        livePersonal: c.personalDevices,
        liveUnknown: c.unknownDevices,
        livePersonalAndUnknown,
        liveNonInfra,
        countedDevices,
        overBy,
        personalOverBy,
        isShiftChangeover,
        flaggedDevices: overBy > 0 || personalOverBy > 0 ? livePersonalAndUnknownDevices : []
      };
    }
  }

  // --- 8. Aggregate status & integrity score (0–100) ---
  const criticalCount = issues.filter((i) => i.severity === "critical").length;
  const warningCount = issues.filter((i) => i.severity === "warning").length;
  const infoCount = issues.filter((i) => i.severity === "info").length;

  const status: Exclude<NetworkStatus, "offline"> =
    criticalCount > 0 ? "critical" : warningCount > 0 ? "warning" : "healthy";
  const score = Math.max(0, 100 - criticalCount * 28 - warningCount * 10 - infoCount * 2);

  return {
    status,
    score,
    criticalCount,
    warningCount,
    infoCount,
    issues,
    deviceCompliance,
    dhcpUtilization: {
      poolSize,
      activeLeases,
      expiredLeases,
      totalRows,
      activePct,
      tablePct,
      leaseSec
    }
  };
}

/** Age in minutes from an ISO timestamp. */
export function snapshotAgeMinutes(iso: string | null | undefined, nowMs = Date.now()): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.floor((nowMs - ms) / 60_000));
}

function formatIstTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "Asia/Kolkata"
  });
}

/**
 * Format an actionable, concise WhatsApp Network Integrity Alert for a Dark Store war room.
 * Strictly capped well below WhatsApp's 4096-character limit.
 */
export function formatNetworkIntegrityWhatsApp(input: {
  storeCode: string;
  stationName?: string | null;
  snapshot: NetworkHealthIncoming;
  evaluation: NetworkIntegrityEvaluation;
  headcount: ShiftHeadcountContext | null;
}): string {
  const { storeCode, stationName, snapshot, evaluation, headcount } = input;
  const badge =
    evaluation.status === "critical"
      ? "CRITICAL"
      : evaluation.status === "warning"
        ? "WARNING"
        : "HEALTHY";
  const headerStore = stationName && stationName !== storeCode ? `${storeCode} (${stationName})` : storeCode;

  const lines: string[] = [
    `*[NETWORK INTEGRITY · ${badge}] ${headerStore}*`,
    `Checked: ${formatIstTime(snapshot.checkedAt)} IST | Score: ${evaluation.score}/100`
  ];

  // Load Balancer & WAN line
  const wans = snapshot.router.network?.wans ?? [];
  const configuredWans = wans.filter((w) => w.mode && w.mode.toUpperCase() !== "DISABLE");
  if (!snapshot.router.reachable) {
    lines.push(`Router: UNREACHABLE (${snapshot.router.routerUrl ?? "gateway"})`);
  } else {
    const wanStr = configuredWans.length
      ? configuredWans.map((w) => `${w.name}:${w.state}`).join(" | ")
      : "No WAN data";
    const lbStr = snapshot.router.loadBalance?.method
      ? `LB:${snapshot.router.loadBalance.method.toUpperCase()}`
      : "";
    lines.push(`Load Balancer: ${wanStr}${lbStr ? ` | ${lbStr}` : ""}`);
  }

  // Speed, Ping & Load test line
  const internetPing = snapshot.pings.find(
    (p) => (p.label === "internet" || p.target === "1.1.1.1" || p.target === "8.8.8.8") && p.reachable
  );
  const speedParts: string[] = [];
  if (snapshot.speedTest?.downloadMbps != null) {
    speedParts.push(`DL ${snapshot.speedTest.downloadMbps} Mbps`);
  }
  if (snapshot.speedTest?.uploadMbps != null) {
    speedParts.push(`UL ${snapshot.speedTest.uploadMbps} Mbps`);
  }
  if (internetPing?.avgMs != null) {
    speedParts.push(`Ping ${internetPing.avgMs}ms (${internetPing.lossPct}% loss)`);
  }
  if (snapshot.loadTest?.bufferbloatMs != null) {
    speedParts.push(`Load +${snapshot.loadTest.bufferbloatMs}ms`);
  }
  if (speedParts.length) {
    lines.push(`Speed/Link: ${speedParts.join(" | ")}`);
  }

  // Devices vs Shift Headcount line
  const dc = evaluation.deviceCompliance;
  if (snapshot.inventory) {
    const hcPart =
      dc.effectiveHeadcount != null && dc.allowedLimit != null
        ? `Shift HC: ${dc.effectiveHeadcount} (Allowed: ${dc.allowedLimit} = HC+${dc.allowedBuffer})`
        : "Shift HC: Unavailable";
    const methodTag = dc.presenceMethod === "arp_verified" ? "ARP live" : "DHCP active";
    lines.push(
      `Devices (${methodTag}): ${dc.liveNonInfra} client (${dc.liveWorkScanners} scanners, ${dc.livePersonal} phones, ${dc.liveUnknown} unknown) + ${dc.liveInfrastructure} infra`
    );
    lines.push(hcPart);
    if (headcount && (headcount.punchedInWorking > 0 || headcount.rosteredOnShift > 0)) {
      lines.push(`   (Working/Punched: ${headcount.punchedInWorking}, Rostered on shift: ${headcount.rosteredOnShift})`);
    }
  }

  // Issues list (critical first, then warning, then info)
  const orderedIssues = [...evaluation.issues].sort((a, b) => {
    const rank = { critical: 0, warning: 1, info: 2 };
    return rank[a.severity] - rank[b.severity];
  });

  if (orderedIssues.length > 0) {
    lines.push("", "*Issues Raised:*");
    for (const issue of orderedIssues.slice(0, 8)) {
      const tag = issue.severity === "critical" ? "[CRIT]" : issue.severity === "warning" ? "[WARN]" : "[INFO]";
      lines.push(`${tag} ${issue.title} — ${issue.detail}`);
    }
    if (orderedIssues.length > 8) {
      lines.push(`... +${orderedIssues.length - 8} more issue(s) on OpsPulse dashboard`);
    }
  } else {
    lines.push("", "All network, speed, load-balancer, and device checks are clean.");
  }

  // Flagged devices list when over headcount limit
  if (dc.flaggedDevices.length > 0) {
    lines.push("", `*Flagged Personal/Unknown Devices (${dc.flaggedDevices.length}):*`);
    for (const d of dc.flaggedDevices.slice(0, 10)) {
      const name = d.hostname || "(No Hostname)";
      const randTag = d.isRandomizedMac ? " [RandMAC]" : "";
      lines.push(`- ${name} | ${d.ip} | ${d.mac}${randTag}`);
    }
    if (dc.flaggedDevices.length > 10) {
      lines.push(`... +${dc.flaggedDevices.length - 10} more devices (view full list in OpsPulse -> Network)`);
    }
  }

  return lines.join("\n").slice(0, 3800);
}

/**
 * Compact WhatsApp caption (< 950 chars) accompanying the PNG status card sent via Report Bot,
 * matching the exact pattern used by Dark Store PPI and IRT cards.
 */
export function formatNetworkIntegrityCaption(input: {
  storeCode: string;
  stationName?: string | null;
  snapshot: NetworkHealthIncoming;
  evaluation: NetworkIntegrityEvaluation;
}): string {
  const { storeCode, stationName, snapshot, evaluation } = input;
  const badge =
    evaluation.status === "critical"
      ? "CRITICAL"
      : evaluation.status === "warning"
        ? "WARNING"
        : "HEALTHY";
  const headerStore = stationName && stationName !== storeCode ? `${storeCode} (${stationName})` : storeCode;
  const wans = (snapshot.router.network?.wans ?? []).filter((w) => w.mode && w.mode.toUpperCase() !== "DISABLE");
  const wanLine = !snapshot.router.reachable
    ? "Router UNREACHABLE"
    : wans.length > 0
      ? wans.map((w) => `${w.name}:${w.state}`).join(" | ")
      : "Gateway UP (Generic Router)";
  const dc = evaluation.deviceCompliance;
  const devLine =
    dc.effectiveHeadcount != null && dc.allowedLimit != null
      ? `Devices: ${dc.countedDevices}/${dc.allowedLimit} (HC ${dc.effectiveHeadcount}+${dc.allowedBuffer}) — ${dc.livePersonalAndUnknown} personal/unk`
      : `Devices: ${dc.liveNonInfra} client (${dc.livePersonalAndUnknown} personal/unk)`;
  const topIssues = [...evaluation.issues]
    .sort((a, b) => ({ critical: 0, warning: 1, info: 2 }[a.severity] - { critical: 0, warning: 1, info: 2 }[b.severity]))
    .slice(0, 3)
    .map((i) => `• [${i.severity === "critical" ? "CRIT" : i.severity === "warning" ? "WARN" : "INFO"}] ${i.title}`);

  return [
    `*${headerStore} · Load Balancer & Network [${badge} · ${evaluation.score}/100]*`,
    `• ${wanLine}${snapshot.router.loadBalance ? ` | LB: ${snapshot.router.loadBalance.method.toUpperCase()}` : ""}`,
    `• ${devLine}`,
    ...topIssues
  ]
    .join("\n")
    .slice(0, 950);
}
