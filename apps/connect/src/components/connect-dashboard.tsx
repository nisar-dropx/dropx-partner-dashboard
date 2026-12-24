"use client";

import {
  AlertTriangle,
  CalendarDays,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Fingerprint,
  IndianRupee,
  LogIn,
  LogOut,
  MessageCircleMore,
  PersonStanding,
  ReceiptText,
  Route,
  Target,
  UserRound,
  UsersRound,
  UserRoundX,
  GraduationCap
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AppAccount } from "./connect-profile-app";
import {
  dashboardMotivationContext,
  isSafeProfessionalMotivation,
  isTooSimilarMotivation,
  motivationSlotKey,
  selectFallbackMotivation,
  type MotivationHistoryEntry
} from "../lib/dashboard-motivation";
import {
  attendanceCompactNudge,
  attendanceDayInsight,
  isCurrentAttendanceAttentionDate,
  type AttendanceInsightRow
} from "../lib/attendance-insights";
import { readJsonResponse, userFacingError } from "../lib/user-facing-error";
import { useKeepAliveRefresh } from "../lib/use-keep-alive-refresh";
import { useDashboardClock } from "../lib/use-dashboard-clock";
import { dashboardGreeting } from "../lib/dashboard-greeting";
import { summarizeAttendance, type AttendanceFilter } from "../lib/attendance-summary";
import summaryStyles from "./attendance-summary-controls.module.css";
import { activePayoutForReview, payoutMonthForPeriod, payoutMonthLongLabel } from "@/lib/payout-dispute";

type Profile = {
  editable: Record<string, string>;
  status: string;
};

type Verification = {
  kind: string;
  verified: boolean;
  manualReview?: boolean;
  blockSubmit?: boolean;
};

type Regularization = {
  status: string;
};

type AttendanceRow = AttendanceInsightRow & {
  date: string;
  status: string;
  statusLabel?: string | null;
  statusKind?: "attendance" | "leave" | "paid_leave";
  attendanceStatus?: string | null;
  inTime: string;
  outTime: string;
  punches: string[];
  workHours: string;
  punchCount: number;
  remark: string;
  regularization: Regularization | null;
};

type Attendance = {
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
  rows: AttendanceRow[];
};

type DashboardAlert = {
  label: string;
  detail?: string;
  danger: boolean;
  target?: "profile" | "attendance";
};

type OpenFlagNotice = {
  id: string;
  punch_date: string;
  supportStatus?: "needed" | "pending_review" | "returned";
  supportSubmitted?: boolean;
  message?: string;
};

type PunchState = {
  punchDate?: string;
  open?: boolean;
};

type WorkforcePaymentSummary = {
  bonusLabel?: string;
  period: string;
  mapping: Array<unknown>;
  summary: { deliveries: number; earnings: number; workingDays: number; latestDate: string | null };
};

type WorkforcePayoutReview = {
  id: string;
  from: string;
  to: string;
  net: number;
  reviewState: string;
  reviewUntil: string | null;
  publishedAt: string | null;
};

function localIsoDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function displayDate(value: string) {
  const parts = value.split("-");
  return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : value;
}

function workMinutes(value: string) {
  const match = value.match(/^(\d+):(\d+)$/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : 0;
}

function workforceMotivation(role: string | null | undefined) {
  const normalized = String(role ?? "").toLowerCase();
  const messages = normalized.includes("sort")
    ? ["Your accuracy keeps every handover moving.", "Every sorted parcel keeps the station on time.", "The details you get right power a great shift."]
    : normalized.includes("clean")
      ? ["Your work makes every shift safer and better.", "Care in the station keeps the whole team moving.", "A well-kept station supports every successful delivery."]
      : normalized.includes("driver") || normalized.includes("dcd") || normalized.includes("odcd") || normalized.includes("delivery")
        ? ["Every safe delivery builds trust, one doorstep at a time.", "A steady route and a safe ride make a great day.", "The miles you cover connect people to what matters."]
        : ["Your work keeps the station moving forward.", "A good shift is built one task at a time.", "The work you do today powers tomorrow's deliveries."];
  return messages[Math.floor(Date.now() / 86_400_000) % messages.length];
}

function parseDate(value = "") {
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const local = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (iso) return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  if (local) return new Date(Number(local[3]), Number(local[2]) - 1, Number(local[1]));
  return null;
}

function titleCase(value: string) {
  return value.replaceAll("_", " ").replace(/\b\w/g, (character) => character.toUpperCase());
}

function Pill({ text, tone }: { text: string; tone: "green" | "amber" | "red" }) {
  return <em className={`dx-dashboard-pill ${tone}`}>{titleCase(text)}</em>;
}

function Metric({
  icon,
  label,
  value,
  tone,
  onClick
}: {
  icon: React.ReactNode;
  label: string;
  value: string | number;
  tone: "green" | "red" | "orange" | "purple";
  onClick?: () => void;
}) {
  const Element = onClick ? "button" : "div";
  return (
    <Element className={`dx-dashboard-metric ${tone}${onClick ? ` ${summaryStyles.metricButton}` : ""}`} onClick={onClick}>
      <span className="dx-dashboard-metric-icon" aria-hidden="true">
        {icon}
      </span>
      <div className="dx-dashboard-metric-copy">
        <strong>{value}</strong>
        <small>{label}</small>
      </div>
    </Element>
  );
}

export function ConnectDashboard({
  account,
  active = true,
  onAttendance,
  onAttendanceSummary,
  onAdvances,
  onConnect,
  onLeave,
  onPayments,
  onPerformance,
  onProfile,
  onRefer,
  onRoster,
  variant = "people"
}: {
  account: AppAccount;
  /** Whether this screen is the one currently shown (vs. kept alive but hidden behind another tab). Triggers a background refresh on becoming active again if the data has gone stale. */
  active?: boolean;
  onAttendance: () => void;
  onAttendanceSummary?: (filter: AttendanceFilter) => void;
  onAdvances: () => void;
  onConnect: () => void;
  onLeave: () => void;
  onPayments: (payoutMonth?: string) => void;
  onPerformance: () => void;
  onProfile: () => void;
  onRefer: () => void;
  onRoster: () => void;
  variant?: "people" | "workforce";
}) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [attendance, setAttendance] = useState<Attendance | null>(null);
  const [verifications, setVerifications] = useState<Verification[]>([]);
  const [openFlags, setOpenFlags] = useState<OpenFlagNotice[]>([]);
  const [punchState, setPunchState] = useState<PunchState | null>(null);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [motivation, setMotivation] = useState("");
  const [paymentSummary, setPaymentSummary] = useState<WorkforcePaymentSummary | null>(null);
  const [paymentState, setPaymentState] = useState<"idle" | "loading" | "ready" | "unavailable">("idle");
  const [payoutReviews, setPayoutReviews] = useState<WorkforcePayoutReview[]>([]);
  const now = useDashboardClock(active);
  const { markLoaded, setReload } = useKeepAliveRefresh(active);
  // A background staleness refresh must not blank the dashboard back to its
  // loading state - only the very first load should do that. This flag is
  // read (and reset) once by the fetch effect below when refreshKey bumps.
  const backgroundRefresh = useRef(false);
  setReload(() => { backgroundRefresh.current = true; setRefreshKey((value) => value + 1); });

  useEffect(() => {
    if (!profile || !attendance) {
      setMotivation("");
      return;
    }

    const dashboardProfile = profile;
    const dashboardAttendance = attendance;
    let cancelled = false;
    const storageKey = `dropx-one:dashboard-motivation:v2:${account.companyId}:${account.profileType}:${account.id}`;

    function readHistory() {
      try {
        const parsed = JSON.parse(window.localStorage.getItem(storageKey) || "[]");
        if (!Array.isArray(parsed)) return [] as MotivationHistoryEntry[];
        return parsed.filter((entry): entry is MotivationHistoryEntry =>
          Boolean(entry) && typeof entry.key === "string" && typeof entry.message === "string"
        ).slice(0, 16);
      } catch {
        return [] as MotivationHistoryEntry[];
      }
    }

    function saveHistory(entry: MotivationHistoryEntry, history: MotivationHistoryEntry[]) {
      const next = [entry, ...history.filter((item) => item.key !== entry.key)].slice(0, 16);
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // The message remains available when private browsing blocks local storage.
      }
    }

    async function refreshMotivation() {
      const now = new Date();
      const todayRow = dashboardAttendance.rows.find((row) => row.date === localIsoDate(now));
      const context = dashboardMotivationContext({
        date: now,
        dateOfBirth: dashboardProfile.editable.dateOfBirth,
        status: todayRow?.status,
        statusKind: todayRow?.statusKind,
        statusLabel: todayRow?.statusLabel
      });
      const slotKey = motivationSlotKey(now, context);
      const history = readHistory();
      const cached = history.find((entry) => entry.key === slotKey);
      if (cached) {
        if (!cancelled) setMotivation(cached.message);
        return;
      }

      const recent = history.map((entry) => entry.message).slice(0, 12);
      const fallback = selectFallbackMotivation(`${account.id}:${slotKey}`, recent, context);
      if (!cancelled) setMotivation(fallback);

      try {
        const response = await fetch("/api/connect/motivation", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            dayOfWeek: now.toLocaleDateString("en-US", { weekday: "long" }),
            hour: now.getHours(),
            localDate: localIsoDate(now),
            context,
            recent,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone
          })
        });
        const payload = await response.json();
        const candidate = typeof payload.message === "string" ? payload.message.replace(/\s+/g, " ").trim() : "";
        const message = isSafeProfessionalMotivation(candidate) && !isTooSimilarMotivation(candidate, recent)
          ? candidate
          : fallback;
        if (!cancelled) {
          setMotivation(message);
          saveHistory({ key: slotKey, message }, history);
        }
      } catch {
        if (!cancelled) saveHistory({ key: slotKey, message: fallback }, history);
      }
    }

    setMotivation("");
    void refreshMotivation();
    const timer = window.setInterval(() => void refreshMotivation(), 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [account.companyId, account.id, account.profileType, attendance, profile]);

  useEffect(() => {
    const background = backgroundRefresh.current;
    backgroundRefresh.current = false;
    if (!background) {
      setProfile(null);
      setAttendance(null);
      setOpenFlags([]);
      setPunchState(null);
      setError("");
    }
    const executive = account.profileType !== "employee" && account.profileType !== "user";
    const profileUrl = executive
      ? `/api/connect/field-executive-profile?executiveId=${encodeURIComponent(account.id)}&profileType=${encodeURIComponent(account.profileType)}`
      : `/api/connect/profile?employeeId=${encodeURIComponent(account.id)}`;
    const month = localIsoDate().slice(0, 7);

    Promise.all([
      fetch(profileUrl).then(async (response) => {
        const payload = await readJsonResponse<{ profile: Profile }>(response, "Unable to load profile. Please try again.");
        return payload.profile as Profile;
      }),
      fetch(`/api/connect/attendance?accountId=${encodeURIComponent(account.id)}&profileType=${encodeURIComponent(account.profileType)}&month=${month}`)
        .then(async (response) => {
          return readJsonResponse<Attendance>(response, "Unable to load attendance. Please try again.");
        }),
      fetch(`/api/connect/verification?accountId=${encodeURIComponent(account.id)}&profileType=${encodeURIComponent(account.profileType)}`)
        .then(async (response) => {
          const payload = await readJsonResponse<{ verifications?: Verification[] }>(response, "Unable to load profile checks. Please try again.");
          return (payload.verifications ?? []) as Verification[];
        }),
      fetch(`/api/connect/attendance/punch?accountId=${encodeURIComponent(account.id)}&profileType=${encodeURIComponent(account.profileType)}`)
        .then(async (response) => {
          const payload = await readJsonResponse<{ openFlags?: OpenFlagNotice[]; shift?: PunchState | null }>(response, "Unable to refresh punch status.");
          return {
            flags: (payload.openFlags ?? []) as OpenFlagNotice[],
            shift: (payload.shift ?? null) as PunchState | null
          };
        })
        .catch(() => ({ flags: [] as OpenFlagNotice[], shift: null as PunchState | null }))
    ]).then(([nextProfile, nextAttendance, nextVerifications, punchPayload]) => {
      setProfile(nextProfile);
      setAttendance(nextAttendance);
      setVerifications(nextVerifications);
      setOpenFlags(punchPayload.flags);
      setPunchState(punchPayload.shift);
      markLoaded();
    }).catch((reason) => setError(userFacingError(reason, "Unable to load dashboard. Please try again.")));
  }, [account.id, account.profileType, refreshKey, markLoaded]);

  useEffect(() => {
    if (variant !== "workforce" || !account.pageAccess?.includes("earnings")) {
      setPaymentSummary(null);
      setPaymentState("idle");
      setPayoutReviews([]);
      return;
    }
    let cancelled = false;
    const earningsController = new AbortController();
    const payoutController = new AbortController();
    const earningsTimeout = window.setTimeout(() => earningsController.abort(), 15_000);
    const payoutTimeout = window.setTimeout(() => payoutController.abort(), 15_000);
    setPaymentState("loading");
    const query = new URLSearchParams({ accountId: account.id, profileType: account.profileType });
    Promise.all([
      fetch(`/api/connect/workforce-payments?${query}`, { cache: "no-store", signal: earningsController.signal }),
      fetch(`/api/connect/earnings?${query}`, { cache: "no-store", signal: earningsController.signal })
    ])
      .then(async ([paymentsResponse, earningsResponse]) => {
        if (!paymentsResponse.ok || !earningsResponse.ok) throw new Error("Earnings unavailable");
        const payments = await paymentsResponse.json() as WorkforcePaymentSummary;
        const earnings = await earningsResponse.json() as {
          summary?: { grossAmount?: number };
          attendanceBonuses?: Array<{station:string; data:{mapped:boolean;present:number;required:number;eligible:boolean}}>;
          upcomingBonuses?: Array<{station:string; plan:{mapped:boolean;scheduled:boolean;start:string}}>;
        };
        const current=earnings.attendanceBonuses?.find(b=>b.data.mapped);
        const upcoming=earnings.upcomingBonuses?.find(b=>b.plan.mapped && b.plan.scheduled);
        const bonusLabel=current ? current.station+' · '+(current.data.eligible?current.data.present+' of '+current.data.required+' days':'Enrolment pending')
          : upcoming ? upcoming.station+' · Starts '+new Date(upcoming.plan.start+'T00:00Z').toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'}) : undefined;
        return { ...payments, bonusLabel, summary: { ...payments.summary, earnings: earnings?.summary?.grossAmount ?? payments.summary.earnings } };
      })
      .then((payments) => { if (!cancelled) { setPaymentSummary(payments); setPaymentState("ready"); } })
      .catch(() => { if (!cancelled) { setPaymentSummary(null); setPaymentState("unavailable"); } })
      .finally(() => window.clearTimeout(earningsTimeout));
    fetch(`/api/connect/payout-review?${query}`, { cache: "no-store", signal: payoutController.signal })
      .then(async (response) => response.ok ? response.json() as Promise<{ payouts?: WorkforcePayoutReview[] }> : null)
      .then((payload) => { if (!cancelled) setPayoutReviews(Array.isArray(payload?.payouts) ? payload.payouts : []); })
      .catch(() => { if (!cancelled) setPayoutReviews([]); })
      .finally(() => window.clearTimeout(payoutTimeout));
    return () => {
      cancelled = true;
      earningsController.abort();
      payoutController.abort();
      window.clearTimeout(earningsTimeout);
      window.clearTimeout(payoutTimeout);
    };
  }, [account.id, account.pageAccess, account.profileType, variant]);

  const alerts = useMemo(() => {
    if (!profile) return [] as DashboardAlert[];
    const rows: DashboardAlert[] = [];
    for (const flag of openFlags) {
      const reviewPending = flag.supportStatus === "pending_review" || flag.supportSubmitted === true;
      const dateLabel = displayDate(flag.punch_date);
      if (reviewPending) {
        rows.push({
          label: `Attendance review pending · ${dateLabel}`,
          danger: false,
          target: "attendance"
        });
      } else {
        rows.push({
          label: `Action needed on Attendance · ${dateLabel}`,
          danger: true,
          target: "attendance"
        });
      }
    }
    const fields: Record<string, string> = {
      "Driving licence": profile.editable.drivingLicenseExpiry,
      "Vehicle registration": profile.editable.registrationExpiry,
      "Vehicle insurance": profile.editable.insuranceExpiry,
      "Pollution certificate": profile.editable.pollutionExpiry
    };
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    Object.entries(fields).forEach(([label, value]) => {
      const expiry = parseDate(value);
      if (!expiry) return;
      const days = Math.ceil((expiry.getTime() - start.getTime()) / 86400000);
      if (days < 0) rows.push({ label: `${label} expired`, danger: true, target: "profile" });
      else if (days <= 30) rows.push({ label: `${label} expires in ${days} days`, danger: false, target: "profile" });
    });
    const labels: Record<string, string> = {
      pan: "PAN verification",
      pan_aadhaar: "PAN-Aadhaar link",
      pf_uan: "PF UAN verification",
      dl: "Driving licence verification"
    };
    verifications.forEach((verification) => {
      if (!labels[verification.kind]) return;
      if (verification.blockSubmit) rows.push({ label: `${labels[verification.kind]} failed`, danger: true, target: "profile" });
      else if (!verification.verified || verification.manualReview) rows.push({ label: `${labels[verification.kind]} requires review`, danger: false, target: "profile" });
    });
    const todayDate = localIsoDate();
    [...(attendance?.rows ?? [])]
      .sort((left, right) => right.date.localeCompare(left.date))
      .forEach((row) => {
        if (rows.length >= 6) return;
        if (row.date === todayDate || !isCurrentAttendanceAttentionDate(row.date, todayDate)) return;
        const insight = attendanceDayInsight(row, {
          today: false,
          shiftOpen: row.date === punchState?.punchDate && punchState?.open === true
        });
        const nudge = attendanceCompactNudge(row);
        if (!nudge) return;
        rows.push({
          label: `Yesterday · ${nudge.headline}`,
          detail: nudge.detail,
          danger: nudge.tone === "red",
          target: "attendance"
        });
      });
    return rows.slice(0, 6);
  }, [attendance?.rows, openFlags, profile, punchState?.open, punchState?.punchDate, verifications]);

  // Hooks must run on every render, before the loading returns below.
  const trainingOpen = useOpenTrainingCount(account, variant !== "workforce" && (account.profileType === "employee" || account.profileType === "contractor"));
  if (!profile && !error) return <div className="dx-loader fullscreen"><span /><small>Loading dashboard...</small></div>;
  if (!profile || !attendance) return <div className="dx-alert error">{error}<button onClick={() => setRefreshKey((value) => value + 1)}>Retry</button></div>;

  const today = attendance.rows.find((row) => row.date === localIsoDate());
  const todayInsight = attendanceDayInsight(today, {
    today: true,
    shiftOpen: today?.date === punchState?.punchDate && punchState?.open === true
  });
  const todayNudge = attendanceCompactNudge(today, {
    today: true,
    shiftOpen: today?.date === punchState?.punchDate && punchState?.open === true
  });
  const todayStatus = todayInsight.label;
  const statusTone = todayInsight.tone === "green" ? "green" : todayInsight.tone === "red" ? "red" : "amber";
  const totalMinutes = attendance.rows.reduce((total, row) => total + workMinutes(row.workHours), 0);
  const totalHours = `${Math.floor(totalMinutes / 60)}:${String(totalMinutes % 60).padStart(2, "0")}`;
  const latestRequest = [...attendance.rows]
    .filter((row) => row.regularization)
    .sort((left, right) => right.date.localeCompare(left.date))[0];
  const greeting = dashboardGreeting(now.getHours());
  const todayLabel = new Intl.DateTimeFormat("en-IN", {
    weekday: "long",
    day: "numeric",
    month: "short"
  }).format(now);
  const firstNameRaw = (account.name || account.reference || "there").trim().split(/\s+/)[0];
  const firstName = firstNameRaw.charAt(0).toUpperCase() + firstNameRaw.slice(1).toLowerCase();
  const profileStatus = profile.status || account.status || "active";
  const attendanceAllowed = (account.pageAccess ?? ["dashboard", "attendance", "settings"]).includes("attendance");
  const pageAccess = account.pageAccess ?? ["dashboard", "profile", "attendance", "leave", "settings"];
  const profileAllowed = pageAccess.includes("profile");
  const rosterAllowed = pageAccess.includes("roster");
  const leaveAllowed = pageAccess.includes("leave");
  const performanceAllowed = account.profileType === "employee" || account.profileType === "contractor" || pageAccess.includes("performance");
  const advancesAllowed = pageAccess.includes("advances");
  const referAllowed = variant === "workforce" && pageAccess.includes("refer_earn");
  const summary = summarizeAttendance(attendance.rows, {
    today: localIsoDate(now), openShiftDate: punchState?.open ? punchState.punchDate : null
  });
  const { fullDay: fullDayCount, halfDay: halfDayCount, lateIn: lateInCount, earlyOut: earlyOutCount, needsReview: reviewCount, trackedDays } = summary;
  const openSummary = (filter: AttendanceFilter) => attendanceAllowed
    ? () => onAttendanceSummary ? onAttendanceSummary(filter) : onAttendance()
    : undefined;
  const attendanceRate = trackedDays ? Math.round(((fullDayCount + halfDayCount * 0.5) / trackedDays) * 100) : 0;
  const workforce = variant === "workforce";
  const activePayoutReview = activePayoutForReview(payoutReviews, now.getTime());
  const activePayoutMonth = activePayoutReview ? payoutMonthForPeriod(activePayoutReview.from, activePayoutReview.to) : "";

  return <section className={`dx-dashboard${workforce ? " dx-workforce-dashboard" : ""}`}>
    <header className="dx-dashboard-greeting">
      <div>
        <small className="dx-page-eyebrow">Today · {todayLabel}</small>
        <h1>{greeting}, {firstName}</h1>
        <p className="dx-dashboard-motivation" aria-live="polite">
          {workforce ? workforceMotivation(account.role) : motivation || "A fresh moment is ready for thoughtful progress."}
        </p>
      </div>
      {!workforce ? <span className="dx-live-chip"><i />Live</span> : null}
    </header>

    {workforce && activePayoutReview ? <section className="dx-dashboard-card dx-workforce-payout-review" aria-label="Published payout ready for review">
      <span className="dx-workforce-payout-review-icon"><ReceiptText /></span>
      <div>
        <small>Action required · payout review</small>
        <h2>{payoutMonthLongLabel(activePayoutMonth)} payout is ready</h2>
        <p>Net payable <strong>₹{Number(activePayoutReview.net || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong> · review by {new Date(activePayoutReview.reviewUntil!).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} IST</p>
      </div>
      <button onClick={() => onPayments(activePayoutMonth)}>Review payout <ChevronRight /></button>
    </section> : null}
    {!workforce ? <section className="dx-dashboard-card today">
      <header><div><small>Today</small><h2>Attendance</h2></div><Pill text={todayStatus} tone={statusTone} /></header>
      {today?.scheduledStart && today.scheduledStart !== "--:--" ? <p className="dx-dashboard-shift-expectation">
        <CalendarClock />
        <span><strong>{today.workMode === "wfh" ? "Scheduled start" : "Report by"} {today.scheduledStart}</strong><small>{today.shiftName || "Rostered shift"} · {today.scheduledStart}–{today.scheduledEnd}</small></span>
      </p> : null}
      <div className="dx-dashboard-metrics">
        <Metric icon={<LogIn />} label="In" value={today?.inTime || "--:--"} tone="green" />
        <Metric icon={<LogOut />} label="Out" value={today?.outTime || "--:--"} tone="red" />
        <Metric icon={<Clock3 />} label={today?.workMode === "wfh" && !today?.punchCount ? "WFH credit" : "Work"} value={today?.workHours || "00:00"} tone="orange" />
        <Metric icon={<Fingerprint />} label="Punches" value={today?.punchCount || 0} tone="purple" />
      </div>
      {today && todayNudge ? <button className={`dx-dashboard-attendance-nudge ${todayNudge.tone}`} onClick={onAttendance}>
        <AlertTriangle />
        <span><strong>{todayNudge.headline}</strong><small>{todayNudge.detail}</small></span>
        <ChevronRight />
      </button> : null}
      {attendanceAllowed ? <button className="dx-dashboard-link" onClick={onAttendance}>View attendance <ChevronRight /></button> : null}
    </section> : null}

    {performanceAllowed && trainingOpen > 0 ? <button className="dx-dashboard-attendance-nudge pending" onClick={onPerformance}>
      <GraduationCap />
      <span><strong>Training assigned</strong><small>{trainingOpen} programme{trainingOpen === 1 ? "" : "s"} to complete · open Performance → Training</small></span>
      <ChevronRight />
    </button> : null}

    {alerts.length ? <section className="dx-dashboard-card">
      <h2>Requires attention</h2>
      <div className="dx-dashboard-alerts">
        {alerts.map((alert) => (
          <button
            key={alert.label}
            onClick={alert.target === "attendance" && attendanceAllowed ? onAttendance : onProfile}
          >
            <AlertTriangle className={alert.danger ? "danger" : ""} />
            <span><strong>{alert.label}</strong>{alert.detail ? <small>{alert.detail}</small> : null}</span>
            <ChevronRight />
          </button>
        ))}
      </div>
    </section> : null}

    {!workforce ? <section className="dx-dashboard-card dx-dashboard-summary-card">
      <header><div><small>This month</small><h2>Summary</h2></div></header>
      <div className="dx-dashboard-metrics">
        <Metric icon={<CheckCircle2 />} label="Full day" value={fullDayCount} tone="green" onClick={openSummary("fullDay")} />
        <Metric icon={<PersonStanding />} label="Half day" value={halfDayCount} tone="orange" onClick={openSummary("halfDay")} />
        <Metric icon={<UserRoundX />} label="Absent" value={summary.absent} tone="red" onClick={openSummary("absent")} />
        <Metric icon={<Clock3 />} label="Needs review" value={reviewCount} tone="purple" onClick={openSummary("needsReview")} />
      </div>
      {(lateInCount || earlyOutCount) ? (
        <div className="dx-attendance-flashes dx-dashboard-flashes" aria-label="Attendance exceptions this month">
          {lateInCount ? <button className={summaryStyles.flashButton} onClick={openSummary("lateIn")}><span className="late"><Clock3 /> Late in <strong>{lateInCount}</strong></span></button> : null}
          {earlyOutCount ? <button className={summaryStyles.flashButton} onClick={openSummary("earlyOut")}><span className="early"><LogOut /> Early out <strong>{earlyOutCount}</strong></span></button> : null}
        </div>
      ) : null}
      <div className="dx-month-progress">
        <span><b>{attendanceRate}%</b><small>Attendance score · {totalHours} hrs</small></span>
        <i aria-label={`${attendanceRate}% attendance rate`}><b style={{ width: `${attendanceRate}%` }} /></i>
      </div>
    </section> : null}

    {workforce && pageAccess.includes("earnings") ? <section className="dx-dashboard-card dx-workforce-dashboard-pay">
      {paymentState==='ready' && paymentSummary?.bonusLabel && <header>
        <div><small>{paymentSummary.bonusLabel}</small><h2>Attendance bonus</h2></div>
        <button onClick={event=>{event.stopPropagation();onPayments();}}>View calendar <ChevronRight /></button>
      </header>}
      <header><div><small>My pay · {paymentSummary?.period || "This month"}</small><h2>Live earnings</h2></div><button onClick={(event) => { event.stopPropagation(); onPayments(); }}>View all <ChevronRight /></button></header>
      {paymentState === "idle" || paymentState === "loading" ? <div className="dx-workforce-dashboard-pay-loading" role="status"><span /><p><strong>Updating your earnings…</strong><small>You can continue using the app.</small></p></div> : paymentSummary?.mapping.length ? <div className="dx-dashboard-metrics"><Metric icon={<IndianRupee />} label="Estimated earnings" value={`₹${paymentSummary.summary.earnings.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`} tone="orange" /><Metric icon={<Route />} label="Deliveries" value={paymentSummary.summary.deliveries.toLocaleString("en-IN")} tone="purple" /><Metric icon={<CalendarDays />} label="Active days" value={paymentSummary.summary.workingDays} tone="green" /></div> : <p className="dx-workforce-dashboard-pay-empty">{paymentState === "unavailable" ? "Earnings are taking longer than usual. Please check again shortly." : "No earnings are available for this month yet."}</p>}
    </section> : null}

    <section className="dx-dashboard-card dx-dashboard-actions">
      <header><div><small>{workforce ? "Work tools" : "Shortcuts"}</small><h2>Quick actions</h2></div></header>
      <div>
        {workforce && (pageAccess.includes("earnings") || pageAccess.includes("advances") || pageAccess.includes("rate_card")) ? <button onClick={() => onPayments()}><i className="amber"><IndianRupee /></i><span><strong>Payments</strong><small>Earnings &amp; advances</small></span><ChevronRight /></button> : null}
        {workforce && attendanceAllowed ? <button onClick={onAttendance}><i className="blue"><Fingerprint /></i><span><strong>Attendance</strong><small>View punches &amp; exceptions</small></span><ChevronRight /></button> : null}
        {!workforce && attendanceAllowed ? <button onClick={onAttendance}><i className="blue"><Fingerprint /></i><span><strong>Attendance</strong><small>View punches</small></span><ChevronRight /></button> : null}
        {!workforce && rosterAllowed ? <button onClick={onRoster}><i className="amber"><CalendarClock /></i><span><strong>My roster</strong><small>Shift and swap requests</small></span><ChevronRight /></button> : null}
        {!workforce && leaveAllowed ? <button onClick={onLeave}><i className="pink"><CalendarDays /></i><span><strong>Time off</strong><small>Request leave</small></span><ChevronRight /></button> : null}
        {performanceAllowed ? <button onClick={onPerformance}><i className="purple"><Target /></i><span><strong>Performance</strong><small>Progress &amp; goals</small></span><ChevronRight /></button> : null}
        {workforce && pageAccess.includes("connect") ? <button onClick={onConnect}><i className="pink"><MessageCircleMore /></i><span><strong>Connect</strong><small>Help &amp; updates</small></span><ChevronRight /></button> : null}
        {referAllowed ? <button onClick={onRefer}><i className="green"><UsersRound /></i><span><strong>Refer &amp; Earn</strong><small>Refer a delivery partner</small></span><ChevronRight /></button> : null}
        {!workforce && advancesAllowed ? <button onClick={onAdvances}><i className="amber"><IndianRupee /></i><span><strong>My pay</strong><small>Advances</small></span><ChevronRight /></button> : null}
        {profileAllowed && !workforce ? <button onClick={onProfile}><i className="green"><UserRound /></i><span><strong>Profile</strong><small>Personal details</small></span><ChevronRight /></button> : null}
      </div>
    </section>

    {latestRequest?.regularization && attendanceAllowed ? <section className="dx-dashboard-card">
      <h2>Recent requests</h2>
      <button className="dx-dashboard-request" onClick={onAttendance}>
        <CalendarClock />
        <span><strong>Attendance regularization</strong><small>{displayDate(latestRequest.date)}</small></span>
        <Pill
          text={latestRequest.regularization.status || "pending"}
          tone={latestRequest.regularization.status === "approved" ? "green" : latestRequest.regularization.status === "rejected" ? "red" : "amber"}
        />
        <ChevronRight />
      </button>
    </section> : null}

    {workforce && attendanceAllowed ? <button className="dx-workforce-attendance-compact" onClick={onAttendance}>
      <i><Fingerprint /></i>
      <span><small>Attendance</small><strong>{todayStatus === "no record" ? "No attendance update today" : todayStatus}</strong><em>View attendance and any exceptions</em></span>
      <ChevronRight />
    </button> : null}

    {!workforce && profileAllowed ? <button className="dx-dashboard-profile dx-dashboard-profile-status" onClick={onProfile}>
      <i><UserRound /></i>
      <span><strong>My profile</strong><small><Pill text={profileStatus} tone={profileStatus === "active" ? "green" : "amber"} /> {profileStatus === "active" ? "100% completed" : "View profile status"}</small></span>
      <ChevronRight />
    </button> : null}
  </section>;
}

/** Open training assignments for the home card; one count request, People profiles only. */
function useOpenTrainingCount(account: AppAccount, enabled: boolean) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!enabled || (account.profileType !== "employee" && account.profileType !== "contractor")) return;
    let alive = true;
    void fetch(`/api/connect/training?summary=1&accountId=${encodeURIComponent(account.id)}&profileType=${encodeURIComponent(account.profileType)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((p) => { if (alive && p) setCount(Number(p.open) || 0); })
      .catch(() => null);
    return () => { alive = false; };
  }, [enabled, account.id, account.profileType]);
  return count;
}
