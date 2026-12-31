"use client";

import { useId, useMemo, useState } from "react";
import { downloadLscSubmission, planLscSubmissions, type LscSubmissionPlan } from "@/lib/ops-pulse/lsc-submission";
import { monthLabel, type NlCase } from "@/lib/ops-pulse/nl-loss-policy";
import type { RedisputeWindow } from "./loss-redispute-desk";
import styles from "./nl-loss.module.css";
import cards from "./loss-redispute-desk.module.css";
import ui from "./loss-exceptions-desk.module.css";

type Props = {
  shown: RedisputeWindow[];
  rows: NlCase[];
  current: RedisputeWindow[];
  disabled: boolean;
};

export function LscSubmissions({ shown, rows, current, disabled }: Props) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState("");
  const [error, setError] = useState("");
  const result = useMemo(() => {
    if (!open) return null;
    // The source snapshot and the latest queue can straddle a ticket update.
    // Treat an existing reference in either as a reason to hold the shipment.
    const tickets = new Map<string, string>();
    for (const row of rows) {
      if (row.redispute?.tt_reference) tickets.set(row.month + "|" + row.case_key, row.redispute.tt_reference);
    }
    const checked = current.map(w => {
      const ref = tickets.get(w.month + "|" + w.case_key);
      return ref && !w.tt_reference ? { ...w, tt_reference: ref } : w;
    });
    return planLscSubmissions(shown, rows, checked);
  }, [open, shown, rows, current]);

  const included = result?.plans.reduce((n, p) => n + p.rows.length, 0) ?? 0;
  async function download(plan: LscSubmissionPlan) {
    if (saving || disabled) return;
    setSaving(plan.filename);
    setError("");
    try { await downloadLscSubmission(plan); }
    catch { setError("Could not prepare " + plan.filename + ". Check the evidence and filter size, then retry."); }
    finally { setSaving(""); }
  }

  return <>
    <button type="button" className={styles.button} aria-expanded={open} aria-controls={id}
      onClick={() => { setOpen(!open); setError(""); }}>
      {open ? "Hide LSC attachments" : "Prepare LSC attachments"}
    </button>
    <small>Downloads only. No tickets are filed automatically.</small>
    <section id={id} hidden={!open} aria-label="LSC attachments" style={{flex: "1 1 100%", minWidth: 0}}>
      {result && <>
        <div className={cards.listTools}>
          <strong>{result.plans.length} Excel {result.plans.length === 1 ? "file" : "files"}</strong>
          <span>{included} {included === 1 ? "TID" : "TIDs"} included · {result.held.length} on hold</span>
          <span>All filtered pages are included. Row selection does not change these files.</span>
        </div>
        {result.plans.length > 0 && <div className={ui.result}>
          <strong>Before filing, check each TID in <a href="https://logistics.amazon.in/supportcentral" target="_blank" rel="noopener noreferrer">LSC ↗</a> for an existing ticket.</strong>{" "}
          Open each link to check access and evidence. File one NL ticket per station and month, and a separate ticket with CCTV for each SLP shipment.
        </div>}
        {error && <p className={styles.notice} role="alert">{error}</p>}
        {result.held.length > 0 && <details className={ui.result}>
          <summary style={{cursor:"pointer"}}>On hold · {result.held.length} excluded from attachments</summary>
          <ul className={ui.previewScroll}>
            {result.held.map((item, i) => <li key={i}>
              <strong>{item.station} · {item.tid} · {item.month}</strong> — {item.reason}
            </li>)}
          </ul>
        </details>}
        {!result.plans.length && !result.held.length &&
          <p className={ui.help}>No approved shipments awaiting a ticket match the current filters.</p>}
        {result.plans.length > 0 && <div className={ui.previewScroll}>
          {result.plans.map(plan => {
            const label = [plan.station, monthLabel(plan.month), plan.kind === "slp"
              ? "SLP · " + plan.rows[0].tid : "NL · " + plan.rows.length + (plan.rows.length === 1 ? " TID" : " TIDs")].join(" · ");
            return <div className={cards.cardHead} key={plan.filename}>
              <details style={{flex:"1 1 240px",minWidth:0,overflowWrap:"anywhere"}}>
                <summary style={{cursor:"pointer"}}><strong>{label}</strong> · Review remarks and links</summary>
                <p>{plan.description}</p>
                {plan.rows.map(r => <div key={r.tid} className={cards.expanded}>
                  <div className={cards.files}>
                    <strong>{r.tid} · {r.bucket}</strong>
                    <a href={r.evidenceUrl} target="_blank" rel="noopener noreferrer">Supporting files ↗</a>
                    {r.cctvUrl ? <a href={r.cctvUrl} target="_blank" rel="noopener noreferrer">CCTV ↗</a> : <span>CCTV waived</span>}
                  </div>
                  <strong>{r.reason}</strong> · {r.note}
                </div>)}
              </details>
              <button type="button" className={styles.button} disabled={disabled || !!saving}
                aria-label={"Download Excel for " + label} onClick={() => void download(plan)}>
                {saving === plan.filename ? "Preparing…" : "Download Excel"}
              </button>
            </div>;
          })}
        </div>}
      </>}
    </section>
  </>;
}
