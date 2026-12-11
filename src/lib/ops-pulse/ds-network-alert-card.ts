import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import satori from "satori";
import { Resvg } from "@resvg/resvg-js";
import type {
  NetworkHealthIncoming,
  NetworkIntegrityEvaluation,
  ShiftHeadcountContext
} from "@/lib/ops-pulse/ds-network-integrity";

let _fonts: { name: string; data: ArrayBuffer; weight: 400 | 700; style: "normal" }[] | null = null;
function getFonts() {
  if (_fonts) return _fonts;
  const dir = join(process.cwd(), "src/app/api/cron/dark-store-ppi");
  _fonts = [
    { name: "Inter", data: readFileSync(join(dir, "Inter-Regular.ttf")).buffer as ArrayBuffer, weight: 400, style: "normal" },
    { name: "Inter", data: readFileSync(join(dir, "Inter-Bold.ttf")).buffer as ArrayBuffer, weight: 700, style: "normal" }
  ];
  return _fonts;
}

function fmtIst(iso: string): string {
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

const txt = (s: string, style?: Record<string, unknown>) => ({
  type: "span",
  props: {
    style: { fontFamily: "Inter", fontSize: 13, color: "#1f2937", ...style },
    children: s
  }
});

/** Render a WhatsApp-ready PNG card for Dark Store Network & Load Balancer integrity alerts (same style as PPI/IRT). */
export async function renderNetworkIntegrityCardPng(input: {
  storeCode: string;
  stationName?: string | null;
  snapshot: NetworkHealthIncoming;
  evaluation: NetworkIntegrityEvaluation;
  headcount: ShiftHeadcountContext | null;
}): Promise<string | null> {
  try {
    const { storeCode, stationName, snapshot, evaluation, headcount } = input;
    const W = 820;
    const bannerBg =
      evaluation.status === "critical"
        ? "#b91c1c"
        : evaluation.status === "warning"
          ? "#b45309"
          : "#15803d";
    const statusLabel =
      evaluation.status === "critical"
        ? "CRITICAL"
        : evaluation.status === "warning"
          ? "WARNING"
          : "HEALTHY";

    const wans = (snapshot.router.network?.wans ?? []).filter(
      (w) => w.mode && w.mode.toUpperCase() !== "DISABLE"
    );
    const internetPing = snapshot.pings.find(
      (p) => (p.label === "internet" || p.target === "1.1.1.1" || p.target === "8.8.8.8") && p.reachable
    );
    const dc = evaluation.deviceCompliance;

    const kpiCard = (label: string, value: string, sub: string, tone: "ok" | "warn" | "bad" = "ok") => ({
      type: "div",
      props: {
        style: {
          display: "flex",
          flexDirection: "column",
          flex: 1,
          background: tone === "bad" ? "#fef2f2" : tone === "warn" ? "#fffbeb" : "#ffffff",
          border: `1.5px solid ${tone === "bad" ? "#fca5a5" : tone === "warn" ? "#fcd34d" : "#e5e7eb"}`,
          borderRadius: 10,
          padding: "10px 12px",
          margin: "0 4px"
        },
        children: [
          txt(label, { fontSize: 11, color: "#6b7280", marginBottom: 4 }),
          txt(value, {
            fontSize: 20,
            fontWeight: 700,
            color: tone === "bad" ? "#b91c1c" : tone === "warn" ? "#b45309" : "#111827"
          }),
          txt(sub, { fontSize: 11, color: "#4b5563", marginTop: 3 })
        ]
      }
    });

    const wanSummary = !snapshot.router.reachable
      ? "UNREACHABLE"
      : wans.length > 0
        ? `${wans.filter((w) => w.state === "UP").length}/${wans.length} UP`
        : "Gateway UP";
    const wanSub = !snapshot.router.reachable
      ? String(snapshot.router.routerUrl ?? "gateway")
      : wans.length > 0
        ? `${wans.map((w) => `${w.name}:${w.state}`).join(" · ")}${snapshot.router.loadBalance ? ` · ${snapshot.router.loadBalance.method.toUpperCase()}` : ""}`
        : `${snapshot.router.system?.model ?? "Generic Router"} · ARP + Speed`;
    const wanTone: "ok" | "warn" | "bad" =
      !snapshot.router.reachable || wans.some((w) => w.state !== "UP")
        ? "bad"
        : snapshot.router.loadBalance?.method === "failover"
          ? "warn"
          : "ok";

    const speedVal =
      snapshot.speedTest?.downloadMbps != null
        ? `${snapshot.speedTest.downloadMbps} / ${snapshot.speedTest.uploadMbps ?? "—"} M`
        : internetPing?.avgMs != null
          ? `${internetPing.avgMs} ms`
          : "Pending";
    const speedSub = [
      internetPing?.avgMs != null ? `Ping ${internetPing.avgMs}ms (${internetPing.lossPct}% loss)` : null,
      snapshot.loadTest?.bufferbloatMs != null ? `Load +${snapshot.loadTest.bufferbloatMs}ms` : null
    ]
      .filter(Boolean)
      .join(" · ") || "Waiting for speed test";
    const speedTone: "ok" | "warn" | "bad" =
      evaluation.issues.some((i) => (i.category === "speed" || i.category === "load_test") && i.severity === "critical")
        ? "bad"
        : evaluation.issues.some((i) => (i.category === "speed" || i.category === "load_test") && i.severity === "warning")
          ? "warn"
          : "ok";

    const devVal =
      dc.allowedLimit != null ? `${dc.countedDevices} / ${dc.allowedLimit}` : `${dc.liveNonInfra} client`;
    const devSub =
      dc.effectiveHeadcount != null
        ? `HC ${dc.effectiveHeadcount}+${dc.allowedBuffer} · ${dc.liveWorkScanners} scan · ${dc.livePersonalAndUnknown} phones`
        : `${dc.liveWorkScanners} scan · ${dc.livePersonalAndUnknown} phones · ${dc.liveInfrastructure} infra`;
    const devTone: "ok" | "warn" | "bad" =
      dc.personalOverBy > 0 ? "bad" : dc.overBy > 0 ? "warn" : "ok";

    const dhcp = evaluation.dhcpUtilization;
    const dhcpVal = dhcp.poolSize
      ? `${dhcp.activeLeases}/${dhcp.poolSize}`
      : dhcp.activeLeases > 0
        ? `${dhcp.activeLeases}`
        : `${dc.liveTotal}`;
    const dhcpSub = dhcp.poolSize
      ? `${dhcp.activePct ?? 0}% active · ${dhcp.expiredLeases} expired`
      : dhcp.activeLeases > 0
        ? "Active DHCP leases"
        : "Live ARP devices";
    const dhcpTone: "ok" | "warn" | "bad" =
      (dhcp.activePct ?? 0) >= 90 ? "bad" : (dhcp.activePct ?? 0) >= 75 ? "warn" : "ok";

    const topIssues = [...evaluation.issues]
      .sort((a, b) => ({ critical: 0, warning: 1, info: 2 }[a.severity] - { critical: 0, warning: 1, info: 2 }[b.severity]))
      .slice(0, 6);

    const flagged = dc.flaggedDevices.slice(0, 8);

    const layout = {
      type: "div",
      props: {
        style: {
          display: "flex",
          flexDirection: "column",
          width: W,
          background: "#f1f5f9",
          padding: 18,
          fontFamily: "Inter"
        },
        children: [
          // Header banner
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                background: bannerBg,
                borderRadius: 10,
                padding: "14px 20px",
                marginBottom: 12
              },
              children: [
                {
                  type: "div",
                  props: {
                    style: { display: "flex", flexDirection: "column" },
                    children: [
                      txt("DropX Dark Store  |  Load Balancer & Network Integrity", {
                        color: "rgba(255,255,255,0.85)",
                        fontSize: 12,
                        marginBottom: 3
                      }),
                      txt(
                        stationName && stationName !== storeCode ? `${storeCode} — ${stationName}` : storeCode,
                        { color: "#ffffff", fontWeight: 700, fontSize: 22 }
                      )
                    ]
                  }
                },
                {
                  type: "div",
                  props: {
                    style: {
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "flex-end"
                    },
                    children: [
                      txt(statusLabel, { color: "#ffffff", fontWeight: 700, fontSize: 18 }),
                      txt(`Score ${evaluation.score}/100`, { color: "rgba(255,255,255,0.9)", fontSize: 12 })
                    ]
                  }
                }
              ]
            }
          },

          // KPI row
          {
            type: "div",
            props: {
              style: { display: "flex", flexDirection: "row", margin: "0 -4px 12px -4px" },
              children: [
                kpiCard("Load Balancer / WAN", wanSummary, wanSub, wanTone),
                kpiCard("Speed / Latency", speedVal, speedSub, speedTone),
                kpiCard("Devices vs HC+5", devVal, devSub, devTone),
                kpiCard("DHCP Pool", dhcpVal, dhcpSub, dhcpTone)
              ]
            }
          },

          // Issues section
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                flexDirection: "column",
                background: "#ffffff",
                border: "1.5px solid #e5e7eb",
                borderRadius: 10,
                padding: "12px 14px",
                marginBottom: flagged.length ? 12 : 8
              },
              children: [
                txt(`Integrity Issues (${evaluation.issues.length})`, {
                  fontWeight: 700,
                  fontSize: 14,
                  color: "#111827",
                  marginBottom: 8
                }),
                ...(topIssues.length === 0
                  ? [txt("All checks passed — no issues detected.", { color: "#15803d", fontSize: 13 })]
                  : topIssues.map((iss) => ({
                      type: "div",
                      props: {
                        style: {
                          display: "flex",
                          flexDirection: "column",
                          background:
                            iss.severity === "critical"
                              ? "#fef2f2"
                              : iss.severity === "warning"
                                ? "#fffbeb"
                                : "#eff6ff",
                          borderLeft: `4px solid ${
                            iss.severity === "critical"
                              ? "#dc2626"
                              : iss.severity === "warning"
                                ? "#d97706"
                                : "#2563eb"
                          }`,
                          borderRadius: 6,
                          padding: "7px 10px",
                          marginBottom: 6
                        },
                        children: [
                          txt(
                            `[${iss.severity.toUpperCase()}] ${iss.title}${iss.metric ? ` (${iss.metric})` : ""}`,
                            { fontWeight: 700, fontSize: 12.5, color: "#111827" }
                          ),
                          txt(iss.detail.slice(0, 140), { fontSize: 11.5, color: "#374151", marginTop: 2 })
                        ]
                      }
                    })))
              ]
            }
          },

          // Flagged devices section (when over HC+5)
          ...(flagged.length > 0
            ? [
                {
                  type: "div",
                  props: {
                    style: {
                      display: "flex",
                      flexDirection: "column",
                      background: "#ffffff",
                      border: "1.5px solid #fecaca",
                      borderRadius: 10,
                      padding: "12px 14px",
                      marginBottom: 8
                    },
                    children: [
                      txt(
                        `Flagged Personal / Unknown Devices (${dc.flaggedDevices.length} total${headcount?.effectiveHeadcount != null ? ` · Shift HC ${headcount.effectiveHeadcount}` : ""})`,
                        { fontWeight: 700, fontSize: 13.5, color: "#991b1b", marginBottom: 6 }
                      ),
                      ...flagged.map((d) => ({
                        type: "div",
                        props: {
                          style: {
                            display: "flex",
                            justifyContent: "space-between",
                            borderBottom: "1px solid #f3f4f6",
                            padding: "4px 0"
                          },
                          children: [
                            txt(`${d.hostname || "(No Hostname)"}${d.isRandomizedMac ? " [RandMAC]" : ""}`, {
                              fontWeight: 700,
                              fontSize: 12,
                              color: "#111827"
                            }),
                            txt(`${d.ip}  ·  ${d.mac}`, { fontSize: 11.5, color: "#4b5563" })
                          ]
                        }
                      }))
                    ]
                  }
                }
              ]
            : []),

          // Footer
          {
            type: "div",
            props: {
              style: { display: "flex", justifyContent: "space-between", marginTop: 4 },
              children: [
                txt(
                  `Checked: ${fmtIst(snapshot.checkedAt)} IST  |  PC: ${snapshot.agentHost ?? "—"}  |  S/N: ${snapshot.router.system?.serialNumber ?? "—"}`,
                  { fontSize: 11, color: "#6b7280" }
                ),
                txt("OpsPulse → Load Balancer", { fontSize: 11, fontWeight: 700, color: "#6b7280" })
              ]
            }
          }
        ]
      }
    };

    const estH =
      180 +
      Math.max(1, topIssues.length) * 56 +
      (flagged.length > 0 ? 52 + flagged.length * 26 : 0) +
      70;

    const svg = await satori(layout as Parameters<typeof satori>[0], {
      width: W,
      height: estH,
      fonts: getFonts()
    });
    const resvg = new Resvg(svg, { fitTo: { mode: "width", value: W } });
    return Buffer.from(resvg.render().asPng()).toString("base64");
  } catch (err) {
    console.warn("[network-alert-card] PNG render failed, falling back to text:", err);
    return null;
  }
}

/** Render a crisp PNG card when ALL monitoring PCs at a store stop reporting (store offline / internet down). */
export async function renderStoreOfflineCardPng(input: {
  storeCode: string;
  stationName?: string | null;
  lastCheckedAt: string;
  silentMinutes: number;
  agents: Array<{ agentId: string; agentIp: string | null; lastSeenAt: string }>;
}): Promise<string | null> {
  try {
    const W = 780;
    const layout = {
      type: "div",
      props: {
        style: {
          display: "flex",
          flexDirection: "column",
          width: W,
          background: "#f1f5f9",
          padding: 18,
          fontFamily: "Inter"
        },
        children: [
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                background: "#991b1b",
                borderRadius: 10,
                padding: "14px 20px",
                marginBottom: 12
              },
              children: [
                {
                  type: "div",
                  props: {
                    style: { display: "flex", flexDirection: "column" },
                    children: [
                      txt("DropX Dark Store  |  Network Monitor Alert", {
                        color: "rgba(255,255,255,0.85)",
                        fontSize: 12,
                        marginBottom: 3
                      }),
                      txt(
                        input.stationName && input.stationName !== input.storeCode
                          ? `${input.storeCode} — ${input.stationName}`
                          : input.storeCode,
                        { color: "#ffffff", fontWeight: 700, fontSize: 22 }
                      )
                    ]
                  }
                },
                txt("NO DATA / OFFLINE", { color: "#fecaca", fontWeight: 700, fontSize: 16 })
              ]
            }
          },
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                flexDirection: "column",
                background: "#ffffff",
                border: "1.5px solid #fca5a5",
                borderRadius: 10,
                padding: "14px 16px",
                marginBottom: 10
              },
              children: [
                txt(`No monitor update from ${input.storeCode} Router for ${input.silentMinutes} minutes.`, {
                  fontWeight: 700,
                  fontSize: 15,
                  color: "#991b1b",
                  marginBottom: 6
                }),
                txt(
                  `Last update: ${fmtIst(input.lastCheckedAt)} IST. Check ${input.storeCode} Router power/internet or verify the background task on the store PC(s).`,
                  { fontSize: 13, color: "#374151", marginBottom: 10 }
                ),
                ...(input.agents.length > 0
                  ? [
                      txt(`Registered Store PCs (${input.agents.length}):`, {
                        fontWeight: 700,
                        fontSize: 12.5,
                        color: "#111827",
                        marginBottom: 4
                      }),
                      ...input.agents.slice(0, 5).map((a) =>
                        txt(`• ${a.agentId} (${a.agentIp ?? "—"}) — last seen ${fmtIst(a.lastSeenAt)} IST`, {
                          fontSize: 12,
                          color: "#4b5563",
                          marginBottom: 2
                        })
                      )
                    ]
                  : [])
              ]
            }
          },
          txt("OpsPulse → Dark Store Operations → Load Balancer", { fontSize: 11, color: "#6b7280" })
        ]
      }
    };

    const estH = 260 + Math.min(5, input.agents.length) * 20;
    const svg = await satori(layout as Parameters<typeof satori>[0], {
      width: W,
      height: estH,
      fonts: getFonts()
    });
    const resvg = new Resvg(svg, { fitTo: { mode: "width", value: W } });
    return Buffer.from(resvg.render().asPng()).toString("base64");
  } catch {
    return null;
  }
}
