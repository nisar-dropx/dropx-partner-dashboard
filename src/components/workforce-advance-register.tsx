"use client";
import { facetRows } from "@/lib/dependent-filters";
import { ReportTable } from "@/components/report-table";


import { ChevronDown, EllipsisVertical, Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { WorkforceAdvanceBulkUpload } from "@/components/workforce-advance-bulk-upload";
import {
  advanceCategory,
  advancePayrollMonths,
  advanceDeductedMonths,
  buildWorkforceAdvanceCsv,
  matchesWorkforceAdvanceFilters,
  summarizeWorkforceAdvanceRows,
  workforceAdvanceExportFilename,
  workforceAdvanceFacetValues
} from "@/lib/workforce-advance-register-view";

export type WorkforceAdvanceRegisterRow = {
  workerType?: "employee" | "contractor" | "workforce";
  id: string;
  workforceId: string;
  advanceNumber: string;
  advanceDate: string;
  /** Payroll month when recovery should start (YYYY-MM-01). */
  firstDuePeriod: string;
  dropxId: string;
  originalDropxId: string;
  identityRevision: number;
  workforceName: string;
  designation: string;
  location: string;
  paidLocation: string;
  total: number;
  deducted: number;
  pending: number;
  /** Principal not yet confirmed or waived; display deductions may include draft payouts. */
  recoverableBalance?: number;
  recoveryState?: string;
  reallocatedFromMonths?: string[];
  status: "Awaiting Workforce registration" | "Pending" | "Partially deducted" | "Fully deducted";
  linkStatus: "pending" | "linked";
  paymentMode: string;
  paymentReference: string;
  externalReference: string;
  remark: string;
  source: string;
  createdAt: string;
  recoveryHistory: Array<{
    id: string;
    periodStart: string;
    periodEnd: string;
    amount: number;
    type: string;
    status: string;
    createdAt: string;
    reversedAt: string | null;
    reversalReason: string;
  }>;
  reassignmentHistory: Array<{
    id: string;
    revision: number;
    originalDropxId: string;
    fromDropxId: string;
    fromWorkforceName: string;
    fromLocation: string;
    toDropxId: string;
    toWorkforceName: string;
    toLocation: string;
    reason: string;
    reassignedAt: string;
  }>;
};

export type WorkforceAdvanceOption = {
  id: string;
  dropxId: string;
  name: string;
  designation: string;
  location: string;
};

function money(value: number) {
  return `Rs ${value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function dateLabel(value: string) {
  const parts = value.slice(0, 10).split("-");
  return parts.length === 3 ? parts.reverse().join("/") : value;
}

function payrollMonthLabel(value: string) {
  const stamp = String(value || "").slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(stamp)) return "—";
  const [year, month] = stamp.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
}

function modeLabel(value: string) {
  return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

async function responsePayload(response: Response) {
  const text = await response.text();
  try { return JSON.parse(text); } catch { return { error: `The server returned an unreadable response (HTTP ${response.status}).` }; }
}

function workforceOptionLabel(option: WorkforceAdvanceOption) {
  return [option.dropxId, option.name, option.designation, option.location].filter(Boolean).join(" · ");
}

function WorkforceSearchSelect({ onChange, options, value }: {
  onChange: (workforceId: string) => void;
  options: WorkforceAdvanceOption[];
  value: string;
}) {
  const listboxId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const selectedOption = useMemo(() => options.find((option) => option.id === value) ?? null, [options, value]);
  const [query, setQuery] = useState(() => selectedOption ? workforceOptionLabel(selectedOption) : "");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const visibleOptions = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term || (selectedOption && term === workforceOptionLabel(selectedOption).toLowerCase())) return options.slice(0, 100);
    return options.filter((option) => [option.dropxId, option.name, option.designation, option.location]
      .some((part) => part.toLowerCase().includes(term))).slice(0, 100);
  }, [options, query, selectedOption]);

  useEffect(() => {
    setQuery(selectedOption ? workforceOptionLabel(selectedOption) : "");
  }, [selectedOption]);

  useEffect(() => {
    setActiveIndex(-1);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    function closeOnOutsideClick(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", closeOnOutsideClick);
    return () => document.removeEventListener("pointerdown", closeOnOutsideClick);
  }, [open]);

  function select(option: WorkforceAdvanceOption) {
    onChange(option.id);
    setQuery(workforceOptionLabel(option));
    setOpen(false);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      setOpen(false);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((current) => event.key === "ArrowDown"
        ? Math.min(current + 1, Math.max(0, visibleOptions.length - 1))
        : current <= 0 ? Math.max(0, visibleOptions.length - 1) : current - 1);
      return;
    }
    if (event.key === "Enter" && open && visibleOptions[activeIndex]) {
      event.preventDefault();
      select(visibleOptions[activeIndex]);
    }
  }

  return <div className="workforce-advance-combobox" ref={rootRef}>
    <input name="workforceId" readOnly type="hidden" value={value} />
    <input
      aria-activedescendant={open && activeIndex >= 0 && visibleOptions[activeIndex] ? `${listboxId}-${visibleOptions[activeIndex].id}` : undefined}
      aria-autocomplete="list"
      aria-controls={listboxId}
      aria-expanded={open}
      aria-required="true"
      autoComplete="off"
      className="field"
      onChange={(event) => {
        setQuery(event.target.value);
        onChange("");
        setOpen(true);
      }}
      onFocus={(event) => {
        setOpen(true);
        event.currentTarget.select();
      }}
      onBlur={(event) => {
        if (!rootRef.current?.contains(event.relatedTarget as Node)) setOpen(false);
      }}
      onKeyDown={handleKeyDown}
      placeholder="Search DropX ID, name, designation or location"
      role="combobox"
      type="search"
      value={query}
    />
    {open ? <div aria-label="Matching Workforce" className="workforce-advance-combobox-list" id={listboxId} role="listbox">
      {visibleOptions.map((option, index) => <div
        aria-selected={option.id === value}
        className={`workforce-advance-combobox-option ${index === activeIndex ? "active" : ""}`}
        id={`${listboxId}-${option.id}`}
        key={option.id}
        onMouseDown={(event) => event.preventDefault()}
        onMouseEnter={() => setActiveIndex(index)}
        onClick={() => select(option)}
        role="option"
      >
        <strong>{option.dropxId} — {option.name}</strong>
        <small>{[option.designation, option.location].filter(Boolean).join(" · ")}</small>
      </div>)}
      {!visibleOptions.length ? <p className="workforce-advance-combobox-empty">No matching Workforce found.</p> : null}
      {visibleOptions.length === 100 ? <p className="workforce-advance-combobox-hint">Showing the first 100 matches. Type more to narrow the list.</p> : null}
    </div> : null}
  </div>;
}

function AdvanceActionMenu({ canEdit, onOpenChange, onReassign, open, row }: {
  canEdit: boolean;
  onOpenChange: (open: boolean) => void;
  onReassign: () => void;
  open: boolean;
  row: WorkforceAdvanceRegisterRow;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const locked = row.deducted > 0;

  useEffect(() => {
    if (!open) return;
    function closeOnOutsideClick(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) onOpenChange(false);
    }
    function closeOnEscape(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") onOpenChange(false);
    }
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [onOpenChange, open]);

  if (!canEdit) return <span className="subtle">—</span>;
  return <div className="row-action-menu workforce-advance-action-menu" ref={rootRef}>
    <button
      aria-expanded={open}
      aria-haspopup="menu"
      aria-label={`Actions for ${row.advanceNumber}`}
      className="icon-button"
      onClick={() => onOpenChange(!open)}
      type="button"
    ><EllipsisVertical aria-hidden="true" size={16} /></button>
    {open ? <div aria-label={`Actions for ${row.advanceNumber}`} className="row-action-popover workforce-advance-action-popover" role="menu">
      <button
        className="row-action-item workforce-advance-action-item"
        disabled={locked}
        onClick={() => {
          onOpenChange(false);
          onReassign();
        }}
        role="menuitem"
        type="button"
      >Reassign advance</button>
      {locked ? <small>This advance is locked because a deduction has already been recorded.</small> : null}
    </div> : null}
  </div>;
}

function AdvanceReassignmentModal({ onClose, onSuccess, options, row }: {
  onClose: () => void;
  onSuccess: (message: string) => void;
  options: WorkforceAdvanceOption[];
  row: WorkforceAdvanceRegisterRow;
}) {
  const titleId = useId();
  const [targetWorkforceId, setTargetWorkforceId] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selectedTarget = useMemo(
    () => options.find((option) => option.id === targetWorkforceId) ?? null,
    [options, targetWorkforceId]
  );

  useEffect(() => {
    function closeOnEscape(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape" && !busy) onClose();
    }
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [busy, onClose]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalizedReason = reason.trim();
    if (!targetWorkforceId) {
      setError("Select the Workforce ID that should receive this advance.");
      return;
    }
    if (!normalizedReason) {
      setError("Enter the reason for this reassignment.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/payments/workforce-advances/reassign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          advanceId: row.id,
          targetWorkforceId,
          expectedWorkforceId: row.workforceId || null,
          expectedIdentityRevision: row.identityRevision,
          reason: normalizedReason
        })
      });
      const payload = await responsePayload(response);
      if (!response.ok) throw new Error(payload.error ?? "Unable to reassign the advance.");
      onSuccess(`Advance ${row.advanceNumber} reassigned to ${selectedTarget?.dropxId ?? "the selected Workforce ID"}.`);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Unable to reassign the advance.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="modal-backdrop confirmation-backdrop" onMouseDown={(event) => {
    if (event.target === event.currentTarget && !busy) onClose();
  }}>
    <section aria-labelledby={titleId} aria-modal="true" className="modal-panel workforce-advance-reassign-modal" role="dialog">
      <div className="panel-head">
        <div><h2 id={titleId}>Reassign advance</h2><p className="subtle">Move this pending liability to the correct Workforce ID.</p></div>
        <button autoFocus className="button secondary compact" disabled={busy} onClick={onClose} type="button">Close</button>
      </div>
      <form onSubmit={submit}>
        <div className="workforce-advance-reassign-body">
          <div className="workforce-advance-reassign-summary">
            <span>Advance</span><strong>{row.advanceNumber}</strong>
            <span>Current assignment</span><strong>{row.dropxId} · {row.workforceName}</strong>
            <span>Original imported ID</span><strong>{row.originalDropxId}</strong>
            <span>Pending amount</span><strong>{money(row.pending)}</strong>
          </div>
          <label><span>Reassign to Workforce</span><WorkforceSearchSelect onChange={setTargetWorkforceId} options={options} value={targetWorkforceId} /></label>
          {selectedTarget ? <p className="workforce-advance-reassign-target"><strong>{selectedTarget.dropxId} — {selectedTarget.name}</strong><span>{selectedTarget.designation} · {selectedTarget.location}</span></p> : null}
          <label><span>Reason for reassignment</span><textarea className="field" maxLength={500} minLength={3} onChange={(event) => setReason(event.target.value)} placeholder="Explain why this advance belongs to the selected Workforce ID" required rows={3} value={reason} /></label>
          <p className="workforce-advance-reassign-note">The paid date, amount, payment details, source, and original imported ID will remain unchanged. This action is recorded in the reassignment history.</p>
          {error ? <div aria-live="assertive" className="payout-inline-message error">{error}</div> : null}
        </div>
        <div className="form-actions modal-actions confirmation-actions">
          <button className="button secondary" disabled={busy} onClick={onClose} type="button">Cancel</button>
          <button className="button" disabled={busy || !targetWorkforceId || !reason.trim()} type="submit">{busy ? "Reassigning…" : "Confirm reassignment"}</button>
        </div>
      </form>
    </section>
  </div>;
}

type AdvanceFilterOption = {
  label: string;
  value: string;
};

function advanceFilterOptions(values: string[], label: (value: string) => string = (value) => value) {
  return values.map((value) => ({ value, label: label(value) }));
}

function unavailableAdvanceFilterLabel(value: string) {
  return value === "—" ? "Unassigned / unavailable" : value;
}

function AdvanceMultiFilter({ allLabel, label, onChange, options, selected }: {
  allLabel: string;
  label: string;
  onChange: (values: string[]) => void;
  options: AdvanceFilterOption[];
  selected: string[];
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const labelsByValue = useMemo(() => new Map(options.map((option) => [option.value, option.label])), [options]);
  const visibleOptions = useMemo(() => {
    const term = query.trim().toLowerCase();
    return options.filter((option) => !term || `${option.label} ${option.value}`.toLowerCase().includes(term));
  }, [options, query]);
  const selectedLabels = selected.map((value) => labelsByValue.get(value) ?? value);
  const summary = selectedLabels.length === 0
    ? allLabel
    : selectedLabels.length <= 2
      ? selectedLabels.join(", ")
      : `${selectedLabels.length} selected`;

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    function closeOnOutsideClick(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function closeOnEscape(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  function toggle(value: string) {
    onChange(selectedSet.has(value)
      ? selected.filter((item) => item !== value)
      : [...selected, value]);
  }

  return <div className="workforce-advance-multi-filter" ref={rootRef}>
    <span>{label}</span>
    <div className="multi-select">
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`${label}: ${summary}`}
        className={`multi-select-trigger ${open ? "open" : ""}`}
        onClick={() => setOpen((current) => !current)}
        type="button"
      >
        <span className="multi-select-summary">{summary}</span>
        <ChevronDown aria-hidden="true" className="multi-select-chevron" size={15} />
      </button>
      {open ? <div aria-label={`${label} options`} className="multi-select-menu workforce-advance-filter-menu" role="dialog">
        <div className="multi-select-search workforce-advance-filter-search">
          <Search aria-hidden="true" size={14} />
          <input
            aria-label={`Search ${label.toLowerCase()}`}
            autoFocus
            className="field multi-select-search-field"
            onChange={(event) => setQuery(event.target.value)}
            placeholder={`Search ${label.toLowerCase()}`}
            type="search"
            value={query}
          />
        </div>
        <label className="multi-select-all">
          <input checked={selected.length === 0} onChange={() => onChange([])} type="checkbox" />
          <span>{allLabel}</span>
        </label>
        <div aria-label={label} className="multi-select-options" role="group">
          {visibleOptions.map((option) => <label className={`multi-select-option ${selectedSet.has(option.value) ? "selected" : ""}`} key={option.value}>
            <input checked={selectedSet.has(option.value)} onChange={() => toggle(option.value)} type="checkbox" />
            <span>{option.label}</span>
          </label>)}
          {!visibleOptions.length ? <p className="workforce-advance-filter-empty">No matching options</p> : null}
        </div>
      </div> : null}
    </div>
  </div>;
}

type RecoveryMonthMove = {
  month: string;
  rows: Array<{ id: string; expected_month: string; expected_state: string }>;
  warnings: Array<{ advance: string; months: string[] }>;
};

export function WorkforceAdvanceRegister({ canAdd, canEdit, canBulkUpload = false, canSchedule = false, rows, workforceOptions, personLabel = "Workforce", exportPrefix = "workforce-advances", registerDescription }: {
  canBulkUpload?: boolean;
  canSchedule?: boolean;
  personLabel?: string;
  exportPrefix?: string;
  registerDescription?: string;
  canAdd: boolean;
  canEdit: boolean;
  rows: WorkforceAdvanceRegisterRow[];
  workforceOptions: WorkforceAdvanceOption[];
}) {
  const router = useRouter();
  const [pendingMove, setPendingMove] = useState<RecoveryMonthMove | null>(null);
  const [scheduleIds, setScheduleIds] = useState<string[]>([]);
  const [recoveryMonth, setRecoveryMonth] = useState("");
  const [search, setSearch] = useState("");
  const [locations, setLocations] = useState<string[]>([]);
  const [payrollMonths, setPayrollMonths] = useState<string[]>([]);
  const [paidLocations, setPaidLocations] = useState<string[]>([]);
  const [designations, setDesignations] = useState<string[]>([]);
  const [paymentModes, setPaymentModes] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<string[]>([]);
  const [sources, setSources] = useState<string[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [registrationStatuses, setRegistrationStatuses] = useState<Array<WorkforceAdvanceRegisterRow["linkStatus"]>>([]);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState("50");
  const [showAdd, setShowAdd] = useState(false);
  const [selectedWorkforceId, setSelectedWorkforceId] = useState("");
  const [actionMenuId, setActionMenuId] = useState<string | null>(null);
  const [reassignRow, setReassignRow] = useState<WorkforceAdvanceRegisterRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const locationOptions = useMemo(() => advanceFilterOptions(workforceAdvanceFacetValues(rows, "location"), unavailableAdvanceFilterLabel), [rows]);
  const paidLocationOptions = useMemo(() => advanceFilterOptions(workforceAdvanceFacetValues(rows, "paidLocation"), unavailableAdvanceFilterLabel), [rows]);
  const designationOptions = useMemo(() => advanceFilterOptions(workforceAdvanceFacetValues(rows, "designation"), unavailableAdvanceFilterLabel), [rows]);
  const paymentModeOptions = useMemo(() => advanceFilterOptions(workforceAdvanceFacetValues(rows, "paymentMode"), modeLabel), [rows]);
  const statusOptions = useMemo(() => advanceFilterOptions(workforceAdvanceFacetValues(rows, "status")), [rows]);
  const sourceOptions = useMemo(() => advanceFilterOptions(workforceAdvanceFacetValues(rows, "source"), modeLabel), [rows]);
  const registrationOptions = useMemo(() => {
    const available = new Set(workforceAdvanceFacetValues(rows, "registrationStatus"));
    return [
      { value: "linked", label: "Linked" },
      { value: "pending", label: "Awaiting registration" }
    ].filter((option) => available.has(option.value));
  }, [rows]);
  const filters = useMemo(() => ({
    categories,
    designations,
    locations,
    paidLocations,
    paymentModes,
    statuses,
    sources,
    registrationStatuses,
    payrollMonths,
    dateFrom,
    dateTo
  }), [categories, designations, locations, paidLocations, paymentModes, statuses, sources, registrationStatuses, payrollMonths, dateFrom, dateTo]);
  const facets = useMemo(() => facetRows(rows, {
    category: { selected: categories, values: row => advanceCategory(row) },
    payrollMonth: { selected: payrollMonths, values: row => advancePayrollMonths(row) },
    location: { selected: locations, normalize: value => value.toLocaleLowerCase(), values: row => (row.location).trim() || "—" },
    paidLocation: { selected: paidLocations, normalize: value => value.toLocaleLowerCase(), values: row => (row.paidLocation).trim() || "—" },
    designation: { selected: designations, normalize: value => value.toLocaleLowerCase(), values: row => (row.designation).trim() || "—" },
    paymentMode: { selected: paymentModes, normalize: value => value.toLocaleLowerCase(), values: row => (row.paymentMode).trim() || "—" },
    status: { selected: statuses, normalize: value => value.toLocaleLowerCase(), values: row => (row.status).trim() || "—" },
    source: { selected: sources, normalize: value => value.toLocaleLowerCase(), values: row => (row.source).trim() || "—" },
    registration: { selected: registrationStatuses, normalize: value => value.toLocaleLowerCase(), values: row => (row.linkStatus).trim() || "—" }
  }, row => matchesWorkforceAdvanceFilters(row, search, { ...filters, locations: [], paidLocations: [], designations: [], paymentModes: [], statuses: [], sources: [], registrationStatuses: [], payrollMonths: [], categories: [] })), [rows, search, filters]);
  const filtered = facets.rows;
  const summary = useMemo(() => summarizeWorkforceAdvanceRows(filtered), [filtered]);
  const invalidDateRange = Boolean(dateFrom && dateTo && dateFrom > dateTo);
  const activeFilterCount = (search.trim() ? 1 : 0)
    + locations.length + paidLocations.length + designations.length + paymentModes.length
    + categories.length + statuses.length + sources.length + registrationStatuses.length + payrollMonths.length
    + (dateFrom ? 1 : 0) + (dateTo ? 1 : 0);
  const pageSize = size === "all" ? Math.max(1, filtered.length) : Number(size);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, pages);
  const visible = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);
  const reassignmentOptions = useMemo(
    () => reassignRow ? workforceOptions.filter((option) => option.id !== reassignRow.workforceId) : [],
    [reassignRow, workforceOptions]
  );

  async function submitRecoveryMonth(move: RecoveryMonthMove, confirmedReallocation: boolean) {
    setBusy(true); setMessage(null); setPendingMove(null);
    try {
      const response = await fetch("/api/payments/advance-register/schedule", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ month: move.month, rows: move.rows, confirmedReallocation })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Unable to schedule advance recovery.");
      setMessage({ tone: "success", text: result.message }); setScheduleIds([]); router.refresh();
    } catch (cause) { setMessage({ tone: "error", text: cause instanceof Error ? cause.message : "Unable to schedule advance recovery." }); }
    finally { setBusy(false); }
  }
  async function scheduleRecovery(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !canSchedule) return;
    if (!recoveryMonth || scheduleIds.length < 1 || scheduleIds.length > 100) {
      setMessage({ tone: "error", text: "Select up to 100 advances and choose a deduction month." }); return;
    }
    const selected = rows.filter(row => scheduleIds.includes(row.id));
    const move: RecoveryMonthMove = {
      month: recoveryMonth,
      rows: selected.map(row => ({ id: row.id, expected_month: row.firstDuePeriod, expected_state: row.recoveryState ?? "" })),
      warnings: selected.flatMap(row => {
        const months = [...new Set(row.recoveryHistory.filter(line => Number(line.amount)>0 && ["reserved","deducted in payout"].includes(line.status))
          .map(line => line.periodStart.slice(0,7)).filter(month => month !== recoveryMonth))].sort();
        return months.length ? [{ advance: row.advanceNumber, months }] : [];
      })
    };
    if (move.warnings.length) { setPendingMove(move); return; }
    await submitRecoveryMonth(move,false);
  }
  const scheduleable = visible.filter(row => (row.recoverableBalance ?? row.pending) > 0);
  const allScheduleVisible = scheduleable.length > 0 && scheduleable.every(row => scheduleIds.includes(row.id));
  function toggleSchedule(id: string) {
    if (!scheduleIds.includes(id) && scheduleIds.length >= 100) { setMessage({ tone: "error", text: "Select up to 100 advances per submission." }); return; }
    setScheduleIds(current => current.includes(id) ? current.filter(value => value !== id) : [...current,id]);
  }
  function toggleVisibleSchedules() {
    const next = allScheduleVisible ? scheduleIds.filter(id => !scheduleable.some(row => row.id === id)) : [...new Set([...scheduleIds,...scheduleable.map(row => row.id)])];
    if (next.length > 100) { setMessage({ tone: "error", text: "Select up to 100 advances per submission. Choose 50 or 100 rows per page." }); return; }
    setScheduleIds(next);
  }

  async function addAdvance(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    if (!selectedWorkforceId) {
      setMessage({ tone: "error", text: "Select a Workforce member from the search results." });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/payments/workforce-advances", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(form.entries()))
      });
      const payload = await responsePayload(response);
      if (!response.ok) throw new Error(payload.error ?? "Unable to save the advance.");
      setMessage({ tone: "success", text: "Advance added to the register." });
      formElement.reset();
      setSelectedWorkforceId("");
      setShowAdd(false);
      router.refresh();
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Unable to save the advance." });
    } finally {
      setBusy(false);
    }
  }

  function clearFilters() {
    setCategories([]);
    setSearch("");
    setLocations([]);
    setPaidLocations([]);
    setPayrollMonths([]);
    setDesignations([]);
    setPaymentModes([]);
    setStatuses([]);
    setSources([]);
    setRegistrationStatuses([]);
    setDateFrom("");
    setDateTo("");
    setPage(1);
  }

  function exportRows() {
    if (!filtered.length || invalidDateRange) return;
    const csv = buildWorkforceAdvanceCsv(filtered, personLabel);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = workforceAdvanceExportFilename(dateFrom, dateTo).replace("workforce-advances", exportPrefix);
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return <div className="workforce-advance-page">
    <section aria-label="Advance totals" className="workforce-advance-totals">
      <article><span>Total advances</span><strong>{money(summary.total)}</strong><small>{activeFilterCount ? `${summary.records.toLocaleString("en-IN")} of ${rows.length.toLocaleString("en-IN")} records` : `${summary.records.toLocaleString("en-IN")} records`}{summary.awaitingRegistration ? ` · ${summary.awaitingRegistration.toLocaleString("en-IN")} awaiting registration` : ""}</small></article>
      <article><span>Deducted</span><strong className="good-text">{money(summary.deducted)}</strong><small>Recovered or included as a payout deduction</small></article>
      <article><span>Pending</span><strong className={summary.pending > 0 ? "negative" : "good-text"}>{money(summary.pending)}</strong><small>Balance to recover, including unregistered IDs</small></article>
    </section>

    {canSchedule ? <form onSubmit={scheduleRecovery} className="panel" style={{ padding: 16, display: "flex", flexWrap: "wrap", alignItems: "end", gap: 12 }}>
      <div><strong>{scheduleIds.length} selected</strong><p className="subtle">Schedule the remaining balance only. Completed deductions stay unchanged. Select up to 100 advances.</p></div>
      <label>Deduct from payroll month<input className="field" type="month" required value={recoveryMonth} onChange={event => setRecoveryMonth(event.target.value)} disabled={busy} /></label>
      <button className="button" type="submit" disabled={busy || !scheduleIds.length || !recoveryMonth}>{busy ? "Submitting…" : "Submit"}</button>
      <button className="button secondary" type="button" disabled={busy || !scheduleIds.length} onClick={() => setScheduleIds([])}>Clear selection</button>
    </form> : null}
    <div className="workforce-advance-actions">
      {canBulkUpload ? <WorkforceAdvanceBulkUpload manuallyPaid /> : null}
      {canAdd ? <>
        <button className="button" onClick={() => setShowAdd((current) => !current)} type="button">{showAdd ? "Close entry" : "Add advance"}</button>
        <WorkforceAdvanceBulkUpload />
      </> : null}
      <button className="button secondary" disabled={!filtered.length || invalidDateRange} onClick={exportRows} type="button">Export filtered CSV ({filtered.length.toLocaleString("en-IN")})</button>
    </div>

    {message ? <div aria-live="polite" className={`payout-inline-message ${message.tone}`}>{message.text}</div> : null}

    {canAdd && showAdd ? <section className="panel workforce-advance-entry">
      <div className="panel-head"><div><h2>Add Workforce advance</h2><p className="subtle">Record an advance that has already been paid.</p></div></div>
      <form className="workforce-advance-form" onSubmit={addAdvance}>
        <label><span>Workforce</span><WorkforceSearchSelect onChange={setSelectedWorkforceId} options={workforceOptions} value={selectedWorkforceId} /></label>
        <label><span>Advance date</span><input className="field" name="advanceDate" required type="date" /></label>
        <label><span>Amount</span><input className="field" min="0.01" name="amount" required step="0.01" type="number" /></label>
        <label><span>Payment mode</span><select className="field" name="paymentMode" defaultValue="bank_transfer"><option value="bank_transfer">Bank transfer</option><option value="upi">UPI</option><option value="cash">Cash</option><option value="other">Other</option></select></label>
        <label><span>Payment reference</span><input className="field" maxLength={160} name="paymentReference" /></label>
        <label><span>External reference</span><input className="field" maxLength={160} name="externalReference" /></label>
        <label className="workforce-advance-remark"><span>Remark</span><input className="field" maxLength={500} name="remark" /></label>
        <button className="button" disabled={busy} type="submit">{busy ? "Saving…" : "Save advance"}</button>
      </form>
    </section> : null}

    <section className="panel">
      <div className="panel-head workforce-advance-register-head">
        <div><h2>Advance register</h2><p className="subtle">{registerDescription ?? "Unregistered DropX IDs remain in these totals but cannot be deducted from payouts until Workforce registration links them. Each advance recovers in its payroll due month; later months do not pull an untouched earlier balance into live earnings."}</p></div>
        <span aria-live="polite" className="workforce-advance-result-count">{filtered.length.toLocaleString("en-IN")} matching {filtered.length === 1 ? "record" : "records"}</span>
      </div>
      <div aria-label="Advance register filters" className="workforce-advance-filter-panel">
        <label className="workforce-advance-filter-field workforce-advance-search-filter"><span>Search advances</span><input className="field" onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="ID, name, location or reference" type="search" value={search} /></label>
        <AdvanceMultiFilter allLabel="All categories" label="Category" onChange={values => { setCategories(values); setPage(1); }} options={facets.values("category").map(value => ({ value, label: value }))} selected={categories} />
        <AdvanceMultiFilter allLabel="All current locations" label="Current location" onChange={(values) => { setLocations(values); setPage(1); }} options={facets.options("location", locationOptions)} selected={locations} />
        <AdvanceMultiFilter allLabel="All paid locations" label="Advance paid at" onChange={(values) => { setPaidLocations(values); setPage(1); }} options={facets.options("paidLocation", paidLocationOptions)} selected={paidLocations} />
        <AdvanceMultiFilter allLabel="All designations" label="Designation" onChange={(values) => { setDesignations(values); setPage(1); }} options={facets.options("designation", designationOptions)} selected={designations} />
        <AdvanceMultiFilter allLabel="All payment modes" label="Payment mode" onChange={(values) => { setPaymentModes(values); setPage(1); }} options={facets.options("paymentMode", paymentModeOptions)} selected={paymentModes} />
        <AdvanceMultiFilter allLabel="All deduction statuses" label="Deduction status" onChange={(values) => { setStatuses(values); setPage(1); }} options={facets.options("status", statusOptions)} selected={statuses} />
        <AdvanceMultiFilter allLabel="All registration statuses" label="Registration status" onChange={(values) => { setRegistrationStatuses(values.filter((value): value is WorkforceAdvanceRegisterRow["linkStatus"] => value === "linked" || value === "pending")); setPage(1); }} options={facets.options("registration", registrationOptions)} selected={registrationStatuses} />
        <AdvanceMultiFilter allLabel="All sources" label="Source" onChange={(values) => { setSources(values); setPage(1); }} options={facets.options("source", sourceOptions)} selected={sources} />
        <AdvanceMultiFilter allLabel="All payroll months" label="Payroll month" onChange={values => { setPayrollMonths(values); setPage(1); }} options={facets.values("payrollMonth").map(value => ({ value, label: payrollMonthLabel(value+"-01") }))} selected={payrollMonths} />
        <label className="workforce-advance-filter-field"><span>Paid from</span><input className="field" max={dateTo || undefined} onChange={(event) => { setDateFrom(event.target.value); setPage(1); }} type="date" value={dateFrom} /></label>
        <label className="workforce-advance-filter-field"><span>Paid to</span><input className="field" min={dateFrom || undefined} onChange={(event) => { setDateTo(event.target.value); setPage(1); }} type="date" value={dateTo} /></label>
        <button className="button secondary" disabled={!activeFilterCount} onClick={clearFilters} type="button">Clear filters</button>
      </div>
      {invalidDateRange ? <div aria-live="polite" className="payout-inline-message error">Paid from date must be on or before paid to date.</div> : null}
      <div className={`table-wrap workforce-advance-table-wrap ${actionMenuId ? "menu-open" : ""}`}><ReportTable className="workforce-advance-table"><thead><tr>{canSchedule ? <th><input type="checkbox" aria-label="Select visible advances for deduction month" disabled={busy || !scheduleable.length} checked={allScheduleVisible} onChange={toggleVisibleSchedules} /></th> : null}<th>Advance</th><th>{personLabel}</th><th>Designation</th><th>Location</th><th>Paid on</th><th>Payroll due</th><th>Payment details</th><th className="payout-money">Total</th><th className="payout-money">Deducted</th><th className="payout-money">Pending</th><th>Status</th><th>Source / remark</th><th className="workforce-advance-action-cell">Actions</th></tr></thead>
        <tbody>{visible.length ? visible.map((row) => <tr className={row.linkStatus === "pending" ? "workforce-advance-pending-row" : undefined} key={row.id}>
          {canSchedule ? <td><input type="checkbox" title={(row.recoverableBalance ?? row.pending) <= 0 ? "Bank-confirmed recovery is final. Correct the original payroll to move it." : "Select advance"} aria-label={`Select advance ${row.advanceNumber} for deduction month`} disabled={busy || (row.recoverableBalance ?? row.pending) <= 0} checked={scheduleIds.includes(row.id)} onChange={() => toggleSchedule(row.id)} /></td> : null}<td><strong>{row.advanceNumber}</strong></td>
          <td><strong>{row.dropxId}</strong><small>{row.workforceName}</small>{row.reassignmentHistory.length > 0 && row.originalDropxId !== row.dropxId ? <small>Originally imported for {row.originalDropxId}</small> : null}</td>
          <td>{row.designation || "—"}</td><td><strong>{row.location}</strong>{row.linkStatus === "linked" && row.paidLocation !== row.location ? <small>Advance paid at {row.paidLocation}</small> : null}</td><td>{dateLabel(row.advanceDate)}</td><td><strong>{payrollMonthLabel(row.firstDuePeriod || row.advanceDate)}</strong><small>Live / payout month</small>{advanceDeductedMonths(row).length ? <small>Deducted: {advanceDeductedMonths(row).map(value => payrollMonthLabel(value+"-01")).join(", ")}</small> : null}</td>
          <td><strong>{modeLabel(row.paymentMode)}</strong><small>{row.paymentReference || row.externalReference || "No reference"}</small>{row.paymentReference && row.externalReference ? <small>{row.externalReference}</small> : null}</td>
          <td className="payout-money"><strong>{money(row.total)}</strong></td><td className="payout-money good-text">{money(row.deducted)}</td><td className="payout-money"><strong>{money(row.pending)}</strong></td>
          <td><span className={`status-pill ${row.status === "Fully deducted" ? "good" : row.status === "Partially deducted" || row.status === "Awaiting Workforce registration" ? "warn" : "payout-status-neutral"}`}>{row.status}</span>{row.linkStatus === "pending" ? <small>Not eligible for payout deduction</small> : null}</td>
          <td><strong>{modeLabel(row.source)}</strong><small>{row.remark || `Added ${dateLabel(row.createdAt)}`}</small>{row.linkStatus === "pending" ? <small>Links automatically when this exact DropX ID is registered.</small> : null}{row.recoveryHistory.length ? <details className="workforce-advance-history"><summary>Recovery history ({row.recoveryHistory.length})</summary><div>{row.recoveryHistory.map((recovery) => <p key={recovery.id}><strong>{money(recovery.amount)}</strong> · {recovery.type === "opening_balance" ? "Opening deduction" : `${dateLabel(recovery.periodStart)}–${dateLabel(recovery.periodEnd)}`}<small>{modeLabel(recovery.status)}{recovery.reversalReason ? ` · ${recovery.reversalReason}` : ""}</small></p>)}</div></details> : null}{row.reassignmentHistory.length ? <details className="workforce-advance-history"><summary>Reassignment history ({row.reassignmentHistory.length})</summary><div>{row.reassignmentHistory.map((entry) => <p key={entry.id}><strong>Revision {entry.revision}</strong> · {entry.fromDropxId || entry.originalDropxId} → {entry.toDropxId}<small>{entry.fromWorkforceName || "Unregistered ID"} → {entry.toWorkforceName}{entry.toLocation ? ` · ${entry.toLocation}` : ""}</small><small>{entry.reason} · {dateLabel(entry.reassignedAt)}</small></p>)}</div></details> : null}</td>
          <td className="workforce-advance-action-cell"><AdvanceActionMenu canEdit={canEdit} onOpenChange={(open) => setActionMenuId(open ? row.id : null)} onReassign={() => setReassignRow(row)} open={actionMenuId === row.id} row={row} /></td>
        </tr>) : <tr><td className="empty-cell" colSpan={canSchedule ? 14 : 13}>No {personLabel === "Workforce" ? "Workforce advances" : "paid advances"} match this view.</td></tr>}</tbody>
      </ReportTable></div>
      <div className="workforce-advance-pagination"><label>Rows <select className="field" onChange={(event) => { setSize(event.target.value); setPage(1); }} value={size}><option value="50">50</option><option value="100">100</option><option value="500">500</option><option value="all">All</option></select></label><span>{filtered.length ? `${(safePage - 1) * pageSize + 1}–${Math.min(safePage * pageSize, filtered.length)} of ${filtered.length}` : "0 records"} · Page {safePage} of {pages}</span><button className="button secondary compact" disabled={safePage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))} type="button">Previous</button><button className="button secondary compact" disabled={safePage >= pages} onClick={() => setPage((value) => Math.min(pages, value + 1))} type="button">Next</button></div>
    </section>
    {pendingMove ? <div className="modal-backdrop"><section className="modal-panel" role="dialog" aria-modal="true" aria-label="Move advance deductions" onKeyDown={event => { if (event.key === "Escape") setPendingMove(null); }}>
      <div className="panel-head"><h2>Move advance deductions?</h2></div>
      <div className="panel-body">
        <p>These advances are already included in open payroll. Confirm moving the deductions to the selected month.</p>
        <div className="payout-inline-message warn" style={{ maxHeight: 280, overflow: "auto" }}>{pendingMove.warnings.map(warning => <p key={warning.advance}><strong>{warning.advance}</strong>: Already deducted from {warning.months.map(month => payrollMonthLabel(month+"-01")).join(", ")}. Move to <strong>{payrollMonthLabel(pendingMove.month+"-01")}</strong>?</p>)}</div>
        <p className="subtle">The old open-payroll deduction will be removed and payroll refreshed. Completed bank-confirmed recoveries remain unchanged.</p>
        <div className="form-actions modal-actions"><button type="button" className="button secondary" autoFocus onClick={() => setPendingMove(null)}>Cancel</button><button type="button" className="button" onClick={() => void submitRecoveryMonth(pendingMove,true)}>Confirm move</button></div>
      </div>
    </section></div> : null}
    {reassignRow ? <AdvanceReassignmentModal
      onClose={() => setReassignRow(null)}
      onSuccess={(text) => {
        setMessage({ tone: "success", text });
        setReassignRow(null);
        router.refresh();
      }}
      options={reassignmentOptions}
      row={reassignRow}
    /> : null}
  </div>;
}
