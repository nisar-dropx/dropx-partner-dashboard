"use client";

import { useId, useMemo, useState } from "react";
import { downloadLscSubmission, planLscSubmissions, type LscSubmissionPlan, type LscLocalDetails } from "@/lib/ops-pulse/lsc-submission";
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
  const [local, setLocal] = useState<Record<string, LscLocalDetails>>({});
  const result = useMemo(() => open ? planLscSubmissions(shown, rows, current, local) : null,
    [open, shown, rows, current, local]);

  function edit(key: string, field: keyof LscLocalDetails, value: string) {
    setError("");
    setLocal(prev => ({ ...prev, [key]: { ...prev[key], [field]: value } }));
  }

  const included = result?.plans.reduce((n, p) => n + p.rows.length, 0) ?? 0;
  const hasSlp = result?.plans.some(plan => plan.kind === "slp");
  async function download(plan: LscSubmissionPlan) {
    if (saving || disabled) return;
    setSaving(plan.filename);
    setError("");
    try { await downloadLscSubmission(plan); }
    catch { setError("Could not prepare " + plan.filename + ". Check the evidence and attachment size, then retry."); }
    finally { setSaving(""); }
  }

  return <>
    <button type="button" className={styles.button} aria-expanded={open} aria-controls={id}
      onClick={() => { setOpen(!open); setError(""); }}>
      {open ? "Hide LSC attachments" : "Prepare LSC attachments"}
    </button>
    <small>One Excel file per SLP tracking ID. File tickets manually in LSC.</small>
    <section id={id} hidden={!open} aria-label="LSC attachments" style={{flex: "1 1 100%", minWidth: 0}}>
      {result && <>
        <div className={cards.listTools}>
          <strong>{result.plans.length} Excel {result.plans.length === 1 ? "file" : "files"}</strong>
          <span>{included} {included === 1 ? "TID" : "TIDs"} included · {result.held.length} on hold</span>
          <span>All filtered pages are included. Each NL file must cover the full station and month.</span>
        </div>
        {hasSlp ? <div className={ui.result}>
          <strong>SLP · One ticket per shipment.</strong>{" "}
          Check the CCTV and supporting links, then download the file beside each tracking ID.
          Attach it to a separate LSC ticket. Select that shipment and choose <strong>Record LSC ticket</strong>.
        </div> : <details className={ui.result}>
          <summary style={{cursor:"pointer"}}>
            <strong>No SLP files ready under these filters.</strong> How to prepare one
          </summary>
          <ol>
            <li>Check the loss month{result.held.length > 0 ? " and the holds below" : ""}.</li>
            <li>
              For a new SLP Final case, enable Redispute in{" "}
              <a href="/team-ops/losses/exceptions" target="_blank" rel="noopener noreferrer">Manage exceptions ↗</a>.
              This pauses eligible recovery.
            </li>
            <li>Have the station submit the original dispute ID, supporting files and CCTV link for review.</li>
            <li>After approval, choose <strong>Download SLP Excel</strong> here for each tracking ID.</li>
          </ol>
        </details>}
        {(result.plans.length > 0 || result.held.length > 0) && <div className={ui.result}>
          <strong>Before filing, check each TID in <a href="https://logistics.amazon.in/supportcentral" target="_blank" rel="noopener noreferrer">LSC ↗</a> for an existing ticket.</strong>{" "}
          Open each link to check the evidence.{" "}
          <a href="https://logistics.amazon.in/supportcentral/knowledgeArticle/kA05G000000y8DFSAY"
            target="_blank" rel="noopener noreferrer">Check approval requirements ↗</a>{" "}
          for a missed SLA, a repeat ticket or a dispute more than one month after invoicing.
        </div>}
        {result.editors.length > 0 && <details className={ui.result}>
          <summary style={{cursor:"pointer"}}>
            <strong>Ticket details for Excel</strong> · {result.editors.filter(r => r.problem).length} to complete
          </summary>
          <p className={styles.hint}>Use the original dispute ticket ID or link. These entries stay on this page and only change the downloaded file.</p>
          <div className={ui.previewScroll}>
            {result.editors.map(r => {
              const values = local[r.id] ?? {};
              return <div key={r.id} className={cards.cardHead}>
                <strong>{r.station} · {r.month} · {r.tid}</strong>
                {r.savedReference ? <span style={{overflowWrap:"anywhere"}}>TT · {r.savedReference}</span> :
                  <label style={{flex:"1 1 210px"}}>Dispute TT · required
                    <input aria-label={"Dispute TT for " + r.tid} placeholder="ID or HTTPS ticket link" autoComplete="off"
                      maxLength={2000} disabled={disabled || !!saving} value={values.cloakReference ?? ""}
                      onChange={e => edit(r.id, "cloakReference", e.target.value)}/>
                  </label>}
                <label style={{flex:"1 1 180px"}}>Other TT details · optional
                  <input aria-label={"Other TT details for " + r.tid} autoComplete="off" maxLength={1000}
                    disabled={disabled || !!saving} value={values.otherTicket ?? ""}
                    onChange={e => edit(r.id, "otherTicket", e.target.value)}/>
                </label>
                <label style={{flex:"1 1 180px"}}>Reverse or orphan ID · optional
                  <input aria-label={"Reverse or orphan ID for " + r.tid} autoComplete="off" maxLength={16} inputMode="numeric"
                    disabled={disabled || !!saving} value={values.reverseTid ?? ""}
                    onChange={e => edit(r.id, "reverseTid", e.target.value)}/>
                </label>
                {r.problem && <span className={ui.disabled}>{r.problem}</span>}
              </div>;
            })}
          </div>
        </details>}
        {error && <p className={styles.notice} role="alert">{error}</p>}
        {result.held.length > 0 && <details className={styles.notice} open>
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
            const action = plan.kind === "slp" ? "Download SLP Excel" : "Download NL Excel";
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
                aria-label={action + " for " + label} onClick={() => void download(plan)}>
                {saving === plan.filename ? "Preparing…" : action}
              </button>
            </div>;
          })}
        </div>}
      </>}
    </section>
  </>;
}
