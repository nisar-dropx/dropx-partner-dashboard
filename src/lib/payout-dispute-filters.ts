export const DISPUTE_ACTIVE_STATUSES = ["open", "in_review", "pending_final_approval", "approved_for_processing", "processing", "processing_blocked"];
export const DISPUTE_STATUS_GROUPS: Record<string, string[] | null> = {
  mine: DISPUTE_ACTIVE_STATUSES, active: DISPUTE_ACTIVE_STATUSES,
  initial: ["open"], final: ["in_review", "pending_final_approval"],
  processing: ["approved_for_processing", "processing", "processing_blocked"],
  resolved: ["resolved"], closed: ["resolved", "rejected", "approved"], rejected: ["rejected"], approved: ["approved"], all: null
};
export function disputeSelections(value: string | string[] | undefined) {
  return [...new Set((Array.isArray(value) ? value : [value ?? ""]).flatMap(v => v.split(",")).map(v => v.trim()).filter(Boolean))];
}
export function disputeStatuses(selected: readonly string[]) {
  if (selected.includes("all")) return null;
  return [...new Set(selected.flatMap(value => DISPUTE_STATUS_GROUPS[value] ?? ["__unknown_status__"]))];
}
export type DisputeFacetRow = { status: string; station: string; category: string; month: string; search: string };
export type DisputeFilterSelection = { status: string[]; station: string[]; category: string[]; month: string[] };
export function matchesDisputeFilters(row: DisputeFacetRow, selected: DisputeFilterSelection, query = "", except?: keyof DisputeFilterSelection) {
  if (query && !row.search.toLowerCase().includes(query.toLowerCase())) return false;
  for (const dimension of ["status", "station", "category", "month"] as const) {
    if (dimension === except || !selected[dimension].length) continue;
    if (dimension === "status") {
      const statuses = disputeStatuses(selected.status);
      if (statuses && !statuses.includes(row.status)) return false;
    } else if (!selected[dimension].includes(row[dimension])) return false;
  }
  return true;
}
export function disputeFilterOptions(rows: readonly DisputeFacetRow[], selected: DisputeFilterSelection, query = "") {
  const values = (dimension: keyof DisputeFilterSelection) => {
    const available = rows.filter(row => matchesDisputeFilters(row, selected, query, dimension));
    return dimension === "status"
      ? Object.keys(DISPUTE_STATUS_GROUPS).filter(group => group !== "mine" && available.some(row => !DISPUTE_STATUS_GROUPS[group] || DISPUTE_STATUS_GROUPS[group]!.includes(row.status)))
      : available.map(row => row[dimension]).filter(Boolean);
  };
  return Object.fromEntries((["status", "station", "category", "month"] as const).map(dimension => [dimension,
    [...new Set([...values(dimension), ...selected[dimension]])].sort()
  ])) as Record<keyof DisputeFilterSelection, string[]>;
}
