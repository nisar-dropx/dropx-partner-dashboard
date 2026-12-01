import {
  physicalAuditAccess,
  getPhysicalAudit,
} from "@/lib/ops-pulse/physical-audit-server";
import {
  auditOversight,
  auditEvidenceReusable,
} from "@/lib/ops-pulse/physical-audit-policy";
import { auditToken } from "@/lib/ops-pulse/physical-audit-privacy";
import {
  auditShipments,
  readAuditEvidence,
  captureAuditEvidence,
} from "@/lib/ops-pulse/physical-audit-evidence";
export const dynamic = "force-dynamic";
export const maxDuration = 180;
async function handle(request: Request, write: boolean) {
  try {
    const url = new URL(request.url),
      input = write
        ? await request.json()
        : Object.fromEntries(url.searchParams);
    const access = await physicalAuditAccess(false),
      view = await getPhysicalAudit(String(input.id || ""), access);
    const full =
      auditOversight(access.auth) || view.audit.status === "completed";
    const items = auditShipments(view);
    if (input.tid) {
      const physicallyScanned = view.events.some(e => e.kind === "scan" && e.tracking_id === input.tid);
      if (!full && !physicallyScanned)
        return Response.json(
          {
            error: "Detailed expected shipments unlock after audit completion.",
          },
          { status: 403 },
        );
      if (!items.some((r) => r.tid === input.tid))
        throw Error("Shipment outside this audit.");
      const saved = (await readAuditEvidence(view, access, [input.tid]))[0];
      return Response.json(
        auditEvidenceReusable(saved, Date.now(), view.audit.status !== "completed")
          ? saved.data
          : await captureAuditEvidence(view, access, input.tid),
        { headers: { "cache-control": "no-store" } },
      );
    }
    if (write) {
      if (!full) return Response.json({ error: "Bulk details unlock after audit completion." }, { status: 403 });
      const offset = Number(input.offset);
      if (!Number.isInteger(offset) || offset < 0)
        throw Error("Invalid evidence page.");
      // Two concurrent lookups; resumable pages avoid long exports blocking scanning or OpsPulse.
      const batch = items.slice(offset, offset + 2);
      const evidence = await readAuditEvidence(
        view,
        access,
        batch.map((r) => r.tid),
      );
      await Promise.all(
        batch.map((r) =>
          auditEvidenceReusable(evidence.find((e) => e.tracking_id === r.tid), Date.now(), view.audit.status !== "completed")
            ? Promise.resolve()
            : captureAuditEvidence(view, access, r.tid),
        ),
      );
      return Response.json({
        next: offset + batch.length,
        total: items.length,
        done: offset + batch.length >= items.length,
      });
    }
    const evidence = await readAuditEvidence(view, access);
    return Response.json(
      {
        total: items.length,
        loaded: evidence.length,
        facts: Object.fromEntries(
          evidence.map((e) => [
            full ? e.tracking_id : auditToken(view.audit.id, e.tracking_id),
            {
              ageBucket: e.data.ageBucket,
              ageDays: e.data.ageDays,
              inductedAt: e.data.inductedAt,
              stationReceivedAt: e.data.stationReceivedAt,
              status: e.data.status,
            },
          ]),
        ),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : "Evidence unavailable." },
      { status: 400 },
    );
  }
}
export const GET = (r: Request) => handle(r, false);
export const POST = (r: Request) => handle(r, true);
