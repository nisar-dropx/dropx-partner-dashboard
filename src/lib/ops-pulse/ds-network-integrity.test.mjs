import assert from "node:assert/strict";
import test from "node:test";
import {
  applyDeviceAllowlist,
  evaluateNetworkIntegrity,
  formatNetworkIntegrityCaption,
  formatNetworkIntegrityWhatsApp,
  validateNetworkHealthPayload
} from "./ds-network-integrity.ts";

function baseSnapshot(overrides = {}) {
  return {
    storeCode: "TCD4",
    checkedAt: "2026-12-10T15:00:00.000Z",
    agentHost: "DropX-2-Office",
    agentIp: "192.168.100.198",
    agentVersion: "1.0.0",
    router: {
      reachable: true,
      authFailed: false,
      routerUrl: "http://192.168.100.1",
      errors: {},
      system: {
        model: "NJ1600G",
        systemName: "nj1600g",
        uptimeText: "16 days, 33 min",
        uptimeSeconds: 16 * 86400 + 33 * 60,
        softwareVersion: "6.25.11.1",
        serialNumber: "TAC0526NJ67333",
        supportLicenseValidTill: "Fri May 7 00:00:00 2027",
        supportLicenseDaysLeft: 147
      },
      network: {
        maxWanPorts: 2,
        wans: [
          { name: "WAN-1", mode: "DHCP", type: "PUBLIC", ip: "192.168.88.2", netmask: "255.255.255.0", gateway: "192.168.88.1", priority: 1, state: "UP" },
          { name: "WAN-2", mode: "DHCP", type: "PUBLIC", ip: "192.168.1.3", netmask: "255.255.255.0", gateway: "192.168.1.1", priority: 1, state: "UP" }
        ],
        defaultGateway: { raw: "192.168.1.1 dev wan2", gatewayIp: "192.168.1.1", iface: "wan2" },
        ports: [
          { index: 0, name: "WAN-1", mac: "D0:93:95:B1:BC:4F", linkUp: true, hardwarePresent: true, speedMbps: 1000, duplex: "F" },
          { index: 1, name: "WAN-2", mac: "D0:93:95:B1:BC:4E", linkUp: true, hardwarePresent: true, speedMbps: 1000, duplex: "F" }
        ]
      },
      loadBalance: { method: "balance", checkIntervalSec: 15 },
      statistics: { memoryTotalKb: 509476, memoryFreeKb: 480548, memoryUsedPct: 5.7, interfaces: [] },
      lanConfig: { dhcpStart: "192.168.100.50", dhcpEnd: "192.168.100.240", dhcpPoolSize: 191, dhcpLeaseSec: 14400 },
      syslog: { totalLines: 100, multiwanTriggers: 0, linkDownEvents: 0, linkUpEvents: 0, dhcpErrors: 0, recentEvents: [] }
    },
    pings: [
      { target: "192.168.100.1", label: "gateway", reachable: true, sent: 5, received: 5, lossPct: 0, minMs: 1, avgMs: 2, maxMs: 3, jitterMs: 0.5 },
      { target: "1.1.1.1", label: "internet", reachable: true, sent: 5, received: 5, lossPct: 0, minMs: 11, avgMs: 14, maxMs: 18, jitterMs: 2.1 }
    ],
    dns: { allOk: true, failedCount: 0, avgLatencyMs: 22, probes: [{ host: "google.com", ok: true, latencyMs: 22, resolvedIp: "142.250.1.1", error: null }] },
    speedTest: { testedAt: "2026-12-10T15:00:00.000Z", provider: "speed.cloudflare.com", downloadMbps: 120, uploadMbps: 85, ttfbMs: 18 },
    loadTest: { testedAt: "2026-12-10T15:00:00.000Z", concurrency: 4, succeededStreams: 4, failedStreams: 0, errorRatePct: 0, aggregateMbps: 115, idleLatencyMs: 14, loadedLatencyMs: 32, loadedLossPct: 0, bufferbloatMs: 18 },
    inventory: {
      presenceMethod: "arp_verified",
      arpEntryCount: 15,
      dhcpTotalRows: 20,
      dhcpActiveLeases: 15,
      dhcpExpiredLeases: 5,
      liveCounts: { total: 15, infrastructure: 5, workScanners: 10, personalDevices: 0, unknownDevices: 0, randomizedMacs: 0 },
      devices: []
    },
    ...overrides
  };
}

function makeHeadcount(hc, opts = {}) {
  return {
    businessDate: "2026-12-10",
    evaluatedAt: "2026-12-10T15:00:00.000Z",
    punchedInWorking: hc,
    rosteredOnShift: hc,
    rosteredToday: hc * 3,
    effectiveHeadcount: hc,
    allowedBuffer: 15,
    allowedLimit: hc == null ? null : hc + 15,
    isShiftChangeover: false,
    source: hc == null ? "unavailable" : "manpower_live",
    ...opts
  };
}

test("validateNetworkHealthPayload accepts valid snapshot and rejects malformed inputs", () => {
  const ok = validateNetworkHealthPayload(baseSnapshot());
  assert.equal(ok.ok, true);
  assert.equal(ok.value.storeCode, "TCD4");

  assert.equal(validateNetworkHealthPayload(null).ok, false);
  assert.equal(validateNetworkHealthPayload({ storeCode: "!", checkedAt: "2026-12-10T15:00:00Z", router: {} }).ok, false);
  assert.equal(validateNetworkHealthPayload({ storeCode: "TCD4", checkedAt: "not-a-date", router: {} }).ok, false);
});

test("healthy dual-WAN balanced store with devices within HC+5 scores 100", () => {
  const res = evaluateNetworkIntegrity({
    snapshot: baseSnapshot(),
    headcount: makeHeadcount(10)
  });
  assert.equal(res.status, "healthy");
  assert.equal(res.score, 100);
  assert.equal(res.issues.length, 0);
  assert.equal(res.deviceCompliance.status, "ok");
});

test("flags WAN-1 DOWN, failover-only mode, 60s interval, 100M ports, and small 24h DHCP pool", () => {
  const snap = baseSnapshot();
  snap.router.network.wans[0].state = "DOWN";
  snap.router.loadBalance = { method: "failover", checkIntervalSec: 60 };
  snap.router.network.ports[0].speedMbps = 100;
  snap.router.lanConfig = { dhcpStart: "192.168.100.100", dhcpEnd: "192.168.100.200", dhcpPoolSize: 101, dhcpLeaseSec: 86400 };
  snap.inventory.dhcpTotalRows = 90;
  snap.inventory.dhcpActiveLeases = 53;
  snap.inventory.dhcpExpiredLeases = 37;

  const res = evaluateNetworkIntegrity({ snapshot: snap, headcount: makeHeadcount(15) });
  const codes = new Set(res.issues.map((i) => i.code));
  assert.equal(res.status, "critical");
  assert.ok(codes.has("WAN_LINK_DOWN"));
  assert.ok(codes.has("LOAD_BALANCE_FAILOVER_ONLY"));
  assert.ok(codes.has("SLOW_FAILOVER_CHECK_INTERVAL"));
  assert.ok(codes.has("PORT_SPEED_DEGRADED"));
  assert.ok(codes.has("DHCP_LONG_LEASE_SMALL_POOL"));
});

test("exact HC+5 boundary: HC+5 is allowed, HC+6 triggers device flag, personal > HC+5 is critical", () => {
  const makeDevices = (scanners, phones, infra = 4) => {
    const list = [];
    for (let i = 0; i < infra; i++) {
      list.push({ ip: `192.168.100.${10 + i}`, mac: `AC:A7:F1:00:00:0${i}`, hostname: `EAP225-${i}`, category: "infrastructure", isRandomizedMac: false, activeLease: true, inArp: true, isLiveNow: true });
    }
    for (let i = 0; i < scanners; i++) {
      list.push({ ip: `192.168.100.${30 + i}`, mac: `64:CB:A3:00:00:${String(i).padStart(2, "0")}`, hostname: "PM86", category: "work_scanner", isRandomizedMac: false, activeLease: true, inArp: true, isLiveNow: true });
    }
    for (let i = 0; i < phones; i++) {
      list.push({ ip: `192.168.100.${100 + i}`, mac: `BA:11:C4:00:00:${String(i).padStart(2, "0")}`, hostname: `OPPO-${i}`, category: "personal_device", isRandomizedMac: true, activeLease: true, inArp: true, isLiveNow: true });
    }
    return {
      presenceMethod: "arp_verified",
      arpEntryCount: list.length,
      dhcpTotalRows: list.length,
      dhcpActiveLeases: list.length,
      dhcpExpiredLeases: 0,
      liveCounts: { total: list.length, infrastructure: infra, workScanners: scanners, personalDevices: phones, unknownDevices: 0, randomizedMacs: phones },
      devices: list
    };
  };

  // HC=10 -> allowed=25. Exactly 25 non-infra (10 scanners + 15 phones) + 4 infra => ALLOWED!
  const exactLimit = evaluateNetworkIntegrity({
    snapshot: baseSnapshot({ inventory: makeDevices(10, 15, 4) }),
    headcount: makeHeadcount(10)
  });
  assert.equal(exactLimit.status, "healthy");
  assert.equal(exactLimit.deviceCompliance.overBy, 0);

  // HC=10 -> allowed=25. 26 non-infra (10 scanners + 16 phones) => WARNING (+1 over)
  const overByOne = evaluateNetworkIntegrity({
    snapshot: baseSnapshot({ inventory: makeDevices(10, 16, 4) }),
    headcount: makeHeadcount(10)
  });
  assert.equal(overByOne.status, "warning");
  assert.equal(overByOne.deviceCompliance.overBy, 1);
  assert.equal(overByOne.deviceCompliance.flaggedDevices.length, 16);
  assert.ok(overByOne.issues.some((i) => i.code === "EXCESS_CONNECTED_DEVICES"));

  // HC=10 -> allowed=25. 26 personal phones alone => CRITICAL!
  const personalCritical = evaluateNetworkIntegrity({
    snapshot: baseSnapshot({ inventory: makeDevices(5, 26, 4) }),
    headcount: makeHeadcount(10)
  });
  assert.equal(personalCritical.status, "critical");
  assert.equal(personalCritical.deviceCompliance.personalOverBy, 1);
  assert.ok(personalCritical.issues.some((i) => i.code === "EXCESS_PERSONAL_DEVICES" && i.severity === "critical"));

  // Shift changeover downgrades critical personal excess to warning
  const changeover = evaluateNetworkIntegrity({
    snapshot: baseSnapshot({ inventory: makeDevices(5, 26, 4) }),
    headcount: makeHeadcount(10, { isShiftChangeover: true })
  });
  assert.ok(changeover.issues.some((i) => i.code === "EXCESS_PERSONAL_DEVICES" && i.severity === "warning"));
});

test("missing headcount does NOT falsely flag devices as over limit", () => {
  const res = evaluateNetworkIntegrity({
    snapshot: baseSnapshot(),
    headcount: makeHeadcount(null)
  });
  assert.equal(res.status, "healthy");
  assert.equal(res.deviceCompliance.status, "headcount_unavailable");
  assert.ok(res.issues.some((i) => i.code === "HEADCOUNT_UNAVAILABLE" && i.severity === "info"));
});

test("never reports healthy when load balancer is unreachable", () => {
  const snap = baseSnapshot();
  snap.router.reachable = false;
  const res = evaluateNetworkIntegrity({ snapshot: snap, headcount: makeHeadcount(10) });
  assert.equal(res.status, "critical");
  assert.ok(res.issues.some((i) => i.code === "ROUTER_UNREACHABLE"));
});

test("detects slow speed, severe bufferbloat, and load-test stream failures", () => {
  const snap = baseSnapshot({
    speedTest: { testedAt: "2026-12-10T15:00:00Z", downloadMbps: 10, uploadMbps: 3 },
    loadTest: { testedAt: "2026-12-10T15:00:00Z", concurrency: 4, succeededStreams: 2, failedStreams: 2, errorRatePct: 50, aggregateMbps: 8, idleLatencyMs: 20, loadedLatencyMs: 320, loadedLossPct: 15, bufferbloatMs: 300 }
  });
  const res = evaluateNetworkIntegrity({ snapshot: snap, headcount: makeHeadcount(10) });
  const codes = new Set(res.issues.map((i) => i.code));
  assert.ok(codes.has("SLOW_DOWNLOAD_CRITICAL"));
  assert.ok(codes.has("SLOW_UPLOAD_CRITICAL"));
  assert.ok(codes.has("LOAD_TEST_FAILURE"));
  assert.ok(codes.has("SEVERE_BUFFERBLOAT"));
  assert.ok(codes.has("LOAD_TEST_PACKET_LOSS"));
});

test("formatNetworkIntegrityWhatsApp produces concise alert under 3800 chars with flagged devices", () => {
  const snap = baseSnapshot();
  snap.router.network.wans[0].state = "DOWN";
  snap.inventory.devices = [
    { ip: "192.168.100.138", mac: "BA:11:C4:58:9D:68", hostname: "OPPO-K14x-5G", category: "personal_device", isRandomizedMac: true, activeLease: true, inArp: true, isLiveNow: true }
  ];
  snap.inventory.liveCounts = { total: 28, infrastructure: 2, workScanners: 10, personalDevices: 16, unknownDevices: 0, randomizedMacs: 16 };
  const hc = makeHeadcount(10);
  const ev = evaluateNetworkIntegrity({ snapshot: snap, headcount: hc });
  const msg = formatNetworkIntegrityWhatsApp({
    storeCode: "TCD4",
    stationName: "Chennai TCD4",
    snapshot: snap,
    evaluation: ev,
    headcount: hc
  });
  assert.ok(msg.includes("[NETWORK INTEGRITY · CRITICAL] TCD4"));
  assert.ok(msg.includes("WAN-1:DOWN"));
  assert.ok(msg.includes("Shift HC: 10 (Allowed: 25 = HC+15)"));
  assert.ok(msg.includes("OPPO-K14x-5G"));
  assert.ok(msg.length <= 3800);

  const caption = formatNetworkIntegrityCaption({
    storeCode: "TCD4",
    stationName: "Chennai TCD4",
    snapshot: snap,
    evaluation: ev
  });
  assert.ok(caption.includes("Load Balancer & Network"));
  assert.ok(caption.length <= 950);
});

test("flags ROUTER_STORE_MISMATCH when router serial is bound to a different store", () => {
  const snap = baseSnapshot();
  const res = evaluateNetworkIntegrity({
    snapshot: snap,
    headcount: makeHeadcount(10),
    routerSerialMismatch: { expectedStoreCode: "TCC3", routerSerial: "TAC0526NJ67333" }
  });
  assert.equal(res.status, "critical");
  assert.ok(res.issues.some((i) => i.code === "ROUTER_STORE_MISMATCH"));
});

test("applyDeviceAllowlist reclassifies tagged MACs and recalculates live counts", () => {
  const snap = baseSnapshot();
  snap.inventory.devices = [
    { ip: "192.168.100.120", mac: "AA:BB:CC:11:22:33", hostname: "Unknown-Box", category: "unknown", isRandomizedMac: false, activeLease: true, inArp: true, isLiveNow: true }
  ];
  snap.inventory.liveCounts = { total: 1, infrastructure: 0, workScanners: 0, personalDevices: 0, unknownDevices: 1, randomizedMacs: 0 };

  const updated = applyDeviceAllowlist(snap.inventory, [
    { mac: "AA:BB:CC:11:22:33", hostnamePrefix: null, category: "infrastructure", label: "Thermal Printer" }
  ]);
  assert.equal(updated.devices[0].category, "infrastructure");
  assert.equal(updated.devices[0].vendorHint, "Thermal Printer");
  assert.equal(updated.liveCounts.infrastructure, 1);
  assert.equal(updated.liveCounts.unknownDevices, 0);
});

test("generic router mode scores healthy without WAN/DHCP tables and flags gateway unreachable", () => {
  const genericSnap = baseSnapshot({
    router: {
      adapter: "generic",
      reachable: true,
      authFailed: false,
      routerUrl: "http://192.168.1.1",
      errors: {},
      system: { model: "Generic Router", systemName: "192.168.1.1" },
      network: { maxWanPorts: 0, wans: [], defaultGateway: { raw: "192.168.1.1", gatewayIp: "192.168.1.1", iface: null }, ports: [] },
      loadBalance: null,
      statistics: null,
      lanConfig: null,
      syslog: null
    }
  });
  const ok = evaluateNetworkIntegrity({ snapshot: genericSnap, headcount: makeHeadcount(10) });
  assert.equal(ok.status, "healthy");
  assert.equal(ok.score, 100);
  const cap = formatNetworkIntegrityCaption({ storeCode: "TCD4", snapshot: genericSnap, evaluation: ok });
  assert.ok(cap.includes("Gateway UP (Generic Router)"));

  const down = evaluateNetworkIntegrity({
    snapshot: { ...genericSnap, router: { ...genericSnap.router, reachable: false } },
    headcount: makeHeadcount(10)
  });
  assert.equal(down.status, "critical");
  assert.ok(down.issues.some((i) => i.code === "ROUTER_UNREACHABLE"));
});
