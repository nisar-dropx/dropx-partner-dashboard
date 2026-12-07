"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { attachCloseButtonOnlyDialog } from "@/lib/close-button-dialog";
import { DEFAULT_PAYOUT_DISPUTE_HOURS, MAX_PAYOUT_DISPUTE_HOURS, PAYOUT_DISPUTE_HOUR_PRESETS, payoutDisputeHours } from "@/lib/payout-dispute-window";

type ExtensionRequest = { publicationIds: string[]; hours: number; reason: string; operationId: string; confirmed: true };

export function ExtendPayoutDisputeWindow({ publicationIds, disabled, onBusyChange }: {
  publicationIds: string[]; disabled: boolean; onBusyChange: (busy: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const [hours, setHours] = useState(String(DEFAULT_PAYOUT_DISPUTE_HOURS));
  const [reason, setReason] = useState("");
  const [ids, setIds] = useState<string[]>([]);
  const [operationId, setOperationId] = useState("");
  const [pending, setPending] = useState<ExtensionRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => dialog.current ? attachCloseButtonOnlyDialog(dialog.current) : undefined, []);

  function open() {
    setIds([...new Set(publicationIds)]); setOperationId(crypto.randomUUID());
    setHours(String(DEFAULT_PAYOUT_DISPUTE_HOURS)); setReason(""); setError(""); setPending(null);
    dialog.current?.showModal();
  }
  async function save() {
    let payload: ExtensionRequest;
    try { payload = pending ?? { publicationIds: ids, hours: payoutDisputeHours(hours), reason: reason.trim(), operationId, confirmed: true }; }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Enter valid hours."); return; }
    setPending(payload); setBusy(true); onBusyChange(true); setError("");
    try {
      const response = await fetch("/api/payments/workforce-payouts/extend-dispute-window", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload)
      });
      const result = await response.json();
      if (!response.ok) {
        if (response.status < 500) setPending(null);
        throw Error(result.error || "Unable to extend the dispute window.");
      }
      if (!Number.isInteger(result.extended) || !result.earliestDeadline) throw Error("The extension outcome is unavailable. Retry this same request.");
      const deadline = new Date(result.earliestDeadline).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
      setNotice(`Dispute window extended for ${result.extended} published payout${result.extended === 1 ? "" : "s"}. Earliest new deadline: ${deadline} IST.`);
      setPending(null); dialog.current?.close(); router.refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The outcome is unavailable. Retry this same request.");
    } finally { setBusy(false); onBusyChange(false); }
  }
  return <>
    <button className="button secondary" type="button" disabled={disabled || !publicationIds.length || publicationIds.length > 200} onClick={open}>Extend dispute window</button>
    {notice ? <span role="status" className="subtle">{notice}</span> : null}
    <dialog ref={dialog} className="modal-panel confirmation-dialog" aria-labelledby="extend-dispute-title" onCancel={event => event.preventDefault()} onClick={event => event.stopPropagation()}>
      <form onSubmit={event => { event.preventDefault(); void save(); }}>
        <div className="panel-head"><h2 id="extend-dispute-title">Extend dispute window</h2></div>
        <div className="panel-body">
          <p>Extend the deadline for <strong>{ids.length} selected published payout{ids.length === 1 ? "" : "s"}</strong>.</p>
          <p>Hours are added to each current deadline. For expired windows, the new window starts now.</p>
          <fieldset className="payout-dispute-window" disabled={busy || Boolean(pending)}>
            <legend>Additional hours</legend>
            <div className="payout-dispute-window-presets">{PAYOUT_DISPUTE_HOUR_PRESETS.map(value => <button className="button secondary compact" key={value} type="button" aria-pressed={hours === String(value)} onClick={() => setHours(String(value))}>{value} hours</button>)}</div>
            <label className="payout-dispute-window-custom">Custom hours<input type="number" required min={1} max={MAX_PAYOUT_DISPUTE_HOURS} step={1} value={hours} onChange={event => setHours(event.target.value)} /></label>
            <label>Reason<textarea required maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} /></label>
          </fieldset>
          {error ? <p role="alert" className="payout-inline-message error">{error}</p> : null}
          {pending && !busy ? <p>Retry uses the same request so the hours are not added twice.</p> : null}
        </div>
        <div className="form-actions"><button className="button secondary" type="button" disabled={busy} onClick={() => dialog.current?.close()}>Close</button><button className="button" type="submit" disabled={busy || (!pending && !reason.trim())}>{busy ? "Extending…" : pending ? "Retry extension" : "Confirm extension"}</button></div>
      </form>
    </dialog>
  </>;
}
