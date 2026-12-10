/**
 * Device classifier & DHCP + ARP live presence merger for dark store LANs.
 *
 * Categories:
 * - infrastructure: Wi-Fi APs (EAP225/Omada/UniFi), store desktops (DropX-*, DESKTOP-*), printers/CCTV/biometrics
 * - work_scanner:   Warehouse handheld barcode scanners (Point Mobile PM86, Zebra TC*, Honeywell EDA*, etc.)
 * - personal_device: Smartphones / tablets (OPPO, OnePlus, Redmi, Realme, Vivo V2xxx, iQOO I2xxx, Moto, Samsung, iPhone, etc.)
 * - unknown:        Unidentified devices (frequently Android/iOS phones with blank hostname + randomized MAC)
 */

import { normalizeMac } from "./nj1600g-parser.mjs";

const INFRA_OUI_VENDORS = new Map([
  ["98:BA:5F", "TP-Link AP"],
  ["AC:A7:F1", "TP-Link AP"],
  ["BC:07:1D", "TP-Link AP"],
  ["8C:90:2D", "TP-Link AP"],
  ["FC:23:CD", "Store IoT/Camera"]
]);

const SCANNER_OUI_VENDORS = new Map([
  ["64:CB:A3", "Point Mobile Scanner"],
  ["00:A0:F8", "Zebra Scanner"],
  ["AC:3F:A4", "Zebra Scanner"],
  ["00:17:23", "Honeywell Scanner"]
]);

const INFRA_HOST_PATTERNS = [
  /^EAP\d+/i,
  /^Omada/i,
  /^UAP[-_]/i,
  /^UniFi/i,
  /^DropX[-_]/i,
  /^DESKTOP-[A-Z0-9]+$/i,
  /^(?:HYD|BLR|DEL|MAA|BOM|PUN|CCU|AMD|JAI|COK|TCD|TTG)\d+-[A-Z0-9]+$/i,
  /^virgo-[0-9a-f]+$/i,
  /^(?:Zebra|ZTC|TSC|EPSON|Brother|Canon|HP|Hikvision|CPPLUS|Dahua|eSSL|ZKTeco)/i
];

const SCANNER_HOST_PATTERNS = [
  /^PM(?:45|66|67|75|80|84|85|86|90|95)\b/i,
  /^(?:TC21|TC26|TC51|TC52|TC56|TC57|MC33|MC93|ET51|EDA51|EDA52|CT40|CT45|CT60)\b/i,
  /^HONEYWELL/i,
  /^UROVO/i
];

const PERSONAL_HOST_PATTERNS = [
  /^OPPO/i,
  /^OnePlus/i,
  /^Redmi/i,
  /^Xiaomi/i,
  /^Mi[-_]/i,
  /^POCO/i,
  /^realme/i,
  /^NARZO/i,
  /^vivo/i,
  /^V2\d{3}$/i,   // Vivo model codes (V2043, V2222, V2336, V2415, V2553, ...)
  /^I2\d{3}$/i,   // iQOO model codes (I2401, I2501, ...)
  /^moto/i,
  /^motorola/i,
  /^Galaxy/i,
  /^SM-[A-Z0-9]+/i,
  /^iPhone/i,
  /^iPad/i,
  /^Pixel/i,
  /^Nothing[-_ ]?Phone/i,
  /^Infinix/i,
  /^TECNO/i,
  /^itel/i,
  /^Lava/i,
  /^Nokia/i,
  /^Honor/i,
  /^Huawei/i,
  /^Android[-_]/i,
  /^Samsung/i,
  /^CPH\d{4}$/i,  // OPPO model codes
  /^RMX\d{4}$/i,  // Realme model codes
  /^M2\d{3}[A-Z0-9]+$/i // Xiaomi model codes
];

/** RFC 7042 locally-administered bit (bit 1 of first octet) -> Android/iOS Private Wi-Fi MAC randomization. */
export function isRandomizedMac(mac) {
  const norm = normalizeMac(mac);
  if (!norm) return false;
  const firstOctet = parseInt(norm.slice(0, 2), 16);
  if (!Number.isFinite(firstOctet)) return false;
  return (firstOctet & 0x02) !== 0 && (firstOctet & 0x01) === 0;
}

export function macOui(mac) {
  const norm = normalizeMac(mac);
  return norm ? norm.slice(0, 8) : null;
}

export function classifyDevice({ hostname, mac, allowlist = [] }) {
  const host = String(hostname ?? "").trim();
  const normMac = normalizeMac(mac);
  const oui = macOui(normMac);
  const randomized = isRandomizedMac(normMac);

  // 1. Explicit allowlist overrides (MAC or hostname prefix)
  for (const rule of allowlist) {
    if (!rule) continue;
    const ruleMac = rule.mac ? normalizeMac(rule.mac) : null;
    if (ruleMac && normMac && ruleMac === normMac) {
      return {
        category: rule.category || "infrastructure",
        reason: `allowlist:${rule.label || ruleMac}`,
        vendorHint: rule.label || null,
        isRandomizedMac: randomized
      };
    }
    if (rule.hostnamePrefix && host && host.toLowerCase().startsWith(String(rule.hostnamePrefix).toLowerCase())) {
      return {
        category: rule.category || "infrastructure",
        reason: `allowlist:${rule.label || rule.hostnamePrefix}`,
        vendorHint: rule.label || null,
        isRandomizedMac: randomized
      };
    }
  }

  // 2. Work scanners (hostname or scanner OUI)
  if (host && SCANNER_HOST_PATTERNS.some((re) => re.test(host))) {
    return {
      category: "work_scanner",
      reason: "scanner_hostname",
      vendorHint: (oui && SCANNER_OUI_VENDORS.get(oui)) || "Warehouse Scanner",
      isRandomizedMac: randomized
    };
  }
  if (oui && SCANNER_OUI_VENDORS.has(oui)) {
    return {
      category: "work_scanner",
      reason: "scanner_oui",
      vendorHint: SCANNER_OUI_VENDORS.get(oui),
      isRandomizedMac: randomized
    };
  }

  // 3. Store infrastructure (APs, store PCs, CCTV, printers)
  if (host && INFRA_HOST_PATTERNS.some((re) => re.test(host))) {
    return {
      category: "infrastructure",
      reason: "infra_hostname",
      vendorHint: (oui && INFRA_OUI_VENDORS.get(oui)) || null,
      isRandomizedMac: randomized
    };
  }
  if (oui && INFRA_OUI_VENDORS.has(oui)) {
    return {
      category: "infrastructure",
      reason: "infra_oui",
      vendorHint: INFRA_OUI_VENDORS.get(oui),
      isRandomizedMac: randomized
    };
  }

  // 4. Personal mobile devices
  if (host && PERSONAL_HOST_PATTERNS.some((re) => re.test(host))) {
    return {
      category: "personal_device",
      reason: "personal_hostname",
      vendorHint: randomized ? "Private/Randomized MAC" : null,
      isRandomizedMac: randomized
    };
  }

  // 5. Unknown (often smartphones with blank hostname + randomized MAC)
  return {
    category: "unknown",
    reason: randomized ? "randomized_mac_unknown" : host ? "unrecognized_hostname" : "blank_hostname",
    vendorHint: randomized ? "Private/Randomized MAC" : null,
    isRandomizedMac: randomized
  };
}

/**
 * Merge DHCP leases and live ARP table into a deduplicated device inventory.
 * - Deduplicates by MAC (prefers live ARP entry, then longest remaining lease).
 * - Includes ARP-only static-IP devices (excluding the router gateway IP itself).
 * - Determines `presenceMethod`:
 *     "arp_verified" when arpMap has entries (live presence = in ARP table),
 *     "dhcp_active_fallback" when ARP wasn't collected (live presence = active non-expired DHCP lease).
 */
export function buildDeviceInventory({
  dhcpClients = [],
  arpMap = null,
  gatewayIp = null,
  localIp = null,
  localMac = null,
  allowlist = []
}) {
  const hasArp = arpMap instanceof Map && arpMap.size > 0;
  const presenceMethod = hasArp ? "arp_verified" : "dhcp_active_fallback";

  /** @type {Map<string, any>} */
  const byKey = new Map();

  for (const c of dhcpClients) {
    // Skip blank/zero-MAC placeholder rows
    if (!c.mac) continue;
    const mac = normalizeMac(c.mac);
    if (!mac) continue;
    const arpMac = hasArp ? arpMap.get(c.ip) : null;
    const inArp = Boolean(arpMac && arpMac === mac) || Boolean(localIp && c.ip === localIp);
    const isLiveNow = hasArp ? inArp : Boolean(c.activeLease);

    const existing = byKey.get(mac);
    // Keep the better record if the same MAC has multiple lease entries
    if (existing) {
      const better =
        (isLiveNow && !existing.isLiveNow) ||
        (isLiveNow === existing.isLiveNow && (c.expiresInSec ?? -1) > (existing.expiresInSec ?? -1));
      if (!better) continue;
    }

    const cls = classifyDevice({ hostname: c.hostname, mac, allowlist });
    byKey.set(mac, {
      ip: c.ip,
      mac,
      hostname: c.hostname || null,
      category: cls.category,
      classificationReason: cls.reason,
      vendorHint: cls.vendorHint,
      isRandomizedMac: cls.isRandomizedMac,
      activeLease: Boolean(c.activeLease),
      expiresIn: c.expiresIn || null,
      expiresInSec: c.expiresInSec ?? null,
      inArp,
      isLiveNow,
      source: "dhcp"
    });
  }

  // Add ARP-only (static IP) devices not present in DHCP lease list
  if (hasArp) {
    for (const [ip, rawMac] of arpMap.entries()) {
      if (gatewayIp && ip === gatewayIp) continue;
      const mac = normalizeMac(rawMac);
      if (!mac || byKey.has(mac)) continue;
      const cls = classifyDevice({ hostname: null, mac, allowlist });
      byKey.set(mac, {
        ip,
        mac,
        hostname: null,
        category: cls.category,
        classificationReason: cls.reason,
        vendorHint: cls.vendorHint,
        isRandomizedMac: cls.isRandomizedMac,
        activeLease: false,
        expiresIn: null,
        expiresInSec: null,
        inArp: true,
        isLiveNow: true,
        source: "arp_static"
      });
    }
  }

  // Ensure the host machine running this monitor is accounted for if not already seen
  if (localIp && localMac) {
    const normLocal = normalizeMac(localMac);
    if (normLocal && !byKey.has(normLocal)) {
      byKey.set(normLocal, {
        ip: localIp,
        mac: normLocal,
        hostname: "Monitor-Host",
        category: "infrastructure",
        classificationReason: "monitor_host",
        vendorHint: "Store PC",
        isRandomizedMac: false,
        activeLease: true,
        expiresIn: null,
        expiresInSec: null,
        inArp: true,
        isLiveNow: true,
        source: "local_host"
      });
    }
  }

  const devices = [...byKey.values()].sort((a, b) => {
    // Live first, then personal/unknown first, then IP
    if (a.isLiveNow !== b.isLiveNow) return a.isLiveNow ? -1 : 1;
    const rank = { personal_device: 0, unknown: 1, work_scanner: 2, infrastructure: 3 };
    if (rank[a.category] !== rank[b.category]) return rank[a.category] - rank[b.category];
    return a.ip.localeCompare(b.ip, undefined, { numeric: true });
  });

  const liveDevices = devices.filter((d) => d.isLiveNow);
  const activeLeases = dhcpClients.filter((c) => c.activeLease);
  const expiredLeases = dhcpClients.filter((c) => !c.activeLease);

  const countByCat = (list) => ({
    total: list.length,
    infrastructure: list.filter((d) => d.category === "infrastructure").length,
    workScanners: list.filter((d) => d.category === "work_scanner").length,
    personalDevices: list.filter((d) => d.category === "personal_device").length,
    unknownDevices: list.filter((d) => d.category === "unknown").length,
    randomizedMacs: list.filter((d) => d.isRandomizedMac).length
  });

  return {
    presenceMethod,
    arpEntryCount: hasArp ? arpMap.size : 0,
    dhcpTotalRows: dhcpClients.length,
    dhcpActiveLeases: activeLeases.length,
    dhcpExpiredLeases: expiredLeases.length,
    liveCounts: countByCat(liveDevices),
    allLeaseCounts: countByCat(devices.filter((d) => d.activeLease)),
    devices
  };
}
