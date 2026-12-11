#!/usr/bin/env node
/**
 * DropX Dark Store Network & Load Balancer Monitor Agent
 *
 * Runs locally on every Dark Store Windows PC (via Task Scheduler every 5 min, no admin required):
 *   1. Inspects the NetJunior NJ1600G Load Balancer (WAN-1/WAN-2, failover vs load-balance,
 *      port speeds, RAM, uptime, DHCP pool/clients, bandwidth graphs, syslog, router ARP).
 *   2. Verifies live connected devices via router ARP + local L2 ARP subnet sweep
 *      and classifies Infrastructure / Warehouse Scanners / Personal Phones / Unknown.
 *   3. Runs ICMP latency/jitter/packet-loss & DNS probes every tick.
 *   4. Runs bounded Download/Upload Speed Test + Concurrency/Bufferbloat Load Test on schedule
 *      (default every 30 min, or immediately with --full).
 *   5. POSTs structured telemetry to the DropX Portal (/api/dark-store/network-health),
 *      which cross-checks live Shift Headcount (+5 rule), persists snapshots & history,
 *      and dispatches policy-gated WhatsApp integrity alerts to the store war room.
 *
 * Usage:
 *   node monitor.mjs --once                      # single tick (speed/load test if cadence due)
 *   node monitor.mjs --once --full               # force full speed + load test now
 *   node monitor.mjs --once --full --preview     # local diagnostics only, never POSTs
 *   node monitor.mjs --har <file.har> --headcount 15   # offline HAR audit & preview
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildDeviceInventory } from "./lib/device-classifier.mjs";
import { detectRouterAdapter, Nj1600gClient, parseFromHarObject } from "./lib/nj1600g-client.mjs";
import {
  detectDefaultGateway,
  detectLocalHostNetwork,
  pingHost,
  probeLocalSubnetArp,
  runDnsProbes,
  runLoadTest,
  runSpeedTest
} from "./lib/network-probes.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AGENT_VERSION = "1.1.0";
const STATE_DIR = path.join(__dirname, "state");
const LOCK_FILE = path.join(STATE_DIR, "monitor.lock");
const LAST_SPEEDTEST_FILE = path.join(STATE_DIR, "last-speedtest.json");
const LATEST_FILE = path.join(STATE_DIR, "latest.json");
const HEALTH_FILE = path.join(STATE_DIR, "health.json");
const LOG_FILE = path.join(__dirname, "network-monitor.log");
const MAX_LOG_BYTES = 5 * 1024 * 1024;

function rotateLogIfHuge() {
  try {
    if (!fs.existsSync(LOG_FILE)) return;
    const stat = fs.statSync(LOG_FILE);
    if (stat.size <= MAX_LOG_BYTES) return;
    const backup = `${LOG_FILE}.1`;
    try {
      if (fs.existsSync(backup)) fs.unlinkSync(backup);
    } catch {
      // ignore
    }
    fs.copyFileSync(LOG_FILE, backup);
    fs.truncateSync(LOG_FILE, 0);
  } catch {
    // non-fatal if log file is locked by cmd redirect
  }
}

function deterministicStaggerMs(agentId, maxMs = 25_000) {
  let h = 2166136261;
  for (let i = 0; i < agentId.length; i++) {
    h ^= agentId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % maxMs;
}

function loadEnvFile(filePath, override = false, protectedKeys = new Set()) {
  if (!fs.existsSync(filePath)) return;
  const raw = fs.readFileSync(filePath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!val || protectedKeys.has(key)) continue;
    if (override || !process.env[key]) {
      process.env[key] = val;
    }
  }
}

// Real env vars beat .env.local which beats .env (same layering as workers/irt-alerter)
const existingEnvKeys = new Set(Object.keys(process.env).filter((k) => process.env[k] !== ""));
loadEnvFile(path.join(__dirname, ".env"), false, existingEnvKeys);
loadEnvFile(path.join(__dirname, ".env.local"), true, existingEnvKeys);

function parseArgs(argv) {
  const args = {
    once: false,
    scheduled: false,
    full: false,
    preview: false,
    testMode: false,
    harPath: null,
    headcount: null
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--once" || a === "--tick") args.once = true;
    else if (a === "--scheduled") {
      args.once = true;
      args.scheduled = true;
    } else if (a === "--full" || a === "--speedtest") args.full = true;
    else if (a === "--preview" || a === "--dry-run") args.preview = true;
    else if (a === "--test") args.testMode = true;
    else if (a === "--har" && argv[i + 1]) args.harPath = argv[++i];
    else if (a === "--headcount" && argv[i + 1]) args.headcount = Number(argv[++i]);
  }
  return args;
}

function ensureStateDir() {
  fs.mkdirSync(STATE_DIR, { recursive: true });
}

function acquireLock(maxAgeMs = 10 * 60_000) {
  ensureStateDir();
  if (fs.existsSync(LOCK_FILE)) {
    try {
      const stat = fs.statSync(LOCK_FILE);
      if (Date.now() - stat.mtimeMs < maxAgeMs) {
        return false;
      }
    } catch {
      // ignore stale race
    }
  }
  fs.writeFileSync(LOCK_FILE, `${process.pid}\n${new Date().toISOString()}\n`, "utf8");
  return true;
}

function releaseLock() {
  try {
    if (fs.existsSync(LOCK_FILE)) fs.unlinkSync(LOCK_FILE);
  } catch {
    // ignore
  }
}

function shouldRunHeavyTests(forceFull, intervalMin) {
  if (forceFull) return true;
  if (intervalMin <= 0) return false;
  try {
    const data = JSON.parse(fs.readFileSync(LAST_SPEEDTEST_FILE, "utf8"));
    const lastMs = Date.parse(data?.testedAt ?? "");
    if (!Number.isFinite(lastMs)) return true;
    return Date.now() - lastMs >= intervalMin * 60_000;
  } catch {
    return true;
  }
}

function parseLocalAllowlist(raw) {
  // Optional env: DEVICE_ALLOWLIST="AA:BB:CC:DD:EE:FF=Printer,EAP225=AP"
  const rules = [];
  for (const part of String(raw ?? "").split(",")) {
    const item = part.trim();
    if (!item) continue;
    const [key, label] = item.split("=").map((s) => s.trim());
    if (!key) continue;
    if (/^(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/.test(key)) {
      rules.push({ mac: key, category: "infrastructure", label: label || key });
    } else {
      rules.push({ hostnamePrefix: key, category: "infrastructure", label: label || key });
    }
  }
  return rules;
}

function printConsoleReport(payload, localHeadcount = null) {
  const r = payload.router;
  const inv = payload.inventory;
  console.log(`\n================ DROPX DARK STORE NETWORK INTEGRITY: ${payload.storeCode} ================`);
  console.log(`Checked: ${payload.checkedAt} | Agent: ${payload.agentHost} (${payload.agentIp ?? "?"})`);

  if (!r.reachable) {
    if (r.authFailed) {
      console.log(`[CRITICAL] Load Balancer AUTH FAILED (401) at ${r.routerUrl ?? "unknown"} — check ROUTER_USER / ROUTER_PASS in .env.local`);
    } else {
      const errDetail = Object.entries(r.errors ?? {}).map(([k, v]) => `${k}: ${v}`).join("; ");
      console.log(`[CRITICAL] Load Balancer UNREACHABLE (${r.routerUrl ?? "unknown"})${errDetail ? ` — ${errDetail}` : ""}`);
    }
  } else {
    const sys = r.system;
    console.log(
      `Router: ${sys?.model ?? "NJ1600G"} (${sys?.systemName ?? "?"}) | FW ${sys?.softwareVersion ?? "?"} | S/N ${sys?.serialNumber ?? "?"} | Uptime: ${sys?.uptimeText ?? "?"}`
    );
    if (r.statistics?.memoryUsedPct != null) {
      console.log(`Memory: ${r.statistics.memoryUsedPct}% used (${r.statistics.memoryFreeKb} kB free / ${r.statistics.memoryTotalKb} kB)`);
    }
    const wans = (r.network?.wans ?? []).filter((w) => w.mode && w.mode !== "DISABLE");
    for (const w of wans) {
      const icon = w.state === "UP" ? "UP  " : "DOWN";
      console.log(`  WAN  ${w.name}: [${icon}] IP=${w.ip ?? "-"} GW=${w.gateway ?? "-"} Mode=${w.mode}`);
    }
    console.log(
      `  LB   Method=${r.loadBalance?.method ?? "unknown"} | CheckInterval=${r.loadBalance?.checkIntervalSec ?? "?"}s | ActiveGW=${r.network?.defaultGateway?.raw ?? "?"}`
    );
    const activePorts = (r.network?.ports ?? []).filter((p) => p.linkUp);
    if (activePorts.length) {
      console.log(`  Ports: ${activePorts.map((p) => `${p.name}@${p.speedMbps}M/${p.duplex}`).join(", ")}`);
    }
    if (r.lanConfig?.dhcpPoolSize) {
      console.log(
        `  DHCP Pool: ${r.lanConfig.dhcpStart}–${r.lanConfig.dhcpEnd} (${r.lanConfig.dhcpPoolSize} IPs, Lease ${Math.round((r.lanConfig.dhcpLeaseSec ?? 0) / 3600)}h)`
      );
    }
    if (r.syslog) {
      console.log(
        `  Syslog: ${r.syslog.multiwanTriggers} multiwan triggers, ${r.syslog.linkDownEvents} Link-Down flaps, ${r.syslog.dhcpErrors} DHCP errors`
      );
    }
  }

  if (payload.pings?.length) {
    console.log("\nLatency / Packet Loss:");
    for (const p of payload.pings) {
      console.log(
        `  ${(p.label || p.target).padEnd(10)} ${p.target.padEnd(16)} ${p.reachable ? `avg=${p.avgMs}ms jitter=${p.jitterMs}ms loss=${p.lossPct}%` : "UNREACHABLE (100% loss)"}`
      );
    }
  }
  if (payload.dns) {
    console.log(
      `DNS: ${payload.dns.allOk ? "OK" : `FAILED (${payload.dns.failedCount})`} | avg=${payload.dns.avgLatencyMs ?? "?"}ms`
    );
  }
  if (payload.speedTest) {
    console.log(
      `Speed Test (${payload.speedTest.provider}): DL=${payload.speedTest.downloadMbps ?? "ERR"} Mbps | UL=${payload.speedTest.uploadMbps ?? "ERR"} Mbps | TTFB=${payload.speedTest.ttfbMs ?? "?"}ms`
    );
  }
  if (payload.loadTest) {
    console.log(
      `Load Test (${payload.loadTest.concurrency} streams): Agg=${payload.loadTest.aggregateMbps ?? "ERR"} Mbps | Errors=${payload.loadTest.failedStreams}/${payload.loadTest.concurrency} | Idle=${payload.loadTest.idleLatencyMs ?? "?"}ms -> Loaded=${payload.loadTest.loadedLatencyMs ?? "?"}ms (Bufferbloat +${payload.loadTest.bufferbloatMs ?? "?"}ms)`
    );
  }

  if (inv) {
    const c = inv.liveCounts;
    const personalAndUnknown = c.personalDevices + c.unknownDevices;
    const nonInfra = c.workScanners + personalAndUnknown;
    console.log(
      `\nConnected Devices (${inv.presenceMethod}, DHCP ${inv.dhcpActiveLeases} active / ${inv.dhcpExpiredLeases} expired):`
    );
    console.log(
      `  Live Total=${c.total} | Infra=${c.infrastructure} | Work Scanners=${c.workScanners} | Personal Phones=${c.personalDevices} | Unknown=${c.unknownDevices} | RandMAC=${c.randomizedMacs}`
    );
    if (localHeadcount != null && Number.isFinite(localHeadcount)) {
      const allowed = localHeadcount + 15;
      console.log(
        `  Headcount Check: HC=${localHeadcount} -> Allowed=${allowed} (HC+15) | Non-Infra=${nonInfra} (${nonInfra > allowed ? `OVER BY +${nonInfra - allowed}` : "OK"}) | Personal+Unknown=${personalAndUnknown} (${personalAndUnknown > allowed ? `OVER BY +${personalAndUnknown - allowed}` : "OK"})`
      );
    }
    const flagged = inv.devices.filter(
      (d) => d.isLiveNow && (d.category === "personal_device" || d.category === "unknown")
    );
    if (flagged.length) {
      console.log(`  Live Personal / Unknown Devices (${flagged.length}):`);
      for (const d of flagged) {
        console.log(
          `    - ${(d.hostname || "(blank)").padEnd(22)} ${d.ip.padEnd(16)} ${d.mac} ${d.category}${d.isRandomizedMac ? " [RandMAC]" : ""}`
        );
      }
    }
  }
  console.log("=====================================================================================\n");
}

async function postToPortal(payload) {
  const portalUrl = String(process.env.PORTAL_URL ?? "").trim().replace(/\/+$/, "");
  const secret = String(process.env.NETWORK_MONITOR_SECRET ?? "").trim();
  if (!portalUrl || !secret) {
    console.log("[portal] skipped: set PORTAL_URL and NETWORK_MONITOR_SECRET in .env.local to publish & alert.");
    return { skipped: true };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    const res = await fetch(`${portalUrl}/api/dark-store/network-health`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-network-monitor-secret": secret
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text.slice(0, 300) };
    }
    if (!res.ok) {
      throw new Error(`Portal HTTP ${res.status}: ${json?.error ?? text.slice(0, 200)}`);
    }
    return { skipped: false, response: json };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const storeCode = String(process.env.STORE_CODE ?? "UNKNOWN").trim().toUpperCase();
  const allowlist = parseLocalAllowlist(process.env.DEVICE_ALLOWLIST);
  const localNet = detectLocalHostNetwork();

  // --- Offline HAR Audit Mode (zero router/internet calls) ---
  if (args.harPath) {
    const raw = fs.readFileSync(args.harPath, "utf8");
    const har = JSON.parse(raw);
    const routerData = parseFromHarObject(har);
    const inventory = buildDeviceInventory({
      dhcpClients: routerData.dhcpClients,
      arpMap: null,
      gatewayIp: routerData.lanConfig?.lanIp ?? "192.168.100.1",
      allowlist
    });
    const payload = {
      storeCode: storeCode === "UNKNOWN" ? "HAR_AUDIT" : storeCode,
      checkedAt: new Date().toISOString(),
      agentHost: os.hostname(),
      agentIp: localNet.ip,
      agentVersion: AGENT_VERSION,
      testMode: true,
      router: {
        reachable: routerData.reachable,
        authFailed: routerData.authFailed,
        routerUrl: `har://${path.basename(args.harPath)}`,
        errors: routerData.errors,
        system: routerData.system,
        network: routerData.network,
        loadBalance: routerData.loadBalance,
        statistics: routerData.statistics,
        lanConfig: routerData.lanConfig,
        graphs: routerData.graphs,
        syslog: routerData.syslog
      },
      pings: [],
      dns: null,
      speedTest: null,
      loadTest: null,
      inventory
    };
    printConsoleReport(payload, args.headcount);
    return;
  }

  if (!acquireLock()) {
    console.log(`[monitor] another run is already active; exiting.`);
    return;
  }

  rotateLogIfHuge();
  const agentId = String(process.env.AGENT_ID ?? "").trim() || os.hostname();

  // When 2-3 PCs run at the same store on a 5-min Task Scheduler clock, stagger by 0-25s per PC
  // so they don't hit the NJ1600G at the exact same millisecond.
  if (args.scheduled && !args.full && process.env.DISABLE_STAGGER !== "1") {
    const waitMs = deterministicStaggerMs(agentId, 25_000);
    if (waitMs > 500) {
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }

  const startedAt = new Date().toISOString();
  try {
    const detectedGw = await detectDefaultGateway();
    const envRouterUrl = String(process.env.ROUTER_URL ?? "").trim();
    const routerUrl =
      envRouterUrl && envRouterUrl.toLowerCase() !== "auto"
        ? envRouterUrl
        : detectedGw
          ? `http://${detectedGw}`
          : "http://192.168.100.1";
    const gatewayIp = (() => {
      try {
        return new URL(routerUrl).hostname;
      } catch {
        return detectedGw || "192.168.100.1";
      }
    })();

    const routerUser = String(process.env.ROUTER_USER ?? process.env.load_balancer_id ?? "admin").trim() || "admin";
    const routerPass = String(process.env.ROUTER_PASS ?? process.env.load_balancer_password ?? "");

    const requestedAdapter = String(process.env.ROUTER_TYPE ?? "auto").trim().toLowerCase();
    const adapter =
      requestedAdapter === "nj1600g" || requestedAdapter === "generic"
        ? requestedAdapter
        : await detectRouterAdapter(routerUrl, 3000, { username: routerUser, password: routerPass });

    let routerData;
    if (adapter === "nj1600g") {
      const client = new Nj1600gClient({
        baseUrl: routerUrl,
        username: routerUser,
        password: routerPass,
        timeoutMs: Number(process.env.ROUTER_TIMEOUT_MS ?? 8000)
      });

      console.log(`[monitor] ${storeCode} -> querying NJ1600G load balancer at ${routerUrl}...`);
      routerData = await client.collect({
        includeSyslog: process.env.SKIP_SYSLOG !== "1",
        includeGraphs: process.env.SKIP_GRAPHS !== "1",
        includeRouterArp: process.env.SKIP_ROUTER_ARP !== "1"
      });
    } else {
      console.log(`[monitor] ${storeCode} -> generic router mode at ${routerUrl} (ping + DNS + speed + load + L2 ARP)...`);
      routerData = {
        reachable: true, // refined below from gateway ICMP ping
        authFailed: false,
        errors: {},
        system: {
          model: "Generic Router",
          systemName: gatewayIp,
          uptimeText: null,
          uptimeSeconds: null,
          softwareVersion: null,
          serialNumber: null,
          systemId: null,
          supportLicenseValidTill: null,
          supportLicenseDaysLeft: null
        },
        network: { maxWanPorts: 0, wans: [], defaultGateway: { raw: gatewayIp, gatewayIp, iface: null }, ports: [] },
        loadBalance: null,
        statistics: null,
        lanConfig: null,
        graphs: {},
        syslog: null,
        dhcpClients: [],
        routerArp: new Map()
      };
    }

    // Combine router ARP + local L2 ARP sweep for true live presence.
    // In NJ1600G mode, sweep active DHCP lease IPs; in generic mode, sweep full /24 LAN subnet.
    const subnetPrefix = `${gatewayIp.split(".").slice(0, 3).join(".")}.`;
    const mergedArp = new Map(routerData.routerArp ?? []);
    if (process.env.SKIP_LOCAL_ARP_SWEEP !== "1") {
      const candidateIps =
        routerData.dhcpClients.length > 0
          ? routerData.dhcpClients.filter((c) => c.activeLease || c.ip).map((c) => c.ip)
          : Array.from({ length: 254 }, (_, i) => `${subnetPrefix}${i + 1}`);
      const localArp = await probeLocalSubnetArp(candidateIps, subnetPrefix);
      for (const [ip, mac] of localArp.entries()) {
        if (!mergedArp.has(ip)) mergedArp.set(ip, mac);
      }
    }

    const inventory = buildDeviceInventory({
      dhcpClients: routerData.dhcpClients,
      arpMap: mergedArp.size > 0 ? mergedArp : null,
      gatewayIp,
      localIp: localNet.ip,
      localMac: localNet.mac,
      allowlist
    });

    // Build ping targets: LAN gateway + configured WAN gateways + public resolvers
    const pingTargets = [{ target: gatewayIp, label: "gateway" }];
    for (const w of routerData.network?.wans ?? []) {
      if (w.gateway && w.mode && w.mode !== "DISABLE") {
        pingTargets.push({ target: w.gateway, label: w.name.toLowerCase() });
      }
    }
    pingTargets.push({ target: "1.1.1.1", label: "internet" });
    pingTargets.push({ target: "8.8.8.8", label: "internet" });

    const [pings, dnsResult] = await Promise.all([
      Promise.all(
        pingTargets.map(async (t) => ({
          ...(await pingHost(t.target, { count: Number(process.env.PING_COUNT ?? 5) })),
          label: t.label
        }))
      ),
      runDnsProbes(
        String(process.env.DNS_PROBES ?? "google.com,amazon.in,cloudflare.com")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      )
    ]);

    if (adapter === "generic") {
      const gwPing = pings.find((p) => p.label === "gateway");
      routerData.reachable = Boolean(gwPing?.reachable);
    }

    // Heavy speed & load test on configured cadence (default 30 min) or --full
    const speedIntervalMin = Number(process.env.SPEEDTEST_INTERVAL_MIN ?? 30);
    let speedTest = null;
    let loadTest = null;

    if (shouldRunHeavyTests(args.full, speedIntervalMin)) {
      console.log(`[monitor] running bounded speed test + concurrency load test...`);
      speedTest = await runSpeedTest({
        downloadBytes: Number(process.env.SPEEDTEST_DOWN_BYTES ?? 10_000_000),
        uploadBytes: Number(process.env.SPEEDTEST_UP_BYTES ?? 2_000_000),
        timeoutMs: Number(process.env.SPEEDTEST_TIMEOUT_MS ?? 15_000),
        downloadUrl: process.env.SPEEDTEST_DOWN_URL || null,
        uploadUrl: process.env.SPEEDTEST_UP_URL || null
      });

      const idleInternet = pings.find((p) => p.label === "internet" && p.reachable && p.avgMs != null);
      loadTest = await runLoadTest({
        concurrency: Number(process.env.LOADTEST_CONCURRENCY ?? 4),
        streamBytes: Number(process.env.LOADTEST_STREAM_BYTES ?? 2_500_000),
        timeoutMs: Number(process.env.LOADTEST_TIMEOUT_MS ?? 15_000),
        latencyTarget: "1.1.1.1",
        idleLatencyMs: idleInternet?.avgMs ?? null,
        streamUrl: process.env.SPEEDTEST_DOWN_URL || null
      });

      fs.writeFileSync(
        LAST_SPEEDTEST_FILE,
        JSON.stringify({ testedAt: speedTest.testedAt, speedTest, loadTest }, null, 2),
        "utf8"
      );
    }

    const payload = {
      storeCode,
      checkedAt: new Date().toISOString(),
      agentId,
      agentHost: os.hostname(),
      agentIp: localNet.ip,
      agentVersion: AGENT_VERSION,
      testMode: args.testMode || process.env.NETWORK_TEST_MODE === "1",
      router: {
        adapter,
        reachable: routerData.reachable,
        authFailed: routerData.authFailed,
        routerUrl,
        errors: routerData.errors,
        system: routerData.system,
        network: routerData.network,
        loadBalance: routerData.loadBalance,
        statistics: routerData.statistics,
        lanConfig: routerData.lanConfig,
        graphs: routerData.graphs,
        syslog: routerData.syslog
      },
      pings,
      dns: dnsResult,
      speedTest,
      loadTest,
      inventory
    };

    fs.writeFileSync(LATEST_FILE, JSON.stringify(payload, null, 2), "utf8");
    printConsoleReport(payload, args.headcount);

    let portalResult = { skipped: true };
    if (!args.preview) {
      portalResult = await postToPortal(payload);
      if (!portalResult.skipped) {
        console.log("[portal] published:", JSON.stringify(portalResult.response));
        // Sync speed-test timestamp returned by portal so sibling PCs at the same store
        // don't duplicate speed tests while one PC is healthy, yet automatically take over if it dies.
        const remoteSpeedAt = portalResult.response?.lastSpeedTestAt;
        if (remoteSpeedAt && !speedTest) {
          try {
            fs.writeFileSync(
              LAST_SPEEDTEST_FILE,
              JSON.stringify({ testedAt: remoteSpeedAt, syncedFromPortal: true }, null, 2),
              "utf8"
            );
          } catch {
            // non-fatal
          }
        }
      }
    } else {
      console.log("[preview] dry-run mode — nothing posted to portal or WhatsApp.");
    }

    fs.writeFileSync(
      HEALTH_FILE,
      JSON.stringify(
        {
          ok: true,
          startedAt,
          finishedAt: new Date().toISOString(),
          storeCode,
          routerReachable: routerData.reachable,
          portalResult
        },
        null,
        2
      ),
      "utf8"
    );
  } catch (err) {
    console.error("[monitor] error:", err?.message || err);
    fs.writeFileSync(
      HEALTH_FILE,
      JSON.stringify(
        {
          ok: false,
          startedAt,
          finishedAt: new Date().toISOString(),
          storeCode,
          error: String(err?.message || err)
        },
        null,
        2
      ),
      "utf8"
    );
    process.exitCode = 1;
  } finally {
    releaseLock();
  }
}

main();
