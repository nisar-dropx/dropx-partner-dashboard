import "regenerator-runtime/runtime.js";
import * as XLSX from "xlsx";
import { PDFDocument, rgb, type PDFFont } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  stockSummary,
  auditCustodyStatus,
  auditCustodyGroups,
  auditCustodyReconciliation,
} from "./physical-audit-policy.ts";
import type { AuditData } from "./physical-audit-evidence";
import { auditShipments } from "./physical-audit-policy.ts";
import { auditPaymentLabel } from "./audit-scan-feedback.ts";
import {
  auditReportDays,
  auditReportTotals,
  type AuditReportRow,
} from "./physical-audit-history.ts";
const date = (v: unknown) =>
  v
    ? new Date(String(v)).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
      }) + " IST"
    : "Not verified";
export function physicalAuditWorkbook(
  view: AuditData,
  evidence: any[],
  detailed: boolean,
) {
  const events = view.events.filter((e) => e.kind === "scan"),
    scanned = new Map<string, any>();
  for (const e of events)
    if (!scanned.has(e.tracking_id)) scanned.set(e.tracking_id, e);
  const summary = stockSummary(view.items, events),
    facts = new Map(evidence.map((e) => [e.tracking_id, e.data]));
  const expected = new Set(view.items.map((r) => r.tid)),
    extra = new Set(summary.extra);
  const capture =
    view.events.filter((e) => e.kind === "check").at(-1)?.data?.capture ||
    view.audit.baseline;
  const capturedAt = capture?.capturedAt || view.audit.source_at;
  const custody = auditCustodyGroups(capture?.rows || [], capturedAt);
  const reconciled = auditCustodyReconciliation(view);
  const custodyByTid = new Map(reconciled.rows.map(r=>[r.tid,r]));
  const rows = auditShipments(view).map((r) => {
    const e = scanned.get(r.tid),
      f = facts.get(r.tid);
    return {
      "Tracking ID": r.tid,
      Result: expected.has(r.tid)
        ? e
          ? "Matched"
          : "Unscanned"
        : extra.has(r.tid)
          ? "Extra"
          : auditCustodyStatus(r, capturedAt).label,
      "Source status": r.state,
      "Shipment type": r.shipmentType || f?.shipOption || "Not supplied",
      "Value INR": r.value ?? f?.orderAmount ?? "Unknown",
      "Payment type": auditPaymentLabel(f?.paymentMethod || r.paymentMethod),
      "SCC status": f?.packageStatus || "Not checked",
      "SCC last update": date(f?.lastUpdatedTime),
      "Inducted at": date(f?.inductedAt),
      "Station receipt": date(f?.stationReceivedAt),
      "Station age days": f?.ageDays ?? "Unverified",
      Ageing: f?.ageBucket || "Unverified",
      "Last source update": date(r.updatedAt),
      "Source associate":
        f?.driverName || r.driverName || r.driverId || "Not supplied",
      "Last scan by": r.lastScanBy || "Not supplied",
      "Physical scan at": e ? date(e.created_at) : "Not scanned",
      "Physical scanned by": e?.actor_name || "",
      "Custody reconciliation": custodyByTid.get(r.tid)?.outcome || "Not a route / RTS parcel",
      ...(detailed
        ? {
            Customer: f?.customerName || "Not supplied",
            Contents: f?.itemDescription || "Not supplied",
            "Current source status": f?.packageStatus || "Not supplied",
            "Details observed at": date(f?.observedAt),
            "History completeness":
              f?.status !== "found"
                ? "Unavailable"
                : f?.historyComplete === true
                  ? "Complete"
                  : "Not confirmed complete",
          }
        : {}),
    };
  });
  const book = XLSX.utils.book_new();
  const append = (name: string, data: any[]) => {
    const sheet = XLSX.utils.json_to_sheet(data);
    sheet["!autofilter"] = { ref: sheet["!ref"] || "A1" };
    sheet["!cols"] = Object.keys(data[0] || {}).map((k) => ({
      wch: k === "Tracking ID" ? 19 : 24,
    }));
    XLSX.utils.book_append_sheet(book, sheet, name);
  };
  append("Summary", [
    {
      Station: view.audit.station_code,
      Audit: view.audit.id,
      Status: view.audit.status,
      Auditor: view.audit.created_by_name,
      Cutoff: date(view.audit.source_at),
      Completed: date(view.audit.completed_at),
      Expected: summary.expected,
      "Available (unique scans)": summary.scanned,
      Matched: summary.matched,
      "Duplicate scans ignored": events.filter((e) => e.duplicate).length,
      Unscanned: summary.missing.length,
      Extra: summary.extra.length,
      "RTS shown by source": reconciled.sourceRts,
      "RTS physically scanned at station": reconciled.scannedRts,
      "RTS still unconfirmed at station": reconciled.remainingRts,
      "RTS scan timing / movement conflicts": reconciled.movedAfterScan,
      "RTS basis": "Physical scan reduces unconfirmed custody only; Amazon RTS is not completed by this audit.",
      "Known unscanned value INR": summary.missingValue,
      "Unknown values": summary.unknownValues,
      "Label issues": view.events.filter((e) => e.kind === "label").length,
      Findings: view.audit.completion?.remarks || "Audit in progress",
      "Evidence loaded": evidence.length,
      "Ageing basis":
        "Verified station receipt / induction; unknown history stays unverified",
    },
  ]);
  append("Shipments", rows);
  append("Extra shipments", rows.filter(r=>extra.has(r["Tracking ID"])));
  append("RTS reconciliation",reconciled.rows.filter(r=>r.wasRts || r.sourceRts).map(r=>({
    "Tracking ID":r.tid,Associate:r.item.driverName || r.item.driverId || "Not supplied",
    "Source status":r.sourceStatus,"Shown as RTS at closing":r.sourceRts ? "Yes" : "No",
    "Scan recorded at":date(r.scanAt),"Scan time basis":r.scanTimeBasis,"Physical scanned by":r.scanBy || "Not scanned",
    Result:r.outcome,"Last source movement":date(r.movementAt),
    "Still unconfirmed at station":r.sourceRts && !r.physicallyConfirmed ? "Yes" : "No",
  })));
  append(
    "Associate custody",
    custody.map((g) => ({
      Associate: g.name,
      "Amazon ID": g.driverId || "Not supplied",
      Section:
        g.category === "road"
          ? "Out on road"
          : g.category === "rts"
            ? "RTS pending"
            : "Needs verification",
      Shipments: g.rows.length,
      "Physically scanned": g.rows.filter(r=>scanned.has(r.tid)).length,
      "RTS scanned at station": g.rows.filter(r=>custodyByTid.get(r.tid)?.physicallyConfirmed).length,
      "RTS still unconfirmed": g.rows.filter(r=>{const c=custodyByTid.get(r.tid);return c?.sourceRts && !c.physicallyConfirmed;}).length,
      "Previous days": g.rows.filter((r) => r.age !== null && r.age > 0).length,
      "Date unavailable": g.rows.filter((r) => r.age === null).length,
      "Checked at": date(capturedAt),
      "Audit impact": "Advisory; not a station shortage",
    })),
  );
  append(
    "Scan trail",
    events.map((e) => ({
      "Tracking ID": e.tracking_id,
      Time: date(e.created_at),
      Auditor: e.actor_name,
      Duplicate: e.duplicate ? "Yes" : "No",
      Device: e.data.device || "",
      Event: e.id,
    })),
  );
  append(
    "Exceptions",
    view.events
      .filter((e) => e.kind === "label")
      .map((e) => ({
        Time: date(e.created_at),
        Auditor: e.actor_name,
        Note: e.data.note,
        Event: e.id,
      })),
  );
  if (detailed)
    append(
      "Source history",
      evidence.flatMap((e) =>
        (e.data.history || []).map((h: any) => ({
          "Tracking ID": e.tracking_id,
          Time: date(h.time),
          State: h.state,
          Reason: h.reasonCode || "",
          Source: h.source || "",
          Destination: h.destination || "",
          "Scan by": h.scanBy || "",
        })),
      ),
    );
  return book;
}
export function physicalAuditHistoryWorkbook(
  rows: AuditReportRow[],
  from: string,
  to: string,
) {
  const book = XLSX.utils.book_new();
  const append = (name: string, records: Record<string, unknown>[]) => {
    const sheet = XLSX.utils.json_to_sheet(records);
    sheet["!autofilter"] = { ref: sheet["!ref"] || "A1" };
    sheet["!cols"] = Object.keys(records[0] || {}).map(() => ({ wch: 24 }));
    XLSX.utils.book_append_sheet(book, sheet, name);
  };
  append("Summary", [
    {
      From: from,
      To: to,
      Timezone: "IST",
      ...auditReportTotals(rows),
      Basis:
        "Completed audits by completion day; open audits by start day. Shipment totals sum completed audits, not unique parcels across audits.",
    },
  ]);
  append("Daily", auditReportDays(rows));
  append(
    "Audits",
    rows.map((r) => ({
      "Audit ID": r.id,
      Day: r.day,
      Station: r.station,
      "Current cluster / AOM": r.cluster,
      Auditor: r.auditor,
      Status: r.status,
      Result: r.result,
      Started: date(r.createdAt),
      Completed: date(r.completedAt),
      Expected: r.expected ?? "Not completed",
      Available: r.available ?? "Not completed",
      Matched: r.matched ?? "Not completed",
      Missing: r.missing ?? "Not completed",
      Extra: r.extra ?? "Not completed",
      "Label issues": r.labels ?? "Not completed",
    })),
  );
  return book;
}
export async function physicalAuditPdf(
  book: XLSX.WorkBook,
  detailed: boolean,
  reportSheets?: string[],
) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle("Physical shipment audit");
  const fonts = new Map<string, PDFFont>();
  const script = (s: string) =>
    /[\u0D00-\u0D7F]/.test(s)
      ? "NotoSansMalayalam"
      : /[\u0C00-\u0C7F]/.test(s)
        ? "NotoSansTelugu"
        : /[\u0900-\u097F]/.test(s)
          ? "NotoSansDevanagari"
          : /[\u0B80-\u0BFF]/.test(s)
            ? "NotoSansTamil"
            : /[\u0C80-\u0CFF]/.test(s)
              ? "NotoSansKannada"
              : "NotoSans";
  const sheets = reportSheets || [
    "Summary",
    "Associate custody",
    "RTS reconciliation",
    "Extra shipments",
    "Shipments",
    ...(detailed ? ["Scan trail", "Exceptions", "Source history"] : []),
  ];
  const all = sheets.map((s) =>
    XLSX.utils.sheet_to_json<Record<string, unknown>>(book.Sheets[s]),
  );
  for (const n of new Set([
    "NotoSans",
    ...Array.from(JSON.stringify(all)).map(script),
  ]))
    fonts.set(
      n,
      await doc.embedFont(
        await readFile(
          path.join(process.cwd(), "assets/report-fonts", n + "-Regular.ttf"),
        ),
        { subset: true },
      ),
    );
  let page = doc.addPage([842, 595]),
    y = 550,
    num = 1;
  const header = () => {
    page.drawText("OpsPulse / Physical Shipment Audit", {
      x: 30,
      y: 570,
      size: 13,
      font: fonts.get("NotoSans"),
      color: rgb(0.1, 0.18, 0.29),
    });
    page.drawText(String(num), {
      x: 800,
      y: 18,
      size: 8,
      font: fonts.get("NotoSans"),
    });
  };
  header();
  const line = (value: string, size = 9) => {
    const segments: { text: string; font: PDFFont }[] = [];
    for (const c of value.replace(/[\u0000-\u001f]/g, " ")) {
      const f = fonts.get(script(c))!;
      if (segments.at(-1)?.font === f) segments[segments.length - 1].text += c;
      else segments.push({ text: c, font: f });
    }
    let x = 30;
    for (const segment of segments)
      for (const word of segment.text.split(/(\s+)/)) {
        const wordWidth = segment.font.widthOfTextAtSize(word, size);
        if (x > 30 && x + wordWidth > 812) {
          y -= 14;
          x = 30;
        }
        for (const c of word) {
          const w = segment.font.widthOfTextAtSize(c, size);
          if (x + w > 812) {
            y -= 14;
            x = 30;
          }
          if (y < 40) {
            page = doc.addPage([842, 595]);
            y = 540;
            num++;
            header();
          }
          page.drawText(c, {
            x,
            y,
            size,
            font: segment.font,
            color: rgb(0.12, 0.18, 0.28),
          });
          x += w;
        }
      }
    y -= 16;
  };
  all.forEach((rows, section) => {
    line(sheets[section], 12);
    rows.forEach((r, index) => {
      if (["Shipments", "Extra shipments"].includes(sheets[section]) && !detailed) {
        line(
          `${r["Tracking ID"]} | ${r.Result} | ${r["Source status"]} | INR ${r["Value INR"]} | ${r.Ageing} | ${r["Custody reconciliation"]}`,
        );
      } else if (sheets[section] === "RTS reconciliation" && !detailed) {
        line(`${r["Tracking ID"]} | ${r.Associate} | ${r.Result}`);
        line(`Scan: ${r["Scan recorded at"]} (${r["Scan time basis"]}) | Source: ${r["Source status"]} | Last movement: ${r["Last source movement"]}`,8);
        y-=5;
      } else {
        line(
          `${index + 1}. ` +
            Object.entries(r)
              .map(([k, v]) => `${k}: ${String(v ?? "")}`)
              .join("  |  "),
        );
        y -= 5;
      }
    });
    y -= 10;
  });
  return doc.save();
}
