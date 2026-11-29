import type { BoardShareCell, BoardShareTable } from "./station-board-share.ts";

export type HfrRow = {
  stationCode: string;
  trackingId: string;
  driverId: string;
  driverName: string;
  status: string;
  edd: string;
};

export type HfrLevel = "station" | "associate" | "shipment";

const cell = (text: string, bold = false): BoardShareCell => ({ text, bold, align: "left" });
const number = (n: number): BoardShareCell => ({ text: String(n), align: "right" });

export function hfrTotals(rows: HfrRow[]) {
  return { count: rows.length, stations: new Set(rows.map((r) => r.stationCode)).size };
}

export function hfrTable(rows: HfrRow[], level: HfrLevel): BoardShareTable {
  if (level === "shipment") {
    return {
      title: "Hold for Redelivery · Shipments",
      subtitle: "",
      headers: ["Station", "DA's Name", "Shipment ID", "Status", "Promised EDD"],
      rows: rows.map((r) => [
        cell(r.stationCode),
        cell(r.driverName || r.driverId || "Unassigned"),
        cell(r.trackingId),
        cell(r.status || "Received (DS -> Customer)"),
        cell(r.edd || "—"),
      ]),
    };
  }
  const groups = new Map<string, HfrRow[]>();
  for (const row of rows) {
    const key = level === "station"
      ? row.stationCode
      : `${row.stationCode}\t${row.driverId || row.driverName || "Unassigned"}`;
    groups.set(key, [...(groups.get(key) || []), row]);
  }
  const body = [...groups.values()].map((items) => [
    cell(items[0]!.stationCode, true),
    ...(level === "associate"
      ? [cell(items[0]!.driverName || items[0]!.driverId || "Unassigned"), cell(items[0]!.driverId || "—")]
      : []),
    number(items.length),
  ]);
  if (rows.length) {
    body.push([
      cell("Grand Total", true),
      ...(level === "associate" ? [cell(""), cell("")] : []),
      number(rows.length),
    ]);
  }
  return {
    title: `Hold for Redelivery · ${level === "station" ? "Stations" : "Associates"}`,
    subtitle: "",
    headers: ["Station", ...(level === "associate" ? ["DA's Name", "DA ID"] : []), "HFR packages"],
    rows: body,
  };
}
