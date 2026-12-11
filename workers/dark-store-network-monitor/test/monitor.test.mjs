import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import test from "node:test";
import {
  buildDeviceInventory,
  classifyDevice,
  isRandomizedMac
} from "../lib/device-classifier.mjs";
import { detectRouterAdapter, Nj1600gClient, parseFromHarObject } from "../lib/nj1600g-client.mjs";
import {
  parseArpOutput,
  parseDhcpClients,
  parseIfaceGraphXml,
  parseLanConfig,
  parseLoadBalance,
  parseNetworkStatus,
  parseStatistics,
  parseSyslogSummary,
  parseSystemStatus,
  parseUptimeSeconds
} from "../lib/nj1600g-parser.mjs";
import { parsePingOutput } from "../lib/network-probes.mjs";

test("parseUptimeSeconds handles days/hours/min combinations", () => {
  assert.equal(parseUptimeSeconds("16 days, 33 min"), 16 * 86400 + 33 * 60);
  assert.equal(parseUptimeSeconds("2 days, 4 hours, 10 min"), 2 * 86400 + 4 * 3600 + 10 * 60);
  assert.equal(parseUptimeSeconds("45 min"), 2700);
  assert.equal(parseUptimeSeconds(""), null);
});

test("parseSystemStatus extracts NJ1600G system info and license expiry", () => {
  const html = `
    <tr><td class="head" id="statusSysName">System Name</td><td>nj1600g</td></tr>
    <tr><td class="head" id="statusSysUpTime">System Up Time</td><td>16 days, 33 min</td></tr>
    <tr><td class="head" id="statusSoftwareVersion">Software Version</td><td>6.25.11.1</td></tr>
    <tr><td class="head" id="statussnoStat">Serial Number</td><td> TAC0526NJ67333</td></tr>
    <tr><td class="head" id="statusAmcStat">Support License</td><td>Valid till: <span style="color:green">Fri May 7 00:00:00 2027</span></td></tr>
  `;
  const nowMs = Date.parse("2026-12-10T15:00:00Z");
  const s = parseSystemStatus(html, nowMs);
  assert.equal(s.systemName, "nj1600g");
  assert.equal(s.softwareVersion, "6.25.11.1");
  assert.equal(s.serialNumber, "TAC0526NJ67333");
  assert.equal(s.uptimeSeconds, 16 * 86400 + 33 * 60);
  assert.ok(s.supportLicenseDaysLeft > 100);
});

test("parseNetworkStatus extracts WAN-1 DOWN, WAN-2 UP, active gateway, and port speeds", () => {
  const html = `
    <script>
      function showPortStatus() {
        var str = "1,100,F,WAN-1,D0:93:95:B1:BC:4F,0,100,F,LAN,D0:93:95:B1:BC:50,1,1000,F,LAN,D0:93:95:B1:BC:50,1,100,F,WAN-2,D0:93:95:B1:BC:4E,";
      }
      var tin_max_wan_ports = "2";
    </script>
    <table>
      <tr><td>WAN-1</td><td>DHCP </td><td>PUBLIC </td><td>192.168.88.2</td><td>255.255.255.0</td><td>192.168.88.1</td><td><script>var weight = "1";</script></td><td><span style="color:red;">DOWN</span></td></tr>
      <tr><td>WAN-2</td><td>DHCP </td><td>PUBLIC </td><td>192.168.1.3</td><td>255.255.255.0</td><td>192.168.1.1</td><td><script>var weight = "1";</script></td><td><span style="color:green;">UP</span></td></tr>
      <tr><td>LAN</td><td>STATIC</td><td>LOCAL</td><td>192.168.100.1</td><td>255.255.255.0</td><td></td><td></td><td><span>UP</span></td></tr>
    </table>
    <table><tr><td id="statusDefaultGW" width="50%">Default Gateway</td><td>192.168.1.1 dev wan2</td></tr></table>
  `;
  const nw = parseNetworkStatus(html);
  assert.equal(nw.wans.length, 2);
  assert.equal(nw.wans[0].name, "WAN-1");
  assert.equal(nw.wans[0].state, "DOWN");
  assert.equal(nw.wans[1].name, "WAN-2");
  assert.equal(nw.wans[1].state, "UP");
  assert.equal(nw.defaultGateway.gatewayIp, "192.168.1.1");
  assert.equal(nw.defaultGateway.iface, "wan2");
  assert.equal(nw.ports.length, 4);
  assert.equal(nw.ports[0].speedMbps, 100);
  assert.equal(nw.ports[2].speedMbps, 1000);
});

test("parseLoadBalance, parseStatistics, parseLanConfig, parseIfaceGraphXml, parseSyslogSummary", () => {
  const lb = parseLoadBalance(`var nld_lbmethod = "failover"; <input name="nldlbChecki" value="60">`);
  assert.equal(lb.method, "failover");
  assert.equal(lb.checkIntervalSec, 60);

  const stat = parseStatistics(`
    <tr><td id="statisticMMTotal">Memory total</td><td> 509476 kB</td></tr>
    <tr><td id="statisticMMLeft">Memory left</td><td> 480548 kB</td></tr>
    <script>a = ["br0 (LAN)","100","2000","50","1000"];</script>
  `);
  assert.equal(stat.memoryTotalKb, 509476);
  assert.equal(stat.memoryFreeKb, 480548);
  assert.equal(stat.memoryUsedPct, 5.7);
  assert.equal(stat.interfaces[0].rxBytes, 2000);

  const lan = parseLanConfig(`
    <input name="lanIp" value="192.168.100.1">
    <input name="dhcpStart" value="192.168.100.100">
    <input name="dhcpEnd" value="192.168.100.200">
    <input name="dhcpLease" value="86400">
  `);
  assert.equal(lan.dhcpPoolSize, 101);
  assert.equal(lan.dhcpLeaseSec, 86400);

  const graph = parseIfaceGraphXml(`<graphs><minutes><e p="1" i="6000000" o="3000000"/></minutes><hours><e p="1" i="1073741824" o="0"/></hours></graphs>`);
  assert.equal(graph.peakMinuteRxMbps, 0.8);
  assert.equal(graph.last24hTotalGb, 1);

  const syslog = parseSyslogSummary(`
    Dec 10 19:37:18 nj1600g user.info : nld: calling multiwan_exe
    Dec 10 19:37:18 nj1600g kern.info kernel: eth2.3: Link is Down
    Dec 10 19:37:20 nj1600g kern.info kernel: eth2.3: Link is Up - 1Gbps/Full
  `);
  assert.equal(syslog.multiwanTriggers, 1);
  assert.equal(syslog.linkDownEvents, 1);
  assert.equal(syslog.linkUpEvents, 1);
});

test("parseDhcpClients handles unclosed NJ1600G table cells & expired/zero MAC leases", () => {
  const html = `
    <tr><td>OPPO-K14x-5G    </td><td>BA:11:C4:58:9D:68</td><td>192.168.100.138</td><td>15:50:42
    <tr><td>                </td><td>00:00:00:00:00:00</td><td>192.168.100.167</td><td>00:00:00
    <tr><td>PM86            </td><td>64:CB:A3:F8:17:72</td><td>192.168.100.100</td><td>23:35:49
    <tr><td>Redmi-15-5G     </td><td>6A:F8:92:E4:50:26</td><td>192.168.100.175</td><td>00:00:00
  `;
  const clients = parseDhcpClients(html);
  assert.equal(clients.length, 4);
  assert.equal(clients[0].activeLease, true);
  assert.equal(clients[0].hostname, "OPPO-K14x-5G");
  assert.equal(clients[1].activeLease, false);
  assert.equal(clients[1].mac, null);
  assert.equal(clients[2].activeLease, true);
  assert.equal(clients[3].activeLease, false);
});

test("parseArpOutput parses both Linux router ARP and Windows arp -a, filtering broadcast/multicast", () => {
  const mixed = `
    ? (192.168.100.138) at ba:11:c4:58:9d:68 [ether] on br0
    ? (192.168.100.140) at <incomplete> on br0
      192.168.100.100       64-cb-a3-f8-17-72     dynamic
      192.168.100.255       ff-ff-ff-ff-ff-ff     static
      224.0.0.22            01-00-5e-00-00-16     static
  `;
  const map = parseArpOutput(mixed, "192.168.100.");
  assert.equal(map.size, 2);
  assert.equal(map.get("192.168.100.138"), "BA:11:C4:58:9D:68");
  assert.equal(map.get("192.168.100.100"), "64:CB:A3:F8:17:72");
});

test("device classifier distinguishes infra, scanners, personal phones, unknown & randomized MACs", () => {
  assert.equal(isRandomizedMac("BA:11:C4:58:9D:68"), true);
  assert.equal(isRandomizedMac("64:CB:A3:F8:17:72"), false);

  assert.equal(classifyDevice({ hostname: "EAP225-AC-A7-F1-E7-", mac: "AC:A7:F1:E7:50:08" }).category, "infrastructure");
  assert.equal(classifyDevice({ hostname: "DropX-2-Office", mac: "08:F9:7E:2A:33:13" }).category, "infrastructure");
  assert.equal(classifyDevice({ hostname: "PM86", mac: "64:CB:A3:F8:17:72" }).category, "work_scanner");
  assert.equal(classifyDevice({ hostname: "V2553", mac: "56:DD:BB:DC:83:C2" }).category, "personal_device");
  assert.equal(classifyDevice({ hostname: "OPPO-K14x-5G", mac: "BA:11:C4:58:9D:68" }).category, "personal_device");
  assert.equal(classifyDevice({ hostname: "", mac: "72:12:11:FB:5B:C8" }).category, "unknown");
  assert.equal(
    classifyDevice({
      hostname: "CustomPrinter",
      mac: "AA:BB:CC:DD:EE:FF",
      allowlist: [{ mac: "aa:bb:cc:dd:ee:ff", category: "infrastructure", label: "Label Printer" }]
    }).category,
    "infrastructure"
  );
});

test("buildDeviceInventory deduplicates MACs, prefers ARP live presence, and includes static ARP devices", () => {
  const arp = new Map([
    ["192.168.100.138", "BA:11:C4:58:9D:68"],
    ["192.168.100.50", "11:22:33:44:55:66"], // static IP not in DHCP
    ["192.168.100.1", "D0:93:95:B1:BC:50"]   // gateway should be excluded
  ]);
  const inv = buildDeviceInventory({
    dhcpClients: [
      { hostname: "OPPO-K14x-5G", mac: "BA:11:C4:58:9D:68", ip: "192.168.100.138", expiresIn: "15:00:00", expiresInSec: 54000, activeLease: true },
      { hostname: "OPPO-K14x-5G", mac: "BA:11:C4:58:9D:68", ip: "192.168.100.199", expiresIn: "01:00:00", expiresInSec: 3600, activeLease: true },
      { hostname: "OnePlus-12R", mac: "72:4C:60:F3:A9:42", ip: "192.168.100.126", expiresIn: "17:00:00", expiresInSec: 61200, activeLease: true }
    ],
    arpMap: arp,
    gatewayIp: "192.168.100.1"
  });
  assert.equal(inv.presenceMethod, "arp_verified");
  // OnePlus-12R is NOT in ARP -> marked offline even though its 24h DHCP lease is still active!
  assert.equal(inv.liveCounts.total, 2);
  assert.equal(inv.liveCounts.personalDevices, 1);
  assert.equal(inv.liveCounts.unknownDevices, 1);
  assert.equal(inv.devices.filter((d) => d.mac === "BA:11:C4:58:9D:68").length, 1);
});

test("parsePingOutput parses Windows ping output with RTT and jitter", () => {
  const winOut = `
    Pinging 1.1.1.1 with 32 bytes of data:
    Reply from 1.1.1.1: bytes=32 time=10ms TTL=56
    Reply from 1.1.1.1: bytes=32 time=14ms TTL=56
    Reply from 1.1.1.1: bytes=32 time=12ms TTL=56
    Request timed out.
    Packets: Sent = 4, Received = 3, Lost = 1 (25% loss),
  `;
  const res = parsePingOutput(winOut, 4);
  assert.equal(res.reachable, true);
  assert.equal(res.received, 3);
  assert.equal(res.lossPct, 25);
  assert.equal(res.avgMs, 12);
  assert.equal(res.jitterMs, 3);
});

test("parseFromHarObject handles real 192.168.100.1.har if present on machine", () => {
  const harPath = "C:\\Users\\johna\\Downloads\\192.168.100.1.har";
  if (!fs.existsSync(harPath)) return;
  const har = JSON.parse(fs.readFileSync(harPath, "utf8"));
  const data = parseFromHarObject(har);
  assert.equal(data.reachable, true);
  assert.equal(data.system.serialNumber, "TAC0526NJ67333");
  assert.equal(data.network.wans[0].state, "DOWN");
  assert.equal(data.network.wans[1].state, "UP");
  assert.equal(data.loadBalance.method, "failover");
  assert.equal(data.lanConfig.dhcpPoolSize, 101);
  assert.equal(data.dhcpClients.length, 83);
});

test("detectRouterAdapter sends Basic auth credentials and distinguishes NJ1600G vs generic router", async () => {
  const expectedAuth = `Basic ${Buffer.from("admin:admin99").toString("base64")}`;
  let mode = "nj_auth_ok";

  const server = http.createServer((req, res) => {
    if (mode === "nj_auth_ok") {
      if (req.headers.authorization !== expectedAuth) {
        res.writeHead(401, { "WWW-Authenticate": 'Basic realm="Router"' });
        res.end("Unauthorized");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html><body>System Status - NJ1600G</body></html>");
      return;
    }
    if (mode === "nj_wrong_pass") {
      res.writeHead(401, { Server: "klone/2.4.0", "WWW-Authenticate": 'Basic realm="nj1600g"' });
      res.end("Unauthorized");
      return;
    }
    // Generic router (e.g. TP-Link / MikroTik) returns 404 on /status.kl1
    res.writeHead(404, { Server: "TP-Link HTTP" });
    res.end("Not Found");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    // 1. Authenticated with default creds -> detects NJ1600G even with generic realm
    assert.equal(await detectRouterAdapter(baseUrl, 2000, { username: "admin", password: "admin99" }), "nj1600g");
    // 2. Wrong password on NJ1600G -> still detected as NJ1600G via klone/realm header so auth failure is reported
    mode = "nj_wrong_pass";
    assert.equal(await detectRouterAdapter(baseUrl, 2000, { username: "admin", password: "wrong" }), "nj1600g");
    // 3. Non-NJ1600G router -> falls back cleanly to generic mode
    mode = "generic";
    assert.equal(await detectRouterAdapter(baseUrl, 2000, { username: "admin", password: "admin99" }), "generic");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Nj1600gClient handles 2-step 401 Set-Cookie + Basic Auth handshake", async () => {
  const expectedAuth = `Basic ${Buffer.from("admin:admin99").toString("base64")}`;
  const server = http.createServer((req, res) => {
    const cookie = String(req.headers.cookie ?? "");
    if (!cookie.includes("brgw1_test=tok123")) {
      res.writeHead(401, {
        "Set-Cookie": "brgw1_test=tok123; path=/; HttpOnly",
        "WWW-Authenticate": 'Basic realm="NJ1600G"'
      });
      res.end("Login Required");
      return;
    }
    if (req.headers.authorization !== expectedAuth) {
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="NJ1600G"' });
      res.end("Bad credentials");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html", Server: "klone/2.4.0" });
    res.end("<html><body>NJ1600G OK</body></html>");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const client = new Nj1600gClient({ baseUrl, username: "admin", password: "admin99", timeoutMs: 2000 });
    const html = await client.requestText("/dynamic/tblshoot/status.kl1");
    assert.ok(html.includes("NJ1600G OK"));
    // Second request reuses stored session cookie immediately
    const html2 = await client.requestText("/dynamic/tblshoot/nwstatus.kl1");
    assert.ok(html2.includes("NJ1600G OK"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
