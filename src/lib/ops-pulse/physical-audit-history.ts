export type AuditReportRow = {
  id: string;
  station: string;
  locationId: string;
  auditor: string;
  auditorId: string;
  clusters: string[];
  cluster: string;
  createdAt: string;
  completedAt: string | null;
  day: string;
  status: string;
  result: string;
  expected: number | null;
  available: number | null;
  matched: number | null;
  missing: number | null;
  extra: number | null;
  labels: number | null;
  canExport: boolean;
  lastScanAt?: string | null;
};
export type AuditReportFilters = {
  search: string;
  stations: string[];
  clusters: string[];
  statuses: string[];
  auditors: string[];
  results: string[];
};
export const emptyAuditReportFilters = (): AuditReportFilters => ({
  search: "",
  stations: [],
  clusters: [],
  statuses: [],
  auditors: [],
  results: [],
});
export const auditReportDay = (date: string) =>
  new Date(Date.parse(date) + 19800000).toISOString().slice(0, 10);
export function auditReportRange(from: string, to: string) {
  const valid = (d: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().slice(0, 10) === d;
  if (!valid(from) || !valid(to))
    throw Error("Choose a valid from and to date.");
  const start = Date.parse(`${from}T00:00:00+05:30`),
    end = Date.parse(`${to}T00:00:00+05:30`) + 86400000;
  if (end <= start || end - start > 366 * 86400000)
    throw Error("Choose a date range of up to 366 days.");
  return {
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
  };
}
export type AuditReportDimension = Exclude<keyof AuditReportFilters, "search">;
export function auditReportFilter(
  rows: AuditReportRow[],
  f: AuditReportFilters,
  except?: AuditReportDimension,
) {
  const term = f.search.trim().toLowerCase();
  return rows.filter(
    (r) =>
      (!term ||
        `${r.station} ${r.auditor} ${r.cluster} ${r.status} ${r.result}`
          .toLowerCase()
          .includes(term)) &&
      (except === "stations" ||
        !f.stations.length ||
        f.stations.includes(r.station)) &&
      (except === "clusters" ||
        !f.clusters.length ||
        r.clusters.some((c) => f.clusters.includes(c))) &&
      (except === "statuses" ||
        !f.statuses.length ||
        f.statuses.includes(r.status)) &&
      (except === "auditors" ||
        !f.auditors.length ||
        f.auditors.includes(r.auditorId)) &&
      (except === "results" ||
        !f.results.length ||
        f.results.includes(r.result)),
  );
}
export function auditReportTotals(rows: AuditReportRow[]) {
  const completed = rows.filter((r) => r.status === "completed");
  return {
    audits: rows.length,
    completed: completed.length,
    scanning: rows.filter((r) => r.status === "scanning").length,
    cancelled: rows.filter((r) => r.status === "cancelled").length,
    stations: new Set(rows.map((r) => r.station)).size,
    discrepancies: completed.filter((r) => r.result === "discrepancies").length,
    unverified: completed.filter(
      (r) => r.expected === null || r.available === null,
    ).length,
    expected: completed.reduce((n, r) => n + (r.expected || 0), 0),
    available: completed.reduce((n, r) => n + (r.available || 0), 0),
    missing: completed.reduce((n, r) => n + (r.missing || 0), 0),
    extra: completed.reduce((n, r) => n + (r.extra || 0), 0),
  };
}
export function auditReportDays(rows: AuditReportRow[]) {
  const days = new Map<string, AuditReportRow[]>();
  for (const row of rows)
    days.set(row.day, [...(days.get(row.day) || []), row]);
  return [...days]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([day, items]) => ({ day, ...auditReportTotals(items) }));
}
