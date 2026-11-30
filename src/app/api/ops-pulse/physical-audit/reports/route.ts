import * as XLSX from "xlsx";
import {
  loadPhysicalAuditReports,
  parseAuditReportFilters,
} from "@/lib/ops-pulse/physical-audit-history-server";
import { auditReportFilter } from "@/lib/ops-pulse/physical-audit-history";
import {
  physicalAuditHistoryWorkbook,
  physicalAuditPdf,
} from "@/lib/ops-pulse/physical-audit-report";
export const dynamic = "force-dynamic";
export const maxDuration = 180;
const error = (e: unknown) =>
  Response.json(
    { error: e instanceof Error ? e.message : "Audit reports unavailable." },
    { status: 400, headers: { "cache-control": "no-store" } },
  );
export async function GET(request: Request) {
  try {
    const p = new URL(request.url).searchParams;
    return Response.json(
      await loadPhysicalAuditReports(p.get("from") || "", p.get("to") || ""),
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (e) {
    return error(e);
  }
}
export async function POST(request: Request) {
  try {
    const input = await request.json();
    if (!["xlsx", "pdf"].includes(input.format))
      throw Error("Choose Excel or PDF.");
    const data = await loadPhysicalAuditReports(
      String(input.from || ""),
      String(input.to || ""),
    );
    const rows = auditReportFilter(
      data.rows,
      parseAuditReportFilters(input.filters),
    );
    if (!rows.length) throw Error("No audits match these filters.");
    if (rows.some((r) => !r.canExport))
      return Response.json(
        {
          error:
            "For station access, choose Completed audits before downloading.",
        },
        { status: 403 },
      );
    const book = physicalAuditHistoryWorkbook(rows, input.from, input.to);
    const buffer =
      input.format === "pdf"
        ? await physicalAuditPdf(book, true, ["Summary", "Daily", "Audits"])
        : XLSX.write(book, { type: "buffer", bookType: "xlsx" });
    return new Response(new Uint8Array(buffer), {
      headers: {
        "content-type":
          input.format === "pdf"
            ? "application/pdf"
            : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": `attachment; filename="shipment-audit-reports-${input.from}-${input.to}.${input.format}"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (e) {
    return error(e);
  }
}
