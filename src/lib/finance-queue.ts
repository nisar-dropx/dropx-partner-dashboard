export const queues = {
  mine: "Needs my approval", other: "Other reviews", details: "Awaiting details",
  ready: "Ready to pay", processing: "Processing", history: "History"
};
export type Queue = keyof typeof queues;

type Row = {
  review?: { canApprove: boolean; approved: boolean; block: string | null };
  can_bank_export?: boolean;
};

export function financeQueue(row: Row, state: string, edit: boolean): Queue {
  if (state === "processed") return "history";
  if (state === "processing") return "processing";
  if (!row.review || row.review.block) return "other";
  if (row.review.approved) return "ready";
  // Partial credits must be reconciled individually before another bank file.
  if (state === "partial payment") return "other";
  return edit && row.can_bank_export && row.review.canApprove ? "mine" : "other";
}

export function selectedForApproval<T extends { id: string; review?: { token: string } }>(
  visible: T[], selected: Record<string,string>
) {
  return visible.filter(row => row.review?.token && row.review.token === selected[row.id]);
}
