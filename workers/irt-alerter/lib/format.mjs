/** Display formatting. All times are IST. */

const IST_OFFSET_MS = 330 * 60_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function fmtInt(n) {
  return Number(n ?? 0).toLocaleString("en-IN");
}

/** 1 decimal percent of part/whole; "0.0%" when whole is 0. */
export function fmtPct(part, whole) {
  if (!whole) return "0.0%";
  return `${((part / whole) * 100).toFixed(1)}%`;
}

export function pctValue(part, whole) {
  return whole ? (part / whole) * 100 : 0;
}

function istParts(ms) {
  const d = new Date(ms + IST_OFFSET_MS);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() };
}

const pad2 = (n) => String(n).padStart(2, "0");

/** "03 Dec 2026" */
export function fmtIstDateLong(ms) {
  const p = istParts(ms);
  return `${pad2(p.d)} ${MONTHS[p.mo]} ${p.y}`;
}

/** "06:30 AM" */
export function fmtIstClock(ms) {
  const p = istParts(ms);
  const ap = p.h >= 12 ? "PM" : "AM";
  const h = p.h % 12 || 12;
  return `${pad2(h)}:${pad2(p.mi)} ${ap}`;
}

/** "4:10 AM IST" */
export function fmtIstArrival(ms) {
  if (ms == null) return "-";
  const p = istParts(ms);
  const ap = p.h >= 12 ? "PM" : "AM";
  return `${p.h % 12 || 12}:${pad2(p.mi)} ${ap} IST`;
}

/** 125 -> "2h 05m", 45 -> "45m" */
export function fmtDuration(totalMin) {
  const m = Math.max(0, Math.round(totalMin));
  const h = Math.floor(m / 60);
  const r = m % 60;
  return h ? `${h}h ${pad2(r)}m` : `${r}m`;
}

/** "HCI2_TCD4_1960c1d6-716e-..." -> "HCI2_TCD4_1960c1d6" */
export function shortRef(ref) {
  const parts = String(ref ?? "").split("_");
  if (parts.length < 3) return String(ref ?? "").slice(0, 20);
  return `${parts[0]}_${parts[1]}_${parts.slice(2).join("_").split("-")[0]}`;
}

export function plural(n, one, many = `${one}s`) {
  return n === 1 ? one : many;
}

/** "Dark Store · Chennai · 03 Dec 2026 · 06:30 AM" (city omitted when unknown). */
export function subtitleLine(city, ms) {
  return ["Dark Store", city, fmtIstDateLong(ms), fmtIstClock(ms)].filter(Boolean).join(" \u00b7 ");
}

/** "2026-12-02" -> "02 Dec 2026" (input is already an IST calendar date). */
export function fmtDateStr(d) {
  const [y, m, day] = String(d).split("-");
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m) - 1];
  return mon ? `${day} ${mon} ${y}` : String(d);
}
