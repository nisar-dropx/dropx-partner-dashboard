import { randomUUID } from "node:crypto";
import { sealAuditPreflight, openAuditPreflight } from "@/lib/ops-pulse/audit-preflight-ticket";
import { saveAuditScanBatch } from "@/lib/ops-pulse/audit-scan-batch";
import {
  physicalAuditAccess,
  physicalAuditHeader,
  capturePhysicalStock,
  getPhysicalAudit,
  recordPhysicalEvent,
  auditViewResponse,
  auditScanResponse,
} from "@/lib/ops-pulse/physical-audit-server";
import {
  stockChanges,
  stockSummary,
  validScannerBurst,
  auditFinding,
  auditOversight,
  maskAuditTid,
  stationCustodyVisible,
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
      return Response.json(
        auditViewResponse(await getPhysicalAudit(id, access), access),
        {
          headers: { "cache-control": "no-store" },
        },
      );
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
    const active = await access.db
      .from("ops_physical_audits")
      .select(
        "id,station_code,created_at,created_by_name,status,source_at,completed_at",
      )
      .eq("company_id", access.auth.companyId!)
      .in("location_id", allowed)
      .eq("status", "scanning")
      .limit(1000);
    if (active.error) throw Error(active.error.message);
    return Response.json(
      {
        audits: [
          ...new Map(
            [...(q.data || []), ...(active.data || [])].map((a) => [a.id, a]),
          ).values(),
        ],
      },
      { headers: { "cache-control": "no-store" } },
    );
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
    const access = await physicalAuditAccess(true, !["scan","scan-batch"].includes(input.action));
    if (input.action === "inspect" || input.action === "start") {
      const station = access.stations.find((s) => s.code === input.station);
      if (!station) throw Error("Station outside your access.");
      if (!uuid(input.id)) throw Error("Invalid audit request.");
      const preflightScope = {company:access.auth.companyId!,actor:access.auth.userId,location:station.locationId,station:station.code};
      const preflightSecret = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
      if (input.action === "inspect") {
        const capture = await capturePhysicalStock(station.code);
        const full = auditOversight(access.auth);
        return Response.json({
          preflightTicket: sealAuditPreflight(capture,preflightScope,preflightSecret),
          preflight: {
            ...capture,
            rows: capture.rows.map((r, index) =>
              full || stationCustodyVisible(r, capture.capturedAt)
                ? r
                : {
                    ...r,
                    tid: `preflight-${index}`,
                    displayTid: maskAuditTid(r.tid),
                  },
            ),
          },
          blind: !full,
        });
      }
      const prior = await access.db
        .from("ops_physical_audits")
        .select("id")
        .eq("company_id", access.auth.companyId!)
        .eq("location_id", station.locationId)
        .eq("status", "scanning")
        .maybeSingle();
      if (prior.error) throw Error(prior.error.message);
      if (prior.data)
        return Response.json(
          auditViewResponse(
            await getPhysicalAudit(prior.data.id, access),
            access,
          ),
        );
      const capture = openAuditPreflight(input.preflightTicket,preflightScope,preflightSecret) || await capturePhysicalStock(station.code);
      const saved = await access.db.from("ops_physical_audits").insert({
        id: input.id,
        company_id: access.auth.companyId,
        location_id: station.locationId,
        station_code: station.code,
        created_by: access.auth.userId,
        created_by_name: access.auth.fullName || access.auth.email || "Auditor",
        source_at: capture.capturedAt,
        baseline: capture,
      });
      if (saved.error)
        throw Error(
          saved.error.code === "23505"
            ? "An audit has just started for this station. Refresh to open it."
            : saved.error.message,
        );
      return Response.json(
        auditViewResponse(await getPhysicalAudit(input.id, access), access),
      );
    }
    if (!uuid(input.id)) throw Error("Invalid audit.");
    if (input.action === "import-batch") {
      const header = await physicalAuditHeader(input.id, access);
      if (header.created_by !== access.auth.userId)
        throw Error("Only the auditor can import into an open audit.");
      if (header.status !== "scanning")
        throw Error("This audit is closed. Import is not allowed.");
      const tids: unknown[] = Array.isArray(input.tids) ? input.tids : [];
      if (!tids.length || tids.length > 2000)
        throw Error("Send between 1 and 2000 tracking IDs per import.");
      const valid = tids.filter(
        (t): t is string =>
          typeof t === "string" && /^[A-Z0-9][A-Z0-9_-]{3,79}$/.test(t),
      );
      if (valid.length !== tids.length)
        throw Error("One or more tracking IDs are invalid.");
      // Parallelise within each chunk of 20 to stay within connection limits.
      for (let i = 0; i < valid.length; i += 20) {
        await Promise.all(
          valid.slice(i, i + 20).map((tid) =>
            recordPhysicalEvent(
              access,
              header.id,
              randomUUID(),
              "scan",
              tid,
              { input: "excel_import", device: "excel_import", scannedAt: null },
            ),
          ),
        );
      }
      return Response.json(
        auditViewResponse(await getPhysicalAudit(input.id, access), access),
      );
    }
    if (input.action === "scan" || input.action === "scan-batch") {
      const header = await physicalAuditHeader(input.id, access);
      if (header.created_by !== access.auth.userId)
        throw Error("Only the auditor can scan into an open audit.");
      const tasks = input.action === "scan" ? [input] : input.scans;
      if(!Array.isArray(tasks)||!tasks.length||tasks.length>20)throw Error("Invalid scan batch.");
      for(const input of tasks) if (
        !uuid(input.eventId) ||
        typeof input.tid !== "string" ||
        !Array.isArray(input.gaps) ||
        !validScannerBurst(input.tid, input.gaps)
      )
        throw Error(
          "Use the barcode scanner. Typed or pasted IDs are not accepted.",
        );
      const save = async (input: any) => {
      // A lost response can be retried after another tab closes the audit.
      // Return only that exact saved event; never insert into a closed audit.
      if (header.status !== "scanning") {
        const saved = await access.db.from("ops_physical_audit_events")
          .select("*").eq("company_id", access.auth.companyId!).eq("audit_id", input.id)
          .eq("id", input.eventId).eq("actor_id", access.auth.userId).eq("kind", "scan").eq("tracking_id", input.tid).maybeSingle();
        if (saved.error) throw Error("Could not verify the saved scan. Retry.");
        if (saved.data) return auditScanResponse(saved.data, header.id, access.auth);
        throw Error("This audit is closed. The queued scan was not added.");
      }
      const event = await recordPhysicalEvent(
        access,
        header.id,
        input.eventId,
        "scan",
        input.tid,
        {
          input: "keyboard_scanner",
          device: String(input.device || "").slice(0, 80),
          durationMs: input.gaps.reduce((a: number, b: number) => a + b, 0),
          // Preserve offline capture time separately from server acknowledgement.
          // Invalid device clocks do not reject a valid scan; custody stays conservative.
          scannedAt: typeof input.scannedAt === "string" && Number.isFinite(Date.parse(input.scannedAt)) &&
            Date.parse(input.scannedAt) >= Date.parse(header.created_at) && Date.parse(input.scannedAt) <= Date.now() + 5000
            ? new Date(input.scannedAt).toISOString() : null,
        },
      );
      return auditScanResponse(event, header.id, access.auth);
      };
      // Scope is taken from the authorized header, never a nested client task.
      const scopedTasks = tasks.map((task:any)=>({...task,id:header.id}));
      if(input.action==='scan')return Response.json({event:await save(scopedTasks[0])});
      return Response.json({results:await saveAuditScanBatch(scopedTasks,save)});
    }
    const current = await getPhysicalAudit(input.id, access);
    if (input.action === "retry-mail") {
      if (
        current.audit.status !== "completed" ||
        (current.audit.created_by !== access.auth.userId &&
          !auditOversight(access.auth))
      )
        throw Error("Notification retry is unavailable.");
      const { deliverPhysicalAuditMail } =
        await import("@/lib/ops-pulse/physical-audit-mail");
      await deliverPhysicalAuditMail(input.id, access.auth.companyId!);
      return Response.json(
        auditViewResponse(await getPhysicalAudit(input.id, access), access),
      );
    }
    if (!current.canEdit)
      throw Error("Only the auditor can update an open audit.");
    if (input.action === "check") {
      const capture = await capturePhysicalStock(current.audit.station_code);
      const changes = stockChanges(current.items, capture.rows);
      await recordPhysicalEvent(access, input.id, randomUUID(), "check", null, {
        capture,
        changes,
      });
      return Response.json(
        auditViewResponse(await getPhysicalAudit(input.id, access), access),
      );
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
        if (
          lastCheck.data.capture.rows.some((r: any) => r.kind === "review") &&
          input.acknowledgeCustody !== true
        )
          throw Error(
            "Acknowledge the source conflicts before closing with exceptions.",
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
          notify: input.action === "complete" && input.notify === true,
          custodyAcknowledged: input.acknowledgeCustody === true,
          result: auditFinding(
            summary,
            current.events.filter((e) => e.kind === "label").length,
            lastCheck?.data.changes || {
              arrived: [],
              moved: [],
              openRoutes: [],
              review: [],
            },
          ),
        },
        current.events.length,
      );
      // The transaction queued exactly one email. A failed send does not undo a completed audit.
      if (input.action === "complete" && input.notify === true) {
        const { deliverPhysicalAuditMail } =
          await import("@/lib/ops-pulse/physical-audit-mail");
        await deliverPhysicalAuditMail(input.id, access.auth.companyId!);
      }
      return Response.json(
        auditViewResponse(await getPhysicalAudit(input.id, access), access),
      );
    }
    throw Error("Unsupported audit action.");
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : "Audit action failed." },
      { status: 400 },
    );
  }
}
