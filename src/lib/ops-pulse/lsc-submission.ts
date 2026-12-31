import type { NlCase } from "./nl-loss-policy";
import { hasFinalLossOutcome } from "./loss-recovery-controls.ts";
import { stationEvidenceError, type StationEvidence } from "./loss-station-evidence.ts";

type Identity = { month: string; case_key: string };
type Window = Identity & {
  enabled: boolean;
  version: number;
  submitted_by?: string | null;
  workflow_status?: string;
  followup_status: string;
  response_details?: Partial<StationEvidence> | null;
  tt_reference: string | null;
  tt_url: string | null;
  outcome_on?: string | null;
  final_note?: string | null;
};
type Kind = "nl" | "slp";
type Shipment = {
  tid: string;
  kind: Kind;
  station: string;
  month: string;
  bucket: string;
  cloakReference: string;
  otherTicket: string;
  reverseTid: string;
  reason: string;
  note: string;
  cctvWaived: boolean;
  evidenceUrl: string;
  cctvUrl: string;
};
export type LscSubmissionPlan = {
  kind: Kind;
  station: string;
  month: string;
  rows: Shipment[];
  filename: string;
  description: string;
};
export type LscSubmissionHold = { tid: string; station: string; month: string; reason: string };

export type LscLocalDetails = { cloakReference?: string; otherTicket?: string; reverseTid?: string };
type TicketEditor = {
  id: string; tid: string; station: string; month: string; savedReference: string; problem: string | null;
};

const key = (r: Identity) => r.month + "|" + r.case_key;
const text = (v: unknown) => typeof v === "string" ? v.trim() : "";
const tidPattern = /^\d{10,16}$/;
const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
const stationPattern = /^[A-Z0-9]{3,10}$/;
const slpMarker = /\b(?:SLP|security\s+and\s+loss\s+prevention)\b/i;
const maxRows = 500; // Must be readable by readShipmentFile.
const maxBytes = 5 * 1024 * 1024;

// A portal name is not a dispute reference. Accept a ticket number or an HTTPS
// deep link. Keep spreadsheet cells as text even when an ID looks numeric.
function validReference(value: string) {
  if (value.length < 3 || value.length > 2000 || /[\s\u0000-\u001f]/.test(value)) return false;
  if (/^https:\/\//i.test(value)) {
    try {
      const link = new URL(value);
      return !!link.hostname && !link.username && !link.password &&
        /[0-9]/.test(link.pathname + link.search + link.hash);
    } catch { return false; }
  }
  return /^[a-z0-9][a-z0-9_.:/-]{2,159}$/i.test(value) && /\d/.test(value) &&
    !/^(?:0+$|[a-z]+:\/\/)/i.test(value);
}

function ticketProblem(ref: string, other: string, reverse: string, tid: string) {
  if (!validReference(ref)) return "Enter the original dispute ticket ID or HTTPS ticket link.";
  if (other.length > 1000 || /^[=+@-]|[\u0000-\u001f]/.test(other)) return "Enter other ticket details as plain text.";
  if (reverse && (!tidPattern.test(reverse) || reverse === tid)) return "Check the reverse or orphan tracking ID.";
  return null;
}

function knownTicket(row: NlCase, w: Window) {
  return !!(row.redispute?.tt_reference || w.tt_reference || w.tt_url ||
    w.final_note || w.outcome_on || !["preparing", "approved"].includes(w.followup_status));
}

function uniqueIndex<T extends Identity>(items: readonly T[]) {
  const index = new Map<string, T | null>();
  for (const item of items) index.set(key(item), index.has(key(item)) ? null : item);
  return index;
}

function sourceProblem(row: NlCase, w: Window) {
  const d = row.details;
  if (!row.source_present || row.source_final_nonrecoverable || !Number.isFinite(row.amount) || row.amount <= 0)
    return "Check the latest loss record and value.";
  if (!stationPattern.test(row.station_code) || !monthPattern.test(row.month))
    return "Check station and loss month.";
  if (!tidPattern.test(text(d?.tid)) || d.tid_approximate ||
      (tidPattern.test(row.case_key) && row.case_key !== text(d.tid)))
    return "Confirm the exact tracking ID.";
  if (knownTicket(row, w))
    return "Check the existing ticket or decision.";
  if (!text(w.submitted_by)) return "Check the original station submission.";
  if (!text(d.category)) return "Confirm the loss bucket.";
  if (row.report === "slp") {
    if (!row.final_seen_at || d.in_final === false || row.source_status !== "SLP Final")
      return "Confirm the final SLP loss.";
    if (w.response_details?.cctv_not_required || !text(w.response_details?.cctv_url))
      return "SLP requires a separate ticket with CCTV footage.";
  } else if (row.report === "nl") {
    if (/^slp:/i.test(row.case_key) ||
        [d.category, d.sub_category, w.response_details?.reason, w.response_details?.note].some(s => slpMarker.test(text(s))))
      return "Check whether this needs a separate SLP ticket.";
    if (!/^recoverable(?:\s*-\s*missed SLA by eDSP[12]?)?$/i.test(text(row.source_status)) ||
        !hasFinalLossOutcome(true, row.source_status, d.case_status, d.extra?.current_sla_stage))
      return "Confirm the final recoverable NL decision.";
  } else return "Only NL and SLP Final losses can be prepared for LSC.";
  return null;
}

function stationDetails(w: Window): StationEvidence {
  const r = w.response_details;
  return {
    reason: text(r?.reason),
    note: text(r?.note),
    tt_reference: text(r?.tt_reference),
    evidence_url: text(r?.evidence_url),
    cctv_url: r?.cctv_not_required === true ? "" : text(r?.cctv_url),
    cctv_not_required: r?.cctv_not_required === true,
  };
}

// Only approved shipments in the active filter are candidates. Check for collisions against
// the whole accessible queue, including tickets the filter hides. No filing or state change.
export function planLscSubmissions(shown: readonly Window[], rows: readonly NlCase[], current: readonly Window[],
  local: Readonly<Record<string, LscLocalDetails>> = {}) {
  const source = uniqueIndex(rows), windows = uniqueIndex(current), selected = uniqueIndex(shown);
  const seenTids = new Set<string>(), duplicateTids = new Set<string>();
  for (const row of rows) {
    const tid = text(row.details?.tid);
    if (!windows.has(key(row)) || !tid) continue;
    if (seenTids.has(tid)) duplicateTids.add(tid);
    seenTids.add(tid);
  }
  const plans: LscSubmissionPlan[] = [], held: LscSubmissionHold[] = [];
  const editors: TicketEditor[] = [];
  const batches = new Map<string, LscSubmissionPlan>();
  const incomplete = new Set<string>(), hidden = new Map<string, number>();
  const nlGroup = (station: string, month: string) => ["nl", station, month, ""].join("|");
  // Never expand an active filter implicitly or prepare a partial NL ticket.
  for (const w of current) {
    const row = source.get(key(w));
    if (!row || row.report !== "nl" || !w.enabled || w.workflow_status !== "approved" ||
        knownTicket(row, w) || selected.has(key(w))) continue;
    const group = nlGroup(text(row.station_code), w.month);
    hidden.set(group, (hidden.get(group) ?? 0) + 1);
  }
  for (const candidate of shown) {
    if (!candidate.enabled || candidate.workflow_status !== "approved") continue;
    const id = key(candidate), row = source.get(id), w = windows.get(id);
    const tid = text(row?.details?.tid) || candidate.case_key;
    const station = text(row?.station_code), month = candidate.month;
    const hold = (reason: string) => {
      held.push({ tid, station, month, reason });
      if (row?.report === "nl" && (!w || !knownTicket(row, w))) incomplete.add(nlGroup(station, month));
    };
    if (!row || !w || !selected.get(id) || w.version !== candidate.version ||
        !w.enabled || w.workflow_status !== "approved") {
      hold("Refresh and check the source record and approval.");
      continue;
    }
    if (duplicateTids.has(tid)) {
      hold("This TID appears in more than one redispute. Check the other ticket first.");
      continue;
    }
    const evidence = stationDetails(w);
    const issue = sourceProblem(row, w);
    if (issue) { hold(issue); continue; }
    const editId = JSON.stringify([station, month, w.case_key, tid, w.version]);
    const draft = local[editId];
    const savedReference = validReference(evidence.tt_reference) ? evidence.tt_reference : "";
    const cloakReference = savedReference || text(draft?.cloakReference);
    const otherTicket = text(draft?.otherTicket), reverseTid = text(draft?.reverseTid);
    const problem = ticketProblem(cloakReference, otherTicket, reverseTid, tid);
    editors.push({ id: editId, station, month, tid, savedReference, problem });
    const validation = problem || stationEvidenceError({ ...evidence, tt_reference: cloakReference });
    if (validation) { hold(validation); continue; }
    const kind = row.report === "slp" ? "slp" : "nl";
    const batchKey = [kind, station, month, kind === "slp" ? tid : ""].join("|");
    let plan = batches.get(batchKey);
    if (!plan) {
      plan = {
        kind, station, month, rows: [],
        filename: [station, month, kind === "slp" ? "SLP-" + tid : "NL", "redispute.xlsx"].join("-"),
        description: "",
      };
      batches.set(batchKey, plan);
    }
    plan.rows.push({ tid, kind, station, month, bucket: text(row.details.category), cloakReference, otherTicket, reverseTid,
      reason: evidence.reason, note: evidence.note, cctvWaived: evidence.cctv_not_required === true,
      evidenceUrl: evidence.evidence_url, cctvUrl: evidence.cctv_url || "" });
  }
  for (const [group, plan] of batches) {
    const { kind, rows, station, month } = plan;
    const omitted = hidden.get(group) ?? 0;
    const block = omitted ? `Filters hide ${omitted} approved NL shipment(s) for this station and month. Clear filters to keep the ticket together.`
      : incomplete.has(group) ? "Resolve the other holds for this station and month before preparing one NL ticket."
      : rows.length > maxRows ? "This station group exceeds the 500-shipment limit. Review the group manually." : "";
    if (block) {
      for (const { tid } of rows) held.push({ tid, station, month, reason: block });
      continue;
    }
    rows.sort((a, b) => a.tid.localeCompare(b.tid));
    const claim = kind === "slp" ? "SLP loss for TID " + rows[0].tid :
      "NL " + (rows.length === 1 ? "loss for TID " + rows[0].tid : "losses for the " + rows.length + " shipments in the attached sheet");
    plan.description = "Please review this re-dispute for " + station + " (" + month + "). The attachment details the " +
      claim + " and includes the supporting links. Please share the outcome and reason for each tracking ID.";
    plans.push(plan);
  }
  return { plans, held, editors };
}

// Keep Amazon's seven template columns first, followed by remarks and links. A second sheet
// would disclose workflow details and break the matching reader's round trip.
export async function buildLscSubmissionWorkbook(plan: LscSubmissionPlan): Promise<Uint8Array<ArrayBuffer>> {
  const { station, month, kind, rows } = plan;
  if (!stationPattern.test(station) || !monthPattern.test(month) || !rows.length || rows.length > maxRows ||
      (kind !== "nl" && kind !== "slp") || (kind === "slp" && rows.length !== 1) ||
      new Set(rows.map(r => r.tid)).size !== rows.length)
    throw Error("Check the shipment group before preparing the attachment.");
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "DropX Logistics";
  const sheet = workbook.addWorksheet("Sheet1", { views: [{ state: "frozen", ySplit: 1 }] });
  const headers = ["Tracking ID", "Loss Month", "Station Code", "Loss Bucket", "Link to Dispute TT raised",
    "Other TT details (if available)", "Reverse/Orphan tracking id",
    "Reason for re-dispute", "CCTV LINK", "Additional link"];
  sheet.columns = [20, 16, 16, 28, 32, 36, 26, 76, 36, 36].map((width, i) => ({ header: headers[i], width }));
  const heading = sheet.getRow(1);
  heading.height = 30;
  heading.eachCell(cell => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF193B55" } };
    cell.alignment = { wrapText: true, vertical: "middle" };
  });
  for (const r of rows) {
    // Only literal strings go to Excel, never formulas, rich text or arbitrary cell objects.
    const fields = [r.tid, r.bucket, r.cloakReference, r.otherTicket, r.reverseTid, r.reason, r.note, r.cctvUrl, r.evidenceUrl];
    if (fields.some(v => typeof v !== "string") || !tidPattern.test(r.tid) || !r.bucket ||
        ticketProblem(r.cloakReference, r.otherTicket, r.reverseTid, r.tid) ||
        r.kind !== kind || r.station !== station || r.month !== month || (kind === "slp" && r.cctvWaived) ||
        stationEvidenceError({ reason: r.reason, note: r.note, tt_reference: r.cloakReference,
          evidence_url: r.evidenceUrl, cctv_url: r.cctvUrl, cctv_not_required: r.cctvWaived === true && !r.cctvUrl }))
      throw Error("Check the shipment details and evidence links.");
    const remarks = r.note.toLowerCase().includes(r.reason.toLowerCase()) ? r.note : r.reason + "\n" + r.note;
    const record = sheet.addRow([r.tid, new Date(month + "-01T00:00:00Z"), station, r.bucket,
      r.cloakReference, r.otherTicket, r.reverseTid, remarks, r.cctvUrl, r.evidenceUrl]);
    for (const n of [1, 5, 6, 7]) record.getCell(n).numFmt = "@";
    record.getCell(2).numFmt = "mmm-yy";
    record.eachCell(cell => { cell.alignment = { wrapText: true, vertical: "top" }; });
  }
  const bytes = new Uint8Array(await workbook.xlsx.writeBuffer());
  if (bytes.byteLength > maxBytes) throw Error("Attachment too large. Review this station group manually.");
  return bytes;
}

export async function downloadLscSubmission(plan: LscSubmissionPlan) {
  const bytes = await buildLscSubmissionWorkbook(plan);
  const link = document.createElement("a");
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  link.href = url;
  link.download = plan.filename;
  try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 30000); }
}
