/** Pick in-stock rows that should already have been removed from the expiration dashboard. */

const NA_DAY = /^(0001|9999)-/;

export function istDate(ms = Date.now()) {
  return new Date(ms + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

export function istClock(ms = Date.now()) {
  const d = new Date(ms + 5.5 * 3600 * 1000);
  return {
    date: d.toISOString().slice(0, 10),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
  };
}

function firstRealStamp(map) {
  const stamps = Object.keys(map ?? {}).filter((stamp) => stamp && !NA_DAY.test(stamp.slice(0, 10)));
  stamps.sort();
  return stamps[0] ?? null;
}

function qtyFromMap(map, stamp, fallback) {
  if (stamp && map && map[stamp] != null) return Number(map[stamp]);
  return Number(fallback ?? 0);
}

function cleanTitle(title) {
  return String(title ?? "")
    .replace(/^"+|"+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function binAgeDays(age) {
  const n = Number(age);
  if (!Number.isFinite(n)) return "";
  return String(Math.round(n));
}

/**
 * A row is due when Expiration date or Shrink date is today or earlier in IST.
 * N/A dates (0001-01-01) and FOH bins are excluded, matching the dashboard filters.
 */
export function overdueExpiryRows(items, asOfMs = Date.now()) {
  const today = istDate(asOfMs);
  const rows = [];
  for (const item of items ?? []) {
    const qtyTotal = Number(item?.newTotalQuantity ?? 0);
    if (!(qtyTotal > 0)) continue;
    const bin = String(item?.locationId ?? "");
    if (/FOH/i.test(bin)) continue;
    const expiration = firstRealStamp(item?.expirationQuantityMap);
    const shrink = firstRealStamp(item?.shrinkDateMap);
    const expDay = expiration?.slice(0, 10) ?? "";
    const shrinkDay = shrink?.slice(0, 10) ?? "";
    const expDue = Boolean(expDay && expDay <= today);
    const shrinkDue = Boolean(shrinkDay && shrinkDay <= today);
    if (!expDue && !shrinkDue) continue;
    const qty = Math.max(
      qtyFromMap(item.expirationQuantityMap, expiration, 0),
      qtyFromMap(item.shrinkDateMap, shrink, 0),
      qtyTotal,
    );
    if (!(qty > 0)) continue;
    rows.push({
      bin: bin.replace(/^Bin:/i, ""),
      product: cleanTitle(item.productTitle),
      container: item.lotContainerCode ? String(item.lotContainerCode) : "—",
      expiration: expiration ?? "—",
      shrink: shrink ?? "—",
      quantity: qty,
      unit: item.unit || "unit",
      asin: item.asin || "",
      fnsku: item.fcsku || item.fnsku || item.asin || "",
      binAge: binAgeDays(item.ageInDays),
    });
  }
  rows.sort((a, b) => a.bin.localeCompare(b.bin) || a.product.localeCompare(b.product));
  return rows;
}

export function pageRows(rows, pageSize = 10) {
  const pages = [];
  for (let i = 0; i < rows.length; i += pageSize) pages.push(rows.slice(i, i + pageSize));
  return pages.length ? pages : [[]];
}
