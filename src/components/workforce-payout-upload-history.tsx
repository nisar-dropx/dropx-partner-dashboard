"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { announceWorkforcePayoutInputsChanged } from "@/lib/workforce-payout-client-events";
import "./workforce-payout-upload-history.css";

type Batch = { id: string; file_name: string; effective_from: string; effective_to: string; created_at: string;
  uploaded_by: string; visible_rows: number; associates: number; input_types: string[]; undo_version: number | null;
  revoked_at: string | null; revoked_by: string; revoke_reason: string | null; can_revoke_scope: boolean; excluded_attendance_rows: number };
type Detail = { id: string; row_number: number; dropx_id: string; full_name: string; station_code: string;
  input_type: string; action: string; field_code: string; effective_from: string; effective_to: string;
  numeric_value: number | null; text_value: string | null; remark: string | null;
  attendance_allowed: boolean; relative_action: string | null; previous_value: number | null; entered_value: number | null; resulting_value: number | null };
const time = (value: string) => new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
const label = (value: string) => value.toLowerCase().replaceAll("_", " ");
async function read(response: Response) {
  const result = await response.json().catch(() => { throw new Error("The service returned an unreadable response. Please retry."); });
  if (!response.ok) throw new Error(result.error ?? "Unable to load uploads. Please retry.");
  return result;
}

export function WorkforcePayoutUploadHistory({ fromDate }: { fromDate: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false), [month, setMonth] = useState(fromDate.slice(0, 7));
  const [search, setSearch] = useState(""), [query, setQuery] = useState(""), [state, setState] = useState("all");
  const [states, setStates] = useState<string[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]), [selected, setSelected] = useState<Batch | null>(null);
  const [details, setDetails] = useState<Detail[]>([]);
  const [offset, setOffset] = useState(0), [detailOffset, setDetailOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false), [moreDetails, setMoreDetails] = useState(false), [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(false), [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false), [confirm, setConfirm] = useState(false), [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null), [detailError, setDetailError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null), [version, setVersion] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  const end = /^\d{4}-\d{2}$/.test(month) ? new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10) : "";
  const base = `/api/payments/workforce-payouts/bulk-upload/history?from=${month}-01&to=${end}&search=${encodeURIComponent(query)}&state=${state}`;
  useEffect(() => { const timer = setTimeout(() => { setQuery(search); setOffset(0); }, 250); return () => clearTimeout(timer); }, [search]);
  useEffect(() => { setMonth(fromDate.slice(0, 7)); setOffset(0); setSelected(null); }, [fromDate]);
  useEffect(() => {
    if (!selected) return;
    const fresh = batches.find(batch => batch.id === selected.id);
    if (fresh && fresh.revoked_at !== selected.revoked_at) { setSelected(fresh); setConfirm(false); }
  }, [batches, selected]);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    function key(event: KeyboardEvent) {
      if (event.key === "Escape" && !busy) setOpen(false);
      if (event.key === "Tab") {
        const nodes = panel.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), a[href]');
        if (!nodes?.length) return;
        const first = nodes[0], last = nodes[nodes.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    }
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("keydown", key); previous?.focus(); };
  }, [open, busy]);
  useEffect(() => {
    if (!open || !end) return;
    const controller = new AbortController(); setLoading(true); setError(null);
    const timer = setTimeout(() => { setLoading(false); setError("History is taking too long to load. Please retry."); controller.abort(); }, 30_000);
    fetch(`${base}&offset=${offset}`, { signal: controller.signal, cache: "no-store" }).then(read).then(result => {
      if (!controller.signal.aborted) { setBatches(result.rows); setHasMore(result.hasMore); setCanEdit(result.canEdit); setStates(result.states ?? []); }
    }).catch(caught => { if (!controller.signal.aborted) setError(caught.message); })
      .finally(() => { clearTimeout(timer); if (!controller.signal.aborted) setLoading(false); });
    return () => { clearTimeout(timer); controller.abort(); };
  }, [open, base, offset, version, end]);
  useEffect(() => {
    if (!open || !selected) return;
    const controller = new AbortController(); setDetailLoading(true); setDetailError(null); setDetails([]);
    const timer = setTimeout(() => { setDetailLoading(false); setDetailError("Upload details are taking too long to load. Please retry."); controller.abort(); }, 30_000);
    fetch(`${base}&batch=${selected.id}&offset=${detailOffset}`, { signal: controller.signal, cache: "no-store" }).then(read).then(result => {
      if (!controller.signal.aborted) { setDetails(result.rows); setMoreDetails(result.hasMore); }
    }).catch(caught => { if (!controller.signal.aborted) setDetailError(caught.message); })
      .finally(() => { clearTimeout(timer); if (!controller.signal.aborted) setDetailLoading(false); });
    return () => { clearTimeout(timer); controller.abort(); };
  }, [open, base, selected, detailOffset, version]);
  async function revoke() {
    if (!selected || busy || !confirm || reason.trim().length < 3) return;
    setBusy(true); setDetailError(null);
    try {
      const result = await read(await fetch("/api/payments/workforce-payouts/bulk-upload/history", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ batchId: selected.id, reason })
      }));
      setNotice(result.warning ?? result.message); setSelected(null); setConfirm(false); setReason(""); setVersion(v => v + 1);
      announceWorkforcePayoutInputsChanged(result.message); router.refresh();
    } catch (caught) { setDetailError(caught instanceof Error ? caught.message : "Unable to confirm the revoke. Reload history before retrying."); }
    finally { setBusy(false); }
  }
  function choose(batch: Batch) { setSelected(batch); setDetailOffset(0); setConfirm(false); setReason(""); setDetailError(null); }
  return <>
    <button className="button secondary" type="button" onClick={() => { setOpen(true); setVersion(v => v + 1); }}>Upload history</button>
    {open ? <div className="payout-upload-history-backdrop">
      <div ref={panel} tabIndex={-1} className="payout-upload-history" role="dialog" aria-modal="true" aria-labelledby="payout-upload-history-title">
        <header><div><h2 id="payout-upload-history-title">Upload history</h2><span className="subtle">Workforce payout inputs · times in IST</span></div><button className="button secondary" disabled={busy} onClick={() => setOpen(false)}>Close</button></header>
        <div className="payout-upload-history-toolbar"><label>Month <input className="field" type="month" value={month} disabled={busy} onChange={e => { setMonth(e.target.value); setOffset(0); setSelected(null); setNotice(null); }} /></label><button className="button secondary" disabled={loading || busy} onClick={() => setVersion(v => v + 1)}>Refresh</button></div>
        {!selected ? <div className="payout-upload-history-toolbar"><input aria-label="Search upload history" className="field" value={search} maxLength={100} onChange={e => setSearch(e.target.value)} placeholder="File, uploader, associate, DropX ID or station" /><select className="field" aria-label="Upload status" value={state} onChange={e => { setState(e.target.value); setOffset(0); }}><option value="all">All uploads</option>{[...new Set([...states, ...(state === "all" ? [] : [state])])].map(value => <option key={value} value={value}>{value === "revoked" ? "Revoked" : "Recorded"}</option>)}</select></div> : null}
        {notice ? <p role="status" className="payout-upload-notice">{notice}</p> : null}
        <div className="payout-upload-history-body">
          {selected ? <section>
            <button className="button secondary" disabled={busy} onClick={() => setSelected(null)}>← All uploads</button>
            <div className="payout-upload-card"><strong>{selected.file_name}</strong><span>{selected.uploaded_by} · {time(selected.created_at)}</span><span>{selected.effective_from} → {selected.effective_to} · {selected.visible_rows} rows · {selected.associates} associates</span>
              {selected.revoked_at ? <span className="payout-upload-notice">Revoked by {selected.revoked_by} · {time(selected.revoked_at)}<br />{selected.revoke_reason}</span> : null}
            </div>
            {detailLoading ? <p role="status">Loading upload details…</p> : <div className="payout-upload-details">{details.map(row => <article key={row.id} className="payout-upload-detail">
              <div><strong>{row.full_name}</strong><span>{row.dropx_id} · {row.station_code}</span></div>
              <div><strong>{row.field_code || label(row.input_type)}</strong><span>{row.effective_from}{row.effective_to !== row.effective_from ? ` → ${row.effective_to}` : ""}</span></div>
              <div><strong>{row.action === "CLEAR" ? "Cleared" : row.numeric_value ?? row.text_value ?? "—"}</strong><span>{row.relative_action ? `${row.previous_value} ${row.relative_action === "ADDITION" ? "+" : "−"} ${row.entered_value} = ${row.resulting_value}` : "Uploaded value"}</span></div>
              {!row.attendance_allowed && !selected.revoked_at ? <span className="payout-upload-notice">Earlier attendance excluded by policy</span> : null}
              {row.remark ? <details><summary>Remark</summary>{row.remark}</details> : null}
            </article>)}{!details.length && !detailError ? <p>No accessible rows in this upload.</p> : null}</div>}
            <div className="payout-upload-history-toolbar"><button className="button secondary" disabled={!detailOffset || detailLoading || busy} onClick={() => setDetailOffset(v => Math.max(0, v - 200))}>Previous rows</button><span>Rows {detailOffset + (details.length ? 1 : 0)}–{detailOffset + details.length}</span><button className="button secondary" disabled={!moreDetails || detailLoading || busy} onClick={() => setDetailOffset(v => v + 200)}>Next rows</button></div>
            {canEdit && !selected.revoked_at ? <div className="payout-upload-revoke">{!selected.can_revoke_scope ? <p>Revoking this upload requires access to all its locations.</p> : <>
              <p>{selected.undo_version === 1 ? "Revoke restores the inputs from before this upload. Later changes and saved review decisions are protected." : "This older upload has no prior-value snapshot. Revoke removes only its remaining inputs; later updates stay in place. Older Clear actions require a correction upload."}</p>
              {!confirm ? <button className="button secondary" disabled={detailLoading || !!detailError} onClick={() => setConfirm(true)}>Revoke upload…</button> : <><label>Reason <textarea className="field" value={reason} maxLength={1000} disabled={busy} onChange={e => setReason(e.target.value)} placeholder="Why should this upload be revoked?" /></label><div className="payout-upload-history-toolbar"><button className="button" disabled={busy || reason.trim().length < 3} onClick={revoke}>{busy ? "Revoking…" : "Confirm revoke"}</button><button className="button secondary" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button></div></>}
            </>}</div> : null}
            {detailError ? <p className="payout-upload-error" role="alert">{detailError}</p> : null}
          </section> : <>
            {loading ? <p role="status">Loading uploads…</p> : error ? <p className="payout-upload-error" role="alert">{error}</p> : batches.length ? batches.map(batch => <button type="button" key={batch.id} className="payout-upload-card payout-upload-card-button" onClick={() => choose(batch)}><div><strong>{batch.file_name}</strong><span className={`status-pill ${batch.revoked_at ? "warn" : "good"}`}>{batch.revoked_at ? "Revoked" : "Recorded"}</span></div><span>{batch.uploaded_by} · {time(batch.created_at)}</span><span>{batch.visible_rows} rows · {batch.associates} associates · {batch.input_types.map(label).join(" · ")}</span><span>{batch.effective_from} → {batch.effective_to} <b>View details →</b></span></button>) : <p>No uploads for this month in your permitted locations.</p>}
            <div className="payout-upload-history-toolbar"><button className="button secondary" disabled={!offset || loading} onClick={() => setOffset(v => Math.max(0, v - 50))}>Previous</button><span>Page {offset / 50 + 1}</span><button className="button secondary" disabled={!hasMore || loading} onClick={() => setOffset(v => v + 50)}>Next</button></div>
          </>}
        </div>
      </div>
    </div> : null}
  </>;
}
