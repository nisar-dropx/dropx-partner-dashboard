import { createHmac } from "node:crypto";
import {
  auditOversight,
  maskAuditTid,
  stationCustodyVisible,
  type StockItem,
} from "./physical-audit-policy.ts";
export function auditToken(auditId: string, tid: string) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw Error("Audit privacy key unavailable.");
  return createHmac("sha256", key)
    .update(`physical-audit:${auditId}:${tid}`)
    .digest("hex");
}
export function auditScanResponse(
  event: any,
  id: string,
  auth: Parameters<typeof auditOversight>[0],
) {
  return auditOversight(auth)
    ? event
    : {
        ...event,
        tracking_id: auditToken(id, event.tracking_id),
        displayTid: maskAuditTid(event.tracking_id),
      };
}
/** Whitelist response fields. Frozen captures and raw event payloads never leave a blind audit. */
export function auditViewResponse(
  view: {
    audit: any;
    events: any[];
    items: StockItem[];
    canEdit: boolean;
    mail?: any;
  },
  access: { auth: Parameters<typeof auditOversight>[0] },
) {
  const full = auditOversight(access.auth) || view.audit.status === "completed";
  const id = view.audit.id;
  const row = (r: StockItem) =>
    full
      ? r
      : { ...r, tid: auditToken(id, r.tid), displayTid: maskAuditTid(r.tid) };
  const changes = (c: any) =>
    c
      ? Object.fromEntries(
          ["arrived", "moved", "openRoutes", "review"].map((k) => [
            k,
            (c[k] || []).map(row),
          ]),
        )
      : null;
  const latest =
    view.events.filter((e) => e.kind === "check").at(-1)?.data.capture ||
    view.audit.baseline;
  const { baseline, ...audit } = view.audit;
  // Completion is withheld for cancellations, too: cancellation must not unlock an expected list.
  const completion = audit.completion
    ? {
        remarks: audit.completion.remarks,
        result: audit.completion.result,
        notify: audit.completion.notify,
      }
    : null;
  return {
    audit: { ...audit, completion },
    mail: view.mail,
    items: view.items.map(row),
    custody: latest.rows
      .filter((r: StockItem) => r.kind !== "expected")
      .map((r: StockItem) => stationCustodyVisible(r, latest.capturedAt || view.audit.source_at) ? r : row(r)),
    custodyCapturedAt: latest.capturedAt || view.audit.source_at,
    canEdit: view.canEdit,
    canExport: full,
    blind: !full,
    events: view.events.map((e) => ({
      id: e.id,
      kind: e.kind,
      created_at: e.created_at,
      actor_name: e.actor_name,
      duplicate: e.duplicate,
      tracking_id: e.tracking_id
        ? full
          ? e.tracking_id
          : auditToken(id, e.tracking_id)
        : null,
      displayTid: e.tracking_id
        ? full
          ? e.tracking_id
          : maskAuditTid(e.tracking_id)
        : null,
      data:
        e.kind === "check"
          ? { changes: changes(e.data.changes) }
          : e.kind === "label"
            ? { note: e.data.note }
            : {},
    })),
  };
}
