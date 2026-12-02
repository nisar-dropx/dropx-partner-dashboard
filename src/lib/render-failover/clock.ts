// Time helpers. Render bills bandwidth per UTC calendar month; the operator's night is IST.
// IST has no daylight saving, so a fixed +05:30 offset is exact and needs no Intl lookups.

const IST_OFFSET_MS = 330 * 60_000;

function pad(value: number) {
  return String(value).padStart(2, "0");
}

export function istShift(date: Date) {
  return new Date(date.getTime() + IST_OFFSET_MS);
}

/** IST calendar date, e.g. "2026-12-03". It names the "night" a 01:00-03:00 window belongs to. */
export function istDateKey(date: Date) {
  const ist = istShift(date);
  return `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())}`;
}

export function istHour(date: Date) {
  return istShift(date).getUTCHours();
}

/** True when `date` falls inside [startHour, endHour) IST. The window may not wrap past midnight. */
export function inIstWindow(date: Date, startHour: number, endHour: number) {
  const hour = istHour(date);
  return hour >= startHour && hour < endHour;
}

/** Render's billing month: "2026-12". */
export function utcMonthKey(date: Date) {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}`;
}

export function utcMonthStart(date: Date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

export function utcNextMonthStart(date: Date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
}
