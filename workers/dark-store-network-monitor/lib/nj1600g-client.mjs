/**
 * Resilient HTTP client for NetJunior NJ1600G load balancer (klone/2.4.0).
 * Supports No-Auth, HTTP Basic Auth, and automatic HTTP Digest Auth (RFC 2617 MD5).
 * Never mutates router configuration — strictly read-only endpoints + optional read-only `arp` diagnostic.
 */

import crypto from "node:crypto";
import {
  parseArpOutput,
  parseDhcpClients,
  parseIfaceGraphXml,
  parseLanConfig,
  parseLoadBalance,
  parseNetworkStatus,
  parseStatistics,
  parseSyslogSummary,
  parseSystemStatus
} from "./nj1600g-parser.mjs";

function md5(str) {
  return crypto.createHash("md5").update(str).digest("hex");
}

function parseDigestChallenge(header) {
  const params = {};
  for (const m of String(header ?? "").matchAll(/(\w+)=(?:"([^"]+)"|([^,\s]+))/g)) {
    params[m[1]] = m[2] ?? m[3];
  }
  return params;
}

function buildDigestHeader({ method, path, username, password, challenge, nc = "00000001" }) {
  const realm = challenge.realm ?? "";
  const nonce = challenge.nonce ?? "";
  const qop = challenge.qop ? challenge.qop.split(",")[0].trim() : null;
  const cnonce = crypto.randomBytes(8).toString("hex");
  const ha1 = md5(`${username}:${realm}:${password}`);
  const ha2 = md5(`${method}:${path}`);
  const response = qop
    ? md5(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`)
    : md5(`${ha1}:${nonce}:${ha2}`);

  const parts = [
    `username="${username}"`,
    `realm="${realm}"`,
    `nonce="${nonce}"`,
    `uri="${path}"`,
    `response="${response}"`
  ];
  if (challenge.opaque) parts.push(`opaque="${challenge.opaque}"`);
  if (qop) {
    parts.push(`qop=${qop}`);
    parts.push(`nc=${nc}`);
    parts.push(`cnonce="${cnonce}"`);
  }
  return `Digest ${parts.join(", ")}`;
}

function extractCookies(headers, jar) {
  const rawList =
    typeof headers?.getSetCookie === "function"
      ? headers.getSetCookie()
      : headers?.get("set-cookie")
        ? [headers.get("set-cookie")]
        : [];
  let changed = false;
  for (const raw of rawList) {
    const firstPart = String(raw ?? "").split(";")[0].trim();
    const eq = firstPart.indexOf("=");
    if (eq <= 0) continue;
    const name = firstPart.slice(0, eq).trim();
    const val = firstPart.slice(eq + 1).trim();
    if (name && jar.get(name) !== val) {
      jar.set(name, val);
      changed = true;
    }
  }
  return changed;
}

function serializeCookies(jar) {
  if (!jar || jar.size === 0) return null;
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

/**
 * Probe the gateway URL to detect whether it is a NetJunior NJ1600G (klone/2.4.0)
 * or another router brand (TP-Link Omada, MikroTik, Ruijie, ISP ONT, etc.).
 * Sends Basic/Digest auth credentials AND follows the NJ1600G 2-step Set-Cookie handshake.
 * Returns "nj1600g" or "generic".
 */
export async function detectRouterAdapter(baseUrl, timeoutMs = 3000, { username = "", password = "" } = {}) {
  const cleanUrl = String(baseUrl ?? "").replace(/\/+$/, "");
  if (!cleanUrl) return "generic";
  const jar = new Map([["language", "en"]]);

  const probe = async (authHeader) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = { Accept: "text/html,*/*" };
      if (authHeader) headers.Authorization = authHeader;
      const cookieHdr = serializeCookies(jar);
      if (cookieHdr) headers.Cookie = cookieHdr;
      const res = await fetch(`${cleanUrl}/status.kl1`, {
        method: "GET",
        headers,
        signal: controller.signal
      });
      const gotNewCookie = extractCookies(res.headers, jar);
      const text = res.ok ? await res.text() : "";
      return {
        status: res.status,
        ok: res.ok,
        gotNewCookie,
        server: String(res.headers.get("server") ?? "").toLowerCase(),
        wwwAuth: String(res.headers.get("www-authenticate") ?? ""),
        text
      };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    const basicHeader = username
      ? `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`
      : null;
    let res = await probe(basicHeader);

    // Follow NJ1600G 2-step handshake: 1st request returns 401 + Set-Cookie, 2nd with Cookie returns 200
    if (res.status === 401 && res.gotNewCookie && basicHeader) {
      res = await probe(basicHeader);
    }

    // Retry once with Digest Auth if the router challenged with Digest
    if (res.status === 401 && /^digest\b/i.test(res.wwwAuth) && username) {
      const challenge = parseDigestChallenge(res.wwwAuth);
      const digestHeader = buildDigestHeader({
        method: "GET",
        path: "/status.kl1",
        username,
        password,
        challenge
      });
      res = await probe(digestHeader);
    }

    const wwwAuthLower = res.wwwAuth.toLowerCase();
    if (res.server.includes("klone") || wwwAuthLower.includes("nj1600") || wwwAuthLower.includes("netjunior")) {
      return "nj1600g";
    }
    if (res.ok && /nj1600|netjunior|klone|multiwan|dhcp_clients\.kl1|system\s+status/i.test(res.text)) {
      return "nj1600g";
    }
    return "generic";
  } catch {
    return "generic";
  }
}

export class Nj1600gClient {
  constructor({ baseUrl, username = "", password = "", timeoutMs = 8000 }) {
    this.baseUrl = String(baseUrl ?? "").replace(/\/+$/, "");
    this.username = String(username ?? "");
    this.password = String(password ?? "");
    this.timeoutMs = timeoutMs;
    this.authMode = this.username ? "basic" : "none";
    this.digestChallenge = null;
    this.digestNc = 0;
    this.cookies = new Map([["language", "en"]]);
  }

  #authHeader(method, path) {
    if (!this.username) return null;
    if (this.authMode === "digest" && this.digestChallenge) {
      this.digestNc += 1;
      const nc = String(this.digestNc).padStart(8, "0");
      return buildDigestHeader({
        method,
        path,
        username: this.username,
        password: this.password,
        challenge: this.digestChallenge,
        nc
      });
    }
    return `Basic ${Buffer.from(`${this.username}:${this.password}`).toString("base64")}`;
  }

  async requestText(path, { method = "GET", body = undefined, contentType = undefined, timeoutMs = this.timeoutMs } = {}) {
    const url = `${this.baseUrl}${path}`;
    const run = async (authHeader) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const headers = { Accept: "text/html,application/xml,text/plain,*/*" };
        if (authHeader) headers.Authorization = authHeader;
        const cookieHdr = serializeCookies(this.cookies);
        if (cookieHdr) headers.Cookie = cookieHdr;
        if (contentType) headers["Content-Type"] = contentType;
        const res = await fetch(url, { method, headers, body, signal: controller.signal });
        const gotNewCookie = extractCookies(res.headers, this.cookies);
        const text = await res.text();
        return { status: res.status, ok: res.ok, gotNewCookie, text, wwwAuth: res.headers.get("www-authenticate") };
      } finally {
        clearTimeout(timer);
      }
    };

    let res = await run(this.#authHeader(method, path));
    // NJ1600G (klone/2.4.0) requires a session cookie set on the first 401 before accepting Basic Auth
    if (res.status === 401 && res.gotNewCookie && this.username) {
      res = await run(this.#authHeader(method, path));
    }
    if (res.status === 401 && res.wwwAuth && /^digest\b/i.test(res.wwwAuth) && this.username) {
      this.authMode = "digest";
      this.digestChallenge = parseDigestChallenge(res.wwwAuth);
      res = await run(this.#authHeader(method, path));
    }
    if (!res.ok) {
      const err = new Error(`Router HTTP ${res.status} on ${path}`);
      err.status = res.status;
      throw err;
    }
    return res.text;
  }

  /** Collect full read-only telemetry from the NJ1600G load balancer. */
  async collect({ includeSyslog = true, includeGraphs = true, includeRouterArp = true } = {}) {
    const errors = {};
    const safeFetch = async (key, fn) => {
      try {
        return await fn();
      } catch (err) {
        errors[key] = err?.name === "AbortError" ? "Request timed out" : String(err?.message || err);
        return null;
      }
    };

    // Prime NJ1600G session cookie on "/" (klone/2.4.0 sets brgw1_<sysid> on 1st 401, then accepts Basic Auth on 2nd)
    await safeFetch("session", () => this.requestText("/"));

    // Core endpoints first (verify connectivity & auth cleanly)
    const statusHtml = await safeFetch("status", () => this.requestText("/dynamic/tblshoot/status.kl1"));
    const nwHtml = await safeFetch("nwstatus", () => this.requestText("/dynamic/tblshoot/nwstatus.kl1"));

    // If both core pages failed, router is unreachable or credentials rejected
    if (statusHtml === null && nwHtml === null) {
      return {
        reachable: false,
        authFailed: Object.values(errors).some((e) => /HTTP 401|HTTP 403/i.test(e)),
        errors,
        system: null,
        network: null,
        loadBalance: null,
        statistics: null,
        lanConfig: null,
        dhcpClients: [],
        graphs: {},
        syslog: null,
        routerArp: new Map()
      };
    }

    const [lbHtml, statHtml, dhcpHtml, lanHtml] = await Promise.all([
      safeFetch("loadbalance", () => this.requestText("/dynamic/net/loadbalance.kl1")),
      safeFetch("statistics", () => this.requestText("/dynamic/tblshoot/statistic.kl1")),
      safeFetch("dhcp", () => this.requestText("/dynamic/tblshoot/dhcpcliinfo.kl1")),
      safeFetch("lan", () => this.requestText("/dynamic/net/lan1.kl1"))
    ]);

    const network = nwHtml ? parseNetworkStatus(nwHtml) : null;
    const lanConfig = lanHtml ? parseLanConfig(lanHtml) : null;
    const subnetPrefix = lanConfig?.lanIp
      ? `${lanConfig.lanIp.split(".").slice(0, 3).join(".")}.`
      : null;

    const graphs = {};
    if (includeGraphs) {
      const ifaces = ["br0", "eth2.2", "wan2"];
      await Promise.all(
        ifaces.map(async (iface) => {
          const xml = await safeFetch(`graph_${iface}`, () =>
            this.requestText(`/post-bin/getIfaceGraphXML?iface=${encodeURIComponent(iface)}`)
          );
          if (xml) graphs[iface] = parseIfaceGraphXml(xml);
        })
      );
    }

    let syslog = null;
    if (includeSyslog) {
      const rawLog = await safeFetch("syslog", () =>
        this.requestText("/post-bin/showSysLog", {
          method: "POST",
          body: "n/a",
          contentType: "text/plain",
          timeoutMs: Math.max(this.timeoutMs, 12000)
        })
      );
      if (rawLog) syslog = parseSyslogSummary(rawLog);
    }

    let routerArp = new Map();
    if (includeRouterArp) {
      const arpHtml = await safeFetch("router_arp", () =>
        this.requestText("/dynamic/tblshoot/system_command.kl1", {
          method: "POST",
          body: "command=arp&cmdhost=&cmdport=&SystemCommandSubmit=Apply",
          contentType: "application/x-www-form-urlencoded",
          timeoutMs: Math.max(this.timeoutMs, 10000)
        })
      );
      if (arpHtml) routerArp = parseArpOutput(arpHtml, subnetPrefix);
    }

    return {
      reachable: true,
      authFailed: false,
      errors,
      system: statusHtml ? parseSystemStatus(statusHtml) : null,
      network,
      loadBalance: lbHtml ? parseLoadBalance(lbHtml) : null,
      statistics: statHtml ? parseStatistics(statHtml) : null,
      lanConfig,
      dhcpClients: dhcpHtml ? parseDhcpClients(dhcpHtml) : [],
      graphs,
      syslog,
      routerArp
    };
  }
}

/** Replay a browser HAR capture (like 192.168.100.1.har) through the exact same parsers. */
export function parseFromHarObject(harJson, nowMs = Date.now()) {
  const entries = harJson?.log?.entries ?? [];
  const findBody = (re) => {
    // Use the latest matching 200 entry
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (e?.response?.status === 200 && re.test(e?.request?.url ?? "")) {
        return e.response?.content?.text ?? null;
      }
    }
    return null;
  };

  const statusHtml = findBody(/\/dynamic\/tblshoot\/status\.kl1/i);
  const nwHtml = findBody(/\/dynamic\/tblshoot\/nwstatus\.kl1/i);
  const lbHtml = findBody(/\/dynamic\/net\/loadbalance\.kl1/i);
  const statHtml = findBody(/\/dynamic\/tblshoot\/statistic\.kl1/i);
  const dhcpHtml = findBody(/\/dynamic\/tblshoot\/dhcpcliinfo\.kl1/i);
  const lanHtml = findBody(/\/dynamic\/net\/lan1\.kl1/i);
  const syslogText = findBody(/\/post-bin\/showSysLog/i);

  const graphs = {};
  for (const iface of ["br0", "eth2.2", "wan2"]) {
    const xml = findBody(new RegExp(`getIfaceGraphXML\\?iface=${iface.replace(".", "\\.")}`, "i"));
    if (xml) graphs[iface] = parseIfaceGraphXml(xml);
  }

  return {
    reachable: Boolean(statusHtml || nwHtml),
    authFailed: false,
    errors: {},
    system: statusHtml ? parseSystemStatus(statusHtml, nowMs) : null,
    network: nwHtml ? parseNetworkStatus(nwHtml) : null,
    loadBalance: lbHtml ? parseLoadBalance(lbHtml) : null,
    statistics: statHtml ? parseStatistics(statHtml) : null,
    lanConfig: lanHtml ? parseLanConfig(lanHtml) : null,
    dhcpClients: dhcpHtml ? parseDhcpClients(dhcpHtml) : [],
    graphs,
    syslog: syslogText ? parseSyslogSummary(syslogText) : null,
    routerArp: new Map()
  };
}
