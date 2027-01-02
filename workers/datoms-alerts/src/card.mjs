import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatDisplayTime } from "./filter.mjs";

const W = 720;
const H = 520;
const CORAL = "#e36a4a";
const INK = "#1f2937";
const MUTED = "#6b7280";
const LINE = "#f0a58a";
const FONT = "Inter";

let cachedFonts = null;

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function wrapLines(text, maxChars) {
  const words = String(text ?? "").split(/\s+/).filter(Boolean);
  if (!words.length) return ["—"];
  const lines = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > maxChars && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 4);
}

function toArrayBuffer(buf) {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

function resolveFontDir() {
  // Prefer process.cwd() paths — import.meta.url breaks once Next bundles the worker.
  const candidates = [
    join(process.cwd(), "workers", "datoms-alerts", "fonts"),
    join(process.cwd(), "src", "app", "api", "cron", "datoms-alerts"),
    join(process.cwd(), "src", "app", "api", "cron", "dark-store-ppi"),
    join(dirname(fileURLToPath(import.meta.url)), "..", "fonts"),
    join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "src", "app", "api", "cron", "dark-store-ppi")
  ];
  for (const dir of candidates) {
    try {
      readFileSync(join(dir, "Inter-Regular.ttf"));
      readFileSync(join(dir, "Inter-Bold.ttf"));
      return dir;
    } catch {
      /* try next */
    }
  }
  throw new Error("Datoms alert card fonts missing (Inter-Regular.ttf / Inter-Bold.ttf)");
}

function loadSatoriFonts() {
  if (cachedFonts) return cachedFonts;
  const dir = resolveFontDir();
  const regular = readFileSync(join(dir, "Inter-Regular.ttf"));
  const bold = readFileSync(join(dir, "Inter-Bold.ttf"));
  cachedFonts = [
    { name: FONT, data: toArrayBuffer(regular), weight: 400, style: "normal" },
    { name: FONT, data: toArrayBuffer(bold), weight: 700, style: "normal" }
  ];
  return cachedFonts;
}

function cardFields(alert) {
  return {
    title: String(alert.title || `${alert.level || ""} Alert`).trim() || "Alert",
    when: formatDisplayTime(alert.generatedAt),
    site: String(alert.station || alert.siteName || "—").trim() || "—",
    asset: String(alert.asset || "—").trim() || "—",
    roomType: String(alert.roomType || "—").trim() || "—",
    alertLines: wrapLines(alert.alertText || "—", 48)
  };
}

function row(label, value, valueColor) {
  return {
    type: "div",
    props: {
      style: {
        display: "flex",
        flexDirection: "row",
        justifyContent: "center",
        alignItems: "flex-start",
        width: "100%",
        marginTop: 18
      },
      children: [
        {
          type: "div",
          props: {
            style: {
              display: "flex",
              flexDirection: "row",
              flexWrap: "wrap",
              justifyContent: "center",
              maxWidth: 620,
              fontSize: 22,
              lineHeight: 1.35
            },
            children: [
              {
                type: "span",
                props: {
                  style: { fontFamily: FONT, fontSize: 22, color: MUTED, fontWeight: 400 },
                  children: `${label} : `
                }
              },
              {
                type: "span",
                props: {
                  style: { fontFamily: FONT, fontSize: 22, color: valueColor, fontWeight: 700 },
                  children: value
                }
              }
            ]
          }
        }
      ]
    }
  };
}

/**
 * Human-readable SVG kept for DB / dry-run. WhatsApp PNG uses satori (below).
 */
export function renderAlertCardSvg(alert) {
  const { title, when, site, asset, roomType, alertLines } = cardFields(alert);
  const alertBody = alertLines
    .map((line, i) => {
      const y = 330 + i * 28;
      if (i === 0) {
        return `<text x="360" y="${y}" text-anchor="middle" font-family="${FONT}" font-size="22">
    <tspan fill="${MUTED}">Alert : </tspan><tspan fill="${CORAL}" font-weight="700">${esc(line)}</tspan>
  </text>`;
      }
      return `<text x="360" y="${y}" text-anchor="middle" fill="${CORAL}" font-family="${FONT}" font-size="22" font-weight="700">${esc(line)}</text>`;
    })
    .join("\n  ");

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="#ffffff"/>
  <text x="360" y="78" text-anchor="middle" fill="${INK}" font-family="${FONT}" font-size="34" font-weight="700">${esc(title)}</text>
  <text x="360" y="118" text-anchor="middle" fill="${MUTED}" font-family="${FONT}" font-size="20">${esc(when)}</text>
  <line x1="80" y1="148" x2="640" y2="148" stroke="${LINE}" stroke-width="3"/>
  <text x="360" y="200" text-anchor="middle" font-family="${FONT}" font-size="22">
    <tspan fill="${MUTED}">Site : </tspan><tspan fill="${INK}" font-weight="700">${esc(site)}</tspan>
  </text>
  <text x="360" y="242" text-anchor="middle" font-family="${FONT}" font-size="22">
    <tspan fill="${MUTED}">Asset : </tspan><tspan fill="${INK}" font-weight="700">${esc(asset)}</tspan>
  </text>
  <text x="360" y="284" text-anchor="middle" font-family="${FONT}" font-size="22">
    <tspan fill="${MUTED}">Room Type : </tspan><tspan fill="${CORAL}" font-weight="700">${esc(roomType)}</tspan>
  </text>
  ${alertBody}
</svg>`;
}

/**
 * Rasterize via satori → Resvg (same path as site-summary WA cards).
 * Satori turns text into paths, so Vercel does not need system fonts for Resvg.
 * Do not fall back to sharp: it also drops text and sends a blank divider card.
 */
async function loadResvg() {
  try {
    const native = await import("@resvg/resvg-js");
    if (native?.Resvg) return native.Resvg;
    if (native?.default?.Resvg) return native.default.Resvg;
  } catch {
    /* Cloudflare cannot load the native .node binary. */
  }
  // Keep the Cloudflare wasm renderer out of the Next/Vercel module graph.
  const { loadWasmResvg } = await import(/* webpackIgnore: true */ "./resvg-wasm.mjs");
  return loadWasmResvg();
}

export async function renderAlertCardPng(alert) {
  const { default: satori } = await import("satori");
  const Resvg = await loadResvg();
  const fonts = loadSatoriFonts();
  const { title, when, site, asset, roomType, alertLines } = cardFields(alert);

  // Multi-line alert: first line inline with label, wrap rest as centered rows.
  const alertBlock =
    alertLines.length <= 1
      ? row("Alert", alertLines[0] || "—", CORAL)
      : {
          type: "div",
          props: {
            style: {
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              width: "100%",
              marginTop: 18
            },
            children: [
              {
                type: "div",
                props: {
                  style: {
                    display: "flex",
                    flexDirection: "row",
                    flexWrap: "wrap",
                    justifyContent: "center",
                    maxWidth: 620,
                    fontSize: 22
                  },
                  children: [
                    {
                      type: "span",
                      props: {
                        style: { fontFamily: FONT, fontSize: 22, color: MUTED, fontWeight: 400 },
                        children: "Alert : "
                      }
                    },
                    {
                      type: "span",
                      props: {
                        style: { fontFamily: FONT, fontSize: 22, color: CORAL, fontWeight: 700 },
                        children: alertLines[0]
                      }
                    }
                  ]
                }
              },
              ...alertLines.slice(1).map((line) => ({
                type: "div",
                props: {
                  style: {
                    display: "flex",
                    justifyContent: "center",
                    width: "100%",
                    marginTop: 4
                  },
                  children: [
                    {
                      type: "span",
                      props: {
                        style: { fontFamily: FONT, fontSize: 22, color: CORAL, fontWeight: 700 },
                        children: line
                      }
                    }
                  ]
                }
              }))
            ]
          }
        };

  const element = {
    type: "div",
    props: {
      style: {
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        width: W,
        height: H,
        background: "#ffffff",
        padding: "48px 40px 40px",
        fontFamily: FONT
      },
      children: [
        {
          type: "div",
          props: {
            style: {
              display: "flex",
              justifyContent: "center",
              width: "100%",
              fontSize: 34,
              fontWeight: 700,
              color: INK,
              textAlign: "center",
              lineHeight: 1.2
            },
            children: title
          }
        },
        {
          type: "div",
          props: {
            style: {
              display: "flex",
              justifyContent: "center",
              width: "100%",
              marginTop: 12,
              fontSize: 20,
              color: MUTED
            },
            children: when
          }
        },
        {
          type: "div",
          props: {
            style: {
              display: "flex",
              width: 560,
              height: 3,
              background: LINE,
              marginTop: 24,
              marginBottom: 8
            },
            children: ""
          }
        },
        row("Site", site, INK),
        row("Asset", asset, INK),
        row("Room Type", roomType, CORAL),
        alertBlock
      ]
    }
  };

  const svg = await satori(element, { width: W, height: H, fonts });
  const resvg = new Resvg(svg, { fitTo: { mode: "width", value: W } });
  return Buffer.from(resvg.render().asPng());
}
