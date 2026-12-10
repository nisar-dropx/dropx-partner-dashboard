/**
 * Pure HTML / XML / syslog / ARP parsers for NetJunior NJ1600G SD-WAN Router (klone/2.4.0).
 * Zero dependencies, safe against malformed/unclosed HTML tags emitted by embedded firmware.
 */

const IP_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const MAC_RE = /^(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/;

function stripTags(html) {
  return String(html ?? "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeMac(raw) {
  const s = String(raw ?? "").trim().toUpperCase().replace(/-/g, ":");
  return MAC_RE.test(s) ? s : null;
}

export function ipv4ToInt(ip) {
  const s = String(ip ?? "").trim();
  if (!IP_RE.test(s)) return null;
  const parts = s.split(".").map(Number);
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

/** Parse "16 days, 33 min", "2 days, 4 hours, 12 min", "45 min", etc. into seconds. */
export function parseUptimeSeconds(text) {
  const s = String(text ?? "").trim();
  if (!s) return null;
  let total = 0;
  let matched = false;
  const days = s.match(/(\d+)\s*day/i);
  if (days) {
    total += Number(days[1]) * 86400;
    matched = true;
  }
  const hours = s.match(/(\d+)\s*(?:hr|hour)/i);
  if (hours) {
    total += Number(hours[1]) * 3600;
    matched = true;
  }
  const mins = s.match(/(\d+)\s*min/i);
  if (mins) {
    total += Number(mins[1]) * 60;
    matched = true;
  }
  const secs = s.match(/(\d+)\s*sec/i);
  if (secs) {
    total += Number(secs[1]);
    matched = true;
  }
  // Fallback HH:MM:SS
  if (!matched) {
    const hms = s.match(/\b(\d+):(\d{2})(?::(\d{2}))?\b/);
    if (hms) {
      total = Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3] ?? 0);
      matched = true;
    }
  }
  return matched ? total : null;
}

/** Parse HH:MM:SS lease remaining string into seconds. */
export function parseHmsSeconds(raw) {
  const m = String(raw ?? "").trim().match(/^(\d{1,3}):(\d{2}):(\d{2})$/);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function extractTdValueByHeadId(html, id) {
  const re = new RegExp(`id=["']?${id}["']?[^>]*>[\\s\\S]*?<\\/td>\\s*<td[^>]*>([\\s\\S]*?)<\\/td>`, "i");
  const m = String(html ?? "").match(re);
  return m ? stripTags(m[1]) : null;
}

function extractInputValue(html, name) {
  const re1 = new RegExp(`<input[^>]*name=["']?${name}["']?[^>]*value=["']?([^"'>\\s]*)`, "i");
  const m1 = String(html ?? "").match(re1);
  if (m1) return m1[1].trim();
  const re2 = new RegExp(`<input[^>]*value=["']?([^"'>\\s]*)[^>]*name=["']?${name}["']?`, "i");
  const m2 = String(html ?? "").match(re2);
  return m2 ? m2[1].trim() : null;
}

/** Parse /dynamic/tblshoot/status.kl1 */
export function parseSystemStatus(html, nowMs = Date.now()) {
  const text = String(html ?? "");
  const systemName = extractTdValueByHeadId(text, "statusSysName");
  const systemTime = extractTdValueByHeadId(text, "statusSysTime");
  const uptimeText = extractTdValueByHeadId(text, "statusSysUpTime");
  const softwareVersion = extractTdValueByHeadId(text, "statusSoftwareVersion");
  const buildDate = extractTdValueByHeadId(text, "statusSwBuildDate");
  const boardId = extractTdValueByHeadId(text, "statusboardid");
  const systemId = extractTdValueByHeadId(text, "statusSystemId");
  const licenseStatus = extractTdValueByHeadId(text, "statusLicStat");
  const serialNumber = extractTdValueByHeadId(text, "statussnoStat");
  const amcRaw = extractTdValueByHeadId(text, "statusAmcStat");

  let supportLicenseValidTill = null;
  let supportLicenseDaysLeft = null;
  if (amcRaw) {
    const m = amcRaw.match(/Valid\s+till:\s*(.+)$/i);
    if (m) {
      supportLicenseValidTill = m[1].trim();
      const ts = Date.parse(supportLicenseValidTill);
      if (Number.isFinite(ts)) {
        supportLicenseDaysLeft = Math.floor((ts - nowMs) / 86400_000);
      }
    }
  }

  return {
    model: "NJ1600G",
    systemName,
    systemTime,
    uptimeText,
    uptimeSeconds: parseUptimeSeconds(uptimeText),
    softwareVersion,
    buildDate,
    boardId,
    systemId,
    licenseStatus,
    serialNumber,
    supportLicenseValidTill,
    supportLicenseDaysLeft
  };
}

/** Parse /dynamic/tblshoot/nwstatus.kl1 */
export function parseNetworkStatus(html) {
  const text = String(html ?? "");
  const maxWanMatch = text.match(/var\s+tin_max_wan_ports\s*=\s*["'](\d+)["']/i);
  const maxWanPorts = maxWanMatch ? Number(maxWanMatch[1]) : 2;

  const wans = [];
  let lan = null;

  // Extract table rows with 8 columns inside the Network Status table.
  const trMatches = text.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi);
  for (const tr of trMatches) {
    const rowHtml = tr[1];
    const tds = [...rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
    if (tds.length !== 8) continue;

    const name = stripTags(tds[0]);
    const mode = stripTags(tds[1]);
    const type = stripTags(tds[2]);
    const ip = stripTags(tds[3]);
    const netmask = stripTags(tds[4]);
    const gateway = stripTags(tds[5]);
    const weightMatch = tds[6].match(/var\s+weight\s*=\s*["']([^"']*)["']/i);
    const priority = weightMatch && weightMatch[1] ? Number(weightMatch[1]) : null;
    const rawState = stripTags(tds[7]).toUpperCase();
    const state = rawState.includes("UP") ? "UP" : rawState.includes("DOWN") ? "DOWN" : rawState || "UNKNOWN";

    if (/^WAN-\d+$/i.test(name)) {
      const wanIndex = Number(name.split("-")[1]);
      // Only keep WAN ports supported by this hardware model (or configured)
      if (wanIndex <= maxWanPorts || mode || ip) {
        wans.push({
          name: name.toUpperCase(),
          mode: mode || null,
          type: type || null,
          ip: IP_RE.test(ip) ? ip : null,
          netmask: IP_RE.test(netmask) ? netmask : null,
          gateway: IP_RE.test(gateway) ? gateway : null,
          priority: Number.isFinite(priority) ? priority : null,
          state
        });
      }
    } else if (/^LAN$/i.test(name)) {
      lan = {
        name: "LAN",
        mode: mode || null,
        ip: IP_RE.test(ip) ? ip : null,
        netmask: IP_RE.test(netmask) ? netmask : null,
        state
      };
    }
  }

  // Default Gateway table
  let defaultGateway = null;
  const gwVal = extractTdValueByHeadId(text, "statusDefaultGW");
  // Note: statusDefaultGW appears in header AND in Default Gateway table; grab the second one via specific regex
  const gwTableMatch = text.match(/id=["']?statusDefaultGW["']?[^>]*width[^>]*>[\s\S]*?<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i);
  const rawGw = gwTableMatch ? stripTags(gwTableMatch[1]) : gwVal;
  if (rawGw && rawGw !== "Gateway") {
    const devMatch = rawGw.match(/(\d+\.\d+\.\d+\.\d+)\s+dev\s+(\S+)/i);
    defaultGateway = {
      raw: rawGw,
      gatewayIp: devMatch ? devMatch[1] : (IP_RE.test(rawGw) ? rawGw : null),
      iface: devMatch ? devMatch[2] : null
    };
  }

  // Ethernet Port Status: var str = "1,100,F,WAN-1,D0:93:...,0,100,F,LAN,..."
  const ports = [];
  const portVarMatch = text.match(/function\s+showPortStatus[\s\S]*?var\s+str\s*=\s*["']([^"']+)["']/i);
  if (portVarMatch && portVarMatch[1] !== "-1") {
    const parts = portVarMatch[1].split(",");
    for (let i = 0; i + 4 < parts.length; i += 5) {
      const linkCode = Number(parts[i]);
      const speedVal = Number(parts[i + 1]);
      const duplex = parts[i + 2]?.trim() || null;
      const portName = parts[i + 3]?.trim() || `PORT-${ports.length + 1}`;
      const mac = normalizeMac(parts[i + 4]);
      ports.push({
        index: ports.length,
        name: portName,
        mac,
        linkUp: linkCode === 1,
        hardwarePresent: linkCode !== 2,
        speedMbps: linkCode === 1 && Number.isFinite(speedVal) ? speedVal : null,
        duplex: linkCode === 1 ? duplex : null
      });
    }
  }

  return { maxWanPorts, wans, lan, defaultGateway, ports };
}

/** Parse /dynamic/net/loadbalance.kl1 */
export function parseLoadBalance(html) {
  const text = String(html ?? "");
  const methodMatch = text.match(/var\s+nld_lbmethod\s*=\s*["']([^"']+)["']/i);
  const methodRaw = methodMatch ? methodMatch[1].trim().toLowerCase() : null;
  const method = methodRaw === "balance" ? "balance" : methodRaw === "failover" ? "failover" : "unknown";
  const checkRaw = extractInputValue(text, "nldlbChecki");
  const checkIntervalSec = checkRaw != null && /^\d+$/.test(checkRaw) ? Number(checkRaw) : null;
  return { method, checkIntervalSec };
}

/** Parse /dynamic/tblshoot/statistic.kl1 */
export function parseStatistics(html) {
  const text = String(html ?? "");
  const totalRaw = extractTdValueByHeadId(text, "statisticMMTotal");
  const leftRaw = extractTdValueByHeadId(text, "statisticMMLeft");
  const memoryTotalKb = totalRaw ? Number(totalRaw.replace(/[^\d]/g, "")) || null : null;
  const memoryFreeKb = leftRaw ? Number(leftRaw.replace(/[^\d]/g, "")) || null : null;
  const memoryUsedPct =
    memoryTotalKb && memoryFreeKb != null && memoryTotalKb > 0
      ? Math.round(((memoryTotalKb - memoryFreeKb) / memoryTotalKb) * 1000) / 10
      : null;

  const interfaces = [];
  const arrMatch = text.match(/a\s*=\s*\[([\s\S]*?)\]\s*;/);
  if (arrMatch) {
    const items = [...arrMatch[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]);
    for (let i = 0; i + 4 < items.length; i += 5) {
      interfaces.push({
        name: items[i].trim(),
        rxPackets: Number(items[i + 1]) || 0,
        rxBytes: Number(items[i + 2]) || 0,
        txPackets: Number(items[i + 3]) || 0,
        txBytes: Number(items[i + 4]) || 0
      });
    }
  }

  return { memoryTotalKb, memoryFreeKb, memoryUsedPct, interfaces };
}

/**
 * Parse /dynamic/tblshoot/dhcpcliinfo.kl1.
 * Note: NJ1600G firmware omits closing </td></tr> on the 4th column, so we match line-oriented <tr><td>...
 */
export function parseDhcpClients(html) {
  const text = String(html ?? "");
  const clients = [];
  const rowRe = /<tr>\s*<td>([^<]*)<\/td>\s*<td>([^<]*)<\/td>\s*<td>([^<]*)<\/td>\s*<td>([^<\r\n]*)/gi;
  for (const m of text.matchAll(rowRe)) {
    const hostname = m[1].trim();
    const rawMac = m[2].trim();
    const ip = m[3].trim();
    const expiresIn = m[4].trim();
    if (!IP_RE.test(ip)) continue;
    const mac = normalizeMac(rawMac);
    const isZeroMac = !mac || mac === "00:00:00:00:00:00";
    const expiresInSec = parseHmsSeconds(expiresIn);
    const activeLease = !isZeroMac && expiresInSec != null && expiresInSec > 0;
    clients.push({
      hostname: hostname || null,
      mac: isZeroMac ? null : mac,
      ip,
      expiresIn: expiresIn || null,
      expiresInSec,
      activeLease
    });
  }
  return clients;
}

/** Parse /dynamic/net/lan1.kl1 for DHCP pool range, lease time, and DNS settings. */
export function parseLanConfig(html) {
  const text = String(html ?? "");
  const lanIp = extractInputValue(text, "lanIp");
  const lanNetmask = extractInputValue(text, "lanNetmask");
  const dhcpStart = extractInputValue(text, "dhcpStart");
  const dhcpEnd = extractInputValue(text, "dhcpEnd");
  const dhcpLeaseRaw = extractInputValue(text, "dhcpLease");
  const dhcpPriDns = extractInputValue(text, "dhcpPriDns");
  const dhcpSecDns = extractInputValue(text, "dhcpSecDns");

  let dhcpPoolSize = null;
  const startInt = ipv4ToInt(dhcpStart);
  const endInt = ipv4ToInt(dhcpEnd);
  if (startInt != null && endInt != null && endInt >= startInt) {
    dhcpPoolSize = endInt - startInt + 1;
  }

  return {
    lanIp: IP_RE.test(lanIp ?? "") ? lanIp : null,
    lanNetmask: IP_RE.test(lanNetmask ?? "") ? lanNetmask : null,
    dhcpStart: IP_RE.test(dhcpStart ?? "") ? dhcpStart : null,
    dhcpEnd: IP_RE.test(dhcpEnd ?? "") ? dhcpEnd : null,
    dhcpPoolSize,
    dhcpLeaseSec: dhcpLeaseRaw && /^\d+$/.test(dhcpLeaseRaw) ? Number(dhcpLeaseRaw) : null,
    dhcpPrimaryDns: dhcpPriDns || null,
    dhcpSecondaryDns: dhcpSecDns || null
  };
}

/** Parse /post-bin/getIfaceGraphXML?iface=<name> */
export function parseIfaceGraphXml(xml) {
  const text = String(xml ?? "");
  const parseBlock = (tag) => {
    const m = text.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, "i"));
    if (!m) return [];
    const points = [];
    for (const em of m[1].matchAll(/<e\s+p="(\d+)"\s+i="(\d+)"\s+o="(\d+)"\s*\/>/gi)) {
      points.push({ slot: Number(em[1]), rxBytes: Number(em[2]), txBytes: Number(em[3]) });
    }
    return points;
  };

  const minutes = parseBlock("minutes");
  const hours = parseBlock("hours");

  const recent15 = minutes.slice(-15);
  const peakMinuteRxMbps =
    minutes.length > 0
      ? Math.round((Math.max(...minutes.map((p) => p.rxBytes)) * 8) / 60 / 1_000_000 * 100) / 100
      : null;
  const peakMinuteTxMbps =
    minutes.length > 0
      ? Math.round((Math.max(...minutes.map((p) => p.txBytes)) * 8) / 60 / 1_000_000 * 100) / 100
      : null;
  const avg15mRxMbps =
    recent15.length > 0
      ? Math.round(((recent15.reduce((s, p) => s + p.rxBytes, 0) / recent15.length) * 8) / 60 / 1_000_000 * 100) / 100
      : null;
  const avg15mTxMbps =
    recent15.length > 0
      ? Math.round(((recent15.reduce((s, p) => s + p.txBytes, 0) / recent15.length) * 8) / 60 / 1_000_000 * 100) / 100
      : null;
  const lastHourTotalMb =
    minutes.length > 0
      ? Math.round((minutes.reduce((s, p) => s + p.rxBytes + p.txBytes, 0) / (1024 * 1024)) * 10) / 10
      : null;
  const last24hTotalGb =
    hours.length > 0
      ? Math.round((hours.reduce((s, p) => s + p.rxBytes + p.txBytes, 0) / (1024 * 1024 * 1024)) * 100) / 100
      : null;

  return {
    minuteSamples: minutes.length,
    hourSamples: hours.length,
    avg15mRxMbps,
    avg15mTxMbps,
    peakMinuteRxMbps,
    peakMinuteTxMbps,
    lastHourTotalMb,
    last24hTotalGb
  };
}

/** Parse /post-bin/showSysLog text for WAN flaps, multiwan triggers, and errors. */
export function parseSyslogSummary(rawText) {
  const lines = String(rawText ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let multiwanTriggers = 0;
  let linkDownEvents = 0;
  let linkUpEvents = 0;
  let dhcpErrors = 0;
  const recentEvents = [];

  for (const line of lines) {
    if (/multiwan_exe|gateway update:/i.test(line)) {
      if (/multiwan_exe/i.test(line)) multiwanTriggers++;
    }
    if (/Link is Down/i.test(line)) {
      linkDownEvents++;
      if (recentEvents.length < 10) recentEvents.push(line.slice(0, 180));
    } else if (/Link is Up/i.test(line)) {
      linkUpEvents++;
    } else if (/dhcp.*(?:exhaust|no free leases|error|fail)/i.test(line)) {
      dhcpErrors++;
      if (recentEvents.length < 10) recentEvents.push(line.slice(0, 180));
    }
  }

  return {
    totalLines: lines.length,
    multiwanTriggers,
    linkDownEvents,
    linkUpEvents,
    dhcpErrors,
    recentEvents
  };
}

/**
 * Parse ARP table output from either:
 * - Linux router `arp` / `/proc/net/arp`: `? (192.168.100.138) at ba:11:c4:58:9d:68 [ether] on br0`
 * - Windows `arp -a`: `  192.168.100.138       ba-11-c4-58-9d-68     dynamic`
 * Returns Map<ip, mac> containing only valid unicast entries on the local subnet.
 */
export function parseArpOutput(text, subnetPrefix = null) {
  const map = new Map();
  const lines = String(text ?? "").split(/\r?\n/);

  for (const line of lines) {
    // Skip incomplete / invalid / broadcast / multicast rows
    if (/incomplete|ff[:-]ff[:-]ff[:-]ff[:-]ff[:-]ff|00[:-]00[:-]00[:-]00[:-]00[:-]00/i.test(line)) {
      continue;
    }

    // Linux arp format
    const linuxMatch = line.match(/\((\d{1,3}(?:\.\d{1,3}){3})\)\s+at\s+([0-9a-f]{2}(?::[0-9a-f]{2}){5})/i);
    if (linuxMatch) {
      const ip = linuxMatch[1];
      const mac = normalizeMac(linuxMatch[2]);
      if (mac && (!subnetPrefix || ip.startsWith(subnetPrefix)) && !isMulticastOrBroadcast(ip, mac)) {
        map.set(ip, mac);
      }
      continue;
    }

    // Windows arp -a format (dynamic or static)
    const winMatch = line.match(/^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+([0-9a-f]{2}(?:-[0-9a-f]{2}){5})\s+(dynamic|static)/i);
    if (winMatch) {
      const ip = winMatch[1];
      const mac = normalizeMac(winMatch[2]);
      if (mac && (!subnetPrefix || ip.startsWith(subnetPrefix)) && !isMulticastOrBroadcast(ip, mac)) {
        map.set(ip, mac);
      }
    }
  }

  return map;
}

function isMulticastOrBroadcast(ip, mac) {
  const parts = ip.split(".").map(Number);
  if (parts[0] >= 224 || parts[3] === 255 || parts[3] === 0) return true;
  const firstOctet = parseInt(mac.slice(0, 2), 16);
  // LSB of first octet = 1 means multicast MAC (e.g. 01:00:5E:...)
  if (Number.isFinite(firstOctet) && (firstOctet & 0x01) !== 0) return true;
  return false;
}
