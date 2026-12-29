import { inboundServingStation } from "@/lib/inbound-serving-station";
import { amazonProductionCounts } from "@/lib/amazon-production-counts";
import { mapWithConcurrency } from "@/lib/bounded-concurrency";
export const dynamic = "force-dynamic";
export const maxDuration = 800;

import crypto from "crypto";
import * as XLSX from "xlsx";
import { getAuthorization, hasPermission, type AuthorizationContext } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import { directPayAttendanceUnit, directPayForDay } from "@/lib/direct-workforce-pay";
import {
  FLIPKART_PICKUPSHEET,
  FLIPKART_RUNSHEET,
  parseFlipkartProductionMatrix
} from "@/lib/flipkart-production-import";
import { getServiceAuthorization, ServiceAuthError } from "@/lib/service-auth";
import { loadCodLocations, locationModelName, providerName } from "@/lib/ops-pulse/cod";
import { operatingModeForLocation } from "@/lib/ops-pulse/operating-context";
import {
  parseStoreHealthScorecardPdf,
  STORE_HEALTH_PARSER_VERSION,
  storeHealthValuesJson
} from "@/lib/ops-pulse/store-health-scorecard";
import { readAllRows } from "@/lib/supabase-pagination";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { workforcePaymentMonthStart, type WorkforcePaymentPolicy } from "@/lib/workforce-payment-policy";
import type { WorkforceProductionThresholdInput } from "@/lib/workforce-production-threshold";
import {
  aggregateShipmentDeliveriesByWorkforceDay,
  shipmentAttendanceRecord,
  workforceAttendanceCaptureSettingForDate,
  type WorkforceAttendanceCaptureSetting
} from "@/lib/workforce-attendance-capture";
import {
  buildReportImportAttendanceByWorkforceDate,
  canonicalWorkforceForMapping,
  createReportImportWorkforceIndex,
  reportImportMappingIdentityGroups,
  reportImportMappingMatchesShipment,
  reportImportMappingStatus,
  selectReportImportMapping,
  type ReportImportAttendanceRow,
  type ReportImportMappingIdentity,
  type ReportImportProviderMappingIdentity,
  type ReportImportWorkforceIdentity
} from "./report-import-attendance";
import {
  allocateReportImportProductionThresholds,
  mergeReportImportShipmentMonthRows,
  reportImportCalendarMonthEnd,
  reportImportShipmentMonthKey,
  retainRowsOutsideReportImportReplacement,
  type ReportImportReplacementScope
} from "./report-import-production-threshold";
import {
  assignedCountProvided,
  mergeAssignedOnReimport,
  parseOptionalAssignedCount
} from "@/lib/shipment-assigned-count";

type SourceType = string;
type CoreSourceType = "amazon_shipments" | "flipkart_production" | "iocl_fuel" | "bpcl_fuel" | "cashbook";
type SheetRow = Array<string | number | boolean | null | undefined>;
type RawRecord = Record<string, string>;
type NormalizedImport = {
  amount?: number;
  externalWorkerId?: string;
  normalizedData: Record<string, unknown>;
  shipmentCount?: number;
  stationCode?: string;
  workDate?: string;
};

type CpsBreakupRow = {
  amount: number;
  company_id: string;
  count: number;
  cps: number;
  head: string;
  notes: string | null;
  source: string;
  station_code: string;
  sub_head: string;
  work_date: string;
};

type ParsedImportRow = {
  duplicateScope: "existing" | "file" | null;
  hash: string;
  isDuplicate: boolean;
  issue: string | null;
  normalized: NormalizedImport | null;
  raw: RawRecord;
  rowNumber: number;
  status: "Imported" | "Skipped";
};

type DeliveredShipmentFact = {
  actual_weight_kg: number | null;
  city: string | null;
  company_id: string;
  cubic_volume_cm3: number | null;
  driver_id: string;
  driver_name: string | null;
  final_state: string;
  height_cm: number | null;
  last_scan_status: string | null;
  last_updated_at: string;
  length_cm: number | null;
  package_count: number;
  postal_code: string;
  raw_payload: RawRecord;
  source_batch_id: string;
  station_code: string;
  tracking_id: string;
  updated_at: string;
  width_cm: number | null;
  work_date: string;
};

type InboundShipmentFact = {
  actual_weight_kg: number | null;
  city: string | null;
  company_id: string;
  cubic_volume_cm3: number | null;
  expected_arrival_date: string;
  height_cm: number | null;
  length_cm: number | null;
  package_count: number;
  postal_code: string;
  raw_payload: RawRecord;
  shipment_state: string | null;
  snapshot_at: string | null;
  source_batch_id: string;
  station_code: string;
  tracking_id: string;
  updated_at: string;
  width_cm: number | null;
};

const sourceLabels: Record<SourceType, string> = {
  amazon_shipments: "Amazon shipment count",
  amazon_hawkeye_daily: "Amazon Hawkeye daily",
  bpcl_fuel: "BPCL fuel",
  cashbook: "Cashbook",
  flipkart_production: "Flipkart production",
  iocl_fuel: "IOC fuel",
  edsp_sls_scorecard: "EDSP SLS scorecard",
  daily_edsp_metrics: "Daily EDSP metrics",
  qc_store_health_daily: "Store Health scorecard"
};
const HASH_LOOKUP_CHUNK_SIZE = 25;

type HawkeyeMetricRow = {
  city: string | null;
  metrics: Record<string, number | null>;
  rawText: string;
  rowNumber: number;
  stationCode: string;
  stationType: string | null;
};

function clean(value: unknown) {
  return String(value ?? "").trim().replace(/^'+/, "").replace(/'+$/, "");
}

function key(value: unknown) {
  return clean(value).toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function metricKey(value: unknown) {
  return key(value).replace(/20$/, "2");
}

function normalizeStation(value: unknown) {
  return clean(value).toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function normalizeVehicle(value: unknown) {
  return clean(value).toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function toNumber(value: unknown) {
  const text = clean(value).replace(/,/g, "");
  if (!text || text === "-") return 0;
  const number = Number(text);
  return Number.isFinite(number) ? number : 0;
}

type DateOrder = "dmy" | "mdy";

function parseDateWithOrder(value: unknown, order: DateOrder = "dmy") {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const text = clean(value);
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);

  if (/^\d+(\.\d+)?$/.test(text)) {
    const serial = Number(text);
    if (serial > 20000 && serial < 80000) {
      const date = new Date(Date.UTC(1899, 11, 30) + serial * 24 * 60 * 60 * 1000);
      return date.toISOString().slice(0, 10);
    }
  }

  const slashDate = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/);
  if (slashDate) {
    const first = Number(slashDate[1]);
    const second = Number(slashDate[2]);
    const year = slashDate[3].length === 2 ? `20${slashDate[3]}` : slashDate[3];
    let day = order === "mdy" ? second : first;
    let month = order === "mdy" ? first : second;

    if (first > 12) {
      day = first;
      month = second;
    } else if (second > 12) {
      day = second;
      month = first;
    }

    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const normalized = new Date(Date.UTC(Number(year), month - 1, day));
    if (
      Number.isNaN(normalized.getTime()) ||
      normalized.getUTCFullYear() !== Number(year) ||
      normalized.getUTCMonth() !== month - 1 ||
      normalized.getUTCDate() !== day
    ) {
      return null;
    }
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

function parseDate(value: unknown) {
  return parseDateWithOrder(value, "dmy");
}

function parseAmazonDate(value: unknown) {
  return parseDateWithOrder(value, "mdy");
}

function formatDateUtc(date: Date) {
  return date.toISOString().slice(0, 10);
}

function addUtcDays(date: Date, days: number) {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function startOfAmazonWeek(dateText: string) {
  const parts = dateText.split("-").map(Number);
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid Amazon report date "${dateText}".`);
  date.setUTCDate(date.getUTCDate() - date.getUTCDay());
  return date;
}

function amazonWeekInfo(workDate: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) throw new Error(`Invalid Amazon report date "${workDate}".`);
  const year = Number(workDate.slice(0, 4));
  const weekStart = startOfAmazonWeek(workDate);
  const yearWeekOneStart = startOfAmazonWeek(`${year}-01-01`);
  const weekNo = Math.floor((weekStart.getTime() - yearWeekOneStart.getTime()) / (7 * 24 * 60 * 60 * 1000)) + 1;
  return {
    amazon_week_from: formatDateUtc(weekStart),
    amazon_week_no: weekNo,
    amazon_week_to: formatDateUtc(addUtcDays(weekStart, 6)),
    amazon_week_year: year
  };
}

function amazonWeekRange(year: number, week: number) {
  const weekOneStart = startOfAmazonWeek(`${year}-01-01`);
  const weekStart = addUtcDays(weekOneStart, (week - 1) * 7);
  return {
    from: formatDateUtc(weekStart),
    to: formatDateUtc(addUtcDays(weekStart, 6))
  };
}

function findValue(raw: RawRecord, aliases: string[]) {
  const normalizedAliases = aliases.map(key);
  const entry = Object.entries(raw).find(([label]) => normalizedAliases.includes(key(label)));
  return entry?.[1] ?? "";
}

function findValueIncludes(raw: RawRecord, fragments: string[]) {
  const normalizedFragments = fragments.map(metricKey);
  const entry = Object.entries(raw).find(([label]) => {
    const labelKey = metricKey(label);
    return normalizedFragments.some((fragment) => labelKey.includes(fragment));
  });
  return entry?.[1] ?? "";
}

function findValueIncludesPrioritized(raw: RawRecord, fragments: string[]) {
  const entries = Object.entries(raw);
  for (const fragment of fragments.map(metricKey)) {
    const entry = entries.find(([label]) => metricKey(label).includes(fragment));
    if (entry) return entry[1];
  }
  return "";
}

function rowHash(raw: RawRecord) {
  const stableRaw = Object.keys(raw).sort().reduce<Record<string, string>>((acc, column) => {
    acc[column] = raw[column];
    return acc;
  }, {});
  return crypto.createHash("sha256").update(JSON.stringify(stableRaw)).digest("hex");
}

function dedupeHash(raw: RawRecord, dedupeFields: string[]) {
  if (!dedupeFields.length) return rowHash(raw);
  const values = dedupeFields.map((field) => clean(findValue(raw, [field])));
  if (values.some((value) => !value)) return rowHash(raw);
  return crypto.createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

function readWorkbookRows(buffer: ArrayBuffer, includeAllSheets = false) {
  const workbook = XLSX.read(buffer, { type: "array", raw: true, cellDates: true });
  const sheetNames = includeAllSheets ? workbook.SheetNames : workbook.SheetNames.slice(0, 1);
  if (!sheetNames.length) throw new Error("The workbook has no sheets.");
  const combined: SheetRow[] = [];
  sheetNames.forEach((sheetName, sheetIndex) => {
    const rows = XLSX.utils.sheet_to_json<SheetRow>(workbook.Sheets[sheetName], { header: 1, raw: true, defval: "" });
    if (!rows.length) return;
    if (sheetIndex === 0) {
      combined.push(...rows);
      return;
    }
    try {
      const headerIndex = locateHeader(rows, ["Tracking ID"]);
      combined.push(...rows.slice(headerIndex + 1));
    } catch {
      // Skip non-data sheets (e.g. legacy Meta tabs from auto-upload workbooks).
    }
  });
  return combined;
}

type HawkeyeDateBatch = { reportDate: string; rows: HawkeyeMetricRow[] };

/**
 * yyyy-mm-dd in Asia/Kolkata for a cell XLSX already parsed as a JS Date (cellDates: true).
 * CSV downloads of the long format (seen 2026-09-25, "DROPX (2).csv") keep Report_date as
 * plain text like "9/23/2026 0:00" — Amazon's M/D/YYYY order — so parse those as text.
 */
function kolkataDateFromCell(value: unknown) {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime())
      ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(value)
      : null;
  }
  return parseAmazonDate(value);
}

/**
 * Long/tall Hawkeye export seen starting 2026-09-19 ("DROPX.xlsx" style downloads): one row
 * per (station, metric, date) with Station Code / City / Station Facility Type / Report_date /
 * Metric_Name_v2 / a percent-value column, instead of the older wide layout's one row per
 * station with a metric-per-column. Report_date is a real date on every row, so — unlike the
 * wide layout — this format can carry several days in one file; every distinct date found is
 * imported as its own batch. Returns null (falls back to the wide-format reader) if the sheet
 * doesn't look like this shape.
 */
function readHawkeyeLongFormatRows(rows: SheetRow[]): HawkeyeDateBatch[] | null {
  let headerIndex: number;
  try {
    headerIndex = locateHeader(rows, ["Report_date"]);
  } catch {
    return null;
  }
  const headers = rows[headerIndex].map(clean);
  let stationIndex = headers.findIndex((label) => key(label) === "stationcode");
  let cityIndex = headers.findIndex((label) => key(label) === "city");
  let stationTypeIndex = headers.findIndex((label) => key(label) === "stationfacilitytype");
  let dateIndex = headers.findIndex((label) => key(label) === "reportdate");
  let metricNameIndex = headers.findIndex((label) => key(label).startsWith("metricname"));
  let valueIndex = headers.findIndex((label) => key(label).startsWith("metricvalue"));
  if (stationIndex < 0 || dateIndex < 0 || metricNameIndex < 0 || valueIndex < 0) return null;

  // Seen 2026-09-30: an export whose header row carries a stray "0.00%" column while the data
  // rows drop City entirely (AWEZ | EDSP | 9/29/2026 12:00:00 AM | AFN Prem DEA% | 0.9), so the
  // header positions no longer line up with the data. When the header's Report_date column
  // doesn't hold a date on the first data row, locate the columns from that row's content:
  // station first, then any label cells (city / facility type), the date, the metric name,
  // and the numeric value.
  // Strict on purpose: parseAmazonDate falls back to `new Date(text)`, which happily turns a
  // metric value like "0.9" into a date.
  const looksLikeDate = (cell: unknown) =>
    cell instanceof Date || /^(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2})/.test(clean(cell));
  const sampleRow = rows.slice(headerIndex + 1).find((row) => row.some((cell) => clean(cell)));
  if (sampleRow && !looksLikeDate(sampleRow[dateIndex])) {
    const inferredDate = sampleRow.findIndex((cell, index) => index > 0 && looksLikeDate(cell) && kolkataDateFromCell(cell));
    if (inferredDate < 0) return null;
    const isNumeric = (cell: unknown) => {
      const text = clean(cell).replace(/,/g, "").replace(/%$/, "");
      return text !== "" && Number.isFinite(Number(text));
    };
    const inferredMetric = sampleRow.findIndex((cell, index) => index > inferredDate && clean(cell) && !isNumeric(cell));
    const inferredValue = sampleRow.findIndex((cell, index) => index > inferredMetric && isNumeric(cell));
    if (inferredMetric < 0 || inferredValue < 0) return null;
    const labelColumns = sampleRow.map((_, index) => index).filter((index) => index > 0 && index < inferredDate);
    stationIndex = 0;
    dateIndex = inferredDate;
    metricNameIndex = inferredMetric;
    valueIndex = inferredValue;
    // One label cell = facility type only (City dropped); two = City then facility type.
    stationTypeIndex = labelColumns.length ? labelColumns[labelColumns.length - 1]! : -1;
    cityIndex = labelColumns.length > 1 ? labelColumns[0]! : -1;
  }

  // Same broken-export scale check as the wide format, run per metric name across the whole
  // file (not just the first 5 rows — a long file's first 5 rows are usually all the same
  // metric for one station across dates, not 5 different metrics) so a metric that
  // legitimately sits at a low percentage doesn't get misclassified.
  const byMetric = new Map<string, number[]>();
  rows.slice(headerIndex + 1).forEach((row) => {
    const label = clean(row[metricNameIndex]);
    const raw = clean(row[valueIndex]).replace(/,/g, "").replace(/%$/, "");
    const numeric = Number(raw);
    if (label && raw && Number.isFinite(numeric)) byMetric.set(label, [...(byMetric.get(label) ?? []), numeric]);
  });
  const scaleFor = (label: string) => {
    const values = (byMetric.get(label) ?? []).slice(0, 20);
    const needsBigScale = values.length > 0 && values.every((value) => value <= 0.01);
    const usesRawFraction = !needsBigScale && Number.isFinite(values[0]) && values[0] <= 1;
    return needsBigScale ? 10000 : usesRawFraction ? 100 : 1;
  };

  const byDate = new Map<string, Map<string, HawkeyeMetricRow>>();
  rows.slice(headerIndex + 1).forEach((row, offset) => {
    const stationCode = normalizeStation(row[stationIndex]);
    const reportDate = kolkataDateFromCell(row[dateIndex]);
    const metricLabel = clean(row[metricNameIndex]);
    if (!stationCode || !reportDate || !metricLabel) return;
    const rawValue = clean(row[valueIndex]).replace(/,/g, "").replace(/%$/, "");
    const numeric = rawValue && !/^n\/?a$/i.test(rawValue) && Number.isFinite(Number(rawValue)) ? Number(rawValue) : null;
    const parsed = numeric == null ? null : numeric * scaleFor(metricLabel);

    const stationsForDate = byDate.get(reportDate) ?? new Map<string, HawkeyeMetricRow>();
    byDate.set(reportDate, stationsForDate);
    const existing = stationsForDate.get(stationCode) ?? {
      city: cityIndex >= 0 ? clean(row[cityIndex]) || null : null,
      metrics: {},
      rawText: "",
      rowNumber: headerIndex + offset + 2,
      stationCode,
      stationType: stationTypeIndex >= 0 ? clean(row[stationTypeIndex]) || null : null
    };
    existing.metrics[metricLabel] = parsed;
    stationsForDate.set(stationCode, existing);
  });

  const batches = [...byDate.entries()]
    .map(([reportDate, stations]) => ({ reportDate, rows: [...stations.values()] }))
    .sort((left, right) => left.reportDate.localeCompare(right.reportDate));
  return batches.length ? batches : null;
}

function readHawkeyeDailyRows(buffer: ArrayBuffer, fileName?: string): { headers: string[]; dates: HawkeyeDateBatch[] } {
  const workbook = XLSX.read(buffer, { type: "array", raw: true, cellDates: true });
  if (!workbook.SheetNames.length) throw new Error("The Hawkeye workbook has no station-level sheet.");

  // Prefer the sheet named with "stationlevelview"; otherwise try every sheet in order and use the
  // first one that parses as the long (tall) format — covers multi-sheet exports from Amazon's
  // secure-relay download (e.g. "Metric_Value__by_Del_..." as the data sheet, with a pivot sheet first).
  const preferredName = workbook.SheetNames.find((name) => key(name).includes("stationlevelview"));
  const sheetsToTry = preferredName
    ? [preferredName, ...workbook.SheetNames.filter((n) => n !== preferredName)]
    : workbook.SheetNames;

  for (const sheetName of sheetsToTry) {
    const rows = XLSX.utils.sheet_to_json<SheetRow>(workbook.Sheets[sheetName], { header: 1, raw: true, defval: "" });
    if (!rows.length) continue;
    const longFormatBatches = readHawkeyeLongFormatRows(rows);
    if (longFormatBatches) {
      const headers = [...new Set(longFormatBatches.flatMap((batch) => batch.rows.flatMap((row) => Object.keys(row.metrics))))];
      return { headers, dates: longFormatBatches };
    }
  }

  // No sheet produced long-format batches — fall through to the wide-format reader on the first sheet.
  const sheetName = preferredName ?? workbook.SheetNames[0];
  const rows = XLSX.utils.sheet_to_json<SheetRow>(workbook.Sheets[sheetName], { header: 1, raw: true, defval: "" });
  if (!rows.length) throw new Error("The Hawkeye station-level sheet is empty.");

  const longFormatBatches = readHawkeyeLongFormatRows(rows);
  if (longFormatBatches) {
    const headers = [...new Set(longFormatBatches.flatMap((batch) => batch.rows.flatMap((row) => Object.keys(row.metrics))))];
    return { headers, dates: longFormatBatches };
  }

  // Two known workbook layouts: the older one has a title banner in the
  // first few rows with the report date embedded in it ("... D-1: 2026-09-01
  // (Tue)"); a newer layout (seen starting 2026-09-08) drops that banner
  // entirely and puts the "Station Code" header directly in row 0, with no
  // date anywhere in the sheet content. Amazon's own download filename
  // (Hawkeye_Daily_Report_YYYY-MM-DD.xlsx, the same pattern the confirming
  // email and worker's content-disposition header both use) is the only
  // remaining source of truth for the date on that layout, so fall back to
  // it instead of failing the whole import.
  const titleText = rows.slice(0, 4).flat().map(clean).filter(Boolean).join(" ");
  const titleDate = titleText.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  // No \b before the year: filenames like "Hawkeye_Daily_Report_2026-09-07
  // .xlsx" have "_" directly before the digits, and "_" counts as a word
  // character in regex — \b never matches between "_" and "2", so a \b-
  // anchored pattern here silently never matches a real Hawkeye filename.
  const fileNameDate = fileName?.match(/(20\d{2})-(\d{2})-(\d{2})/);
  const dateMatch = titleDate ?? fileNameDate;
  const reportDate = dateMatch ? `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}` : null;
  if (!reportDate) {
    throw new Error(
      "Hawkeye report date was not found in the workbook title or the file name — expected a YYYY-MM-DD date in one of them."
    );
  }

  const headerIndex = locateHeader(rows, ["Station Code"]);
  const headers = rows[headerIndex].map(clean);
  const stationIndex = headers.findIndex((label) => key(label) === "stationcode");
  const cityIndex = headers.findIndex((label) => key(label) === "city");
  const stationTypeIndex = headers.findIndex((label) => key(label) === "stationtype");
  const metricColumns = headers
    .map((label, index) => ({ index, label }))
    .filter((column) => column.index > stationTypeIndex && column.label);
  if (stationIndex < 0 || metricColumns.length < 10) {
    throw new Error("The Hawkeye station table does not contain the expected metric columns.");
  }

  // Confirmed live 2026-09-08, verified against real Sep-6 vs Sep-7 files
  // pasted directly by the user: some Hawkeye exports are broken in a way
  // that makes their percent cells read TWO ZEROS too small — e.g. AWEZ's
  // "AFN Prem DEA%" is 80.00% on a normal day (Sep-6 raw cell: 0.8) but
  // reads as "1.0%" on a broken day (Sep-7 raw cell: 0.01) for a metric
  // that cannot realistically swing from 80% to 1% overnight — the true
  // value is still ~100%, just exported with 2 extra factors of 10 lost
  // (0.01 needs x10000 to become the real 100, not the usual x100 a
  // normal raw-fraction file needs). Not every file has this, and a
  // simple "reference cell <=1" check can't tell the two cases apart on
  // its own — Sep-6's OWN reference cell (0.8) is also <=1, since that's
  // just the normal fraction-for-80% convention, not the broken one.
  //
  // The distinguishing signal: on a broken file, "AFN Prem DEA%" itself
  // reads as <=1% (i.e. the raw fraction is <=0.01) even though this
  // metric is realistically always in the 70-100% range in practice —
  // check the first 5 data rows' values for this one column; if ALL of
  // them are <=0.01, the whole file needs x10000. Otherwise the file
  // either already carries real percent numbers, or just needs the
  // normal x100 fraction conversion (handled below) — left alone here.
  const first5Rows = rows.slice(headerIndex + 1, headerIndex + 6);
  const first5Numeric = first5Rows
    .map((row) => Number(clean(row?.[metricColumns[0]!.index]).replace(/,/g, "").replace(/%$/, "")))
    .filter((value) => Number.isFinite(value));
  const fileNeedsBigScale = first5Numeric.length > 0 && first5Numeric.every((value) => value <= 0.01);
  const referenceNumeric = first5Numeric[0];
  const fileUsesRawFraction = !fileNeedsBigScale && Number.isFinite(referenceNumeric) && referenceNumeric <= 1;

  const metricRows: HawkeyeMetricRow[] = rows.slice(headerIndex + 1).map((row, offset) => {
    const stationCode = normalizeStation(row[stationIndex]);
    const metrics: Record<string, number | null> = {};
    metricColumns.forEach((column) => {
      const rawValue = clean(row[column.index]);
      const normalized = rawValue.replace(/,/g, "").replace(/%$/, "");
      const numeric = rawValue && !/^n\/?a$/i.test(rawValue) && Number.isFinite(Number(normalized))
        ? Number(normalized)
        : null;
      const parsed = numeric == null
        ? null
        : fileNeedsBigScale
          ? numeric * 10000
          : fileUsesRawFraction
            ? numeric * 100
            : numeric;
      metrics[column.label] = parsed;
    });
    return {
      city: cityIndex >= 0 ? clean(row[cityIndex]) || null : null,
      metrics,
      rawText: row.map(clean).filter(Boolean).join(" | "),
      rowNumber: headerIndex + offset + 2,
      stationCode,
      stationType: stationTypeIndex >= 0 ? clean(row[stationTypeIndex]) || null : null
    };
  }).filter((row) => row.stationCode);
  if (!metricRows.length) throw new Error("No station rows were found in the Hawkeye workbook.");
  return { headers: metricColumns.map((column) => column.label), dates: [{ reportDate, rows: metricRows }] };
}

type PdfMetricRow = {
  pageNumber: number;
  rowNumber: number;
  rawText: string;
  rowLabel: string | null;
  stationCode: string | null;
  values: Array<string | number>;
};

async function readPdfMetricRows(buffer: ArrayBuffer, alignDailyMetrics = false, alignScorecardMetrics = false) {
  await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const document = await pdfjs.getDocument({ data: new Uint8Array(buffer) }).promise;
  const rows: PdfMetricRow[] = [];
  let fullText = "";
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    const page = await document.getPage(pageNumber);
    const content = await page.getTextContent();
    const viewport = page.getViewport({ scale: 1 });
    const items = (content.items as Array<{ str?: string; transform?: number[]; width?: number }>)
      .filter((item) => clean(item.str))
      .map((item) => ({ text: clean(item.str), width: Number(item.width ?? 0), x: Number(item.transform?.[4] ?? 0), y: Number(item.transform?.[5] ?? 0) }))
      .sort((a, b) => Math.abs(b.y - a.y) > 2 ? b.y - a.y : a.x - b.x);
    const lines: Array<{ y: number; cells: typeof items }> = [];
    items.forEach((item) => {
      const line = lines.find((candidate) => Math.abs(candidate.y - item.y) <= 2);
      if (line) line.cells.push(item);
      else lines.push({ y: item.y, cells: [item] });
    });
    lines.forEach((line, index) => {
      const cells = line.cells.sort((a, b) => a.x - b.x).map((item) => item.text);
      const rawText = cells.join(" ").replace(/\s+/g, " ").trim();
      if (!rawText || rawText.length < 2) return;
      fullText += `${rawText}\n`;
      const stationMatch = rawText.match(/(?:^|\s)([A-Z0-9]{4})(?:\s|$)/);
      let values = cells
        .filter((cell) => /^-?[\d,.]+%?$/.test(cell))
        .map((cell) => cell.endsWith("%") ? Number(cell.replace(/[,%]/g, "")) / 100 : Number(cell.replace(/,/g, "")))
        .filter((value) => Number.isFinite(value));
      if (alignDailyMetrics && /^\d+\s+[A-Z0-9]{4}\b/.test(rawText)) {
        const serial = Number(cells[0] ?? 0);
        const aligned = Array<number>(21).fill(0);
        const firstCenter = viewport.width * .211;
        const columnStep = viewport.width * .03445;
        line.cells.filter((cell) => cell.text.endsWith("%")).forEach((cell) => {
          const center = cell.x + cell.width / 2;
          const column = Math.round((center - firstCenter) / columnStep);
          if (column >= 0 && column < aligned.length) {
            aligned[column] = Number(cell.text.replace(/[,%]/g, "")) / 100;
          }
        });
        values = [serial, ...aligned];
      }
      if (alignScorecardMetrics && /^\d+\s+[A-Z0-9]{4}\b/.test(rawText)) {
        const serial = Number(cells[0] ?? 0);
        const centersAtReferenceWidth = [125.998, 141.173, 155.874, 169.372, 183.577, 199.374, 215.878, 231.7, 247.928, 263.528, 280.132, 296.577, 311.374, 327.3, 346.225, 368.124, 387.325, 403.924, 423.126, 444.974, 466.0, 487.0, 506.776, 527.582];
        const scale = viewport.width / 595.303937007874;
        const aligned = Array<number>(24).fill(0);
        line.cells
          .filter((cell) => /^-?[\d,.]+%?$/.test(cell.text) && cell.x > viewport.width * .18)
          .forEach((cell) => {
            const center = cell.x + cell.width / 2;
            let bestIndex = -1;
            let bestDistance = Number.POSITIVE_INFINITY;
            centersAtReferenceWidth.forEach((referenceCenter, index) => {
              const distance = Math.abs(center - referenceCenter * scale);
              if (distance < bestDistance) {
                bestDistance = distance;
                bestIndex = index;
              }
            });
            if (bestIndex >= 0 && bestDistance <= 9 * scale) {
              aligned[bestIndex] = cell.text.endsWith("%")
                ? Number(cell.text.replace(/[,%]/g, "")) / 100
                : Number(cell.text.replace(/,/g, ""));
            }
          });
        values = [serial, ...aligned];
      }
      rows.push({
        pageNumber,
        rowNumber: index + 1,
        rawText,
        rowLabel: cells.find((cell) => /[A-Za-z]/.test(cell) && !/^[A-Z0-9]{4}$/.test(cell)) ?? null,
        stationCode: stationMatch?.[1] ?? null,
        values
      });
    });
  }
  const week = fullText.match(/\bWeek\s+(\d{1,2})\b/i);
  const isoDate = fullText.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  const localDate = fullText.match(/\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2})\b/);
  const reportDate = isoDate
    ? `${isoDate[1]}-${isoDate[2]}-${isoDate[3]}`
    : localDate ? parseDate(`${localDate[1]}/${localDate[2]}/${localDate[3]}`) : null;
  return {
    rows,
    reportDate,
    reportWeek: week ? Number(week[1]) : null,
    reportYear: reportDate ? Number(reportDate.slice(0, 4)) : Number(fullText.match(/\b(20\d{2})\b/)?.[1] ?? 0) || null
  };
}

function locateHeader(rows: SheetRow[], requiredAny: string[]) {
  const requiredKeys = requiredAny.map(key);
  const index = rows.findIndex((row) => {
    const labels = row.map(key).filter(Boolean);
    return requiredKeys.some((item) => labels.includes(item));
  });
  if (index < 0) throw new Error("Could not find a usable header row in this file.");
  return index;
}

function rowsToRecords(rows: SheetRow[], headerIndex: number) {
  const header = rows[headerIndex].map(clean);
  return rows.slice(headerIndex + 1).map((row, index) => {
    const record: RawRecord = {};
    header.forEach((label, columnIndex) => {
      if (label) record[label] = clean(row[columnIndex]);
    });
    return { raw: record, rowNumber: headerIndex + index + 2 };
  }).filter(({ raw }) => Object.values(raw).some(Boolean));
}

function cashbookHead(raw: RawRecord) {
  const text = `${findValue(raw, ["Expense Type", "Type"])} ${findValue(raw, ["Category", "Head"])} ${findValue(raw, ["Sub Head", "Sub Category"])} ${findValue(raw, ["Remarks", "Narration", "Description"])}`.toLowerCase();
  if (text.includes("associate") || text.includes("delivery associate") || text.includes("da pay") || text.includes("rider")) return "DA Variable CPS";
  if (text.includes("utr") || text.includes("staff salary") || text.includes("salary") || text.includes("team leader") || text.includes("support associate") || text.includes("hub staff")) return "UTR CPS";
  if (text.includes("fuel") || text.includes("diesel") || text.includes("petrol")) return "VAN CPS";
  if (text.includes("driver") || text.includes("vehicle") || text.includes("repair") || text.includes("maintenance") || text.includes("tyre") || text.includes("toll") || text.includes("parking") || text.includes("adhoc van")) return "VAN CPS";
  return "Other CPS";
}

const AMAZON_ASSIGNED_ALIASES = ["Assigned", "Assigned Packages", "Total Assigned", "Shipment Assigned", "Packages Assigned"];

function amazonAssignedColumnPresent(raw: RawRecord) {
  const aliases = new Set(AMAZON_ASSIGNED_ALIASES.map(key));
  return Object.keys(raw).some((label) => aliases.has(key(label)));
}

function parseAmazon(raw: RawRecord, rowNumber: number): NormalizedImport | null {
  const workDate = parseAmazonDate(findValue(raw, ["Report Date", "Date", "Shipment Date", "Business Date", "Delivery Date"]));
  const stationCode = normalizeStation(findValue(raw, ["Station Code", "Station", "Location", "DS", "Delivery Station"]));
  const externalWorkerId = clean(findValue(raw, ["holder_employee_id", "Holder Employee ID", "Provider ID", "Driver ID", "DA ID", "Associate ID"]));
  if (!workDate || !stationCode) return null;

  const delivered = toNumber(
    findValueIncludesPrioritized(raw, ["finaldeliverycountexcludingswasmdsmd2", "finaldeliverycountexcludingswasmdsmd20", "finaldeliverycount"])
    || findValue(raw, ["Delivered"])
  );
  const smd = toNumber(findValue(raw, ["Overall Delivered SMD"]));
  const smd2 = toNumber(findValue(raw, ["Overall Delivered SMD2", "Overall Delivered SMD 2.0", "Overall Delivered SMD2.0"]));
  const swa = toNumber(findValue(raw, ["Overall Delivered SWA"]))
    + toNumber(findValue(raw, ["Overall Delivered SWA Consumable", "Overall Delivered SWA-Consumable"]));
  const shipmentType = clean(findValue(raw, ["Shipment Type", "Type"]));
  const finalCReturn = toNumber(findValue(raw, ["final_creturn_count", "Final CReturn Count", "C Return", "C_Return"]));
  const mfn = toNumber(findValue(raw, ["final_mfn_count", "Final MFN Count", "MFN"]));
  const mfnReturn = toNumber(findValue(raw, ["final_seller_returns", "Final Seller Returns", "MFN Return"]));
  const { amazonDelivery, cReturn, totalDelivery, totalActivity } = amazonProductionCounts({
    workDate, shipmentType, delivered, smd, smd2, swa, finalCReturn, mfn, mfnReturn
  });
  // Live Amazon shipment files do not include an assigned column. Only persist when the file supplies one.
  const assignedPresent = amazonAssignedColumnPresent(raw);
  const assignedCount = parseOptionalAssignedCount(
    findValue(raw, AMAZON_ASSIGNED_ALIASES),
    assignedPresent
  );
  if (totalActivity <= 0 && !externalWorkerId) return null;

  return {
    externalWorkerId: externalWorkerId || `ROW-${rowNumber}`,
    normalizedData: {
      ...amazonWeekInfo(workDate),
      amazon_delivery: amazonDelivery,
      ...(assignedCountProvided(assignedCount) ? { assigned_count: assignedCount } : {}),
      assigned_count_provided: assignedCountProvided(assignedCount),
      base_amazon_delivery: delivered,
      client: "Amazon",
      c_return: cReturn,
      final_creturn_count: finalCReturn,
      mfn,
      mfn_return: mfnReturn,
      provider_employee_id: externalWorkerId || `ROW-${rowNumber}`,
      provider_employee_name: findValue(raw, ["Name", "Associate Name", "Driver Name"]),
      shipment_type: shipmentType,
      smd_delivery: smd,
      smd2_delivery: smd2,
      swa_delivery: swa,
      total_activity: totalActivity,
      total_delivery: totalDelivery,
      work_date: workDate
    },
    shipmentCount: totalDelivery,
    stationCode,
    workDate
  };
}

function readableError(error: unknown) {
  if (error instanceof Error) {
    if (/<html|<!doctype|error code 5(?:02|03|04|20)/i.test(error.message)) return "Temporary database gateway error. Please retry.";
    return error.message;
  }
  if (error && typeof error === "object") {
    const candidate = error as { code?: unknown; details?: unknown; hint?: unknown; message?: unknown; status?: unknown; statusText?: unknown };
    const message = [candidate.message, candidate.details, candidate.hint, candidate.statusText, candidate.code, candidate.status]
      .map((item) => clean(item))
      .filter(Boolean)
      .join(" ");
    if (/<html|<!doctype|error code 5(?:02|03|04|20)|\b5(?:02|03|04|20)\b/i.test(message)) return "Temporary database gateway error. Please retry.";
    return message;
  }
  return clean(error) || "Unknown error";
}

async function importStep<T>(step: string, action: () => Promise<T>) {
  try {
    return await action();
  } catch (error) {
    const message = readableError(error);
    console.error(`Report import failed at ${step}:`, error);
    throw new Error(`${step}: ${message}`);
  }
}

function aggregateAmazonRows(rows: Array<{ normalized: NormalizedImport | null }>, batchId: string, companyId: string) {
  const map = new Map<string, {
    amazon_delivery: number;
    assigned_count: number | null;
    assigned_count_provided: boolean;
    c_return: number;
    company_id: string;
    mfn: number;
    mfn_return: number;
    provider_employee_id: string;
    provider_employee_name: string | null;
    raw_row_count: number;
    shipment_type: string | null;
    source_batch_id: string;
    station_code: string;
    swa_delivery: number;
    total_activity: number;
    total_delivery: number;
    updated_at: string;
    work_date: string;
    client: string;
  }>();

  rows.forEach((row) => {
    if (!row.normalized) return;
    const normalized = row.normalized;
    const providerEmployeeId = clean(normalized.normalizedData.provider_employee_id);
    const mapKey = `${normalized.workDate}|${normalized.stationCode}|${providerEmployeeId}`;
    const current = map.get(mapKey) ?? {
      amazon_delivery: 0,
      assigned_count: null,
      assigned_count_provided: false,
      c_return: 0,
      client: "Amazon",
      company_id: companyId,
      mfn: 0,
      mfn_return: 0,
      provider_employee_id: providerEmployeeId,
      provider_employee_name: clean(normalized.normalizedData.provider_employee_name) || null,
      raw_row_count: 0,
      shipment_type: null,
      source_batch_id: batchId,
      station_code: normalized.stationCode!,
      swa_delivery: 0,
      total_activity: 0,
      total_delivery: 0,
      updated_at: new Date().toISOString(),
      work_date: normalized.workDate!
    };
    current.amazon_delivery += Number(normalized.normalizedData.amazon_delivery ?? 0);
    if (normalized.normalizedData.assigned_count_provided === true
      && assignedCountProvided(Number(normalized.normalizedData.assigned_count))) {
      current.assigned_count = (current.assigned_count ?? 0) + Number(normalized.normalizedData.assigned_count);
      current.assigned_count_provided = true;
    }
    current.c_return += Number(normalized.normalizedData.c_return ?? 0);
    current.mfn += Number(normalized.normalizedData.mfn ?? 0);
    current.mfn_return += Number(normalized.normalizedData.mfn_return ?? 0);
    current.swa_delivery += Number(normalized.normalizedData.swa_delivery ?? 0);
    current.total_activity += Number(normalized.normalizedData.total_activity ?? 0);
    current.total_delivery += Number(normalized.normalizedData.total_delivery ?? 0);
    current.raw_row_count += 1;
    const shipmentType = clean(normalized.normalizedData.shipment_type);
    if (shipmentType) {
      current.shipment_type = current.shipment_type && current.shipment_type !== shipmentType ? "Mixed" : shipmentType;
    }
    if (!current.provider_employee_name) current.provider_employee_name = clean(normalized.normalizedData.provider_employee_name) || null;
    map.set(mapKey, current);
  });

  return Array.from(map.values());
}

async function preserveAmazonAssignedCounts(
  companyId: string,
  rows: Array<ReturnType<typeof aggregateAmazonRows>[number]>
) {
  if (!rows.length || !supabaseAdmin) return rows.map((row) => ({
    ...row,
    assigned_count: mergeAssignedOnReimport(row.assigned_count_provided ? row.assigned_count : null, null)
  }));
  const dates = Array.from(new Set(rows.map((row) => row.work_date))).sort();
  const stations = Array.from(new Set(rows.map((row) => row.station_code))).sort();
  const existing = await readAllRows(supabaseAdmin.from("cps_shipment_daily")
    .select("work_date,station_code,provider_employee_id,assigned_count")
    .eq("company_id", companyId)
    .eq("client", "Amazon")
    .in("work_date", dates)
    .in("station_code", stations)
    .order("id"));
  if (existing.error) throw new Error(existing.error.message);
  const prior = new Map((existing.data ?? []).map((row) => [
    `${row.work_date}|${normalizeStation(row.station_code)}|${clean(row.provider_employee_id).toUpperCase()}`,
    Number(row.assigned_count)
  ]));
  return rows.map((row) => {
    const key = `${row.work_date}|${normalizeStation(row.station_code)}|${clean(row.provider_employee_id).toUpperCase()}`;
    const { assigned_count_provided: _provided, ...rest } = row;
    return {
      ...rest,
      assigned_count: mergeAssignedOnReimport(
        row.assigned_count_provided ? row.assigned_count : null,
        prior.get(key)
      )
    };
  });
}

type AmazonAggregateRow = {
  amazon_delivery?: number;
  assigned_count: number;
  delivery_assigned_count?: number;
  pickup_assigned_count?: number;
  c_return: number;
  client: string;
  company_id: string;
  mfn: number;
  mfn_return: number;
  provider_employee_id: string;
  provider_employee_name: string | null;
  raw_row_count: number;
  shipment_type: string | null;
  source_batch_id: string;
  station_code: string;
  swa_delivery?: number;
  total_activity: number;
  total_delivery: number;
  updated_at: string;
  work_date: string;
  c_return_rate?: number;
  da_total_pay?: number;
  del_rate?: number;
  dropx_emp_code?: string | null;
  dropx_name?: string | null;
  fuel_pay?: number;
  fuel_rate?: number;
  mapped_at?: string | null;
  mapping_status?: string;
  mfn_rate?: number;
  mfn_return_rate?: number;
  mg_pay?: number;
  mg_salary?: number;
  pay_type?: string | null;
  variable_pay?: number;
};

function productionForSource(row: AmazonAggregateRow, source: string) {
  const normalizedSource = key(source);
  if (normalizedSource === "amazondelivery" || normalizedSource === "delivery") return Number(row.amazon_delivery ?? 0);
  if (normalizedSource === "swadelivery") return Number(row.swa_delivery ?? 0);
  if (normalizedSource === "totaldelivery") return Number(row.total_delivery ?? 0);
  if (normalizedSource === "customerreturn" || normalizedSource === "creturn") return Number(row.c_return ?? 0);
  if (normalizedSource === "sellerpickup" || normalizedSource === "mfn") return Number(row.mfn ?? 0);
  if (normalizedSource === "sellerreturn" || normalizedSource === "mfnreturn") return Number(row.mfn_return ?? 0);
  return 0;
}

function amazonProductionAllocationId(
  row: AmazonAggregateRow,
  mappingId: string,
  componentCode: string,
  componentIndex: number
) {
  return `${reportImportShipmentMonthKey(row)}|${mappingId}|${componentCode}|${componentIndex}`;
}

function daysInMonth(value: string) {
  const [year, month] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

async function loadAmazonMappingAttendance(
  companyId: string,
  sourceRows: AmazonAggregateRow[],
  mappings: Array<ReportImportProviderMappingIdentity & {
    payment_method_id?: string | null;
  }>,
  attendanceCaptureHistory: WorkforceAttendanceCaptureSetting[],
  scope: {
    providerLabelsById: Map<string, string[]>;
    stationCodeById: Map<string, string>;
  },
  replacementScope?: ReportImportReplacementScope,
  strict = false
) {
  const emptyIndex = createReportImportWorkforceIndex([]);
  if (!supabaseAdmin || !sourceRows.length || !mappings.length) {
    return { attendanceByWorkforceDate: new Map<string, ReportImportAttendanceRow>(), cumulativeAttendanceUnitsBefore: new Map<string, number>(), workforceIndex: emptyIndex };
  }

  const canonicalIds = [...new Set(mappings.map((mapping) => mapping.workforce_id).filter((id): id is string => Boolean(id)))];
  const sourceIds = [...new Set(mappings.flatMap((mapping) => [
    mapping.employee_id,
    mapping.contractor_id,
    mapping.field_executive_id
  ]).filter((id): id is string => Boolean(id)))];
  const workforceRequests = [
    { column: "id", ids: canonicalIds },
    { column: "source_profile_id", ids: sourceIds }
  ].flatMap((group) => {
    const requests = [];
    for (let index = 0; index < group.ids.length; index += 100) {
      requests.push(readAllRows(supabaseAdmin!.from("workforce")
        .select("id,source_profile_type,source_profile_id")
        .eq("company_id", companyId)
        .in(group.column, group.ids.slice(index, index + 100))
        .order("id")));
    }
    return requests;
  });
  const workforceResults = await Promise.all(workforceRequests);
  const workforceError = workforceResults.find((result) => result.error)?.error;
  if (workforceError) {
    if (strict) throw new Error(`Workforce identity read failed: ${readableError(workforceError)}`);
    return null;
  }
  const workforceRows = [...new Map(workforceResults
    .flatMap((result) => result.data ?? [])
    .map((row) => [row.id, row as ReportImportWorkforceIdentity])).values()];
  const workforceIndex = createReportImportWorkforceIndex(workforceRows);
  const canonicalWorkers = [...new Map(mappings.flatMap((mapping) => {
    const worker = canonicalWorkforceForMapping(mapping, workforceIndex);
    return worker ? [[worker.id, worker] as const] : [];
  })).values()];
  if (!canonicalWorkers.length) {
    return { attendanceByWorkforceDate: new Map<string, ReportImportAttendanceRow>(), cumulativeAttendanceUnitsBefore: new Map<string, number>(), workforceIndex };
  }

  const mappingEmployeeIds = mappings.map((mapping) => mapping.employee_id);
  const mappingContractorIds = mappings.map((mapping) => mapping.contractor_id);
  const mappingExecutiveIds = mappings.map((mapping) => mapping.field_executive_id);
  const attendanceIdentityGroups = [
    { column: "workforce_id", ids: canonicalWorkers.map((worker) => worker.id) },
    {
      column: "employee_id",
      ids: [...mappingEmployeeIds, ...canonicalWorkers
        .filter((worker) => worker.source_profile_type === "employee")
        .map((worker) => worker.source_profile_id)]
    },
    {
      column: "contractor_id",
      ids: [...mappingContractorIds, ...canonicalWorkers
        .filter((worker) => worker.source_profile_type === "contractor")
        .map((worker) => worker.source_profile_id)]
    },
    {
      // App/GPS punches currently put canonical Workforce IDs in this legacy
      // column, while migrated profiles can still use their source profile ID.
      column: "field_executive_id",
      ids: [
        ...mappingExecutiveIds,
        ...canonicalWorkers.map((worker) => worker.id),
        ...canonicalWorkers
          .filter((worker) => worker.source_profile_type === "field_executive")
          .map((worker) => worker.source_profile_id)
      ]
    }
  ].map((group) => ({
    ...group,
    ids: [...new Set(group.ids.filter((id): id is string => Boolean(id)))]
  }));
  const dates = sourceRows.map((row) => row.work_date).sort();
  const from = dates[0];
  const to = dates.at(-1)!;
  const attendanceRequests = attendanceIdentityGroups.flatMap((group) => {
    const requests = [];
    for (let index = 0; index < group.ids.length; index += 100) {
      requests.push(readAllRows(supabaseAdmin!.from("attendance_daily")
        .select("id,workforce_id,employee_id,contractor_id,field_executive_id,punch_date,status,in_time,out_time,work_minutes")
        .eq("company_id", companyId)
        .in(group.column, group.ids.slice(index, index + 100))
        .gte("punch_date", workforcePaymentMonthStart(from))
        .lte("punch_date", to)
        .order("punch_date")
        .order("id")));
    }
    return requests;
  });
  const attendanceResults = await Promise.all(attendanceRequests);
  const attendanceError = attendanceResults.find((result) => result.error)?.error;
  if (attendanceError) {
    if (strict) throw new Error(`Attendance read failed: ${readableError(attendanceError)}`);
    return null;
  }
  const attendanceRows = [...new Map(attendanceResults
    .flatMap((result) => result.data ?? [])
    .map((row) => [row.id, row as ReportImportAttendanceRow])).values()];
  const attendanceByWorkforceDate = buildReportImportAttendanceByWorkforceDate(attendanceRows, workforceIndex);
  for (const [workerDate] of attendanceByWorkforceDate) {
    const date = workerDate.slice(workerDate.lastIndexOf("|") + 1);
    if (workforceAttendanceCaptureSettingForDate(attendanceCaptureHistory, date).capture_method === "shipment_data") {
      attendanceByWorkforceDate.delete(workerDate);
    }
  }
  const providerMemberIds = [...new Set(mappings.map((mapping) => mapping.provider_member_id).filter((id): id is string => Boolean(id)))];
  const existingShipments = providerMemberIds.length
    ? await readAllRows(supabaseAdmin.from("cps_shipment_daily")
      .select("id,client,station_code,provider_employee_id,work_date,total_delivery")
      .eq("company_id", companyId)
      .in("provider_employee_id", providerMemberIds)
      .gte("work_date", workforcePaymentMonthStart(from))
      .lte("work_date", to)
      .order("work_date")
      .order("id"))
    : { data: [], error: null };
  if (existingShipments.error) {
    if (strict) throw new Error(`Existing production read failed: ${readableError(existingShipments.error)}`);
    return null;
  }
  const shipmentRowsByKey = new Map<string, { provider_employee_id: string; work_date: string; station_code?: string | null; client?: string | null; total_delivery: number }>();
  const retainedExistingShipments = replacementScope
    ? retainRowsOutsideReportImportReplacement(existingShipments.data ?? [], replacementScope)
    : existingShipments.data ?? [];
  for (const shipment of retainedExistingShipments) {
    const shipmentKey = `${key(shipment.client)}|${shipment.work_date}|${normalizeStation(shipment.station_code)}|${clean(shipment.provider_employee_id).toUpperCase()}`;
    shipmentRowsByKey.set(shipmentKey, {
      provider_employee_id: clean(shipment.provider_employee_id),
      work_date: String(shipment.work_date),
      station_code: shipment.station_code,
      client: shipment.client,
      total_delivery: Number(shipment.total_delivery ?? 0)
    });
  }
  for (const shipment of sourceRows) {
    const shipmentKey = `${key(shipment.client)}|${shipment.work_date}|${normalizeStation(shipment.station_code)}|${clean(shipment.provider_employee_id).toUpperCase()}`;
    shipmentRowsByKey.set(shipmentKey, {
      provider_employee_id: clean(shipment.provider_employee_id),
      work_date: String(shipment.work_date),
      station_code: shipment.station_code,
      client: shipment.client,
      total_delivery: Number(shipment.total_delivery ?? 0)
    });
  }
  const shipmentDeliveries = aggregateShipmentDeliveriesByWorkforceDay([...shipmentRowsByKey.values()].flatMap((shipment) => {
    const candidates = mappings.filter((mapping) => reportImportMappingMatchesShipment(mapping, shipment, scope));
    const workers = [...new Set(candidates.flatMap((mapping) => {
      const worker = canonicalWorkforceForMapping(mapping, workforceIndex);
      return worker ? [worker.id] : [];
    }))];
    return workers.length === 1
      ? [{ workforce_id: workers[0], work_date: shipment.work_date, total_delivery: shipment.total_delivery }]
      : [];
  }));
  for (const [workerDate, totalDeliveries] of shipmentDeliveries) {
    const date = workerDate.slice(workerDate.lastIndexOf("|") + 1);
    const capture = workforceAttendanceCaptureSettingForDate(attendanceCaptureHistory, date);
    if (capture.capture_method !== "shipment_data") continue;
    attendanceByWorkforceDate.set(workerDate, {
      id: `shipment:${workerDate}`,
      ...shipmentAttendanceRecord(date, totalDeliveries, capture)
    });
  }
  const cumulativeAttendanceUnitsBefore = new Map<string, number>();
  for (const worker of canonicalWorkers) {
    const entries = [...attendanceByWorkforceDate.entries()]
      .filter(([entry]) => entry.startsWith(`${worker.id}|`))
      .sort(([left], [right]) => left.localeCompare(right));
    let month = "";
    let running = 0;
    for (const [entry, attendance] of entries) {
      const date = entry.slice(worker.id.length + 1);
      if (date.slice(0, 7) !== month) {
        month = date.slice(0, 7);
        running = 0;
      }
      cumulativeAttendanceUnitsBefore.set(entry, running);
      running += directPayAttendanceUnit(attendance);
    }
  }
  return { attendanceByWorkforceDate, cumulativeAttendanceUnitsBefore, workforceIndex };
}

async function applyProviderPaymentMappings(
  companyId: string,
  sourceRows: AmazonAggregateRow[],
  providerKey: "amazon" | "flipkart",
  options: {
    replacementScope?: ReportImportReplacementScope;
    strict?: boolean;
  } = {}
) {
  const incomingRows = sourceRows;
  const replacementScope = options.replacementScope;
  const strict = options.strict ?? false;
  if (!sourceRows.length) return incomingRows;
  if (!supabaseAdmin) {
    if (strict) throw new Error("Payment-mapping database client is unavailable");
    return incomingRows;
  }
  const failMappingRead = (step: string, error: unknown) => {
    if (strict) throw new Error(`${step}: ${readableError(error)}`);
    return incomingRows;
  };
  const providerMemberIds = [...new Set(incomingRows.map((row) => row.provider_employee_id))];
  const historyFrom = workforcePaymentMonthStart(incomingRows.map((row) => row.work_date).sort()[0]);
  const policyThrough = incomingRows.map((row) => row.work_date).sort().at(-1)!;
  const affectedThrough = reportImportCalendarMonthEnd(policyThrough);
  const [stationsResult, providersResult, paymentPolicyResult, attendanceCaptureResult] = await Promise.all([
    readAllRows(supabaseAdmin.from("stations").select("id,station_code,location_model_id").eq("company_id", companyId).order("id")),
    readAllRows(supabaseAdmin.from("providers").select("id,code,name").eq("company_id", companyId).order("id")),
    supabaseAdmin.from("workforce_payment_settings")
      .select("id,calculation_method,paid_off_days,work_units_per_paid_off,cap_at_monthly_amount,effective_from")
      .eq("company_id", companyId)
      .lte("effective_from", affectedThrough)
      .order("effective_from"),
    supabaseAdmin.from("workforce_attendance_capture_settings")
      .select("id,capture_method,minimum_daily_deliveries,effective_from")
      .eq("company_id", companyId)
      .lte("effective_from", affectedThrough)
      .order("effective_from")
  ]);
  const setupError = stationsResult.error
    ?? providersResult.error
    ?? paymentPolicyResult.error
    ?? attendanceCaptureResult.error;
  if (setupError) return failMappingRead("Payment-mapping setup read failed", setupError);
  const paymentPolicyHistory = (paymentPolicyResult.data ?? []) as WorkforcePaymentPolicy[];
  const attendanceCaptureHistory = (attendanceCaptureResult.data ?? []) as WorkforceAttendanceCaptureSetting[];
  const providerIds = (providersResult.data ?? []).filter((provider) =>
    [provider.code, provider.name].some((value) => key(value) === providerKey)
  ).map((provider) => provider.id);
  if (!providerIds.length) return failMappingRead("Payment-mapping provider lookup failed", `${providerKey} provider is unavailable`);
  const amazonMappingSelect = "id,status,provider_id,provider_member_id,station_id,effective_from,effective_to,payment_method_id,payment_values,production_threshold_config,pay_type,delivery_rate,pickup_rate,mfn_rate,mfn_return_rate,guarantee_amount,guarantee_schedule,fuel_rate,workforce_id,employee_id,contractor_id,field_executive_id";
  const currentMappingsResult = await supabaseAdmin.from("field_executive_provider_mappings")
    .select(amazonMappingSelect)
    .eq("company_id", companyId).in("status", ["active", "closed"])
    .in("provider_id", providerIds).in("provider_member_id", providerMemberIds);
  if (currentMappingsResult.error) return failMappingRead("Current provider mappings read failed", currentMappingsResult.error);
  const currentMappings = currentMappingsResult.data ?? [];
  const canonicalLookupIds = [...new Set(currentMappings.flatMap((mapping) => [
    mapping.workforce_id,
    mapping.field_executive_id
  ]).filter((id): id is string => Boolean(id)))];
  const sourceLookupIds = [...new Set(currentMappings.flatMap((mapping) => [
    mapping.employee_id,
    mapping.contractor_id,
    mapping.field_executive_id
  ]).filter((id): id is string => Boolean(id)))];
  const currentWorkforceRequests = [
    { column: "id", ids: canonicalLookupIds },
    { column: "source_profile_id", ids: sourceLookupIds }
  ].flatMap((group) => {
    const requests = [];
    for (let index = 0; index < group.ids.length; index += 100) {
      requests.push(readAllRows(supabaseAdmin!.from("workforce")
        .select("id,source_profile_type,source_profile_id")
        .eq("company_id", companyId)
        .in(group.column, group.ids.slice(index, index + 100))
        .order("id")));
    }
    return requests;
  });
  const currentWorkforceResults = await Promise.all(currentWorkforceRequests);
  const currentWorkforceError = currentWorkforceResults.find((result) => result.error)?.error;
  if (currentWorkforceError) return failMappingRead("Current Workforce identities read failed", currentWorkforceError);
  const currentWorkers = [...new Map(currentWorkforceResults
    .flatMap((result) => result.data ?? [])
    .map((worker) => [worker.id, worker])).values()];
  const currentWorkforceIndex = createReportImportWorkforceIndex(currentWorkers as ReportImportWorkforceIdentity[]);
  const expandedIdentities: ReportImportMappingIdentity[] = currentWorkers.map((worker) => ({
    workforce_id: worker.id,
    employee_id: worker.source_profile_type === "employee" ? worker.source_profile_id : null,
    contractor_id: worker.source_profile_type === "contractor" ? worker.source_profile_id : null,
    field_executive_id: worker.source_profile_type === "field_executive" ? worker.source_profile_id : null
  }));
  const identityGroups = reportImportMappingIdentityGroups([...currentMappings, ...expandedIdentities]);
  const historyMappingResults = await Promise.all(identityGroups.flatMap((group) => {
    const requests = [];
    for (let index = 0; index < group.ids.length; index += 100) {
      requests.push(readAllRows(supabaseAdmin!.from("field_executive_provider_mappings")
        .select(amazonMappingSelect)
        .eq("company_id", companyId)
        .in("status", ["active", "closed"])
        .in("provider_id", providerIds)
        .in(group.column, group.ids.slice(index, index + 100))
        .lte("effective_from", affectedThrough)
        .or(`effective_to.is.null,effective_to.gte.${historyFrom}`)
        .order("effective_from")
        .order("id")));
    }
    return requests;
  }));
  const historyMappingError = historyMappingResults.find((result) => result.error)?.error;
  if (historyMappingError) return failMappingRead("Provider mapping history read failed", historyMappingError);
  const mappings = [...new Map([...currentMappings, ...historyMappingResults.flatMap((result) => result.data ?? [])]
    .map((mapping) => [mapping.id, mapping])).values()];
  const methodIds = [...new Set(mappings.map((mapping) => mapping.payment_method_id).filter(Boolean))] as string[];
  const [componentsResult, paymentMethodsResult, productionSourcesResult] = methodIds.length
    ? await Promise.all([
      supabaseAdmin.from("payment_method_components")
        .select("payment_method_id,payment_field_id,component_code,component_type,pay_schedule,sort_order,payment_fields(id,code,label,field_type,pay_schedule,calculation_type,calculation_source,provider_calculation_sources)")
        .in("payment_method_id", methodIds).eq("is_active", true).order("sort_order"),
      supabaseAdmin.from("payment_methods")
        .select("id,production_threshold_config")
        .eq("company_id", companyId)
        .in("id", methodIds),
      supabaseAdmin.from("payment_field_provider_metrics")
        .select("payment_field_id,provider_id,provider_model_id,provider_production_metrics(source_key)")
        .eq("company_id", companyId)
        .in("provider_id", providerIds)
    ])
    : [{ data: [], error: null }, { data: [], error: null }, { data: [], error: null }];
  const configurationError = componentsResult.error ?? paymentMethodsResult.error ?? productionSourcesResult.error;
  if (configurationError) return failMappingRead("Payment configuration read failed", configurationError);
  const methodThresholdConfigById = new Map(
    (paymentMethodsResult.data ?? []).map((method) => [method.id, method.production_threshold_config])
  );
  const thresholdRelevant = mappings.some((mapping) => Boolean(mapping.production_threshold_config))
    || [...methodThresholdConfigById.values()].some(Boolean);
  let rows = incomingRows;
  if (thresholdRelevant) {
    const historicalProviderMemberIds = [...new Set(mappings
      .map((mapping) => clean(mapping.provider_member_id))
      .filter(Boolean))];
    const existingRequests = [];
    for (let index = 0; index < historicalProviderMemberIds.length; index += 100) {
      existingRequests.push(readAllRows(supabaseAdmin.from("cps_shipment_daily")
        .select("amazon_delivery,assigned_count,c_return,client,company_id,mfn,mfn_return,provider_employee_id,provider_employee_name,raw_row_count,shipment_type,source_batch_id,station_code,swa_delivery,total_activity,total_delivery,updated_at,work_date")
        .eq("company_id", companyId)
        .in("provider_employee_id", historicalProviderMemberIds.slice(index, index + 100))
        .gte("work_date", historyFrom)
        .lte("work_date", affectedThrough)
        .order("work_date")));
    }
    const existingResults = await Promise.all(existingRequests);
    const existingError = existingResults.find((result) => result.error)?.error;
    if (existingError) return failMappingRead("Existing production history read failed", existingError);
    const existingRows = existingResults.flatMap((result) => (result.data ?? []) as AmazonAggregateRow[]);
    rows = mergeReportImportShipmentMonthRows(
      replacementScope
        ? retainRowsOutsideReportImportReplacement(existingRows, replacementScope)
        : existingRows,
      incomingRows
    );
  }
  const stationCodeById = new Map((stationsResult.data ?? []).map((station) => [station.id, String(station.station_code)]));
  const stationModelById = new Map((stationsResult.data ?? []).map((station) => [station.id, station.location_model_id]));
  const providerLabelsById = new Map((providersResult.data ?? []).map((provider) => [
    provider.id,
    [provider.code, provider.name].filter((label): label is string => Boolean(label))
  ]));
  const mappingScope = { providerLabelsById, stationCodeById };
  const productionSources = (productionSourcesResult.data ?? []) as Array<{
    payment_field_id: string;
    provider_id: string;
    provider_model_id: string | null;
    provider_production_metrics: { source_key?: string | null } | Array<{ source_key?: string | null }> | null;
  }>;
  const productionSourceFor = (mapping: (typeof mappings)[number], fieldId: string | null | undefined) => {
    if (!fieldId || !mapping.provider_id) return "";
    const stationModelId = mapping.station_id ? stationModelById.get(mapping.station_id) : null;
    const candidates = productionSources.filter((selection) =>
      selection.payment_field_id === fieldId
      && selection.provider_id === mapping.provider_id
      && (!selection.provider_model_id || selection.provider_model_id === stationModelId)
    );
    const selected = candidates.find((selection) => selection.provider_model_id === stationModelId)
      ?? candidates.find((selection) => !selection.provider_model_id);
    const metric = Array.isArray(selected?.provider_production_metrics)
      ? selected?.provider_production_metrics[0]
      : selected?.provider_production_metrics;
    return clean(metric?.source_key);
  };
  const componentsByMethod = new Map<string, typeof componentsResult.data>();
  (componentsResult.data ?? []).forEach((component) => {
    const list = componentsByMethod.get(component.payment_method_id) ?? [];
    list.push(component);
    componentsByMethod.set(component.payment_method_id, list);
  });
  const attendanceMethodIds = new Set((componentsResult.data ?? []).flatMap((component) => {
    const field = Array.isArray(component.payment_fields) ? component.payment_fields[0] : component.payment_fields;
    return key(field?.calculation_source) === "attendanceeligibility" ? [component.payment_method_id] : [];
  }));
  const attendanceContext = attendanceMethodIds.size
    ? await loadAmazonMappingAttendance(
      companyId,
      rows,
      mappings,
      attendanceCaptureHistory,
      mappingScope,
      replacementScope,
      strict
    )
    : {
      attendanceByWorkforceDate: new Map<string, ReportImportAttendanceRow>(),
      cumulativeAttendanceUnitsBefore: new Map<string, number>(),
      workforceIndex: currentWorkforceIndex
    };
  if (!attendanceContext) return failMappingRead("Attendance context read failed", "Attendance data is unavailable");

  const mappingSelections = rows.map((row) => ({
    row,
    mappingSelection: selectReportImportMapping(
      mappings,
      row,
      mappingScope,
      attendanceContext.workforceIndex
    )
  }));
  const productionThresholdInputs: WorkforceProductionThresholdInput[] = [];
  mappingSelections.forEach(({ row, mappingSelection }) => {
    const mapping = mappingSelection.mapping;
    if (!mapping) return;
    const worker = canonicalWorkforceForMapping(mapping, attendanceContext.workforceIndex);
    if (!worker) return;
    const values = (mapping.payment_values && typeof mapping.payment_values === "object" ? mapping.payment_values : {}) as Record<string, unknown>;
    const components = mapping.payment_method_id ? componentsByMethod.get(mapping.payment_method_id) ?? [] : [];
    components.forEach((component, componentIndex) => {
      const field = Array.isArray(component.payment_fields) ? component.payment_fields[0] : component.payment_fields;
      const componentCode = clean(field?.code || component.component_code).toUpperCase();
      const calculationType = clean(field?.calculation_type || (component.component_type === "production" ? "count_x_rate" : "fixed_daily"));
      const productionComponent = component.component_type === "production" || calculationType === "count_x_rate";
      if (!productionComponent) return;
      const legacySources = field?.provider_calculation_sources as Record<string, unknown> | null;
      const source = productionSourceFor(mapping, field?.id || component.payment_field_id)
        || clean(legacySources?.[providerKey] || field?.calculation_source || componentCode);
      const rawRate = Number(values[componentCode] ?? values[component.component_code] ?? 0);
      productionThresholdInputs.push({
        id: amazonProductionAllocationId(row, mapping.id, componentCode, componentIndex),
        workforceId: worker.id,
        mappingId: mapping.id,
        date: row.work_date,
        effectiveFrom: mapping.effective_from,
        effectiveTo: mapping.effective_to,
        componentCode,
        componentOrder: Number(component.sort_order ?? componentIndex),
        reportedUnits: productionForSource(row, source),
        rate: Number.isFinite(rawRate) ? rawRate : 0,
        thresholdConfig: mapping.production_threshold_config,
        methodThresholdConfig: mapping.payment_method_id
          ? methodThresholdConfigById.get(mapping.payment_method_id)
          : null
      });
    });
  });
  const productionThresholdAllocations = allocateReportImportProductionThresholds(productionThresholdInputs);

  const consumedAttendancePayments = new Set<string>();
  const unavailableAttendancePayments = new Set<string>();
  const unresolvedRow = (row: AmazonAggregateRow, status: string) => ({
    ...row,
    c_return_rate: 0,
    da_total_pay: 0,
    del_rate: 0,
    fuel_pay: 0,
    fuel_rate: 0,
    mapped_at: null,
    mapping_status: status,
    mfn_rate: 0,
    mfn_return_rate: 0,
    mg_pay: 0,
    mg_salary: 0,
    variable_pay: 0
  });
  return mappingSelections.map(({ row, mappingSelection }) => {
    const mapping = mappingSelection.mapping;
    // A DA with no active payment mapping row at all previously left del_rate
    // (and the other rate columns) completely unset here, which the upsert
    // then sends through as null -- tripping cps_shipment_daily's del_rate
    // NOT NULL constraint exactly like the NaN case above, just from a
    // different cause (no mapping row vs. a garbage delivery_rate value on
    // an existing one). Confirmed live: a 2026-09-04 batch failed on this
    // exact path for an unmapped provider_employee_id. Every rate column the
    // DB requires must default to 0 here too, not just when a mapping exists.
    if (!mapping) return unresolvedRow(row, mappingSelection.status === "identity_conflict" ? "Conflicting or missing DropX identity" : "Unmapped");
    const values = (mapping.payment_values && typeof mapping.payment_values === "object" ? mapping.payment_values : {}) as Record<string, unknown>;
    let variablePay = 0;
    let mgPay = 0;
    let fuelPay = 0;
    let attendanceConfigurationMissing = false;
    let productionThresholdConfigurationMissing = false;
    const components = mapping.payment_method_id ? componentsByMethod.get(mapping.payment_method_id) ?? [] : [];
    components.forEach((component, componentIndex) => {
      const field = Array.isArray(component.payment_fields) ? component.payment_fields[0] : component.payment_fields;
      const componentCode = clean(field?.code || component.component_code).toUpperCase();
      const fieldText = `${componentCode} ${field?.label ?? ""}`.toUpperCase();
      const legacySources = field?.provider_calculation_sources as Record<string, unknown> | null;
      const source = productionSourceFor(mapping, field?.id || component.payment_field_id)
        || clean(legacySources?.[providerKey] || field?.calculation_source || componentCode);
      const rate = Number(values[componentCode] ?? values[component.component_code] ?? 0);
      const calculationType = clean(field?.calculation_type || (component.component_type === "production" ? "count_x_rate" : "fixed_daily"));
      const schedule = clean(field?.pay_schedule || component.pay_schedule);
      const productionComponent = component.component_type === "production" || calculationType === "count_x_rate";
      const attendanceComponent = !productionComponent && key(field?.calculation_source) === "attendanceeligibility";
      const worker = attendanceComponent
        ? canonicalWorkforceForMapping(mapping, attendanceContext.workforceIndex)
        : undefined;
      const attendance = worker
        ? attendanceContext.attendanceByWorkforceDate.get(`${worker.id}|${row.work_date}`)
        : undefined;
      const attendancePaymentKey = worker ? `${worker.id}|${row.work_date}|${componentCode}` : "";
      const includeAttendancePayment = Boolean(attendancePaymentKey) && !consumedAttendancePayments.has(attendancePaymentKey);
      if (attendanceComponent && !worker) attendanceConfigurationMissing = true;
      if (attendancePaymentKey && unavailableAttendancePayments.has(attendancePaymentKey)) attendanceConfigurationMissing = true;
      if (attendanceComponent && includeAttendancePayment) consumedAttendancePayments.add(attendancePaymentKey);
      let amount = 0;
      if (productionComponent) {
        const allocation = productionThresholdAllocations.get(
          amazonProductionAllocationId(row, mapping.id, componentCode, componentIndex)
        );
        productionThresholdConfigurationMissing ||= allocation?.thresholdConfigurationMissing ?? false;
        amount = allocation?.amount ?? 0;
      } else if (attendanceComponent && includeAttendancePayment) {
        const attendanceCalculation = directPayForDay({ [componentCode]: rate }, [{
            component_code: componentCode,
            component_type: component.component_type,
            label: field?.label,
            pay_schedule: schedule,
            calculation_type: calculationType,
            calculation_source: "attendance_eligibility"
          }], row.work_date, attendance, {
            policyHistory: paymentPolicyHistory,
            cumulativeAttendanceUnitsBefore: worker
              ? attendanceContext.cumulativeAttendanceUnitsBefore.get(`${worker.id}|${row.work_date}`) ?? 0
              : 0,
            attendanceSource: workforceAttendanceCaptureSettingForDate(attendanceCaptureHistory, row.work_date).capture_method
          });
        if (attendanceCalculation.missing) unavailableAttendancePayments.add(attendancePaymentKey);
        attendanceConfigurationMissing ||= attendanceCalculation.missing;
        amount = attendanceCalculation.total;
      } else if (!attendanceComponent) {
        amount = schedule === "per_month" || calculationType === "fixed_monthly"
          ? rate / daysInMonth(row.work_date)
          : rate;
      }
      if (/FUEL|KILOMET|\bKM\b/.test(fieldText)) fuelPay += amount;
      else if (/SALARY|GUARANTEE|\bMG\b|FIXED/.test(fieldText)) mgPay += amount;
      else variablePay += amount;
    });

    // Number(mapping.delivery_rate ?? 0) still comes out NaN (which the
    // upsert then sends through as null, tripping cps_shipment_daily's
    // del_rate NOT NULL constraint) whenever delivery_rate is present but
    // non-numeric, e.g. "" — confirmed live: a 2026-09-01 batch failed with
    // exactly that constraint violation for a provider_employee_id whose
    // mapping row had an empty-string delivery_rate rather than a real null.
    const deliveryRateRaw = Number(mapping.delivery_rate ?? 0);
    const deliveryRate = Number.isFinite(deliveryRateRaw) ? deliveryRateRaw : 0;
    const cReturnRate = Number(mapping.pickup_rate ?? 0);
    const mfnRate = Number(mapping.mfn_rate ?? 0);
    const mfnReturnRate = Number(mapping.mfn_return_rate ?? 0);
    if (!components.length) {
      variablePay = row.total_delivery * deliveryRate + row.c_return * cReturnRate + row.mfn * mfnRate + row.mfn_return * mfnReturnRate;
    }
    const legacyFuelRate = Number(mapping.fuel_rate ?? 0);
    if (!fuelPay && legacyFuelRate) fuelPay = row.total_delivery * legacyFuelRate;
    const guarantee = Number(mapping.guarantee_amount ?? 0);
    const guaranteeDaily = /month/i.test(String(mapping.guarantee_schedule ?? "")) ? guarantee / daysInMonth(row.work_date) : guarantee;
    if (guaranteeDaily > variablePay + mgPay) mgPay += guaranteeDaily - variablePay - mgPay;
    const configured = Boolean(mapping.payment_method_id || components.length || deliveryRate || cReturnRate || mfnRate || mfnReturnRate || legacyFuelRate || guarantee);
    return {
      ...row,
      c_return_rate: cReturnRate,
      da_total_pay: variablePay + mgPay + fuelPay,
      del_rate: deliveryRate,
      fuel_pay: fuelPay,
      fuel_rate: legacyFuelRate,
      mapped_at: new Date().toISOString(),
      mapping_status: productionThresholdConfigurationMissing
        ? "Combined production minimum missing"
        : reportImportMappingStatus(configured, attendanceConfigurationMissing),
      mfn_rate: mfnRate,
      mfn_return_rate: mfnReturnRate,
      mg_pay: mgPay,
      mg_salary: guaranteeDaily,
      pay_type: clean(mapping.pay_type) || (mapping.payment_method_id ? "Configured" : null),
      variable_pay: variablePay
    };
  });
}

function parseFuel(raw: RawRecord, rowNumber: number, provider: "IOC" | "BPCL"): NormalizedImport | null {
  const transactionId = clean(findValue(raw, provider === "IOC" ? ["Txn ID", "Transaction ID"] : ["Transaction ID", "Txn ID"])) || `${provider}-${rowNumber}-${rowHash(raw).slice(0, 10)}`;
  const transactionDate = parseDate(findValue(raw, provider === "IOC" ? ["Txn Date", "Transaction Date"] : ["Transaction Date", "Txn Date"]));
  const vehicleNo = normalizeVehicle(findValue(raw, provider === "IOC" ? ["Vehicle No. (Card)", "VehicleNo (User Entry)", "Vehicle Number"] : ["Vehicle Number", "Name of Card", "Custom Card Name"]));
  const amount = toNumber(findValue(raw, provider === "IOC" ? ["Amount", "Purchase Amount(Rs.)", "Total Transaction Amount (Rs.)"] : ["Purchase Amount(Rs.)", "Total Transaction Amount (Rs.)", "Amount"]));
  const litres = toNumber(findValue(raw, provider === "IOC" ? ["Quantity", "Product Volume /  Quantity (Litres)"] : ["Product Volume /  Quantity (Litres)", "Quantity"]));
  if (!transactionDate || amount <= 0) return null;
  const stationCode = normalizeStation(findValue(raw, ["Station Code", "Location Code", "Station"]));

  return {
    amount,
    normalizedData: {
      amount,
      product: findValue(raw, ["Product", "Product Name"]),
      provider,
      station_code: stationCode || null,
      transaction_date: transactionDate,
      transaction_id: transactionId,
      vehicle_no: vehicleNo || null,
      litres
    },
    stationCode: stationCode || undefined,
    workDate: transactionDate
  };
}

function parseCashbook(raw: RawRecord): NormalizedImport | null {
  const expenseDate = parseDate(findValue(raw, ["Date", "Expense Date", "Payment Date", "Txn Date"]));
  const stationCode = normalizeStation(findValue(raw, ["Station Code", "Station", "Location", "Location Code", "Branch", "Hub"]));
  const amount = Math.abs(toNumber(findValue(raw, ["Amount", "Debit", "Expenses", "Expense Amount", "Paid Amount"])));
  const paymentStatus = clean(findValue(raw, ["Payment Status", "Status"])).toLowerCase();
  if (paymentStatus && !["success", "successful", "completed", "paid"].includes(paymentStatus)) return null;
  if (!expenseDate || !stationCode || amount <= 0) return null;
  const head = cashbookHead(raw);
  return {
    amount,
    normalizedData: {
      amount,
      category: findValue(raw, ["Category", "Head"]),
      cps_head: head,
      cps_sub_head: findValue(raw, ["Sub Head", "Sub Category"]),
      expense_date: expenseDate,
      expense_type: findValue(raw, ["Expense Type", "Type"]),
      remarks: findValue(raw, ["Remarks", "Remark", "Narration", "Description", "Note"]),
      transaction_id: findValue(raw, ["Txn Id", "Txn ID", "Transaction ID"]),
      station_code: stationCode
    },
    stationCode,
    workDate: expenseDate
  };
}

function parseFile(sourceType: CoreSourceType, rows: SheetRow[]) {
  const headerIndex = locateHeader(rows, sourceType === "amazon_shipments"
    ? ["holder_employee_id", "Station Code", "Delivered"]
    : sourceType === "cashbook"
      ? ["Amount", "Expenses", "Station Code", "Branch", "Expense Date", "Date"]
      : ["Transaction ID", "Txn ID", "Vehicle Number"]);
  const records = rowsToRecords(rows, headerIndex);
  return records.map(({ raw, rowNumber }) => {
    const normalized = sourceType === "amazon_shipments"
      ? parseAmazon(raw, rowNumber)
      : sourceType === "iocl_fuel"
        ? parseFuel(raw, rowNumber, "IOC")
        : sourceType === "bpcl_fuel"
          ? parseFuel(raw, rowNumber, "BPCL")
          : parseCashbook(raw);
    return { normalized, raw, rowNumber };
  });
}

function parseGenericFile(rows: SheetRow[]) {
  const headerIndex = rows.findIndex((row) => row.map(clean).filter(Boolean).length >= 2);
  if (headerIndex < 0) throw new Error("Could not find a usable header row in this file.");
  return rowsToRecords(rows, headerIndex).map(({ raw, rowNumber }) => {
    const workDate = parseDate(findValue(raw, [
      "report_date", "date", "invitation_date", "cash_with_associate_dt", "created_at"
    ]));
    const stationCode = normalizeStation(findValue(raw, ["station_code", "station", "location", "hub"]));
    const externalWorkerId = clean(findValue(raw, [
      "transporter_id", "tracking_id", "employee_id", "associate_id", "rabbit_id"
    ]));
    return {
      normalized: {
        externalWorkerId: externalWorkerId || undefined,
        normalizedData: { ...raw },
        stationCode: stationCode || undefined,
        workDate: workDate || undefined
      },
      raw,
      rowNumber
    };
  });
}

function measurement(value: unknown, dimension: "length" | "weight") {
  const text = clean(value).toLowerCase();
  const number = Number(text.match(/-?\d+(?:\.\d+)?/)?.[0] ?? NaN);
  if (!Number.isFinite(number) || number < 0) return null;
  if (dimension === "weight") {
    if (/\b(?:g|gram|grams)\b/.test(text) && !/\bkg\b/.test(text)) return number / 1000;
    if (/\b(?:lb|lbs|pound|pounds)\b/.test(text)) return number * 0.45359237;
    return number;
  }
  if (/\bmm\b/.test(text)) return number / 10;
  if (/\b(?:m|meter|meters)\b/.test(text) && !/\bcm\b/.test(text)) return number * 100;
  if (/\b(?:in|inch|inches)\b/.test(text)) return number * 2.54;
  return number;
}

function timestamp(value: unknown) {
  const text = clean(value);
  if (!text) return null;
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function parseDeliveredShipmentFacts(rows: SheetRow[], companyId: string, batchId: string, selectedStation: string, selectedDate: string, allowedStations: Set<string>) {
  const headerIndex = locateHeader(rows, ["Tracking ID"]);
  const records = rowsToRecords(rows, headerIndex);
  const rejected: Array<{ rowNumber: number; issue: string }> = [];
  const byTrackingId = new Map<string, DeliveredShipmentFact>();
  // The file represents a single report business date (chosen at upload time,
  // normally D-1). Amazon's own "Last Updated Time" column routinely spills a
  // handful of rows past midnight into the next calendar day — bucketing by
  // that raw per-row timestamp instead of the selected report date scattered
  // one file's shipments across two dates, so the checklist total for the
  // intended day never matched the upload log's imported row count. Always
  // trust the selected report date; only fall back to the row's own
  // timestamp when no report date was supplied.
  records.forEach(({ raw, rowNumber }) => {
    const trackingId = clean(findValue(raw, ["Tracking ID", "Tracking Number", "Shipment ID"]));
    const stationCode = normalizeStation(findValue(raw, ["Station", "Station Code", "Delivery Station"])) || selectedStation;
    const lastUpdatedAt = timestamp(findValue(raw, ["Last Updated Time", "Delivery Time", "Delivered At"]));
    const driverId = clean(findValue(raw, ["Driver ID", "Associate ID", "DA ID"])).toUpperCase();
    const postalCode = clean(findValue(raw, ["Postal", "Pincode", "Postal Code"])).match(/\d{6}/)?.[0] ?? "";
    const finalState = clean(findValue(raw, ["State", "Final State", "Shipment State"]));
    const lastScanStatus = clean(findValue(raw, ["Last Scan Status", "Scan Status"]));
    if (!trackingId || !stationCode || !lastUpdatedAt || !driverId || !postalCode) {
      rejected.push({ rowNumber, issue: "Missing tracking ID, station, timestamp, Driver ID or postal code." });
      return;
    }
    if (!allowedStations.has(stationCode)) {
      rejected.push({ rowNumber, issue: `Station ${stationCode} is not mapped under ${selectedStation}.` });
      return;
    }
    if (lastScanStatus && key(lastScanStatus) !== "successful") {
      rejected.push({ rowNumber, issue: `Last scan status is ${lastScanStatus}.` });
      return;
    }
    const lengthCm = measurement(findValue(raw, ["Package Length", "Length"]), "length");
    const widthCm = measurement(findValue(raw, ["Package Width", "Width"]), "length");
    const heightCm = measurement(findValue(raw, ["Package Height", "Height"]), "length");
    const actualWeightKg = measurement(findValue(raw, ["Package Weight", "Weight"]), "weight");
    const cubicVolumeCm3 = lengthCm != null && widthCm != null && heightCm != null
      ? lengthCm * widthCm * heightCm
      : null;
    const fact: DeliveredShipmentFact = {
      actual_weight_kg: actualWeightKg,
      city: clean(findValue(raw, ["City"])) || null,
      company_id: companyId,
      cubic_volume_cm3: cubicVolumeCm3,
      driver_id: driverId,
      driver_name: clean(findValue(raw, ["Driver Name", "Associate Name", "Last Scan By"])) || null,
      final_state: finalState,
      height_cm: heightCm,
      last_scan_status: lastScanStatus || null,
      last_updated_at: lastUpdatedAt,
      length_cm: lengthCm,
      package_count: Math.max(1, toNumber(findValue(raw, ["Package Count"])) || 1),
      postal_code: postalCode,
      // Shipment facts already persist every field used by capacity, CPS and
      // volumetric analysis. Repeating the full spreadsheet row here makes
      // large monthly files several times larger over the database API.
      raw_payload: {},
      source_batch_id: batchId,
      station_code: stationCode,
      tracking_id: trackingId,
      updated_at: new Date().toISOString(),
      width_cm: widthCm,
      work_date: selectedDate || lastUpdatedAt.slice(0, 10)
    };
    const existing = byTrackingId.get(trackingId);
    if (!existing || existing.last_updated_at <= fact.last_updated_at) byTrackingId.set(trackingId, fact);
  });
  return { facts: [...byTrackingId.values()], rejected, sourceRows: records.length };
}

function parseInboundShipmentFacts(rows: SheetRow[], companyId: string, batchId: string, selectedStation: string, selectedDate: string, allowedStations: Set<string>, fileName: string) {
  const headerIndex = locateHeader(rows, ["Tracking ID", "Tracking Number", "Shipment ID", "Container Id", "Container ID"]);
  const records = rowsToRecords(rows, headerIndex);
  const headers = rows[headerIndex].map(key);
  const isContainerHierarchy = headers.includes(key("Container Id")) && !headers.some((header) =>
    [key("Tracking ID"), key("Tracking Number"), key("Shipment ID")].includes(header));
  const normalizedFileName = key(fileName);
  const fileStation = [...allowedStations]
    .sort((left, right) => right.length - left.length)
    .find((station) => normalizedFileName.includes(key(station))) ?? "";
  const fallbackStation = selectedStation || fileStation;
  const rejected: Array<{ rowNumber: number; issue: string }> = [];
  const byTrackingId = new Map<string, InboundShipmentFact>();
  const embeddedDates = new Set(records.map(({ raw }) => parseDate(findValue(raw, [
    "Estimated Arrival Date", "Expected Arrival Date", "Arrival Date",
    "Promised Delivery Date", "Scheduled Delivery Start time"
  ]))).filter(Boolean));
  const preserveEmbeddedDates = embeddedDates.size > 1;
  records.forEach(({ raw, rowNumber }) => {
    const trackingId = clean(findValue(raw, ["Tracking ID", "Tracking Number", "Shipment ID", "Container Id", "Container ID"]));
    const servingStation = inboundServingStation(raw, fallbackStation);
    const stationCode = servingStation.stationCode;
    const embeddedArrivalDate = parseDate(findValue(raw, [
      "Estimated Arrival Date", "Expected Arrival Date", "Arrival Date",
      "Promised Delivery Date", "Scheduled Delivery Start time"
    ]));
    const dockArrivalDate = parseDate(findValue(raw, ["Dock Arrival Date"]));
    const expectedArrivalDate = dockArrivalDate || (preserveEmbeddedDates ? embeddedArrivalDate : selectedDate || embeddedArrivalDate);
    const postalCode = clean(findValue(raw, ["Postal", "Pincode", "Postal Code"])).match(/\d{6}/)?.[0] ?? "";
    const containerCount = clean(findValue(raw, ["Container Count"]));
    if (isContainerHierarchy && containerCount && !/^0\s*items?$/i.test(containerCount)) return;
    if (!trackingId || !stationCode || !expectedArrivalDate || (!isContainerHierarchy && !postalCode && !dockArrivalDate)) {
      rejected.push({ rowNumber, issue: isContainerHierarchy
        ? "Missing container ID, station code in filename, or selected inbound date."
        : "Missing tracking ID, station, expected-arrival date or postal code." });
      return;
    }
    if (!allowedStations.has(stationCode)) {
      rejected.push({ rowNumber, issue: `Station ${stationCode} is not mapped under ${selectedStation}.` });
      return;
    }
    const lengthCm = measurement(findValue(raw, ["Package Length", "Length"]), "length");
    const widthCm = measurement(findValue(raw, ["Package Width", "Width"]), "length");
    const heightCm = measurement(findValue(raw, ["Package Height", "Height"]), "length");
    const actualWeightKg = measurement(findValue(raw, ["Package Weight", "Weight"]), "weight");
    const cubicVolumeCm3 = lengthCm != null && widthCm != null && heightCm != null
      ? lengthCm * widthCm * heightCm
      : null;
    const fact: InboundShipmentFact = {
      actual_weight_kg: actualWeightKg,
      city: clean(findValue(raw, ["City"])) || null,
      company_id: companyId,
      cubic_volume_cm3: cubicVolumeCm3,
      expected_arrival_date: expectedArrivalDate,
      height_cm: heightCm,
      length_cm: lengthCm,
      package_count: isContainerHierarchy ? 1 : Math.max(1, toNumber(findValue(raw, ["Package Count"])) || 1),
      postal_code: postalCode,
      raw_payload: { ...(isContainerHierarchy ? { source_format: "container_hierarchy" } : {}),
        serving_station_code: servingStation.explicit ? stationCode : "",
        station_source_field: servingStation.sourceField, receiving_station_code: fallbackStation || "", dock_arrival_date: dockArrivalDate || "" },
      shipment_state: isContainerHierarchy ? "Inbound container" : clean(findValue(raw, ["State", "Shipment State"])) || null,
      snapshot_at: timestamp(findValue(raw, ["Last Updated Time", "Snapshot Time", "Report Time"])),
      source_batch_id: batchId,
      station_code: stationCode,
      tracking_id: trackingId,
      updated_at: new Date().toISOString(),
      width_cm: widthCm
    };
    const existing = byTrackingId.get(trackingId);
    if (!existing || (existing.snapshot_at ?? "") <= (fact.snapshot_at ?? "")) byTrackingId.set(trackingId, fact);
  });
  return { facts: [...byTrackingId.values()], rejected, sourceRows: records.length };
}

async function mapFuelStations(companyId: string, rows: Array<{ normalized: NormalizedImport | null }>) {
  if (!supabaseAdmin) return;
  const vehicles = Array.from(new Set(rows.map((row) => clean(row.normalized?.normalizedData.vehicle_no)).filter(Boolean)));
  if (!vehicles.length) return;
  const { data } = await supabaseAdmin
    .from("fleet_vehicles")
    .select("vehicle_no, station_code")
    .eq("company_id", companyId)
    .in("vehicle_no", vehicles);
  const stationByVehicle = new Map((data ?? []).map((row) => [normalizeVehicle(row.vehicle_no), normalizeStation(row.station_code)]));
  rows.forEach((row) => {
    if (!row.normalized || row.normalized.stationCode) return;
    const vehicleStation = stationByVehicle.get(normalizeVehicle(row.normalized.normalizedData.vehicle_no));
    if (!vehicleStation) return;
    row.normalized.stationCode = vehicleStation;
    row.normalized.normalizedData.station_code = vehicleStation;
  });
}

async function recalculateCps(
  companyId: string,
  touched: Array<{ stationCode?: string; workDate?: string }>,
  options: { strict?: boolean } = {}
) {
  if (!supabaseAdmin) return;
  const admin = supabaseAdmin;
  const pairs = Array.from(new Map(touched
    .filter((item) => item.stationCode && item.workDate)
    .map((item) => [`${item.workDate}|${item.stationCode}`, { workDate: item.workDate!, stationCode: item.stationCode! }])
  ).values());

  await mapWithConcurrency(pairs, 6, async (pair) => {
    const [shipments, fuel, cashbook, target] = await Promise.all([
      admin
        .from("cps_shipment_daily")
        .select("total_delivery, total_activity, c_return, mfn, mfn_return, da_total_pay")
        .eq("company_id", companyId)
        .eq("work_date", pair.workDate)
        .eq("station_code", pair.stationCode),
      admin
        .from("cps_fuel_daily")
        .select("amount, provider, product, vehicle_no")
        .eq("company_id", companyId)
        .eq("transaction_date", pair.workDate)
        .eq("station_code", pair.stationCode),
      admin
        .from("cps_cashbook_daily")
        .select("amount, cps_head, cps_sub_head, category, expense_type")
        .eq("company_id", companyId)
        .eq("expense_date", pair.workDate)
        .eq("station_code", pair.stationCode),
      admin
        .from("cps_station_targets")
        .select("target_cps")
        .eq("company_id", companyId)
        .eq("station_code", pair.stationCode)
        .eq("is_active", true)
        .lte("effective_from", pair.workDate)
        .order("effective_from", { ascending: false })
        .limit(1)
        .maybeSingle()
    ]);
    const readError = shipments.error ?? fuel.error ?? cashbook.error ?? target.error;
    if (readError) {
      if (options.strict) {
        throw new Error(`CPS source read failed for ${pair.stationCode} on ${pair.workDate}: ${readableError(readError)}`);
      }
      return;
    }

    const totalDelivery = (shipments.data ?? []).reduce((sum, row) => sum + Number(row.total_delivery ?? 0), 0);
    const totalActivity = (shipments.data ?? []).reduce((sum, row) => sum + Number(row.total_activity ?? 0), 0);
    const cReturn = (shipments.data ?? []).reduce((sum, row) => sum + Number(row.c_return ?? 0), 0);
    const mfn = (shipments.data ?? []).reduce((sum, row) => sum + Number(row.mfn ?? 0), 0);
    const mfnReturn = (shipments.data ?? []).reduce((sum, row) => sum + Number(row.mfn_return ?? 0), 0);
    const shipmentDaPay = (shipments.data ?? []).reduce((sum, row) => sum + Number(row.da_total_pay ?? 0), 0);
    const importedFuelCost = (fuel.data ?? []).reduce((sum, row) => sum + Number(row.amount ?? 0), 0);
    const cashRows = cashbook.data ?? [];
    const cashVan = cashRows.filter((row) => row.cps_head === "VAN CPS").reduce((sum, row) => sum + Number(row.amount ?? 0), 0);
    const daPayCost = shipmentDaPay + cashRows.filter((row) => row.cps_head === "DA Variable CPS").reduce((sum, row) => sum + Number(row.amount ?? 0), 0);
    const staffCost = cashRows.filter((row) => row.cps_head === "UTR CPS").reduce((sum, row) => sum + Number(row.amount ?? 0), 0);
    const otherCost = cashRows.filter((row) => row.cps_head === "Other CPS").reduce((sum, row) => sum + Number(row.amount ?? 0), 0);
    const fuelCost = importedFuelCost;
    const vehicleCost = cashVan;
    const rentCost = 0;
    const vanCost = fuelCost + vehicleCost;
    const utrCost = staffCost;
    const totalCost = daPayCost + utrCost + vanCost + otherCost;
    const divisor = totalDelivery > 0 ? totalDelivery : 0;
    const targetCps = Number(target.data?.target_cps ?? 0);
    const overallCps = divisor ? totalCost / divisor : 0;
    const targetGap = targetCps ? targetCps - overallCps : 0;
    const targetImpact = targetCps ? targetGap * totalDelivery : 0;

    const breakupRows: CpsBreakupRow[] = [];
    const addBreakup = (head: string, subHead: string, source: string, amount: number, count = totalDelivery, notes: string | null = null) => {
      if (!amount && !count) return;
      breakupRows.push({
        amount,
        company_id: companyId,
        count,
        cps: count ? amount / count : 0,
        head,
        notes,
        source,
        station_code: pair.stationCode,
        sub_head: subHead,
        work_date: pair.workDate
      });
    };

    addBreakup("DA Variable CPS", "Mapped DA payout", "Provider payroll mapping", shipmentDaPay);
    addBreakup("DA Variable CPS", "Cashbook DA payout", "Cashbook", daPayCost - shipmentDaPay);
    addBreakup("UTR CPS", "Staff / UTR payout", "Cashbook / Payroll", utrCost);
    addBreakup("VAN CPS", "Fuel card spend", "Fuel import", fuelCost);
    addBreakup("VAN CPS", "Vehicle cashbook spend", "Cashbook", vehicleCost);
    addBreakup("Other CPS", "Other operating expense", "Cashbook", otherCost);

    const deletedBreakup = await admin
      .from("cps_cost_breakup_daily")
      .delete()
      .eq("company_id", companyId)
      .eq("work_date", pair.workDate)
      .eq("station_code", pair.stationCode);
    if (deletedBreakup.error && options.strict) {
      throw new Error(`CPS breakup reset failed for ${pair.stationCode} on ${pair.workDate}: ${readableError(deletedBreakup.error)}`);
    }
    if (breakupRows.length) {
      const insertedBreakup = await admin.from("cps_cost_breakup_daily").insert(breakupRows);
      if (insertedBreakup.error && options.strict) {
        throw new Error(`CPS breakup save failed for ${pair.stationCode} on ${pair.workDate}: ${readableError(insertedBreakup.error)}`);
      }
    }

    const savedCps = await admin.from("cps_station_daily").upsert({
      company_id: companyId,
      work_date: pair.workDate,
      station_code: pair.stationCode,
      total_delivery: totalDelivery,
      total_activity: totalActivity,
      c_return: cReturn,
      mfn,
      mfn_return: mfnReturn,
      da_pay_cost: daPayCost,
      staff_cost: staffCost,
      fuel_cost: fuelCost,
      vehicle_cost: vehicleCost,
      rent_cost: rentCost,
      other_cost: otherCost,
      total_cost: totalCost,
      da_cps: divisor ? daPayCost / divisor : 0,
      staff_cps: divisor ? staffCost / divisor : 0,
      fuel_cps: divisor ? vanCost / divisor : 0,
      other_cps: divisor ? otherCost / divisor : 0,
      utr_cost: utrCost,
      van_cost: vanCost,
      overall_cps: overallCps,
      target_cps: targetCps,
      target_gap: targetGap,
      target_impact: targetImpact,
      calculated_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    }, { onConflict: "company_id,work_date,station_code" });
    if (savedCps.error && options.strict) {
      throw new Error(`CPS daily save failed for ${pair.stationCode} on ${pair.workDate}: ${readableError(savedCps.error)}`);
    }
  });
}

function databaseSetupError(message: string) {
  if (message.includes("does not exist") || message.includes("schema cache")) {
    return Response.json({ error: `${message} Run scripts/cps_report_imports_v1.sql in Supabase SQL Editor, then retry.` }, { status: 400 });
  }
  return Response.json({ error: message }, { status: 400 });
}

async function loadExistingImportHashes(companyId: string, sourceType: SourceType, hashes: string[]) {
  if (!supabaseAdmin || !hashes.length) return new Set<string>();
  const existing = new Set<string>();
  for (let index = 0; index < hashes.length; index += HASH_LOOKUP_CHUNK_SIZE) {
    const chunk = hashes.slice(index, index + HASH_LOOKUP_CHUNK_SIZE);
    const { data, error } = await supabaseAdmin
      .from("report_import_rows")
      .select("row_hash")
      .eq("company_id", companyId)
      .eq("source_type", sourceType)
      .eq("status", "Imported")
      .in("row_hash", chunk);
    if (error) {
      const message = readableError(error);
      if (message.includes("does not exist") || message.includes("schema cache")) {
        throw new Error(`report_import_rows hash lookup rows ${index + 1}-${index + chunk.length}: ${message}`);
      }
      console.warn(`Skipping historical duplicate lookup rows ${index + 1}-${index + chunk.length}: ${message}`);
      continue;
    }
    (data ?? []).forEach((row) => existing.add(row.row_hash));
  }
  return existing;
}

async function auditParsedRows(companyId: string, sourceType: SourceType, parsed: Array<{ normalized: NormalizedImport | null; raw: RawRecord; rowNumber: number }>, dedupeFields: string[] = []) {
  const rows = parsed.map((row) => ({ ...row, hash: dedupeHash(row.raw, dedupeFields) }));
  const existingHashes = await loadExistingImportHashes(companyId, sourceType, Array.from(new Set(rows.map((row) => row.hash))));
  const seenInFile = new Set<string>();

  return rows.map<ParsedImportRow>((row) => {
    if (!row.normalized) {
      return {
        ...row,
        duplicateScope: null,
        isDuplicate: false,
        issue: "Required date/station/amount columns were missing or zero.",
        status: "Skipped"
      };
    }

    const duplicateScope = seenInFile.has(row.hash) ? "file" : existingHashes.has(row.hash) ? "existing" : null;
    const isDuplicate = duplicateScope !== null;
    seenInFile.add(row.hash);
    return {
      ...row,
      duplicateScope,
      isDuplicate,
      issue: isDuplicate
        ? duplicateScope === "file"
          ? "Duplicate row ignored; this exact row is repeated in the same file."
          : "Duplicate raw row already imported earlier. Daily totals will still be refreshed from this weekly file."
        : null,
      status: isDuplicate ? "Skipped" : "Imported"
    };
  });
}

/** Table-style reports are cleaned into the same columns they arrived with.
 * Every reader takes the cleaned value first and the raw one only as a
 * fallback, so the second identical copy was pure storage (half of a 5.6 GB table). */
function rawAddsNothing(raw: RawRecord, normalized: Record<string, unknown> | undefined) {
  if (!normalized) return false;
  return Object.entries(raw).every(([key, value]) => key in normalized && normalized[key] === value);
}

async function insertInChunks<T extends Record<string, unknown>>(table: string, rows: T[], chunkSize = 500) {
  if (!supabaseAdmin || !rows.length) return;
  for (let index = 0; index < rows.length; index += chunkSize) {
    const result = await supabaseAdmin.from(table).insert(rows.slice(index, index + chunkSize) as never[]);
    if (result.error) throw new Error(`${table} insert rows ${index + 1}-${Math.min(index + chunkSize, rows.length)}: ${readableError(result.error)}`);
  }
}

async function upsertInChunks<T extends Record<string, unknown>>(table: string, rows: T[], onConflict: string, chunkSize = 500, retry = 0) {
  if (!supabaseAdmin || !rows.length) return;
  for (let index = 0; index < rows.length; index += chunkSize) {
    const chunk = rows.slice(index, index + chunkSize);
    const result = await supabaseAdmin.from(table).upsert(chunk as never[], { onConflict });
    if (result.error) {
      const rawError = JSON.stringify(result.error);
      const transient = /statement timeout|57014|canceling statement|<html|<!doctype|error code 5(?:02|03|04|20)|\b5(?:02|03|04|20)\b|fetch failed|network/i.test(rawError);
      if (transient && chunkSize > 100) {
        await upsertInChunks(table, chunk, onConflict, Math.max(100, Math.floor(chunkSize / 3)), retry);
        continue;
      }
      if (transient && retry < 3) {
        await new Promise((resolve) => setTimeout(resolve, 750 * (retry + 1)));
        await upsertInChunks(table, chunk, onConflict, chunkSize, retry + 1);
        continue;
      }
      throw new Error(`${table} upsert rows ${index + 1}-${Math.min(index + chunkSize, rows.length)} on ${onConflict}: ${readableError(result.error)}`);
    }
  }
}

async function refreshShipmentCoverage(
  companyId: string,
  sourceType: "delivered_shipment_detail" | "inbound_shipment_detail",
  dates: string[],
  batchId: string,
  chunkSize = 7,
  retry = 0
) {
  if (!supabaseAdmin || !dates.length) return;
  for (let index = 0; index < dates.length; index += chunkSize) {
    const chunk = dates.slice(index, index + chunkSize);
    const result = await supabaseAdmin.rpc("refresh_shipment_import_coverage", {
      p_batch_id: batchId,
      p_company_id: companyId,
      p_dates: chunk,
      p_source_type: sourceType
    });
    if (!result.error) continue;
    const timedOut = /statement timeout|57014|canceling statement/i.test(readableError(result.error));
    if (timedOut && chunk.length > 1) {
      await refreshShipmentCoverage(companyId, sourceType, chunk, batchId, Math.max(1, Math.floor(chunk.length / 2)), retry);
      continue;
    }
    if (timedOut && retry < 3) {
      await new Promise((resolve) => setTimeout(resolve, 1000 * (retry + 1)));
      await refreshShipmentCoverage(companyId, sourceType, chunk, batchId, 1, retry + 1);
      continue;
    }
    throw new Error(`dates ${chunk[0]}${chunk.length > 1 ? ` to ${chunk.at(-1)}` : ""}: ${readableError(result.error)}`);
  }
}

async function shipmentParentCodes(companyId: string, stationCodes: string[]) {
  if (!supabaseAdmin || !stationCodes.length) return [];
  const result = await supabaseAdmin.from("stations").select("id, station_code, parent_station_id")
    .eq("company_id", companyId)
    .eq("is_active", true);
  if (result.error) throw new Error(result.error.message);
  const codeById = new Map((result.data ?? []).map((row) => [row.id, normalizeStation(row.station_code)]));
  const rowByCode = new Map((result.data ?? []).map((row) => [normalizeStation(row.station_code), row]));
  return Array.from(new Set(stationCodes.map((stationCode) => {
    const row = rowByCode.get(normalizeStation(stationCode));
    return row?.parent_station_id ? codeById.get(row.parent_station_id) ?? normalizeStation(stationCode) : normalizeStation(stationCode);
  }))).filter(Boolean).sort();
}

export async function GET() {
  if (!supabaseAdmin) return Response.json({ error: "Supabase service key is not configured." }, { status: 500 });
  const authorization = await getAuthorization();
  if (!authorization) return Response.json({ error: "Login required." }, { status: 401 });
  const companyId = requireCompanyId(authorization);
  if (!hasPermission(authorization, "imports", "access")) return Response.json({ error: "Permission denied." }, { status: 403 });
  const { data, error } = await supabaseAdmin
    .from("report_import_batches")
    .select("id, source_type, file_name, row_count, imported_row_count, skipped_row_count, status, message, report_from, report_to, created_at")
    .eq("company_id", companyId)
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) return databaseSetupError(error.message);
  return Response.json({ imports: data ?? [] });
}

export async function POST(request: Request) {
  if (!supabaseAdmin) return Response.json({ error: "Supabase service key is not configured." }, { status: 500 });
  const db = supabaseAdmin;
  const isServiceImport = Boolean((request.headers.get("x-service-key") ?? "").trim());
  let authorization: AuthorizationContext | null;
  try {
    authorization = (await getServiceAuthorization(request)) ?? (await getAuthorization());
  } catch (error) {
    return Response.json(
      { error: error instanceof ServiceAuthError ? error.message : "Service authentication failed." },
      { status: 401 }
    );
  }
  if (!authorization) return Response.json({ error: "Login required." }, { status: 401 });
  const companyId = requireCompanyId(authorization);
  if (!hasPermission(authorization, "imports", "add") && !hasPermission(authorization, "imports", "edit")) {
    return Response.json({ error: "Report import permission denied." }, { status: 403 });
  }

  const formData = await importStep("Read uploaded form", () => request.formData());
  const sourceType = clean(formData.get("source_type")) as SourceType;
  const requestedStation = normalizeStation(formData.get("station_code"));
  const requestedReportDate = parseDate(formData.get("report_date"));
  const file = formData.get("file");
  const storageBucket = clean(formData.get("storage_bucket"));
  const storagePath = clean(formData.get("storage_path"));
  const stagedFileName = clean(formData.get("original_file_name"));
  const stagedFileSize = Number(clean(formData.get("original_file_size")) || 0);
  const master = await db.from("report_import_master")
    .select("source_code, name, file_types, parser_type, dedupe_fields, is_active, requires_station, station_scope, requires_report_date")
    .eq("company_id", companyId)
    .eq("source_code", sourceType)
    .eq("is_active", true)
    .maybeSingle();
  if (master.error) return databaseSetupError(master.error.message);
  if (!master.data) return Response.json({ error: "Select an active report from Import Master." }, { status: 400 });
  const masterData = master.data;
  const isShipmentDetail = masterData.parser_type === "delivered_shipment_detail" || masterData.parser_type === "inbound_shipment_detail";
  // Ignore stale/hidden browser fields when Import Master says that the file
  // itself is authoritative for station and date detection.
  const selectedStation = masterData.requires_station ? requestedStation : "";
  const selectedReportDate = isShipmentDetail ? requestedReportDate : masterData.requires_report_date ? requestedReportDate : null;
  const shipmentStationCodes = new Set<string>(selectedStation ? [selectedStation] : []);
  if (isShipmentDetail && !selectedStation) {
    // Report-import permission is the authority for this workflow. Auto-detection
    // must recognise every eligible company station even when the uploader's
    // day-to-day dashboard access is limited to a smaller location scope.
    const locationResult = await loadCodLocations(companyId, [], true);
    if (locationResult.error) return Response.json({ error: locationResult.error }, { status: 500 });
    const parentLocations = locationResult.locations.filter((location) => {
      const provider = providerName(location).toUpperCase();
      const model = locationModelName(location).toUpperCase();
      return provider.includes("AMAZON") && ["DSP", "EDSP"].includes(model);
    });
    parentLocations.forEach((location) => shipmentStationCodes.add(normalizeStation(location.station_code)));
    if (parentLocations.length) {
      const children = await db.from("stations").select("station_code")
        .eq("company_id", companyId)
        .in("parent_station_id", parentLocations.map((location) => location.id))
        .eq("is_active", true);
      if (children.error) return databaseSetupError(children.error.message);
      (children.data ?? []).forEach((child) => shipmentStationCodes.add(normalizeStation(child.station_code)));
    }
  } else if (masterData.requires_station || masterData.requires_report_date) {
    if ((masterData.requires_station && !selectedStation) || (masterData.requires_report_date && !selectedReportDate)) {
      return Response.json({ error: "Select the station and data date." }, { status: 400 });
    }
    const locationResult = masterData.requires_station
      ? await loadCodLocations(companyId, authorization.locationScopeIds, authorization.hasAllLocationAccess)
      : { locations: [], error: null };
    if (locationResult.error) return Response.json({ error: locationResult.error }, { status: 500 });
    const selectedLocation = locationResult.locations.find((location) => location.station_code === selectedStation);
    const selectedParentResult = selectedLocation
      ? await db.from("stations").select("parent_station_id").eq("company_id", companyId).eq("id", selectedLocation.id).maybeSingle()
      : { data: null, error: null };
    if (selectedParentResult.error) return databaseSetupError(selectedParentResult.error.message);
    if (selectedLocation && ["amazon_dsp_xpt", "amazon_dsp_xpd"].includes(masterData.station_scope)) {
      const children = await db.from("stations").select("station_code")
        .eq("company_id", companyId)
        .eq("parent_station_id", selectedLocation.id)
        .eq("is_active", true);
      if (children.error) return databaseSetupError(children.error.message);
      (children.data ?? []).forEach((child) => shipmentStationCodes.add(normalizeStation(child.station_code)));
    }
    const eligible = !masterData.requires_station || locationResult.locations.some((location) => {
      const provider = providerName(location).toUpperCase();
      const model = locationModelName(location).toUpperCase();
      return location.station_code === selectedStation
        && (!["amazon_dsp_xpt", "amazon_dsp_xpd"].includes(masterData.station_scope)
          || (provider.includes("AMAZON") && ["DSP", "EDSP"].includes(model) && !selectedParentResult.data?.parent_station_id));
    });
    if (!eligible) return Response.json({ error: "Select an eligible station for this report." }, { status: 400 });
  }
  if (!(file instanceof File) && (!storageBucket || !storagePath || !stagedFileName)) {
    return Response.json({ error: "Upload a report file." }, { status: 400 });
  }
  const fileName = file instanceof File ? file.name : stagedFileName;
  const fileSize = file instanceof File ? file.size : stagedFileSize;
  const extension = fileName.split(".").at(-1)?.toLowerCase() ?? "";
  if (!(masterData.file_types as string[]).includes(extension)) {
    return Response.json({ error: `${masterData.name} accepts ${(masterData.file_types as string[]).map((item) => `.${item}`).join(", ")} files.` }, { status: 400 });
  }

  const batch = await importStep("Create import batch", async () => db.from("report_import_batches").insert({
    company_id: companyId,
    created_by: authorization.userId,
    file_name: fileName,
    file_size: fileSize,
    source_type: sourceType,
    station_code: selectedStation || (isShipmentDetail ? "Auto-detect" : null),
    status: "Processing"
  }).select("id").single());
  if (batch.error) return databaseSetupError(batch.error.message);

  try {
    const fileBuffer = await importStep("Read uploaded file", async () => {
      if (file instanceof File) return file.arrayBuffer();
      const expectedPrefix = `${companyId}/${authorization.userId}/`;
      if (storageBucket !== "report-import-staging" || !storagePath.startsWith(expectedPrefix)) {
        throw new Error("The staged report path is invalid.");
      }
      const downloaded = await db.storage.from(storageBucket).download(storagePath);
      if (downloaded.error || !downloaded.data) throw new Error(downloaded.error?.message ?? "Unable to read the staged report.");
      const buffer = await downloaded.data.arrayBuffer();
      await db.storage.from(storageBucket).remove([storagePath]);
      return buffer;
    });
    if (masterData.parser_type === "hawkeye_daily_metrics") {
      const hawkeye = await importStep("Read Hawkeye station metrics", () => Promise.resolve(readHawkeyeDailyRows(fileBuffer, fileName)));
      const locationResult = await importStep("Validate Hawkeye stations", () => loadCodLocations(companyId, [], true));
      if (locationResult.error) throw new Error(locationResult.error);
      const allowedStationCodes = new Set(locationResult.locations.map((location) => normalizeStation(location.station_code)));
      // A long-format file (see readHawkeyeLongFormatRows) can carry several report dates in
      // one upload — each date is hashed, deduped and inserted as its own set of rows, all
      // sharing this one import batch. A wide-format file still has exactly one date here.
      const unknownStations = new Set<string>();
      const allMetricRows: Array<{
        batch_id: string; company_id: string; page_number: number; raw_text: string;
        report_date: string; report_week: number; report_year: number; row_hash: string;
        row_label: string | null; row_number: number; source_type: SourceType; station_code: string;
        values_json: Record<string, unknown>;
      }> = [];
      for (const dateBatch of hawkeye.dates) {
        const week = amazonWeekInfo(dateBatch.reportDate);
        dateBatch.rows.forEach((row) => {
          if (!allowedStationCodes.has(row.stationCode)) { unknownStations.add(row.stationCode); return; }
          const valuesJson = {
            format_version: 1,
            headers: hawkeye.headers,
            metrics: row.metrics,
            station_type: row.stationType
          };
          const hash = crypto.createHash("sha256").update(JSON.stringify({
            sourceType,
            reportDate: dateBatch.reportDate,
            stationCode: row.stationCode,
            values: valuesJson
          })).digest("hex");
          allMetricRows.push({
            batch_id: batch.data.id,
            company_id: companyId,
            page_number: 1,
            raw_text: row.rawText,
            report_date: dateBatch.reportDate,
            report_week: week.amazon_week_no,
            report_year: week.amazon_week_year,
            row_hash: hash,
            row_label: row.city,
            row_number: row.rowNumber,
            source_type: sourceType,
            station_code: row.stationCode,
            values_json: valuesJson
          });
        });
      }
      if (!allMetricRows.length) {
        throw new Error(`No Hawkeye rows matched active OpsPulse stations.${unknownStations.size ? ` Unmatched: ${[...unknownStations].join(", ")}.` : ""}`);
      }
      const hashes = allMetricRows.map((row) => row.row_hash);
      const existing = new Set<string>();
      for (let index = 0; index < hashes.length; index += HASH_LOOKUP_CHUNK_SIZE) {
        const result = await db.from("report_metric_facts").select("row_hash")
          .eq("company_id", companyId).eq("source_type", sourceType).in("row_hash", hashes.slice(index, index + HASH_LOOKUP_CHUNK_SIZE));
        if (result.error) throw result.error;
        (result.data ?? []).forEach((row) => existing.add(row.row_hash));
      }
      const validMetrics = allMetricRows.filter((row) => !existing.has(row.row_hash));
      await importStep("Save Hawkeye metrics", () => insertInChunks("report_metric_facts", validMetrics, 250));
      const duplicateRows = allMetricRows.length - validMetrics.length;
      const reportDates = [...new Set(hawkeye.dates.map((dateBatch) => dateBatch.reportDate))].sort();
      const dateLabel = reportDates.length > 1 ? `${reportDates[0]} to ${reportDates.at(-1)} (${reportDates.length} days)` : reportDates[0];
      const warning = unknownStations.size ? ` ${[...unknownStations].join(", ")} ignored because they are not active OpsPulse stations.` : "";
      const message = `${validMetrics.length} Hawkeye station row${validMetrics.length === 1 ? "" : "s"} imported for ${dateLabel}. ${duplicateRows} duplicate${duplicateRows === 1 ? "" : "s"} ignored.${warning}`;
      const totalRows = hawkeye.dates.reduce((sum, dateBatch) => sum + dateBatch.rows.length, 0);
      await db.from("report_import_batches").update({
        completed_at: new Date().toISOString(),
        imported_row_count: validMetrics.length,
        message,
        report_from: reportDates[0],
        report_to: reportDates.at(-1),
        row_count: totalRows,
        skipped_row_count: duplicateRows + unknownStations.size,
        station_code: [...new Set(allMetricRows.map((row) => row.station_code))].sort().join(", "),
        status: "Completed"
      }).eq("id", batch.data.id).eq("company_id", companyId);
      return Response.json({ duplicateRows, imported: validMetrics.length, message, skipped: duplicateRows + unknownStations.size, totalRows });
    }

    if (masterData.parser_type === "qc_store_health_pdf") {
      const parsed = await importStep("Read Store Health scorecard PDF", () => parseStoreHealthScorecardPdf(fileBuffer));
      const locationResult = await importStep("Validate dark store stations", () => loadCodLocations(companyId, [], true));
      if (locationResult.error) throw new Error(locationResult.error);
      const allowedStationCodes = new Set(
        locationResult.locations
          .filter((location) => operatingModeForLocation(location) === "amazon_now")
          .map((location) => normalizeStation(location.station_code))
      );
      const unknownStations = new Set<string>();
      const week = amazonWeekInfo(parsed.performanceDate);
      const allMetricRows = parsed.stores.flatMap((store) => {
        if (!allowedStationCodes.has(store.stationCode)) {
          unknownStations.add(store.stationCode);
          return [];
        }
        const valuesJson = storeHealthValuesJson(store, parsed.performanceDate);
        const hash = crypto.createHash("sha256").update(JSON.stringify({
          sourceType,
          reportDate: parsed.performanceDate,
          stationCode: store.stationCode,
          values: valuesJson,
          parserVersion: STORE_HEALTH_PARSER_VERSION
        })).digest("hex");
        return [{
          batch_id: batch.data.id,
          company_id: companyId,
          page_number: store.pageNumber,
          raw_text: store.rawText,
          report_date: parsed.performanceDate,
          report_week: week.amazon_week_no,
          report_year: week.amazon_week_year,
          row_hash: hash,
          row_label: store.city,
          row_number: 1,
          source_type: sourceType,
          station_code: store.stationCode,
          values_json: valuesJson
        }];
      });
      if (!allMetricRows.length) {
        throw new Error(`No Store Health rows matched active dark stores.${unknownStations.size ? ` Unmatched: ${[...unknownStations].join(", ")}.` : ""}`);
      }
      const hashes = allMetricRows.map((row) => row.row_hash);
      const existing = new Set<string>();
      for (let index = 0; index < hashes.length; index += HASH_LOOKUP_CHUNK_SIZE) {
        const result = await db.from("report_metric_facts").select("row_hash")
          .eq("company_id", companyId).eq("source_type", sourceType).in("row_hash", hashes.slice(index, index + HASH_LOOKUP_CHUNK_SIZE));
        if (result.error) throw result.error;
        (result.data ?? []).forEach((row) => existing.add(row.row_hash));
      }
      const validMetrics = allMetricRows.filter((row) => !existing.has(row.row_hash));
      await importStep("Save Store Health metrics", () => insertInChunks("report_metric_facts", validMetrics, 250));
      // Refresh older same-day rows so a corrected re-import repairs PPI/insight-wrap misses
      // even when the desk still has a prior batch for that station/date.
      let refreshedRows = 0;
      if (validMetrics.length) {
        await importStep("Refresh prior Store Health rows for this date", async () => {
          for (const row of validMetrics) {
            const prior = await db.from("report_metric_facts")
              .update({
                values_json: row.values_json,
                raw_text: row.raw_text,
                row_label: row.row_label,
                page_number: row.page_number,
                report_week: row.report_week,
                report_year: row.report_year
              })
              .eq("company_id", companyId)
              .eq("source_type", sourceType)
              .eq("station_code", row.station_code)
              .eq("report_date", row.report_date)
              .neq("row_hash", row.row_hash)
              .select("id");
            if (prior.error) throw prior.error;
            refreshedRows += prior.data?.length ?? 0;
          }
        });
      }
      const duplicateRows = allMetricRows.length - validMetrics.length;
      const warning = unknownStations.size ? ` ${[...unknownStations].join(", ")} ignored because they are not active dark stores.` : "";
      const refreshedNote = refreshedRows ? ` ${refreshedRows} earlier same-day row${refreshedRows === 1 ? "" : "s"} refreshed.` : "";
      const message = `${validMetrics.length} Store Health store row${validMetrics.length === 1 ? "" : "s"} imported for ${parsed.performanceDate}. ${duplicateRows} duplicate${duplicateRows === 1 ? "" : "s"} ignored.${refreshedNote}${warning}`;
      await db.from("report_import_batches").update({
        completed_at: new Date().toISOString(),
        imported_row_count: validMetrics.length,
        message,
        report_from: parsed.performanceDate,
        report_to: parsed.performanceDate,
        row_count: parsed.stores.length,
        skipped_row_count: duplicateRows + unknownStations.size,
        station_code: [...new Set(allMetricRows.map((row) => row.station_code))].sort().join(", "),
        status: "Completed"
      }).eq("id", batch.data.id).eq("company_id", companyId);
      return Response.json({ duplicateRows, imported: validMetrics.length, message, refreshedRows, skipped: duplicateRows + unknownStations.size, totalRows: parsed.stores.length });
    }

    if (masterData.parser_type === "pdf_scorecard" || masterData.parser_type === "pdf_daily_metrics") {
      const pdf = await importStep("Convert PDF to metric rows", () => readPdfMetricRows(
        fileBuffer,
        masterData.parser_type === "pdf_daily_metrics",
        masterData.parser_type === "pdf_scorecard"
      ));
      const metricRows = pdf.rows.map((row) => {
        const hash = crypto.createHash("sha256").update(JSON.stringify({
          sourceType,
          reportDate: pdf.reportDate,
          reportWeek: pdf.reportWeek,
          reportYear: pdf.reportYear,
          page: row.pageNumber,
          row: row.rowNumber,
          text: row.rawText,
          parserVersion: masterData.parser_type === "pdf_scorecard" ? 2 : 1
        })).digest("hex");
        return {
          batch_id: batch.data.id,
          company_id: companyId,
          page_number: row.pageNumber,
          raw_text: row.rawText,
          report_date: pdf.reportDate,
          report_week: pdf.reportWeek,
          report_year: pdf.reportYear,
          row_hash: hash,
          row_label: row.rowLabel,
          row_number: row.rowNumber,
          source_type: sourceType,
          station_code: row.stationCode,
          values_json: row.values
        };
      });
      const hashes = metricRows.map((row) => row.row_hash);
      const existing = new Set<string>();
      for (let index = 0; index < hashes.length; index += HASH_LOOKUP_CHUNK_SIZE) {
        const result = await db.from("report_metric_facts").select("row_hash")
          .eq("company_id", companyId).eq("source_type", sourceType).in("row_hash", hashes.slice(index, index + HASH_LOOKUP_CHUNK_SIZE));
        if (result.error) throw result.error;
        (result.data ?? []).forEach((row) => existing.add(row.row_hash));
      }
      const seen = new Set<string>();
      const validMetrics = metricRows.filter((row) => {
        if (existing.has(row.row_hash) || seen.has(row.row_hash)) return false;
        seen.add(row.row_hash);
        return true;
      });
      await importStep("Save PDF metric facts", () => insertInChunks("report_metric_facts", validMetrics, 250));
      const duplicateRows = metricRows.length - validMetrics.length;
      const message = `${validMetrics.length} table row${validMetrics.length === 1 ? "" : "s"} extracted from ${fileName}. ${duplicateRows} duplicate${duplicateRows === 1 ? "" : "s"} ignored.`;
      const scorecardPeriod = masterData.parser_type === "pdf_scorecard" && pdf.reportYear && pdf.reportWeek
        ? amazonWeekRange(pdf.reportYear, pdf.reportWeek)
        : null;
      await db.from("report_import_batches").update({
        completed_at: new Date().toISOString(),
        imported_row_count: validMetrics.length,
        message,
        report_from: pdf.reportDate ?? scorecardPeriod?.from ?? null,
        report_to: pdf.reportDate ?? scorecardPeriod?.to ?? null,
        row_count: metricRows.length,
        skipped_row_count: duplicateRows,
        status: "Completed"
      }).eq("id", batch.data.id).eq("company_id", companyId);
      return Response.json({ duplicateRows, imported: validMetrics.length, message, skipped: duplicateRows, totalRows: metricRows.length });
    }

    const workbookRows = readWorkbookRows(
      fileBuffer,
      masterData.parser_type === "delivered_shipment_detail" || masterData.parser_type === "inbound_shipment_detail"
    );
    if (masterData.parser_type === "delivered_shipment_detail") {
      const parsedFacts = await importStep("Parse delivered shipment details", () => Promise.resolve(
        parseDeliveredShipmentFacts(workbookRows, companyId, batch.data.id, selectedStation, selectedReportDate ?? "", shipmentStationCodes)
      ));
      if (!parsedFacts.facts.length) {
        const issueCounts = new Map<string, number>();
        parsedFacts.rejected.forEach((row) => issueCounts.set(row.issue, (issueCounts.get(row.issue) ?? 0) + 1));
        const reasons = [...issueCounts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([issue, count]) => `${count.toLocaleString("en-IN")} rows: ${issue}`)
          .join(" ");
        const message = `No valid delivered shipments were found. ${reasons || "Required shipment columns were not recognised."}`;
        await db.from("report_import_batches").update({
          completed_at: new Date().toISOString(),
          message,
          row_count: parsedFacts.sourceRows,
          skipped_row_count: parsedFacts.sourceRows,
          status: "Failed"
        }).eq("id", batch.data.id).eq("company_id", companyId);
        return Response.json({ error: message }, { status: 400 });
      }
      const dates = Array.from(new Set(parsedFacts.facts.map((row) => row.work_date))).sort();
      const detectedParents = await importStep("Resolve detected parent stations", () =>
        shipmentParentCodes(companyId, parsedFacts.facts.map((row) => row.station_code)));
      const detected = await importStep("Record detected shipment coverage", async () => db.from("report_import_batches").update({
        report_from: dates[0] ?? null,
        report_to: dates.at(-1) ?? null,
        station_code: detectedParents.join(", ") || "Auto-detect"
      }).eq("id", batch.data.id).eq("company_id", companyId));
      if (detected.error) throw new Error(detected.error.message);
      await importStep("Save delivered shipment facts", () => upsertInChunks(
        "delivered_shipment_facts",
        parsedFacts.facts,
        "company_id,tracking_id",
        750
      ));
      await importStep("Refresh delivered station coverage", async () => {
        await refreshShipmentCoverage(companyId, "delivered_shipment_detail", dates, batch.data.id);
      });
      await importStep("Refresh capacity daily summary", async () => {
        const stationCodes = Array.from(new Set(parsedFacts.facts.map((row) => row.station_code)));
        const refreshed = await db.rpc("refresh_capacity_station_daily_cache", {
          p_company_id: companyId,
          p_station_codes: stationCodes,
          p_from: dates[0],
          p_to: dates.at(-1)
        });
        if (refreshed.error) throw new Error(refreshed.error.message);
      });
      const duplicateRows = parsedFacts.sourceRows - parsedFacts.rejected.length - parsedFacts.facts.length;
      const skipped = parsedFacts.rejected.length;
      const volumeReady = parsedFacts.facts.filter((row) => row.cubic_volume_cm3 != null && row.actual_weight_kg != null).length;
      const message = `${parsedFacts.facts.length} unique tracking shipment${parsedFacts.facts.length === 1 ? "" : "s"} saved or refreshed across all worksheets. ${duplicateRows} repeated row${duplicateRows === 1 ? "" : "s"} consolidated, and ${skipped} invalid row${skipped === 1 ? "" : "s"} skipped.`;
      const update = await importStep("Mark delivered shipment import completed", async () => db.from("report_import_batches").update({
        completed_at: new Date().toISOString(),
        imported_row_count: parsedFacts.facts.length,
        message,
        report_from: dates[0] ?? null,
        report_to: dates.at(-1) ?? null,
        row_count: parsedFacts.sourceRows,
        skipped_row_count: skipped,
        station_code: detectedParents.join(", ") || "Auto-detect",
        status: "Completed"
      }).eq("id", batch.data.id).eq("company_id", companyId));
      if (update.error) throw new Error(update.error.message);
      return Response.json({
        duplicateRows,
        imported: parsedFacts.facts.length,
        message,
        skipped,
        totalRows: parsedFacts.sourceRows
      });
    }
    if (masterData.parser_type === "inbound_shipment_detail") {
      const parsedFacts = await importStep("Parse inbound shipment details", () => Promise.resolve(
        parseInboundShipmentFacts(workbookRows, companyId, batch.data.id, selectedStation, selectedReportDate ?? "", shipmentStationCodes, fileName)
      ));
      if (!parsedFacts.facts.length) {
        const issueCounts = new Map<string, number>();
        parsedFacts.rejected.forEach((row) => issueCounts.set(row.issue, (issueCounts.get(row.issue) ?? 0) + 1));
        const reasons = [...issueCounts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([issue, count]) => `${count.toLocaleString("en-IN")} rows: ${issue}`)
          .join(" ");
        const message = `No valid inbound shipments were found. ${reasons || "Required shipment columns were not recognised."}`;
        await db.from("report_import_batches").update({
          completed_at: new Date().toISOString(),
          message,
          row_count: parsedFacts.sourceRows,
          skipped_row_count: parsedFacts.sourceRows,
          status: "Failed"
        }).eq("id", batch.data.id).eq("company_id", companyId);
        return Response.json({ error: message }, { status: 400 });
      }
      const dates = Array.from(new Set(parsedFacts.facts.map((row) => row.expected_arrival_date))).sort();
      const detectedParents = await importStep("Resolve detected parent stations", () =>
        shipmentParentCodes(companyId, parsedFacts.facts.map((row) => row.station_code)));
      const detected = await importStep("Record detected shipment coverage", async () => db.from("report_import_batches").update({
        report_from: dates[0] ?? null,
        report_to: dates.at(-1) ?? null,
        station_code: detectedParents.join(", ") || "Auto-detect"
      }).eq("id", batch.data.id).eq("company_id", companyId));
      if (detected.error) throw new Error(detected.error.message);
      await importStep("Save inbound shipment facts", () => upsertInChunks(
        "inbound_shipment_facts",
        parsedFacts.facts,
        "company_id,tracking_id",
        750
      ));
      await importStep("Refresh inbound station coverage", async () => {
        await refreshShipmentCoverage(companyId, "inbound_shipment_detail", dates, batch.data.id);
      });
      const duplicateRows = parsedFacts.sourceRows - parsedFacts.rejected.length - parsedFacts.facts.length;
      const skipped = parsedFacts.rejected.length;
      const volumeReady = parsedFacts.facts.filter((row) => row.cubic_volume_cm3 != null && row.actual_weight_kg != null).length;
      const message = `${parsedFacts.facts.length} unique inbound shipment${parsedFacts.facts.length === 1 ? "" : "s"} saved or refreshed across all worksheets. ${duplicateRows} repeated row${duplicateRows === 1 ? "" : "s"} consolidated, and ${skipped} invalid row${skipped === 1 ? "" : "s"} skipped.`;
      const update = await importStep("Mark inbound shipment import completed", async () => db.from("report_import_batches").update({
        completed_at: new Date().toISOString(),
        imported_row_count: parsedFacts.facts.length,
        message,
        report_from: dates[0] ?? null,
        report_to: dates.at(-1) ?? null,
        row_count: parsedFacts.sourceRows,
        skipped_row_count: skipped,
        station_code: detectedParents.join(", ") || "Auto-detect",
        status: "Completed"
      }).eq("id", batch.data.id).eq("company_id", companyId));
      if (update.error) throw new Error(update.error.message);
      return Response.json({
        duplicateRows,
        imported: parsedFacts.facts.length,
        message,
        skipped,
        totalRows: parsedFacts.sourceRows
      });
    }
    if (masterData.parser_type === "flipkart_production") {
      const flipkartProviders = await importStep("Load Flipkart provider", async () => await db.from("providers")
        .select("id, code, name")
        .eq("company_id", companyId));
      if (flipkartProviders.error) throw new Error(flipkartProviders.error.message);
      const flipkartProviderIds = (flipkartProviders.data ?? [])
        .filter((provider) => [provider.code, provider.name]
          .some((value) => clean(value).toUpperCase() === "FLIPKART"))
        .map((provider) => provider.id);
      if (!flipkartProviderIds.length) {
        throw new Error("No Flipkart provider is configured for this company.");
      }
      const companyVendor = await importStep("Load Flipkart vendor identity", async () => await db.from("companies")
        .select("code, name")
        .eq("id", companyId)
        .maybeSingle());
      if (companyVendor.error) throw new Error(companyVendor.error.message);
      if (!companyVendor.data) throw new Error("The company vendor identity is not configured.");
      const expectedVendorNames = [companyVendor.data.code, companyVendor.data.name];
      const flipkartStations = await importStep("Load permitted historical Flipkart locations", () => readAllRows(
        db.from("stations")
          .select("id, station_code, hide_from_location_list")
          .eq("company_id", companyId)
          .in("provider_id", flipkartProviderIds)
          .order("id")
      ));
      if (flipkartStations.error) throw new Error(flipkartStations.error.message);
      const permittedStationIds = new Set(authorization.locationScopeIds);
      const allowedStationCodes = Array.from(new Set((flipkartStations.data ?? [])
        .filter((location) => authorization.hasAllLocationAccess
          || (permittedStationIds.has(location.id) && !location.hide_from_location_list))
        .map((location) => normalizeStation(location.station_code))
        .filter(Boolean))).sort();
      if (!allowedStationCodes.length) {
        throw new Error("No permitted Flipkart locations are configured for this account.");
      }
      const allowedStations = new Set(allowedStationCodes);

      const production = await importStep("Parse Flipkart production cycle", () => Promise.resolve(
        parseFlipkartProductionMatrix(workbookRows, {
          allowedStationCodes,
          expectedVendorNames,
          rejectInvalidRows: true,
          requireBothSheetTypes: true,
          requireCompleteCycle: true
        })
      ));
      if (!production.daily.length) throw new Error("No valid Flipkart production totals were found in this file.");

      const uploadedStationCodes = Array.from(new Set(production.rows.map((row) => row.stationCode))).sort();
      const existingCycleRows = await importStep("Check existing Flipkart cycle coverage", () => readAllRows(
        db.from("cps_shipment_daily")
          .select("id, station_code")
          .eq("company_id", companyId)
          .eq("client", "Flipkart")
          .gte("work_date", production.cycle.startDate)
          .lte("work_date", production.cycle.endDate)
          .order("id")
      ));
      if (existingCycleRows.error) throw new Error(existingCycleRows.error.message);
      const uploadedStations = new Set(uploadedStationCodes);
      const omittedExistingStations = Array.from(new Set((existingCycleRows.data ?? [])
        .map((row) => normalizeStation(row.station_code))
        .filter((stationCode) => allowedStations.has(stationCode) && !uploadedStations.has(stationCode)))).sort();
      if (omittedExistingStations.length) {
        throw new Error(
          `This re-upload omits Flipkart station${omittedExistingStations.length === 1 ? "" : "s"} already stored for `
          + `${production.cycle.key}: ${omittedExistingStations.join(", ")}. Upload the complete cycle file; no production was changed.`
        );
      }

      const sourceRecords = rowsToRecords(workbookRows, production.headerRowNumber - 1);
      const rawByRowNumber = new Map(sourceRecords.map((record) => [record.rowNumber, record.raw]));
      const selectedRows = production.rows.map((row) => {
        const raw = rawByRowNumber.get(row.rowNumber) ?? {
          casper_employee_id: row.providerEmployeeId,
          sheet_create_date_time: row.workDate,
          sheet_id: row.sheetId,
          sheet_type: row.sheetType,
          sheet_update_date_time: row.updatedAt
        };
        return {
          normalized: {
            externalWorkerId: row.providerEmployeeId,
            normalizedData: {
              assigned_count: row.assigned,
              client: "Flipkart",
              completed: row.completed,
              metric: row.metric,
              provider_employee_id: row.providerEmployeeId,
              provider_employee_name: row.providerEmployeeName,
              sheet_id: row.sheetId,
              sheet_type: row.sheetType,
              sheet_update_date_time: row.updatedAt,
              station_code: row.stationCode,
              work_date: row.workDate
            },
            shipmentCount: row.completed,
            stationCode: row.stationCode,
            workDate: row.workDate
          } satisfies NormalizedImport,
          raw,
          rowNumber: row.rowNumber
        };
      });
      const selectedAudit = await importStep("Audit Flipkart source rows", () => auditParsedRows(
        companyId,
        sourceType,
        selectedRows,
        (masterData.dedupe_fields as string[] | null) ?? []
      ));
      const appliedAudit = selectedAudit.map<ParsedImportRow>((row) => row.isDuplicate
        ? {
            ...row,
            issue: "Previously imported source row reapplied as part of the authoritative cycle refresh.",
            status: "Imported"
          }
        : row);

      const selectedRowNumbers = new Set(production.rows.map((row) => row.rowNumber));
      const issuesByRow = new Map<number, string[]>();
      production.issues.forEach((issue) => {
        issuesByRow.set(issue.rowNumber, [...(issuesByRow.get(issue.rowNumber) ?? []), issue.message]);
      });
      const rejectedAudit = sourceRecords
        .filter((record) => !selectedRowNumbers.has(record.rowNumber))
        .map<ParsedImportRow>((record) => {
          const issues = issuesByRow.get(record.rowNumber);
          const superseded = !issues?.length;
          return {
            duplicateScope: superseded ? "file" : null,
            hash: dedupeHash(record.raw, (masterData.dedupe_fields as string[] | null) ?? []),
            isDuplicate: superseded,
            issue: superseded
              ? "Superseded duplicate row; the newest sheet_update_date_time was used."
              : Array.from(new Set(issues)).join(" "),
            normalized: null,
            raw: record.raw,
            rowNumber: record.rowNumber,
            status: "Skipped"
          };
        });
      const audited = [...appliedAudit, ...rejectedAudit].sort((left, right) => left.rowNumber - right.rowNumber);
      const rowPayload = audited.map((row) => ({
        amount: row.normalized?.amount ?? null,
        batch_id: batch.data.id,
        company_id: companyId,
        external_worker_id: row.normalized?.externalWorkerId ?? null,
        normalized_data: row.normalized?.normalizedData ?? {},
        raw_data: rawAddsNothing(row.raw, row.normalized?.normalizedData) ? {} : row.raw,
        row_hash: row.hash,
        row_number: row.rowNumber,
        shipment_count: row.normalized?.shipmentCount ?? null,
        source_type: sourceType,
        station_code: row.normalized?.stationCode ?? null,
        status: row.status,
        issue: row.issue,
        work_date: row.normalized?.workDate ?? null
      }));
      await importStep("Save Flipkart import audit rows", () => insertInChunks("report_import_rows", rowPayload, 250));

      const flipkartFacts = production.daily.map((row) => ({
        amazon_delivery: 0,
        assigned_count: row.assignedCount,
        delivery_assigned_count: row.deliveryAssignedCount,
        pickup_assigned_count: row.pickupAssignedCount,
        c_return: row.customerReturn,
        client: "Flipkart",
        company_id: companyId,
        mfn: 0,
        mfn_return: 0,
        provider_employee_id: row.providerEmployeeId,
        provider_employee_name: row.providerEmployeeName,
        raw_row_count: row.rawRowCount,
        shipment_type: [FLIPKART_RUNSHEET, FLIPKART_PICKUPSHEET]
          .filter((sheetType) => row.sheetTypes.includes(sheetType))
          .join(" + "),
        source_batch_id: batch.data.id,
        station_code: row.stationCode,
        swa_delivery: 0,
        total_activity: row.totalActivity,
        total_delivery: row.delivery,
        updated_at: new Date().toISOString(),
        work_date: row.workDate
      }));
      const mappedFlipkartFacts = await importStep("Apply configured Flipkart payment mappings", () =>
        applyProviderPaymentMappings(companyId, flipkartFacts, "flipkart", {
          replacementScope: {
            client: "Flipkart",
            fromDate: production.cycle.startDate,
            stationCodes: uploadedStationCodes,
            toDate: production.cycle.endDate
          },
          strict: true
        }));
      const incomingFactKeys = new Set(flipkartFacts.map((row) =>
        `${row.work_date}|${normalizeStation(row.station_code)}|${clean(row.provider_employee_id).toUpperCase()}`));
      const payload = mappedFlipkartFacts
        .filter((row) => incomingFactKeys.has(
          `${row.work_date}|${normalizeStation(row.station_code)}|${clean(row.provider_employee_id).toUpperCase()}`
        ))
        .map((row) => ({
          assigned_count: row.assigned_count,
          delivery_assigned_count: row.delivery_assigned_count,
          pickup_assigned_count: row.pickup_assigned_count,
          c_return: row.c_return,
          c_return_rate: row.c_return_rate ?? 0,
          da_total_pay: row.da_total_pay ?? 0,
          del_rate: row.del_rate ?? 0,
          fuel_pay: row.fuel_pay ?? 0,
          fuel_rate: row.fuel_rate ?? 0,
          mapped_at: row.mapped_at ?? null,
          mapping_status: row.mapping_status ?? "Unmapped",
          mfn_rate: row.mfn_rate ?? 0,
          mfn_return_rate: row.mfn_return_rate ?? 0,
          mg_pay: row.mg_pay ?? 0,
          mg_salary: row.mg_salary ?? 0,
          pay_type: row.pay_type ?? null,
          provider_employee_id: row.provider_employee_id,
          provider_employee_name: row.provider_employee_name,
          raw_row_count: row.raw_row_count,
          shipment_type: row.shipment_type,
          station_code: row.station_code,
          total_activity: row.total_activity,
          total_delivery: row.total_delivery,
          variable_pay: row.variable_pay ?? 0,
          work_date: row.work_date
        }));
      // The file is authoritative only for the permitted stations it contains.
      // A re-upload that omits a previously imported station is rejected above,
      // preventing a partial file from deleting historical payable production.
      const stationCodes = uploadedStationCodes;
      const replacement = await importStep("Replace Flipkart production cycle", async () => db.rpc(
        "replace_flipkart_production_cycle",
        {
          p_batch_id: batch.data.id,
          p_company_id: companyId,
          p_cycle_from: production.cycle.startDate,
          p_cycle_to: production.cycle.endDate,
          p_rows: payload,
          p_station_codes: stationCodes
        }
      ));
      if (replacement.error) throw new Error(replacement.error.message);
      const assignedSplit = await importStep("Save Flipkart delivery and pickup assignment counts", async () => db.rpc(
        "apply_flipkart_assigned_count_split",
        {
          p_batch_id: batch.data.id,
          p_company_id: companyId,
          p_rows: payload
        }
      ));
      if (assignedSplit.error) throw new Error(assignedSplit.error.message);

      const invalidRows = new Set(production.issues.map((issue) => issue.rowNumber)).size;
      const historicalDuplicates = selectedAudit.filter((row) => row.duplicateScope === "existing").length;
      const duplicateRows = production.deduplicatedRowCount + historicalDuplicates;
      const skipped = rejectedAudit.length;
      const delivery = production.daily.reduce((sum, row) => sum + row.delivery, 0);
      const customerReturns = production.daily.reduce((sum, row) => sum + row.customerReturn, 0);
      const message = `${payload.length} Flipkart daily provider total${payload.length === 1 ? "" : "s"} refreshed for ${production.cycle.startDate} to ${production.cycle.endDate}: ${delivery} deliveries and ${customerReturns} customer returns. ${production.deduplicatedRowCount} superseded duplicate row${production.deduplicatedRowCount === 1 ? "" : "s"} consolidated and ${invalidRows} invalid row${invalidRows === 1 ? "" : "s"} skipped.`;
      const update = await importStep("Mark Flipkart import completed", async () => db.from("report_import_batches").update({
        completed_at: new Date().toISOString(),
        imported_row_count: production.rows.length,
        message,
        report_from: production.cycle.startDate,
        report_to: production.cycle.endDate,
        row_count: sourceRecords.length,
        skipped_row_count: skipped,
        station_code: stationCodes.join(", "),
        status: "Completed"
      }).eq("id", batch.data.id).eq("company_id", companyId));
      if (update.error) throw new Error(update.error.message);

      return Response.json({
        duplicateRows,
        imported: payload.length,
        message,
        skipped,
        totalRows: sourceRecords.length
      });
    }
    const parsed = await importStep("Parse uploaded report rows", async () => masterData.parser_type === "generic_table"
      ? parseGenericFile(workbookRows)
      : parseFile(sourceType as CoreSourceType, workbookRows));
    if (sourceType === "iocl_fuel" || sourceType === "bpcl_fuel") await importStep("Map fuel vehicles to stations", () => mapFuelStations(companyId, parsed));

    const audited = await importStep("Audit duplicate rows", () => auditParsedRows(
      companyId,
      sourceType,
      parsed,
      (masterData.dedupe_fields as string[] | null) ?? []
    ));
    const valid = audited.filter((row) => row.status === "Imported" && row.normalized);
    const skipped = audited.length - valid.length;
    const duplicateRows = audited.filter((row) => row.isDuplicate).length;
    const factRows = sourceType === "amazon_shipments"
      ? audited.filter((row) => row.normalized && row.duplicateScope !== "file")
      : valid;
    const dates = factRows.map((row) => row.normalized?.workDate).filter(Boolean).sort() as string[];
    let amazonStaleMessage: string | null = null;
    if (sourceType === "amazon_shipments" && isServiceImport) {
      if (!requestedReportDate) {
        throw new Error("Automated Amazon shipment imports must include the expected D-1 report date.");
      }
      const latestSourceDate = dates.at(-1);
      if (!latestSourceDate || latestSourceDate < requestedReportDate) {
        amazonStaleMessage =
          `Amazon shipment file is stale: expected data through ${requestedReportDate}, but the latest source date is ${latestSourceDate ?? "missing"}. Available rows were imported; the automation will retry after Amazon republishes the file.`;
      }
    }
    const coverageDates = dates.length
      ? dates
      : (sourceType === "iocl_fuel" || sourceType === "bpcl_fuel") && requestedReportDate
        ? [requestedReportDate]
        : [];
    const amazonWeeks = sourceType === "amazon_shipments"
      ? Array.from(new Map(factRows.map((row) => {
        const workDate = row.normalized?.workDate;
        if (!workDate) return null;
        const week = amazonWeekInfo(workDate);
        return [`${week.amazon_week_year}-W${week.amazon_week_no}`, week] as const;
      }).filter(Boolean) as Array<readonly [string, ReturnType<typeof amazonWeekInfo>]>).values())
      : [];

    const rowPayload = audited.map((row) => ({
      amount: row.normalized?.amount ?? null,
      batch_id: batch.data.id,
      company_id: companyId,
      external_worker_id: row.normalized?.externalWorkerId ?? null,
      normalized_data: row.normalized?.normalizedData ?? {},
      raw_data: rawAddsNothing(row.raw, row.normalized?.normalizedData) ? {} : row.raw,
      row_hash: row.hash,
      row_number: row.rowNumber,
      shipment_count: row.normalized?.shipmentCount ?? null,
      source_type: sourceType,
      station_code: row.normalized?.stationCode ?? null,
      status: row.status,
      issue: row.issue,
      work_date: row.normalized?.workDate ?? null
    }));
    await importStep("Save raw import audit rows", () => insertInChunks("report_import_rows", rowPayload, 250));

    let cpsRecalculationRows = factRows.map((row) => ({
      stationCode: row.normalized?.stationCode,
      workDate: row.normalized?.workDate
    }));
    if (sourceType === "amazon_shipments") {
      const aggregated = await importStep("Preserve Amazon assigned counts", () =>
        preserveAmazonAssignedCounts(companyId, aggregateAmazonRows(factRows, batch.data.id, companyId)));
      const payload = await importStep("Apply configured DA payment mappings", () => applyProviderPaymentMappings(
        companyId,
        aggregated as AmazonAggregateRow[],
        "amazon"
      ));
      await importStep("Refresh Amazon shipment totals", () => upsertInChunks("cps_shipment_daily", payload, "company_id,client,work_date,station_code,provider_employee_id", 250));
      cpsRecalculationRows = payload.map((row) => ({ stationCode: row.station_code, workDate: row.work_date }));
    }

    if (sourceType === "iocl_fuel" || sourceType === "bpcl_fuel") {
      const payload = valid.map((row) => ({
        amount: row.normalized!.amount ?? 0,
        company_id: companyId,
        litres: Number(row.normalized!.normalizedData.litres ?? 0),
        product: clean(row.normalized!.normalizedData.product) || null,
        provider: sourceType === "iocl_fuel" ? "IOC" : "BPCL",
        raw_payload: row.raw,
        source_batch_id: batch.data.id,
        station_code: row.normalized!.stationCode ?? null,
        transaction_date: row.normalized!.workDate!,
        transaction_id: clean(row.normalized!.normalizedData.transaction_id),
        vehicle_no: clean(row.normalized!.normalizedData.vehicle_no) || null
      }));
      await importStep("Save fuel transactions", () => upsertInChunks("cps_fuel_daily", payload, "company_id,provider,transaction_id", 250));
    }

    if (sourceType === "cashbook") {
      const payload = valid.map((row) => ({
        amount: row.normalized!.amount ?? 0,
        category: clean(row.normalized!.normalizedData.category) || null,
        company_id: companyId,
        cps_head: clean(row.normalized!.normalizedData.cps_head) || "Other CPS",
        cps_sub_head: clean(row.normalized!.normalizedData.cps_sub_head) || null,
        expense_date: row.normalized!.workDate!,
        expense_type: clean(row.normalized!.normalizedData.expense_type) || null,
        raw_payload: row.raw,
        source_file_name: fileName,
        source_row_hash: row.hash,
        remarks: clean(row.normalized!.normalizedData.remarks) || null,
        source_batch_id: batch.data.id,
        station_code: row.normalized!.stationCode!
      }));
      await importStep("Save cashbook expenses", () => upsertInChunks("cps_cashbook_daily", payload, "company_id,source_row_hash", 250));
    }

    await importStep("Recalculate CPS rows", () => recalculateCps(companyId, cpsRecalculationRows));
    if (["amazon_shipments", "da_inapp_onboarding"].includes(sourceType)) {
      await importStep("Refresh Provider ID suggestions", async () => {
        const result = await db.rpc("workforce_reconcile_amazon_activations", { p_company: companyId });
        if (result.error) throw new Error(result.error.message);
        return result;
      });
    }
    const factRowCount = sourceType === "amazon_shipments" ? aggregateAmazonRows(factRows, batch.data.id, companyId).length : valid.length;
    const amazonWeekMessage = amazonWeeks.length
      ? ` Amazon week${amazonWeeks.length === 1 ? "" : "s"} ${amazonWeeks.map((week) => `${week.amazon_week_no} (${week.amazon_week_from} to ${week.amazon_week_to})`).join(", ")}.`
      : "";
    const message = sourceType === "amazon_shipments"
      ? `${factRowCount} station/date/associate shipment total${factRowCount === 1 ? "" : "s"} refreshed from ${factRows.length} weekly row${factRows.length === 1 ? "" : "s"}.${amazonWeekMessage} ${skipped} raw rows skipped, including ${duplicateRows} duplicate${duplicateRows === 1 ? "" : "s"}.`
      : `${valid.length} ${sourceLabels[sourceType] ?? masterData.name} row${valid.length === 1 ? "" : "s"} imported. ${skipped} skipped, including ${duplicateRows} duplicate${duplicateRows === 1 ? "" : "s"}.`;

    const update = await importStep("Mark import completed", async () => db.from("report_import_batches").update({
      completed_at: new Date().toISOString(),
      imported_row_count: valid.length,
      message,
      report_from: coverageDates[0] ?? null,
      report_to: coverageDates.at(-1) ?? null,
      row_count: audited.length,
      skipped_row_count: skipped,
      status: "Completed"
    }).eq("id", batch.data.id).eq("company_id", companyId));
    if (update.error) throw new Error(update.error.message);

    if (amazonStaleMessage) {
      return Response.json({
        error: amazonStaleMessage,
        duplicateRows,
        imported: factRowCount,
        message: `${message} ${amazonStaleMessage}`,
        skipped,
        totalRows: audited.length
      }, { status: 409 });
    }

    return Response.json({
      duplicateRows,
      imported: sourceType === "amazon_shipments" ? factRowCount : valid.length,
      message,
      skipped,
      totalRows: audited.length
    });
  } catch (error) {
    await db.from("report_import_batches").update({
      completed_at: new Date().toISOString(),
      message: error instanceof Error ? error.message : "Import failed.",
      status: "Failed"
    }).eq("id", batch.data.id).eq("company_id", companyId);
    return databaseSetupError(error instanceof Error ? error.message : "Unable to import report.");
  }
}
