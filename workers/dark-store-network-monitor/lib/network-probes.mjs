/**
 * Local network diagnostics:
 * 1. Auto-detect Windows default gateway & local LAN IP/MAC
 * 2. Multi-target ICMP ping (latency, jitter, packet loss)
 * 3. DNS resolution latency & health
 * 4. Controlled Download / Upload speed test (bounded bytes + timeout)
 * 5. Controlled Concurrency & Bufferbloat Load Test (concurrent streams + loaded latency delta)
 * 6. L2 ARP sweep for accurate live connected device detection on the local /24 subnet
 */

import { execFile } from "node:child_process";
import dns from "node:dns/promises";
import net from "node:net";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { normalizeMac, parseArpOutput } from "./nj1600g-parser.mjs";

const execFileAsync = promisify(execFile);
const IS_WIN = process.platform === "win32";

/** Find primary non-internal IPv4 interface on this machine. */
export function detectLocalHostNetwork() {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const a of addrs ?? []) {
      if (a.family !== "IPv4" || a.internal) continue;
      if (a.address.startsWith("169.254.")) continue; // APIPA
      candidates.push({
        iface: name,
        ip: a.address,
        netmask: a.netmask,
        mac: normalizeMac(a.mac)
      });
    }
  }
  // Prefer RFC1918 LAN addresses (192.168.x.x, 10.x.x.x, 172.16-31.x.x)
  const privateNet = candidates.find((c) => /^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(c.ip));
  return privateNet ?? candidates[0] ?? { iface: null, ip: null, netmask: null, mac: null };
}

/** Auto-detect the default IPv4 gateway via `route print 0.0.0.0` (Windows) or `ip route` (Linux). */
export async function detectDefaultGateway() {
  try {
    if (IS_WIN) {
      const { stdout } = await execFileAsync("route", ["print", "0.0.0.0"], { timeout: 5000, windowsHide: true });
      for (const line of stdout.split(/\r?\n/)) {
        const m = line.match(/^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d{1,3}(?:\.\d{1,3}){3})\s+/);
        if (m) return m[1];
      }
    } else {
      const { stdout } = await execFileAsync("ip", ["route", "show", "default"], { timeout: 5000 });
      const m = stdout.match(/default\s+via\s+(\d{1,3}(?:\.\d{1,3}){3})/);
      if (m) return m[1];
    }
  } catch {
    // ignore
  }
  return null;
}

/** Parse Windows or Unix ping output into RTT samples, packet loss %, avg/min/max, and jitter. */
export function parsePingOutput(stdout, sentCount) {
  const samples = [];
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    // Windows: "time=12ms" or "time<1ms", Linux: "time=12.3 ms"
    const m = line.match(/time\s*([=<])\s*([\d.]+)\s*ms/i);
    if (m) {
      samples.push(m[1] === "<" ? 0.5 : Number(m[2]));
    }
  }

  let lossPct = null;
  const winLoss = String(stdout ?? "").match(/\((\d+)%\s*loss\)/i);
  const nixLoss = String(stdout ?? "").match(/([\d.]+)%\s*packet\s*loss/i);
  if (winLoss) lossPct = Number(winLoss[1]);
  else if (nixLoss) lossPct = Math.round(Number(nixLoss[1]) * 10) / 10;
  else if (sentCount > 0) lossPct = Math.round(((sentCount - samples.length) / sentCount) * 1000) / 10;

  if (samples.length === 0) {
    return {
      reachable: false,
      sent: sentCount,
      received: 0,
      lossPct: lossPct ?? 100,
      minMs: null,
      avgMs: null,
      maxMs: null,
      jitterMs: null
    };
  }

  const minMs = Math.round(Math.min(...samples) * 10) / 10;
  const maxMs = Math.round(Math.max(...samples) * 10) / 10;
  const avgMs = Math.round((samples.reduce((a, b) => a + b, 0) / samples.length) * 10) / 10;
  let jitterMs = 0;
  if (samples.length > 1) {
    let diffSum = 0;
    for (let i = 1; i < samples.length; i++) diffSum += Math.abs(samples[i] - samples[i - 1]);
    jitterMs = Math.round((diffSum / (samples.length - 1)) * 10) / 10;
  }

  return {
    reachable: true,
    sent: sentCount,
    received: samples.length,
    lossPct: lossPct ?? 0,
    minMs,
    avgMs,
    maxMs,
    jitterMs
  };
}

/** Run ICMP ping against a target host/IP. */
export async function pingHost(target, { count = 5, timeoutMs = 1500 } = {}) {
  if (!target || !/^[A-Za-z0-9.-]+$/.test(target)) {
    return { target, reachable: false, sent: count, received: 0, lossPct: 100, minMs: null, avgMs: null, maxMs: null, jitterMs: null };
  }
  const args = IS_WIN
    ? ["-n", String(count), "-w", String(timeoutMs), target]
    : ["-c", String(count), "-W", String(Math.max(1, Math.ceil(timeoutMs / 1000))), target];

  try {
    const { stdout } = await execFileAsync("ping", args, {
      timeout: count * timeoutMs + 5000,
      windowsHide: true
    });
    return { target, ...parsePingOutput(stdout, count) };
  } catch (err) {
    // ping exits non-zero when 100% loss (or partial loss on some platforms), stdout still has stats
    const out = err?.stdout ? String(err.stdout) : "";
    return { target, ...parsePingOutput(out, count) };
  }
}

/** Measure DNS resolution health across critical operational domains. */
export async function runDnsProbes(hosts = ["google.com", "amazon.in", "cloudflare.com"]) {
  const results = await Promise.all(
    hosts.map(async (host) => {
      const start = performance.now();
      try {
        const ips = await Promise.race([
          dns.resolve4(host),
          new Promise((_, rej) => setTimeout(() => rej(new Error("DNS timeout")), 4000))
        ]);
        return {
          host,
          ok: Array.isArray(ips) && ips.length > 0,
          latencyMs: Math.round((performance.now() - start) * 10) / 10,
          resolvedIp: ips?.[0] ?? null,
          error: null
        };
      } catch (err) {
        return {
          host,
          ok: false,
          latencyMs: Math.round((performance.now() - start) * 10) / 10,
          resolvedIp: null,
          error: String(err?.message || err)
        };
      }
    })
  );
  const okResults = results.filter((r) => r.ok);
  const avgLatencyMs =
    okResults.length > 0
      ? Math.round((okResults.reduce((s, r) => s + r.latencyMs, 0) / okResults.length) * 10) / 10
      : null;
  return {
    allOk: okResults.length === results.length,
    failedCount: results.length - okResults.length,
    avgLatencyMs,
    probes: results
  };
}

/**
 * Populate Windows/Linux L2 ARP cache for active DHCP lease IPs by sending lightweight
 * non-blocking TCP SYN probes (port 80/443) so even ICMP-firewalled phones answer ARP,
 * then read `arp -a`!
 */
export async function probeLocalSubnetArp(ips, subnetPrefix) {
  const uniqueIps = [...new Set(ips)].filter((ip) => ip && (!subnetPrefix || ip.startsWith(subnetPrefix)));
  const CONCURRENCY = 24;
  let cursor = 0;

  const touchIp = (ip) =>
    new Promise((resolve) => {
      // A single short TCP connect attempt triggers kernel L2 ARP resolution immediately
      const socket = net.createConnection({ host: ip, port: 5353, timeout: 220 });
      const done = () => {
        socket.destroy();
        resolve();
      };
      socket.once("connect", done);
      socket.once("error", done);
      socket.once("timeout", done);
      setTimeout(done, 260).unref();
    });

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, uniqueIps.length) }, async () => {
      while (cursor < uniqueIps.length) {
        const ip = uniqueIps[cursor++];
        await touchIp(ip);
      }
    })
  );

  try {
    const { stdout } = await execFileAsync("arp", ["-a"], { timeout: 5000, windowsHide: true });
    return parseArpOutput(stdout, subnetPrefix);
  } catch {
    return new Map();
  }
}

/** Single streaming download test (safe bounded bytes & timeout). */
async function measureDownload(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const start = performance.now();
  let bytes = 0;
  let firstByteMs = null;
  try {
    const res = await fetch(url, { cache: "no-store", signal: controller.signal });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    for await (const chunk of res.body) {
      if (firstByteMs === null) firstByteMs = Math.round((performance.now() - start) * 10) / 10;
      bytes += chunk.byteLength;
    }
    const elapsedSec = Math.max(0.05, (performance.now() - start) / 1000);
    return {
      ok: bytes > 0,
      bytes,
      elapsedMs: Math.round(elapsedSec * 1000),
      ttfbMs: firstByteMs,
      mbps: Math.round(((bytes * 8) / elapsedSec / 1_000_000) * 100) / 100,
      timedOut: false,
      error: null
    };
  } catch (err) {
    const elapsedSec = Math.max(0.05, (performance.now() - start) / 1000);
    // If aborted on slow link AFTER receiving significant bytes, still report measured throughput
    if (err?.name === "AbortError" && bytes >= 64 * 1024) {
      return {
        ok: true,
        bytes,
        elapsedMs: Math.round(elapsedSec * 1000),
        ttfbMs: firstByteMs,
        mbps: Math.round(((bytes * 8) / elapsedSec / 1_000_000) * 100) / 100,
        timedOut: true,
        error: null
      };
    }
    return {
      ok: false,
      bytes,
      elapsedMs: Math.round(elapsedSec * 1000),
      ttfbMs: firstByteMs,
      mbps: null,
      timedOut: err?.name === "AbortError",
      error: err?.name === "AbortError" ? "Download timeout" : String(err?.message || err)
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Single upload test using Cloudflare speed endpoint (bounded bytes & timeout). */
async function measureUpload(url, byteLength, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const payload = Buffer.alloc(byteLength, 0x61);
  const start = performance.now();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: payload,
      cache: "no-store",
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await res.arrayBuffer();
    const elapsedSec = Math.max(0.05, (performance.now() - start) / 1000);
    return {
      ok: true,
      bytes: byteLength,
      elapsedMs: Math.round(elapsedSec * 1000),
      mbps: Math.round(((byteLength * 8) / elapsedSec / 1_000_000) * 100) / 100,
      error: null
    };
  } catch (err) {
    return {
      ok: false,
      bytes: 0,
      elapsedMs: Math.round(performance.now() - start),
      mbps: null,
      error: err?.name === "AbortError" ? "Upload timeout" : String(err?.message || err)
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Run download + upload speed test with automatic mirror fallback. */
export async function runSpeedTest({
  downloadBytes = 10_000_000,
  uploadBytes = 2_000_000,
  timeoutMs = 15_000,
  downloadUrl = null,
  uploadUrl = null
} = {}) {
  const downUrls = [
    downloadUrl,
    `https://speed.cloudflare.com/__down?bytes=${downloadBytes}`,
    "https://proof.ovh.net/files/10Mb.dat"
  ].filter(Boolean);

  let down = null;
  let downProvider = null;
  for (const url of downUrls) {
    down = await measureDownload(url, timeoutMs);
    if (down.ok) {
      downProvider = new URL(url).hostname;
      break;
    }
  }

  const upTarget = uploadUrl || "https://speed.cloudflare.com/__up";
  const up = await measureUpload(upTarget, uploadBytes, timeoutMs);

  return {
    testedAt: new Date().toISOString(),
    provider: downProvider || "speed.cloudflare.com",
    downloadMbps: down?.mbps ?? null,
    uploadMbps: up?.mbps ?? null,
    ttfbMs: down?.ttfbMs ?? null,
    downloadBytes: down?.bytes ?? 0,
    uploadBytes: up?.bytes ?? 0,
    downloadError: down?.ok ? null : (down?.error ?? "Download test failed"),
    uploadError: up?.ok ? null : (up?.error ?? "Upload test failed")
  };
}

/**
 * Controlled Load & Bufferbloat Test:
 * Runs `concurrency` parallel download streams while measuring latency under load
 * against `latencyTarget` (e.g. 1.1.1.1) and compares against `idleLatencyMs`.
 */
export async function runLoadTest({
  concurrency = 4,
  streamBytes = 2_500_000,
  timeoutMs = 15_000,
  latencyTarget = "1.1.1.1",
  idleLatencyMs = null,
  streamUrl = null
} = {}) {
  const url = streamUrl || `https://speed.cloudflare.com/__down?bytes=${streamBytes}`;
  const start = performance.now();

  // Launch concurrent streams AND simultaneous ping under load
  const streamPromises = Array.from({ length: concurrency }, () => measureDownload(url, timeoutMs));
  const loadedPingPromise = pingHost(latencyTarget, { count: 6, timeoutMs: 1500 });

  const [streams, loadedPing] = await Promise.all([Promise.all(streamPromises), loadedPingPromise]);
  const totalElapsedSec = Math.max(0.05, (performance.now() - start) / 1000);
  const totalBytes = streams.reduce((s, r) => s + (r.bytes ?? 0), 0);
  const succeededStreams = streams.filter((r) => r.ok).length;
  const failedStreams = concurrency - succeededStreams;
  const aggregateMbps = totalBytes > 0
    ? Math.round(((totalBytes * 8) / totalElapsedSec / 1_000_000) * 100) / 100
    : null;

  const loadedLatencyMs = loadedPing?.avgMs ?? null;
  const bufferbloatMs =
    loadedLatencyMs != null && idleLatencyMs != null
      ? Math.round((loadedLatencyMs - idleLatencyMs) * 10) / 10
      : null;

  return {
    testedAt: new Date().toISOString(),
    concurrency,
    succeededStreams,
    failedStreams,
    errorRatePct: Math.round((failedStreams / concurrency) * 1000) / 10,
    aggregateMbps,
    totalBytes,
    elapsedMs: Math.round(totalElapsedSec * 1000),
    idleLatencyMs,
    loadedLatencyMs,
    loadedLossPct: loadedPing?.lossPct ?? null,
    bufferbloatMs
  };
}
