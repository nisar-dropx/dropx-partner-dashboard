/** Synthetic snapshots for unit tests (shape = scraper.mjs scrapeStore output). */
import { summarizeShipments } from "./model.mjs";

export const IST = (iso) => Date.parse(`${iso}+05:30`);

export function shipment(o = {}) {
  const received = o.received ?? 1000;
  const stow = o.stow ?? received;
  const dmg = o.dmg ?? 0;
  const short = o.short ?? 0;
  const receivedOn = o.receivedOn ?? "2026-12-03T04:10:00";
  return {
    refId: o.refId ?? `HCI2_TCD4_${Math.random().toString(16).slice(2, 10)}`,
    fc: o.fc ?? "HCI2",
    receivedOn,
    receivedAtMs: IST(receivedOn),
    receivedDate: receivedOn.slice(0, 10),
    asins: 10,
    received,
    stow,
    dmg,
    short,
    tsr: 0,
    overage: 0,
    pending: o.pending ?? received - stow - dmg - short,
    status: o.status ?? "clean",
    needsReason: o.needsReason ?? false,
    reconPct: 100,
  };
}

export function snapshot(o = {}) {
  const today = o.today ?? "2026-12-03";
  const yesterday = o.yesterday ?? "2026-12-02";
  const shipments = o.shipments ?? [];
  const days = o.days ?? [yesterday, today];
  return {
    store: o.store ?? "TCD4",
    city: o.city ?? "Chennai",
    istDate: today,
    yesterday,
    // default: data is current (data clock == wall clock); tests pass dataUntil to model a lagging IRT
    dataUntilMs: o.dataUntilMs ?? Number.MAX_SAFE_INTEGER,
    dataRefreshedAtMs: o.dataRefreshedAtMs ?? null,
    parts: [],
    errors: o.errors ?? {},
    alerts: o.alerts === undefined ? { dMinus1: null, pendingAcks: { dmg: 0, short: 0, iog: 0, total: 0 }, items: [] } : o.alerts,
    summary: o.summary ?? [],
    shipments,
    shipmentCounts: Object.fromEntries(days.map((d) => [d, summarizeShipments(shipments.filter((s) => s.receivedDate === d))])),
    shipmentsComplete: true,
    iol: o.iol === undefined ? iol() : o.iol,
  };
}

export function iol(g = { "2-7 days": 0, "7-14 days": 0, "> 14 days": 0 }, rows = {}) {
  const cells = (c) => ({ "2-7 days": 0, "7-14 days": 0, "> 14 days": 0, ...c });
  return {
    lastRefresh: "2026-12-03T05:00:00",
    isLoading: false,
    cols: [],
    rows: [
      { name: "BIN.IOL", cells: cells(rows["BIN.IOL"]) },
      { name: "TransferTote", cells: cells(rows.TransferTote) },
      { name: "DMG001", cells: cells(rows.DMG001) },
      { name: "Grand Total", cells: cells(g) },
    ],
  };
}
