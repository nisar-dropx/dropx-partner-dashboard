import { randomUUID } from "node:crypto";
import {
  physicalAuditAccess,
  physicalAuditHeader,
  capturePhysicalStock,
  getPhysicalAudit,
  recordPhysicalEvent,
} from "@/lib/ops-pulse/physical-audit-server";
import {
  stockChanges,
  stockSummary,
  validScannerBurst,
  type StockCapture,
} from "@/lib/ops-pulse/physical-audit-policy";
export const dynamic = "force-dynamic";
export const maxDuration = 180;
const uuid = (v: unknown) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    String(v),
  );
export async function GET(request: Request) {
  try {
    const access = await physicalAuditAccess();
    const url = new URL(request.url),
      id = url.searchParams.get("id");
    if (id) {
      if (!uuid(id)) throw Error("Invalid audit.");
      return Response.json(await getPhysicalAudit(id, access), {
        headers: { "cache-control": "no-store" },
      });
    }
    const allowed = access.stations.map((s) => s.locationId);
    if (!allowed.length) return Response.json({ audits: [] });
    const q = await access.db
      .from("ops_physical_audits")
      .select(
        "id,station_code,created_at,created_by_name,status,source_at,completed_at",
      )
      .eq("company_id", access.auth.companyId!)
      .in("location_id", allowed)
      .order("created_at", { ascending: false })
      .limit(100);
    if (q.error) throw Error(q.error.message);
    return Response.json({ audits: q.data });
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : "Unable to load audit." },
      { status: 400 },
    );
  }
}
export async function POST(request: Request) {
  try {
    const input = await request.json();
    const access = await physicalAuditAccess(true, input.action !== "scan");
    if (input.action === "start") {
      const station = access.stations.find((s) => s.code === input.station);
      if (!station) throw Error("Station outside your access.");
      if (!uuid(input.id)) throw Error("Invalid audit request.");
      const prior = await access.db
        .from("ops_physical_audits")
        .select("id")
        .eq("company_id", access.auth.companyId!)
        .eq("location_id", station.locationId)
        .eq("status", "scanning")
        .maybeSingle();
      if (prior.error) throw Error(prior.error.message);
      if (prior.data)
        return Response.json(await getPhysicalAudit(prior.data.id, access));
      const capture = await capturePhysicalStock(station.code);
      const blockers = capture.rows.filter((r) => r.kind !== "expected");
      if (blockers.length)
        return Response.json(
          {
            error:
              "Close route returns and resolve source conflicts before starting this physical audit.",
            preflight: capture,
          },
          { status: 409 },
        );
      const saved = await access.db
        .from("ops_physical_audits")
        .insert({
          id: input.id,
          company_id: access.auth.companyId,
          location_id: station.locationId,
          station_code: station.code,
          created_by: access.auth.userId,
          created_by_name:
            access.auth.fullName || access.auth.email || "Auditor",
          source_at: capture.capturedAt,
          baseline: capture,
        });
      if (saved.error)
        throw Error(
          saved.error.code === "23505"
            ? "An audit has just started for this station. Refresh to open it."
            : saved.error.message,
        );
      return Response.json(await getPhysicalAudit(input.id, access));
    }
    if (!uuid(input.id)) throw Error("Invalid audit.");
    if (input.action === "scan") {
      const header = await physicalAuditHeader(input.id, access);
      if (
        header.created_by !== access.auth.userId ||
        header.status !== "scanning"
      )
        throw Error("Only the auditor can scan into an open audit.");
      if (
        !uuid(input.eventId) ||
        typeof input.tid !== "string" ||
        !Array.isArray(input.gaps) ||
        !validScannerBurst(input.tid, input.gaps)
      )
        throw Error(
          "Use the barcode scanner. Typed or pasted IDs are not accepted.",
        );
      const event = await recordPhysicalEvent(
        access,
        input.id,
        input.eventId,
        "scan",
        input.tid,
        {
          input: "keyboard_scanner",
          device: String(input.device || "").slice(0, 80),
          durationMs: input.gaps.reduce((a: number, b: number) => a + b, 0),
        },
      );
      return Response.json({ event });
    }
    const current = await getPhysicalAudit(input.id, access);
    if (!current.canEdit)
      throw Error("Only the auditor can update an open audit.");
    if (input.action === "check") {
      const capture = await capturePhysicalStock(current.audit.station_code);
      const changes = stockChanges(current.items, capture.rows);
      await recordPhysicalEvent(access, input.id, randomUUID(), "check", null, {
        capture,
        changes,
      });
      return Response.json(await getPhysicalAudit(input.id, access));
    }
    if (input.action === "complete" || input.action === "cancel") {
      const remarks = String(input.remarks || "")
        .trim()
        .slice(0, 2000);
      if (!remarks) throw Error("Add a short closing remark.");
      const scans = current.events.filter((e) => e.kind === "scan"),
        summary = stockSummary(current.items, scans),
        lastCheck = current.events.filter((e) => e.kind === "check").at(-1);
      if (input.action === "complete") {
        if (
          !lastCheck ||
          Date.now() - Date.parse(lastCheck.created_at) > 180000
        )
          throw Error("Recheck station shipments before completing.");
        const capture = lastCheck.data.capture as StockCapture;
        if (capture.rows.some((r) => r.kind !== "expected"))
          throw Error(
            "Open routes or source conflicts remain. Resolve them and recheck.",
          );
      }
      await recordPhysicalEvent(
        access,
        input.id,
        randomUUID(),
        input.action,
        null,
        {
          remarks,
          summary,
          labels: current.events.filter((e) => e.kind === "label").length,
          changes: lastCheck?.data.changes || null,
          result:
            summary.missing.length ||
            summary.extra.length ||
            current.events.some((e) => e.kind === "label")
              ? "discrepancies"
              : "matched",
        },
        current.events.length,
      );
      return Response.json(await getPhysicalAudit(input.id, access));
    }
    throw Error("Unsupported audit action.");
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : "Audit action failed." },
      { status: 400 },
    );
  }
}
