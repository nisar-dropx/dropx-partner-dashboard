/** Shared helpers for EOD cash reconciliation + RTS completion alerts. */

export const COD_EOD_TESTING_GROUP_JID = "120363429732355530@g.us";
export const COD_EOD_ROUTE_GRACE_MS = 60 * 60 * 1000;
export const COD_EOD_INCOMPLETE_ALERT_MS = 120 * 60 * 1000;
export const COD_EOD_STATION_DRIVER_ID = "";

export const round = (n: number) => Math.round(n * 100) / 100;

export function istDate(now = new Date()) {
  return new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10);
}

export function istClock(now = new Date()) {
  const ist = new Date(now.getTime() + 330 * 60000);
  return `${String(ist.getUTCHours()).padStart(2, "0")}:${String(ist.getUTCMinutes()).padStart(2, "0")}`;
}

export function istMinutes(now = new Date()) {
  const ist = new Date(now.getTime() + 330 * 60000);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

export function parseHhMm(value: string | null | undefined) {
  const match = String(value ?? "").trim().match(/^([01]\d|2[0-3]):([0-5]\d)/);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function moneyInr(n: number) {
  return `₹${round(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function normalizeDriverId(value: string | number | null | undefined) {
  return String(value ?? "").trim();
}

export function normalizeDriverKey(value: string | number | null | undefined) {
  return normalizeDriverId(value).toUpperCase();
}

export type CodEodTone = "clear" | "waiting" | "attention" | "unavailable";

export type CodEodDriverSnapshot = {
  driverId: string;
  driverName: string;
  expectedAmount: number;
  opsPulseStatus: "Completed" | "Pending" | "Missing" | "Other";
  sccStatus: "Cash recon" | "Pending recon" | "Missing from SCC" | "Unknown";
  routeCompletedAt: number | null;
  graceEndsAt: number | null;
};

export type CodEodAlertDecision =
  | { kind: "incomplete_entry"; due: true; reason: string }
  | { kind: "incomplete_entry"; due: false; reason: string }
  | { kind: "missing_scc"; due: true; reason: string }
  | { kind: "missing_scc"; due: false; reason: string }
  | { kind: "rts"; due: true; reason: string; pendingCount: number }
  | { kind: "rts"; due: false; reason: string; pendingCount: number; complete: boolean }
  | { kind: "certificate"; due: true; reason: string }
  | { kind: "certificate"; due: false; reason: string };
