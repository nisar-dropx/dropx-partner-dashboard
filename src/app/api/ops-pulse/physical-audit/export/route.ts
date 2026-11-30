import * as XLSX from "xlsx";
import {
  physicalAuditAccess,
  getPhysicalAudit,
} from "@/lib/ops-pulse/physical-audit-server";
import { auditOversight } from "@/lib/ops-pulse/physical-audit-policy";
import { readAuditEvidence } from "@/lib/ops-pulse/physical-audit-evidence";
import {
  physicalAuditWorkbook,
  physicalAuditPdf,
} from "@/lib/ops-pulse/physical-audit-report";
export const dynamic = "force-dynamic";
export const maxDuration = 180;
export async function GET(request: Request) {
  try {
    const p = new URL(request.url).searchParams,
      access = await physicalAuditAccess(),
      view = await getPhysicalAudit(p.get("id") || "", access);
    if (!auditOversight(access.auth) && view.audit.status !== "completed")
      return Response.json(
        { error: "Station downloads unlock only after audit completion." },
        { status: 403 },
      );
    const format = p.get("format");
    if (!["xlsx", "pdf"].includes(format || ""))
      throw Error("Choose Excel or PDF.");
    const detailed = p.get("detailed") === "true",
      book = physicalAuditWorkbook(
        view,
        await readAuditEvidence(view, access),
        detailed,
      );
    const buffer =
      format === "pdf"
        ? await physicalAuditPdf(book, detailed)
        : XLSX.write(book, { type: "buffer", bookType: "xlsx" });
    return new Response(new Uint8Array(buffer), {
      headers: {
        "content-type":
          format === "pdf"
            ? "application/pdf"
            : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": `attachment; filename="shipment-audit-${view.audit.station_code}-${view.audit.id.slice(0, 8)}.${format}"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : "Report unavailable." },
      { status: 400 },
    );
  }
}
