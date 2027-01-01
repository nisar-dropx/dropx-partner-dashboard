"use client";

import {
  Camera,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleGauge,
  Clock3,
  Fingerprint,
  Info,
  LogIn,
  LogOut,
  Paperclip,
  ShieldAlert,
  UserCheck,
  UserX,
  X
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { SelfieCapturePanel } from "./selfie-capture-panel";
import { stampSupportSelfieBlob } from "@/lib/support-selfie-stamp";
import { readResilientPosition } from "@/lib/read-geolocation";
import {
  attendanceCompactNudge,
  attendanceDayInsight,
  isCurrentAttendanceAttentionDate,
  type AttendanceInsightRow
} from "@/lib/attendance-insights";
import { readJsonResponse, userFacingError } from "@/lib/user-facing-error";
import {
  canRaiseRegularization,
  isOvernightRegularizationPair,
  missingPunchReason,
  recordedClocksForReason,
  regularizationClock,
  regularizationTimeInput,
  regularizationWorkHoursLabel
} from "@/lib/regularization-input";
import { isRegularizationProofFile, REGULARIZATION_PROOF_ACCEPT, resizeProofImage } from "@/lib/regularization-proof";
import { useKeepAliveRefresh } from "@/lib/use-keep-alive-refresh";
import { attendanceCorrectionHint, attendanceFilterLabels, summarizeAttendance, type AttendanceFilter } from "../lib/attendance-summary";
import summaryStyles from "./attendance-summary-controls.module.css";

type Account = { id: string; profileType: string; profilePhotoUrl?: string | null };
type Regularization = {
  id: string;
  requestedInTime: string;
  requestedOutTime: string;
  reasonCode: string;
  remarks: string;
  hasAttachment: boolean;
  hasAttachmentOut?: boolean;
  status: string;
  reviewRemarks: string;
  lastReturnNote?: string | null;
  lastReturnedAt?: string | null;
  createdAt: string;
  canCancel?: boolean;
};
type AppliedLeave = {
  name: string;
  status: "pending" | "approved";
  attendanceCode?: string;
  attendanceLabel?: string | null;
};
type Row = AttendanceInsightRow & {
  date: string;
  status: string;
  statusLabel?: string | null;
  statusKind?: "attendance" | "leave" | "paid_leave";
  isPaidLeave?: boolean | null;
  payDayType?: string | null;
  attendanceStatus?: string | null;
  inTime: string;
  outTime: string;
  punches: string[];
  workHours: string;
  punchCount: number;
  remark: string;
  appliedLeave?: AppliedLeave | null;
  regularization: Regularization | null;
  /** False once the regularization window for this day has closed (HRMS attendance policy). */
  regularizationOpen?: boolean;
  regularizationClosesOn?: string | null;
};
type Attendance = {
  month: string;
  summary: {
    present: number;
    fullDay?: number;
    halfDay?: number;
    absent: number;
    needsReview?: number;
    lateIn?: number;
    earlyOut?: number;
    misPunch: number;
  };
  rows: Row[];
};
type OpenFlag = {
  id: string;
  flag_type: string;
  severity: string;
  message: string;
  status: string;
  punch_date: string;
  created_at: string;
  supportStatus?: "needed" | "pending_review" | "returned";
  supportSubmitted?: boolean;
  returnNote?: string | null;
};
type StationGeo = {
  id: string;
  code: string | null;
  name: string | null;
  latitude: number | null;
  longitude: number | null;
  radiusM: number | null;
};

type PunchStatus = {
  enrolmentId: string;
  locationId: string | null;
  shift: {
    punchDate: string;
    open: boolean;
    inTime: string | null;
    outTime: string | null;
    punchCount: number;
    pendingApproval?: boolean;
    dutyOnly?: boolean;
  };
  station: StationGeo | null;
  stations?: StationGeo[];
  openFlags: OpenFlag[];
};

type GeofenceGate = {
  status: "checking" | "inside" | "outside" | "unknown";
  distanceM: number | null;
  radiusM: number | null;
  stationLabel: string;
  message: string;
};

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number) {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

function evaluateClientGeofence(lat: number, lng: number, stations: StationGeo[]): GeofenceGate {
  const usable = stations.filter(
    (row) =>
      row.latitude != null &&
      row.longitude != null &&
      Number.isFinite(row.latitude) &&
      Number.isFinite(row.longitude) &&
      row.radiusM != null &&
      row.radiusM > 0
  );
  if (!usable.length) {
    return {
      status: "unknown",
      distanceM: null,
      radiusM: null,
      stationLabel: "station",
      message: "Station geofence is not configured. Contact admin."
    };
  }
  const ranked = usable
    .map((station) => {
      const distanceM = haversineMeters(lat, lng, station.latitude as number, station.longitude as number);
      return { station, distanceM, radiusM: station.radiusM as number };
    })
    .sort((left, right) => left.distanceM - right.distanceM);
  const best = ranked[0];
  const stationLabel = best.station.code || best.station.name || "station";
  if (best.distanceM <= best.radiusM) {
    return {
      status: "inside",
      distanceM: Math.round(best.distanceM),
      radiusM: best.radiusM,
      stationLabel,
      message: `Inside ${stationLabel} (${Math.round(best.distanceM)}m · allowed ${best.radiusM}m)`
    };
  }
  return {
    status: "outside",
    distanceM: Math.round(best.distanceM),
    radiusM: best.radiusM,
    stationLabel,
    message: `You are outside the allowed location (${Math.round(best.distanceM)}m from ${stationLabel}, allowed ${best.radiusM}m). Move inside the station perimeter to enable the camera.`
  };
}

function monthLabel(value: string) {
  const [year, month] = value.split("-").map(Number);
  return new Intl.DateTimeFormat("en", { month: "short", year: "2-digit" })
    .format(new Date(year, month - 1, 1))
    .replace(" ", "-");
}

function shiftMonth(value: string, amount: number) {
  const [year, month] = value.split("-").map(Number);
  const next = new Date(year, month - 1 + amount, 1);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}`;
}

function minutes(value: string) {
  const match = value.match(/(\d+):(\d+)/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : 0;
}

function attendanceLabel(row: Row | undefined) {
  if (!row) return "No record";
  if (row.workMode === "wfh") return row.attendanceStatus || "WFH approved";
  if (row.workMode === "business_trip") return "Present · Business trip";
  if (row.statusLabel) return row.statusLabel;
  if (row.attendanceStatus) return row.attendanceStatus;
  const status = row.status.toUpperCase();
  if (status === "P") return "Present";
  if (status === "A") return "Absent";
  if (status === "WO") return "Weekly off";
  if (status === "HD") return "Half day";
  return row.status || "No punch";
}

function emptyAttendanceRow(date: string): Row {
  return {
    date,
    status: "",
    statusLabel: null,
    statusKind: "attendance",
    attendanceStatus: null,
    inTime: "",
    outTime: "",
    punches: [],
    workHours: "",
    punchCount: 0,
    remark: "",
    workMode: "onsite",
    appliedLeave: null,
    regularization: null,
    // Client placeholders still need a request path for “No record” days. The
    // submit API enforces the HRMS regularization window.
    regularizationOpen: true
  };
}

function canSubmitRegularization(row: Row) {
  return canRaiseRegularization(row.regularization ? String(row.regularization.status) : null, row.inTime, row.outTime);
}

function localIsoDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

const readPosition = readResilientPosition;

export function ConnectAttendance({ account, active = true, initialFilter = "all" }: { account: Account; active?: boolean; initialFilter?: AttendanceFilter }) {
  const { markLoaded, setReload } = useKeepAliveRefresh(active);
  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  // Browse remaining months of this calendar year (e.g. Oct → Nov/Dec); stop at December.
  const yearEndMonth = `${now.getFullYear()}-12`;
  const [month, setMonth] = useState(currentMonth);
  const [tab, setTab] = useState<"calendar" | "list" | "punches">(initialFilter === "all" ? "calendar" : "list");
  const [filter, setFilter] = useState<AttendanceFilter>(initialFilter);
  const [data, setData] = useState<Attendance | null>(null);
  const [selected, setSelected] = useState<Row | null>(null);
  const [error, setError] = useState("");
  const [regularizing, setRegularizing] = useState(false);
  const [requestError, setRequestError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [punchStatus, setPunchStatus] = useState<PunchStatus | null>(null);
  const [supportFlag, setSupportFlag] = useState<OpenFlag | null>(null);
  const [supportNotice, setSupportNotice] = useState("");
  const selectedDayRef = useRef<HTMLDivElement>(null);
  const attendanceListRef = useRef<HTMLDivElement>(null);

  const loadAttendance = useCallback((background = false) => {
    // A background revalidation (screen was already showing data, just
    // gone stale after being kept alive off-screen) must not blank the
    // calendar back to the loading state - only a genuine first load does.
    if (!background) setData(null);
    setError("");
    fetch(`/api/connect/attendance?accountId=${encodeURIComponent(account.id)}&profileType=${encodeURIComponent(account.profileType)}&month=${month}`)
      .then(async (response) => {
        const payload = await readJsonResponse<Attendance>(response, "Unable to load attendance. Please try again.");
        setData(payload);
        setSelected((current) => current ? payload.rows.find((row) => row.date === current.date) ?? null : null);
        markLoaded();
      })
      .catch((reason) => setError(userFacingError(reason, "Unable to load attendance. Please try again.")));
  }, [account.id, account.profileType, month, markLoaded]);
  setReload(() => loadAttendance(true));

  const [withdrawing, setWithdrawing] = useState(false);
  async function withdrawRegularization(requestId: string) {
    if (!window.confirm("Withdraw this attendance correction request?")) return;
    setWithdrawing(true); setError(""); setSupportNotice("");
    try {
      const response = await fetch("/api/connect/attendance/requests", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: account.id, profileType: account.profileType, requestId })
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Unable to withdraw the attendance correction.");
      setSupportNotice(payload.notice || "Attendance correction withdrawn.");
      loadAttendance(true);
    } catch (reason) {
      setError(userFacingError(reason, "Unable to withdraw the attendance correction."));
    } finally {
      setWithdrawing(false);
    }
  }

  const loadPunchStatus = useCallback(async () => {
    const response = await fetch(
      `/api/connect/attendance/punch?accountId=${encodeURIComponent(account.id)}&profileType=${encodeURIComponent(account.profileType)}`
    );
    const payload = await readJsonResponse<PunchStatus>(response, "Unable to load punch status. Please try again.");
    setPunchStatus(payload);
    return payload;
  }, [account.id, account.profileType]);

  useEffect(() => {
    loadAttendance();
  }, [loadAttendance, refreshKey]);

  useEffect(() => {
    loadPunchStatus().catch(() => undefined);
    const timer = window.setInterval(() => {
      loadPunchStatus().catch(() => undefined);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [loadPunchStatus, refreshKey]);

  const rowsByDay = useMemo(() => new Map((data?.rows ?? []).map((row) => [Number(row.date.slice(-2)), row])), [data]);
  const [year, monthNumber] = month.split("-").map(Number);
  const days = new Date(year, monthNumber, 0).getDate();
  const leading = (new Date(year, monthNumber - 1, 1).getDay() + 6) % 7;
  const total = (data?.rows ?? []).reduce((sum, row) => sum + minutes(row.workHours), 0);
  const atYearEnd = month >= yearEndMonth;
  const openFlags = punchStatus?.openFlags ?? [];
  const todayDate = localIsoDate(now);
  const insightFor = useCallback((row: Row | undefined) => attendanceDayInsight(row, {
    today: row?.date === todayDate,
    shiftOpen: row?.date === punchStatus?.shift.punchDate && punchStatus?.shift.open === true
  }), [punchStatus?.shift.open, punchStatus?.shift.punchDate, todayDate]);
  const selectedInsight = selected ? insightFor(selected) : null;
  const selectedTimingIssues = selectedInsight?.issues.filter((issue) => issue.code === "late" || issue.code === "early_out") ?? [];
  const showSelectedOutcome = Boolean(selectedInsight && !["full", "off"].includes(selectedInsight.calendarClass));
  const attentionRow = useMemo(() => {
    if (!data?.rows.length) return null;
    const ordered = [...data.rows].sort((left, right) => right.date.localeCompare(left.date));
    return ordered.find((row) => {
      if (!isCurrentAttendanceAttentionDate(row.date, todayDate)) return false;
      const insight = insightFor(row);
      return insight.needsRegularization || insight.issues.length > 0;
    }) ?? null;
  }, [data?.rows, insightFor, todayDate]);
  const attentionInsight = attentionRow ? insightFor(attentionRow) : null;
  const attentionNudge = attentionRow ? attendanceCompactNudge(attentionRow, {
    today: attentionRow.date === todayDate,
    shiftOpen: attentionRow.date === punchStatus?.shift.punchDate && punchStatus?.shift.open === true
  }) : null;
  const summary = summarizeAttendance(data?.rows ?? [], { today: todayDate, openShiftDate: punchStatus?.shift.open ? punchStatus.shift.punchDate : null });
  const showSummaryDates = (next: AttendanceFilter) => {
    setFilter(next);
    setTab("list");
    window.requestAnimationFrame(() => {
      attendanceListRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      attendanceListRef.current?.focus({ preventScroll: true });
    });
  };

  const openDayDetails = useCallback((row: Row) => {
    setSelected(row);
    setTab("calendar");
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        selectedDayRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        selectedDayRef.current?.focus({ preventScroll: true });
      });
    });
  }, []);

  const supportStationKey = [
    punchStatus?.station?.id,
    punchStatus?.station?.latitude,
    punchStatus?.station?.longitude,
    punchStatus?.station?.radiusM,
    ...(punchStatus?.stations ?? []).flatMap((row) => [row.id, row.latitude, row.longitude, row.radiusM])
  ].join("|");

  const supportStations = useMemo(() => {
    const rows = [
      ...(punchStatus?.station ? [punchStatus.station] : []),
      ...(punchStatus?.stations ?? [])
    ];
    const seen = new Set<string>();
    return rows.filter((row) => {
      const key = row.id || `${row.latitude},${row.longitude}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally keyed by supportStationKey
  }, [supportStationKey]);

  return (
    <section className="dx-attendance">
      <div className="dx-title-row">
        <div>
          <small className="dx-page-eyebrow">My work record</small>
          <h1>Attendance</h1>
          <p>Review your shifts, punches and regularization.</p>
        </div>
        <div className="dx-month-control">
          <button aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft /></button>
          <strong>{monthLabel(month)}</strong>
          <button
            aria-label="Next month"
            disabled={atYearEnd}
            onClick={() => {
              const next = shiftMonth(month, 1);
              if (next <= yearEndMonth) setMonth(next);
            }}
          >
            <ChevronRight />
          </button>
        </div>
      </div>

      {supportNotice ? <div className="dx-alert ok">{supportNotice}</div> : null}

      {openFlags.length ? (
        <div className="dx-gps-punch-card">
          <header>
            <div>
              <strong>
                {openFlags.every((flag) => flag.supportStatus === "pending_review" || flag.supportSubmitted)
                  ? "Review pending"
                  : "Action needed"}
              </strong>
              <small>
                {openFlags.every((flag) => flag.supportStatus === "pending_review" || flag.supportSubmitted)
                  ? "Your selfie was submitted. Waiting for review."
                  : "Submit a selfie with your current location to continue."}
              </small>
            </div>
          </header>
          <div className="dx-flag-list">
            {openFlags.map((flag) => {
              const reviewPending = flag.supportStatus === "pending_review" || flag.supportSubmitted === true;
              const needsResubmit = flag.supportStatus === "returned";
              return (
                <div key={flag.id}>
                  <ShieldAlert />
                  <div>
                    <strong>{reviewPending ? "Review pending" : "Location check"}</strong>
                    <small>
                      {reviewPending
                        ? "Selfie submitted — you cannot send again until review finishes."
                        : needsResubmit
                          ? (flag.returnNote ? `Returned: ${flag.returnNote}` : "Please submit a new selfie.")
                          : "Take a live selfie at your station."}
                    </small>
                  </div>
                  {reviewPending ? (
                    <em className="dx-request-status pending">Pending</em>
                  ) : (
                    <button type="button" onClick={() => setSupportFlag(flag)}>
                      {needsResubmit ? "Resubmit selfie" : "Submit selfie"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {error ? <div className="dx-alert error">{error}<button onClick={() => setMonth((value) => `${value}`)}>Retry</button></div> : null}
      {!data && !error ? <div className="dx-loader"><span /><small>Loading attendance...</small></div> : null}
      {data ? <>
        {attentionRow && attentionInsight && attentionNudge ? <section className={`dx-attendance-attention ${attentionNudge.tone}`}>
          <i>{attentionInsight.needsRegularization ? <ShieldAlert /> : <CircleGauge />}</i>
          <span>
            <small>{attentionRow.date === todayDate ? "TODAY" : "YESTERDAY"}</small>
            <strong>{attentionNudge.headline}</strong>
            <em>{attentionNudge.detail}</em>
          </span>
          <button aria-controls="attendance-day-details" aria-expanded={selected?.date === attentionRow.date && tab === "calendar"} onClick={() => openDayDetails(attentionRow)}>
            View details
          </button>
        </section> : null}
        <div className="dx-attendance-summary">
          <div><button className={summaryStyles.summaryButton} aria-pressed={tab === "list" && filter === "fullDay"} onClick={() => showSummaryDates("fullDay")}><i><CheckCircle2 /></i><span>Full Day<strong>{summary.fullDay}</strong></span></button></div>
          <div><button className={summaryStyles.summaryButton} aria-pressed={tab === "list" && filter === "halfDay"} onClick={() => showSummaryDates("halfDay")}><i><UserCheck /></i><span>Half Day<strong>{summary.halfDay}</strong></span></button></div>
          <div><button className={summaryStyles.summaryButton} aria-pressed={tab === "list" && filter === "absent"} onClick={() => showSummaryDates("absent")}><i><UserX /></i><span>Absent<strong>{summary.absent}</strong></span></button></div>
          <div><button className={summaryStyles.summaryButton} aria-pressed={tab === "list" && filter === "needsReview"} onClick={() => showSummaryDates("needsReview")}><i><ShieldAlert /></i><span>Needs review<strong>{summary.needsReview}</strong></span></button></div>
          <p><Clock3 /> Total Hours <strong>{Math.floor(total / 60)}:{String(total % 60).padStart(2, "0")}</strong></p>
        </div>
        {(summary.lateIn || summary.earlyOut) ? (
          <div className="dx-attendance-flashes" aria-label="Attendance exceptions this month">
            {summary.lateIn ? <button className={summaryStyles.flashButton} onClick={() => showSummaryDates("lateIn")}><span className="late"><Clock3 /> Late in <strong>{summary.lateIn}</strong></span></button> : null}
            {summary.earlyOut ? <button className={summaryStyles.flashButton} onClick={() => showSummaryDates("earlyOut")}><span className="early"><LogOut /> Early out <strong>{summary.earlyOut}</strong></span></button> : null}
          </div>
        ) : null}
        <div className="dx-tabs-card" ref={attendanceListRef} tabIndex={-1}>
          <nav>
            {(["calendar", "list", "punches"] as const).map((item) => (
              <button className={tab === item ? "active" : ""} key={item} onClick={() => setTab(item)}>
                {item[0].toUpperCase() + item.slice(1)}
              </button>
            ))}
          </nav>
          {tab === "calendar" ? <div className="dx-calendar">
            <div className="dx-week">{["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"].map((day) => <span key={day}>{day}</span>)}</div>
            <div className="dx-days">
              {Array.from({ length: leading }).map((_, index) => <span key={`blank-${index}`} />)}
              {Array.from({ length: days }, (_, index) => index + 1).map((day) => {
                const row = rowsByDay.get(day);
                const date = `${year}-${String(monthNumber).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
                const insight = attendanceDayInsight(row, {
                  today: date === todayDate,
                  shiftOpen: date === punchStatus?.shift.punchDate && punchStatus?.shift.open === true
                });
                const scheduledRest = insight.payDayType === "week_off" || insight.payDayType === "paid_holiday";
                const future = date > todayDate && !scheduledRest;
                return <button aria-label={`${date}: ${future ? "Future" : insight.label}`} className={`${future ? "off" : insight.calendarClass} ${insight.issues.length ? "has-issue" : ""} ${selected?.date === date ? "selected" : ""}`} disabled={future} key={day} onClick={() => !future && setSelected(row ?? emptyAttendanceRow(date))}><span>{day}</span></button>;
              })}
            </div>
            <div className="dx-legend">
              <span className="full">Full day</span>
              <span className="half">Half day</span>
              <span className="paid-leave">Paid leave</span>
              <span className="leave">Leave</span>
              <span className="week-off">Week off / holiday</span>
              <span className="on-shift">On shift</span>
              <span className="absent">Absent</span>
              <span className="review">Review</span>
              <span className="off">No record</span>
              <span className="issue">Late / early</span>
            </div>
          </div> : null}
          {tab === "list" ? <><div className={summaryStyles.filters}>
            <label>Show<select aria-label="Attendance filter" value={filter} onChange={event => setFilter(event.target.value as AttendanceFilter)}>{Object.entries(attendanceFilterLabels).map(([key, label]) => <option key={key} value={key}>{label} ({summary.groups[key as AttendanceFilter].length})</option>)}</select></label>
            {filter !== "all" ? <button onClick={() => setFilter("all")}>Show all dates</button> : null}
            <p>{filter === "needsReview" ? "Incomplete punches or days marked for review. Absences are listed separately." : "Select a date for punches, the reason and correction details."}</p>
          </div><div className="dx-attendance-list" aria-label={`${attendanceFilterLabels[filter]} dates`}>
            {summary.groups[filter].length ? summary.groups[filter].map((row) => {
              const insight = insightFor(row);
              const nudge = attendanceCompactNudge(row, {
                today: row.date === todayDate,
                shiftOpen: row.date === punchStatus?.shift.punchDate && punchStatus?.shift.open === true
              });
              return <button key={row.date} onClick={() => openDayDetails(row)}>
                <header><strong>{row.date.split("-").reverse().join("/")}</strong><em className={insight.calendarClass}>{insight.label}</em></header>
                <span><small>IN</small>{row.inTime || "--:--"}</span><span><small>OUT</small>{row.outTime || "--:--"}</span><span><small>{row.workMode === "wfh" && !row.punchCount ? "CREDIT" : "HRS"}</small>{row.workHours || "00:00"}</span>
                {nudge ? <p className={`dx-attendance-list-issue ${nudge.tone}`}>{nudge.headline} · {nudge.detail}</p> : null}
                {insight.needsRegularization || row.regularization ? <p className={summaryStyles.hint}>{attendanceCorrectionHint(row)}</p> : null}
              </button>;
            }) : <div className="dx-empty"><CalendarDays /><strong>{filter === "all" ? "No records this month" : `No ${attendanceFilterLabels[filter].toLowerCase()} dates this month`}</strong><small>{filter === "all" ? "Attendance days will appear here once you punch in." : "Choose another filter or show all dates."}</small></div>}
          </div></> : null}
          {tab === "punches" ? <div className="dx-punches">
            {data.rows.some((row) => (row.punches?.length ?? 0) > 0 || row.inTime || row.outTime) ? [...data.rows].sort((left, right) => right.date.localeCompare(left.date)).flatMap((row) => {
              const punches = row.punches?.length ? row.punches : [row.inTime, row.outTime].filter(Boolean);
              return [...punches].sort((left, right) => right.localeCompare(left)).map((time, index) => <div key={`${row.date}-${index}-${time}`}><Fingerprint /><span>{row.date.split("-").reverse().join("/")}</span><strong>{time}</strong></div>);
            }) : <div className="dx-empty"><Fingerprint /><strong>No punches this month</strong><small>Your check-in and check-out times will appear here.</small></div>}
          </div> : null}
        </div>
        {tab === "calendar" && selected && selectedInsight ? <div className="dx-selected-day" id="attendance-day-details" ref={selectedDayRef} tabIndex={-1}>
          <header><div><CalendarDays /><strong>{selected.date.split("-").reverse().join("/")}</strong></div><em className={selectedInsight.calendarClass}>{selectedInsight.label}</em></header>
          {selected.scheduledStart && selected.scheduledStart !== "--:--" ? <p className="dx-attendance-shift"><Clock3 /> <strong>{selected.workMode === "wfh" ? "Scheduled start" : "Report by"} {selected.scheduledStart}</strong> · {selected.shiftName || "Shift"} {selected.scheduledStart}–{selected.scheduledEnd} <small>{selected.shiftSource}</small></p> : null}
          <div><span><LogIn /><small>IN</small><strong>{selected.inTime || "--:--"}</strong></span><span><LogOut /><small>OUT</small><strong>{selected.outTime || "--:--"}</strong></span><span><Clock3 /><small>{selected.workMode === "wfh" && !selected.punchCount ? "WFH CREDIT" : "WORK"}</small><strong>{selected.workHours || "00:00"}</strong></span><span><Fingerprint /><small>PUNCHES</small><strong>{selected.punchCount}</strong></span></div>
          {showSelectedOutcome || selectedTimingIssues.length ? <section className={`dx-attendance-day-insight compact ${selectedInsight.tone}`}>
            {showSelectedOutcome ? <p className="dx-attendance-detail-row"><strong>{selectedInsight.headline}</strong><small>{selectedInsight.detail}</small></p> : null}
            {selectedTimingIssues.map((issue) => <p className="dx-attendance-detail-row" key={issue.code}><strong>{issue.label}</strong><small>{issue.message}</small></p>)}
          </section> : null}
          {selected.remark ? <p className="dx-attendance-day-note">{selected.remark}</p> : null}
          {selected.regularization?.reviewRemarks ? <p className="dx-attendance-day-note" role="status">
            <strong>{selected.regularization.status === "returned" ? "Return reason" : selected.regularization.status === "rejected" ? "Rejection reason" : "Reviewer note"}</strong>
            {" · "}
            {selected.regularization.reviewRemarks}
          </p> : null}
          {!selected.regularization?.reviewRemarks && selected.regularization?.lastReturnNote ? <p className="dx-attendance-day-note" role="status">
            <strong>Last return reason</strong>
            {" · "}
            {selected.regularization.lastReturnNote}
          </p> : null}
          {selected.appliedLeave ? <p className="dx-attendance-day-note dx-applied-leave" role="status">
            <strong>{selected.appliedLeave.name}</strong>
            {" · "}
            {selected.appliedLeave.status === "pending" ? "Applied · pending approval" : "Approved leave"}
          </p> : null}
          <footer>
            {selected.regularization ? <span className={`dx-request-status ${selected.regularization.status}`}>Regularization {selected.regularization.status}</span> : null}
            {selected.regularization?.canCancel ? <button className="danger" disabled={withdrawing} onClick={() => void withdrawRegularization(selected.regularization!.id)} type="button">{withdrawing ? "Withdrawing…" : "Withdraw request"}</button> : null}
            {canSubmitRegularization(selected)
              && selected.statusKind !== "leave"
              && selected.statusKind !== "paid_leave"
              && selected.workMode !== "wfh"
              && selected.workMode !== "business_trip"
              && !["paid-leave", "leave"].includes(selectedInsight.calendarClass)
              && (selectedInsight.needsRegularization
                || selectedInsight.issues.length > 0
                || selectedInsight.payDayType === "no_record"
                || selectedInsight.payDayType === "week_off"
                || selectedInsight.payDayType === "paid_holiday"
                || selectedInsight.calendarClass === "week-off")
              && selected.regularizationOpen !== false
              ? <button onClick={() => { setRequestError(""); setRegularizing(true); }}>{selectedInsight.issues.some(issue => issue.code === "missing_punch")
                ? "Regularize missing punch"
                : (selectedInsight.payDayType === "week_off" || selectedInsight.payDayType === "paid_holiday" || selectedInsight.calendarClass === "week-off")
                  && !selectedInsight.needsRegularization
                  ? "Claim worked rest day"
                  : "Request regularization"}</button>
              : null}
            {selected.regularizationOpen === false && canSubmitRegularization(selected) && (selectedInsight.needsRegularization
              || selectedInsight.issues.length > 0
              || selectedInsight.payDayType === "no_record"
              || selectedInsight.payDayType === "week_off"
              || selectedInsight.payDayType === "paid_holiday"
              || selectedInsight.calendarClass === "week-off")
              ? <small className="dx-regularization-closed">Regularization closed{selected.regularizationClosesOn ? ` on ${new Date(`${selected.regularizationClosesOn}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" })}` : ""} for this day. Contact the Workforce team if it needs correcting.</small>
              : null}
          </footer>
        </div> : null}
      </> : null}
      {regularizing && selected ? <RegularizationSheet
        account={account}
        row={selected}
        onClose={() => setRegularizing(false)}
        onSubmitted={() => {
          setRegularizing(false);
          setRefreshKey((value) => value + 1);
        }}
        error={requestError}
        setError={setRequestError}
      /> : null}
      {supportFlag ? <SupportEvidenceSheet
        account={account}
        flag={supportFlag}
        stations={supportStations}
        onClose={() => setSupportFlag(null)}
        onSubmitted={() => {
          setSupportFlag(null);
          setSupportNotice("Selfie submitted. Review is pending.");
          setRefreshKey((value) => value + 1);
        }}
      /> : null}
    </section>
  );
}

function SupportEvidenceSheet({
  account,
  flag,
  stations,
  onClose,
  onSubmitted
}: {
  account: Account;
  flag: OpenFlag;
  stations: StationGeo[];
  onClose: () => void;
  onSubmitted: () => void;
}) {
  const [remarks, setRemarks] = useState("");
  const [selfie, setSelfie] = useState<File | null>(null);
  const [selfiePreview, setSelfiePreview] = useState("");
  const [captureMeta, setCaptureMeta] = useState<{
    lat: number;
    lng: number;
    accuracyM: number | null;
    capturedAt: string;
    stationLabel: string;
  } | null>(null);
  const [selfiePanelOpen, setSelfiePanelOpen] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [geofence, setGeofence] = useState<GeofenceGate>({
    status: "checking",
    distanceM: null,
    radiusM: null,
    stationLabel: "station",
    message: "Checking your location…"
  });

  useEffect(() => {
    return () => {
      if (selfiePreview) URL.revokeObjectURL(selfiePreview);
    };
  }, [selfiePreview]);

  const selfiePanelOpenRef = useRef(false);
  selfiePanelOpenRef.current = selfiePanelOpen;

  useEffect(() => {
    let cancelled = false;
    async function checkLocation(options?: { quiet?: boolean }) {
      // Never flip to "checking" while the camera is open — that remounted the panel
      // and reset blink progress back to 0%.
      if (!options?.quiet && !selfiePanelOpenRef.current) {
        setGeofence((prev) =>
          prev.status === "inside" || prev.status === "outside"
            ? prev
            : {
                status: "checking",
                distanceM: null,
                radiusM: null,
                stationLabel: "station",
                message: "Checking your location…"
              }
        );
      }
      try {
        const position = await readPosition();
        if (cancelled) return;
        const next = evaluateClientGeofence(position.coords.latitude, position.coords.longitude, stations);
        setGeofence(next);
        if (next.status === "outside" && selfiePanelOpenRef.current) {
          setSelfiePanelOpen(false);
        }
      } catch (reason) {
        if (cancelled) return;
        if (selfiePanelOpenRef.current) return;
        setGeofence({
          status: "unknown",
          distanceM: null,
          radiusM: null,
          stationLabel: "station",
          message: userFacingError(reason, "Unable to read location. Allow GPS to continue.")
        });
      }
    }
    checkLocation().catch(() => undefined);
    const timer = window.setInterval(() => {
      if (selfiePanelOpenRef.current) return;
      checkLocation({ quiet: true }).catch(() => undefined);
    }, 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [stations]);

  const cameraAllowed = geofence.status === "inside";

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      if (!selfie) throw new Error("Capture a support selfie.");
      if (!navigator.onLine) throw new Error("Internet is required.");
      const position = await readPosition();
      const gate = evaluateClientGeofence(position.coords.latitude, position.coords.longitude, stations);
      setGeofence(gate);
      if (gate.status === "outside") {
        throw new Error(gate.message);
      }
      if (gate.status !== "inside") {
        throw new Error(gate.message || "Move inside the allowed station location to submit.");
      }
      const form = new FormData();
      form.set("accountId", account.id);
      form.set("profileType", account.profileType);
      form.set("flagId", flag.id);
      form.set("punchDate", flag.punch_date);
      form.set("lat", String(position.coords.latitude));
      form.set("lng", String(position.coords.longitude));
      if (Number.isFinite(position.coords.accuracy)) form.set("accuracyM", String(position.coords.accuracy));
      form.set("clientCapturedAt", captureMeta?.capturedAt ?? new Date().toISOString());
      form.set("remarks", remarks);
      form.set("selfie", selfie);
      const response = await fetch("/api/connect/attendance/support-evidence", { method: "POST", body: form });
      await readJsonResponse(response, "Unable to submit support evidence. Please try again.");
      onSubmitted();
    } catch (reason) {
      setError(userFacingError(reason, "Unable to submit support evidence. Please try again."));
    } finally {
      setSaving(false);
    }
  }

  return <>
    <button aria-label="Close support sheet" className="dx-sheet-scrim" onClick={onClose} />
    <aside className="dx-regularization-sheet" role="dialog" aria-modal="true">
      <header>
        <div>
          <strong>Submit selfie</strong>
          <small>Stay inside your station. Camera stays off while you are outside.</small>
        </div>
        <button aria-label="Close" onClick={onClose}><X /></button>
      </header>
      <form onSubmit={submit}>
        <div className="dx-regularization-day">
          <span><small>DATE</small><strong>{flag.punch_date.split("-").reverse().join("/")}</strong></span>
        </div>
        <p className="dx-form-hint">Take a live selfie at your station to continue.</p>
        <div className={`dx-alert ${geofence.status === "inside" ? "ok" : geofence.status === "checking" ? "" : "error"}`} role="status">
          {geofence.message}
        </div>
        <div className="dx-selfie-row">
          <button
            type="button"
            className="secondary"
            disabled={!cameraAllowed}
            onClick={() => {
              if (!cameraAllowed) return;
              setSelfiePanelOpen(true);
            }}
          >
            <Camera />{" "}
            {!cameraAllowed
              ? geofence.status === "checking"
                ? "Checking location…"
                : "Camera disabled outside location"
              : selfie
                ? "Retake selfie"
                : "Capture selfie"}
          </button>
          {selfiePreview ? <img alt="Selfie preview" className="dx-selfie-preview" src={selfiePreview} /> : null}
        </div>
        <label>Remarks<textarea placeholder="Optional notes" rows={3} value={remarks} onChange={(event) => setRemarks(event.target.value)} /></label>
        {error ? <p className="dx-form-error">{error}</p> : null}
        <div className="dx-sheet-actions">
          <button className="secondary" onClick={onClose} type="button">Cancel</button>
          <button disabled={saving || !cameraAllowed || !selfie} type="submit">{saving ? "Submitting..." : "Submit"}</button>
        </div>
      </form>
    </aside>
    {selfiePanelOpen ? (
      <SelfieCapturePanel
        title="Selfie"
        hint="Step 1: match your profile face. Step 2: blink once + turn left/right. Step 3: capture."
        profilePhotoUrl={account.profilePhotoUrl}
        requireFaceMatch
        requireLiveness
        onClose={() => setSelfiePanelOpen(false)}
        onCapture={async (file) => {
          const position = await readPosition();
          const capturedAt = new Date().toISOString();
          const gate = evaluateClientGeofence(position.coords.latitude, position.coords.longitude, stations);
          if (gate.status !== "inside") {
            throw new Error(gate.message || "Move inside the allowed station location to capture.");
          }
          const stampedBlob = await stampSupportSelfieBlob(file, {
            lat: position.coords.latitude,
            lng: position.coords.longitude,
            accuracyM: Number.isFinite(position.coords.accuracy) ? position.coords.accuracy : null,
            capturedAt,
            stationLabel: gate.stationLabel
          });
          const stampedFile = new File([stampedBlob], file.name, { type: "image/jpeg" });
          if (selfiePreview) URL.revokeObjectURL(selfiePreview);
          setSelfie(stampedFile);
          setSelfiePreview(URL.createObjectURL(stampedFile));
          setCaptureMeta({
            lat: position.coords.latitude,
            lng: position.coords.longitude,
            accuracyM: Number.isFinite(position.coords.accuracy) ? position.coords.accuracy : null,
            capturedAt,
            stationLabel: gate.stationLabel
          });
          setSelfiePanelOpen(false);
        }}
      />
    ) : null}
  </>;
}

const HOUR_OPTIONS_24 = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0"));
const MINUTE_OPTIONS = Array.from({ length: 60 }, (_, minute) => String(minute).padStart(2, "0"));

function normalizeTwentyFourHour(value: string) {
  const match = String(value ?? "").trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return "";
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || hours < 0 || hours > 23 || !Number.isInteger(minutes) || minutes < 0 || minutes > 59) {
    return "";
  }
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function isValidTwentyFourHour(value: string) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function TwentyFourHourTimeInput({
  value,
  onChange,
  required
}: {
  value: string;
  onChange: (next: string) => void;
  required?: boolean;
}) {
  const normalized = normalizeTwentyFourHour(value);
  // Hours and minutes are each chosen explicitly; a half-filled time stays incomplete
  // instead of being completed with "00".
  const [parts, setParts] = useState<[string, string]>(() => {
    const [initialHour = "", initialMinute = ""] = normalized ? normalized.split(":") : [];
    return [initialHour, initialMinute];
  });
  const [hour, minute] = parts;

  function update(nextHour: string, nextMinute: string) {
    setParts([nextHour, nextMinute]);
    onChange(nextHour && nextMinute ? `${nextHour}:${nextMinute}` : "");
  }

  return (
    <div className="dx-time-24h">
      <select
        aria-label="Hours (24-hour)"
        required={required}
        value={hour}
        onChange={(event) => update(event.target.value, minute)}
      >
        <option value="">HH</option>
        {HOUR_OPTIONS_24.map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
      <span aria-hidden="true">:</span>
      <select
        aria-label="Minutes"
        required={required}
        value={minute}
        onChange={(event) => update(hour, event.target.value)}
      >
        <option value="">MM</option>
        {MINUTE_OPTIONS.map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
    </div>
  );
}

function RegularizationSheet({
  account,
  row,
  onClose,
  onSubmitted,
  error,
  setError
}: {
  account: Account;
  row: Row;
  onClose: () => void;
  onSubmitted: () => void;
  error: string;
  setError: (message: string) => void;
}) {
  // Requested times start blank so the recorded punch is never submitted unchanged by mistake.
  const [inTime, setInTime] = useState("");
  const [outTime, setOutTime] = useState("");
  const missingReason = missingPunchReason(row.inTime, row.outTime);
  const restDayClaim = (() => {
    const insight = attendanceDayInsight(row);
    return insight.payDayType === "week_off" || insight.payDayType === "paid_holiday" || insight.calendarClass === "week-off";
  })();
  // After an approved correction this is a new request for the punch still missing, not an edit of the old one.
  const editable = String(row.regularization?.status ?? "").toLowerCase() === "approved" ? null : row.regularization;
  const [reason, setReason] = useState(() => {
    const previous = editable?.reasonCode;
    return previous && previous !== "other" ? previous : (missingReason || (restDayClaim ? "missed_both" : ""));
  });
  const [remarks, setRemarks] = useState(editable?.remarks || "");
  const [attachment, setAttachment] = useState<File | null>(null);
  const [attachmentOut, setAttachmentOut] = useState<File | null>(null);
  const needsDualProof = reason === "missed_both";
  const [saving, setSaving] = useState(false);
  const requestsInTime = ["missed_in", "incorrect_in", "missed_both", "late_in_permission"].includes(reason);
  const requestsOutTime = ["missed_out", "incorrect_out", "missed_both", "early_out_permission"].includes(reason);

  const { currentIn: effectiveCurrentIn, currentOut: effectiveCurrentOut } = recordedClocksForReason(reason, row.inTime, row.outTime);
  const recordedWorkHours = row.workHours || regularizationWorkHoursLabel(row.inTime, row.outTime);
  const previewIn = requestsInTime ? inTime : effectiveCurrentIn;
  const previewOut = requestsOutTime ? outTime : effectiveCurrentOut;
  const requestedWorkHours = reason && regularizationClock(previewIn) && regularizationClock(previewOut)
    ? regularizationWorkHoursLabel(previewIn, previewOut)
    : "";
  const proofTimeLabel = !reason
    ? "requested attendance time"
    : reason === "other"
      ? "attendance day"
      : requestsInTime && requestsOutTime
        ? "requested IN and OUT times"
        : requestsInTime
          ? "requested IN time"
          : "requested OUT time";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!reason) {
      setError("Select a regularization reason.");
      return;
    }
    if (requestsInTime && !isValidTwentyFourHour(inTime)) {
      setError("Enter the requested IN time in 24-hour format (HH:MM).");
      return;
    }
    if (requestsOutTime && !isValidTwentyFourHour(outTime)) {
      setError("Enter the requested OUT time in 24-hour format (HH:MM).");
      return;
    }
    try {
      regularizationTimeInput({ reason, currentIn: effectiveCurrentIn, currentOut: effectiveCurrentOut, requestedIn: inTime, requestedOut: outTime });
    } catch (validationError) {
      setError(userFacingError(validationError));
      return;
    }
    if (remarks.trim().length < 5) {
      setError("Enter a short explanation (at least 5 characters).");
      return;
    }
    if (!attachment && !editable?.hasAttachment) {
      setError(`Upload workplace CCTV proof with a visible timestamp matching the ${proofTimeLabel}.`);
      return;
    }
    if (needsDualProof && !attachmentOut && !editable?.hasAttachmentOut) {
      setError("Upload separate CCTV proof for both IN and OUT times.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const form = new FormData();
      form.set("accountId", account.id);
      form.set("profileType", account.profileType);
      form.set("attendanceDate", row.date);
      form.set("currentInTime", effectiveCurrentIn);
      form.set("currentOutTime", effectiveCurrentOut);
      form.set("requestedInTime", requestsInTime ? inTime : effectiveCurrentIn);
      form.set("requestedOutTime", requestsOutTime ? outTime : effectiveCurrentOut);
      form.set("reasonCode", reason);
      form.set("remarks", remarks);
      if (attachment) form.set("attachment", attachment);
      if (attachmentOut) form.set("attachmentOut", attachmentOut);
      const response = await fetch("/api/connect/attendance", { method: "POST", body: form });
      if (response.status === 413) throw new Error("The proof files are too large to send together. Use smaller screenshots and try again.");
      await readJsonResponse(response, "Unable to submit regularization request. Please try again.");
      onSubmitted();
    } catch (reasonValue) {
      setError(userFacingError(reasonValue, "Unable to submit regularization request. Please try again."));
    } finally {
      setSaving(false);
    }
  }

  return <>
    <button aria-label="Close regularization" className="dx-sheet-scrim" onClick={onClose} />
    <aside className="dx-regularization-sheet" role="dialog" aria-modal="true" aria-labelledby="regularization-title">
      <header>
        <div><strong id="regularization-title">Attendance regularization</strong><small>{restDayClaim
          ? "Claim a worked week off or holiday. After approval, present hours that meet policy earn comp-off."
          : "Request a correction for this attendance day."}</small></div>
        <button aria-label="Close" onClick={onClose}><X /></button>
      </header>
      <form onSubmit={submit}>
        {editable?.status === "returned" && editable.reviewRemarks ? <p className="dx-attendance-day-note" role="status"><strong>Return reason</strong> · {editable.reviewRemarks}</p> : null}
        <div className="dx-regularization-day">
          <div className="dx-regularization-day-meta">
            <span><small>DATE</small><strong>{row.date.split("-").reverse().join("/")}</strong></span>
            <em>{attendanceLabel(row)}</em>
          </div>
          <div className="dx-regularization-day-clocks" aria-label="Recorded attendance">
            <span><small>IN</small><strong>{effectiveCurrentIn || "--:--"}</strong></span>
            <span><small>OUT</small><strong>{effectiveCurrentOut || "--:--"}</strong></span>
            <span><small>WORK</small><strong>{recordedWorkHours || "00:00"}</strong></span>
          </div>
        </div>
        <label>Reason<select required value={reason} onChange={(event) => { setReason(event.target.value); setError(""); }}>
          <option value="">Select reason</option>
          <option value="missed_in">Missed IN punch</option>
          <option value="missed_out">Missed OUT punch</option>
          <option value="missed_both">Missed both punches</option>
          <option value="incorrect_in">Incorrect IN time</option>
          <option value="incorrect_out">Incorrect OUT time</option>
          <option value="late_in_permission">Permission – late IN</option>
          <option value="early_out_permission">Permission – early OUT</option>
        </select></label>
        {reason === "early_out_permission" || reason === "late_in_permission"
          ? <p className="dx-time-prompt">Permission only waives that timing penalty. The day is still scored from the work hours above — use Incorrect IN/OUT if the recorded punch time is wrong.</p>
          : null}
        {missingReason || (restDayClaim && reason === "missed_both")
          ? <p className="dx-time-prompt">{(missingReason === "missed_both" || (restDayClaim && reason === "missed_both"))
            ? (restDayClaim
              ? "No punches on this rest day. Enter the IN and OUT times you actually worked so it can count as present and earn comp-off after approval."
              : "No punches recorded. Enter your actual IN and OUT times.")
            : "Enter the actual time of the missing punch."}</p>
          : null}
        {reason && (requestsInTime || requestsOutTime) ? <div className={`dx-time-grid ${requestsInTime !== requestsOutTime ? "single" : ""}`}>
          {requestsInTime ? <label>Requested IN (24h)<TwentyFourHourTimeInput required value={inTime} onChange={setInTime} /></label> : null}
          {requestsOutTime ? <label>Requested OUT (24h)<TwentyFourHourTimeInput required value={outTime} onChange={setOutTime} /></label> : null}
        </div> : <p className="dx-time-prompt">Select a reason to enter only the time that needs correction.</p>}
        {requestedWorkHours && requestedWorkHours !== "—"
          ? <p className="dx-time-prompt">Requested work hours: <strong>{requestedWorkHours}</strong>{recordedWorkHours && recordedWorkHours !== requestedWorkHours ? ` (recorded ${recordedWorkHours || "00:00"})` : ""}</p>
          : null}
        {reason && requestsInTime && requestsOutTime && isOvernightRegularizationPair(inTime, outTime)
          ? <p className="dx-time-prompt">OUT is earlier on the clock than IN, so this is treated as an overnight shift ending the next calendar day (for example IN 21:54 and OUT 08:20).</p>
          : null}
        {reason && !requestsInTime && requestsOutTime && isOvernightRegularizationPair(effectiveCurrentIn, outTime)
          ? <p className="dx-time-prompt">OUT is earlier on the clock than the recorded IN, so this is treated as an overnight shift ending the next calendar day.</p>
          : null}
        {reason && requestsInTime && !requestsOutTime && isOvernightRegularizationPair(inTime, effectiveCurrentOut)
          ? <p className="dx-time-prompt">Recorded OUT is earlier on the clock than the requested IN, so this is treated as an overnight shift ending the next calendar day.</p>
          : null}
        <label>Remarks<textarea required minLength={5} placeholder="Briefly explain the correction" rows={3} value={remarks} onChange={(event) => setRemarks(event.target.value)} /></label>
        <div className="dx-evidence-info" role="note">
          <Info aria-hidden="true" />
          <span><strong>Workplace CCTV proof is mandatory</strong>Upload a clear screenshot showing you were present at the workplace at the {proofTimeLabel}. The CCTV date and time must be visible; you do not need to be standing near the biometric device. No CCTV available? Contact the Workforce team for an exception review; do not upload a dummy image.</span>
        </div>
        <label className="dx-attachment required"><Paperclip /><span>{attachment?.name || (editable?.hasAttachment ? "Existing proof attached · choose to replace" : needsDualProof ? "Upload IN-time CCTV proof" : "Upload workplace CCTV proof")}</span><em>Required</em><input accept={REGULARIZATION_PROOF_ACCEPT} required={!editable?.hasAttachment && !needsDualProof} type="file" onChange={async (event) => {
          const file = event.target.files?.[0] ?? null;
          if (!file) { setAttachment(null); return; }
          if (!isRegularizationProofFile(file)) {
            setAttachment(null);
            setError("Use a JPG, PNG, WebP or HEIC CCTV screenshot.");
            event.target.value = "";
            return;
          }
          setError("");
          const ready = await resizeProofImage(file);
          if (ready.size > 5 * 1024 * 1024) {
            setAttachment(null);
            setError("CCTV proof is too large to compress. Use a smaller screenshot.");
            event.target.value = "";
            return;
          }
          setAttachment(ready);
        }} /></label>
        {needsDualProof ? <label className="dx-attachment required"><Paperclip /><span>{attachmentOut?.name || (editable?.hasAttachmentOut ? "Existing OUT proof attached · choose to replace" : "Upload OUT-time CCTV proof")}</span><em>Required</em><input accept={REGULARIZATION_PROOF_ACCEPT} required={!editable?.hasAttachmentOut} type="file" onChange={async (event) => {
          const file = event.target.files?.[0] ?? null;
          if (!file) { setAttachmentOut(null); return; }
          if (!isRegularizationProofFile(file)) {
            setAttachmentOut(null);
            setError("Use a JPG, PNG, WebP or HEIC CCTV screenshot.");
            event.target.value = "";
            return;
          }
          setError("");
          const ready = await resizeProofImage(file);
          if (ready.size > 5 * 1024 * 1024) {
            setAttachmentOut(null);
            setError("CCTV proof is too large to compress. Use a smaller screenshot.");
            event.target.value = "";
            return;
          }
          setAttachmentOut(ready);
        }} /></label> : null}
        <p className="dx-evidence-format">JPG, PNG, WebP or HEIC · maximum 5 MB · timestamp must match the requested attendance time{needsDualProof ? " · upload one file per corrected punch" : ""}</p>
        {error ? <p className="dx-form-error">{error}</p> : null}
        <div className="dx-sheet-actions"><button className="secondary" onClick={onClose} type="button">Cancel</button><button disabled={saving || (!attachment && !editable?.hasAttachment) || (needsDualProof && !attachmentOut && !editable?.hasAttachmentOut)} type="submit">{saving ? "Submitting..." : "Submit request"}</button></div>
      </form>
    </aside>
  </>;
}
