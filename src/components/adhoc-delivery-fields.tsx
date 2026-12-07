"use client";

import { useEffect, useState } from "react";
import { SearchableSelect, type SearchableSelectOption } from "./searchable-select";
import type { DeliveryIdentityPolicy, DeliveryPerformerMode } from "@/lib/adhoc-delivery-identity";

type RosterResponse = { options?: SearchableSelectOption[]; manualWorkforce?: SearchableSelectOption[]; client?: string; error?: string };

const modeCopy: Record<Exclude<DeliveryPerformerMode, "standalone_odcd">, { label: string; badge: string; effect: string }> = {
  van_driver: { label: "Van driver delivered", badge: "DA pay excluded", effect: "Once paid, this request excludes normal pay for the selected delivery ID on this date, including base and linked XPT mappings." },
  bike_da: { label: "Separate DA delivered", badge: "DA pay retained", effect: "The van payment is separate. The selected DA’s normal payout remains." },
  existing_odcd: { label: "Existing ODCD DA delivered", badge: "Rent/base excluded", effect: "Once paid, this request excludes this date’s rent/base component. Variable delivery pay remains." }
};

export function AdhocDeliveryFields({ locationId, policy, initialWorkDate }: { locationId: string; policy: DeliveryIdentityPolicy; initialWorkDate?: string | null }) {
  const [workDate, setWorkDate] = useState(() => initialWorkDate || new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()));
  const [vanMode, setVanMode] = useState<Exclude<DeliveryPerformerMode, "standalone_odcd"> | "">("");
  const mode = policy === "paid_associate_day" ? "standalone_odcd" : vanMode;
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => { setVanMode(""); setConfirmed(false); }, [locationId, workDate, policy]);
  const [options, setOptions] = useState<SearchableSelectOption[]>([]);
  const [manualWorkforce, setManualWorkforce] = useState<SearchableSelectOption[]>([]);
  const [selected, setSelected] = useState("");
  const [manual, setManual] = useState(false);
  const [providerId, setProviderId] = useState("");
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const [message, setMessage] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setOptions([]); setManualWorkforce([]); setSelected(""); setManual(false); setProviderId(""); setMessage(""); setLoading(Boolean(locationId && workDate));
    if (!locationId || !workDate) return;
    const query = new URLSearchParams({ location: locationId, date: workDate, strict: "1", family: "1" });
    fetch(`/api/payments/adhoc-das?${query}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const body = await response.json() as RosterResponse;
        if (!response.ok) throw new Error(body.error || "Unable to load mapped IDs.");
        if (!Array.isArray(body.options)) throw new Error("The DA list could not be loaded. Retry.");
        if (!controller.signal.aborted) { setOptions(body.options); setManualWorkforce(Array.isArray(body.manualWorkforce) ? body.manualWorkforce : []); }
      })
      .catch((error) => { if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "Unable to load mapped IDs."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [locationId, workDate, retry]);

  const effect = policy === "paid_associate_day"
    ? "This separately paid day will be excluded from the normal payout."
    : vanMode ? modeCopy[vanMode].effect : "Choose who actually delivered. This selection determines the DA’s payout treatment.";

  return (
    <fieldset className="panel-body adhoc-da-fields">
      <legend>{policy === "van_execution" ? "Who performed the van deliveries?" : "Ad hoc ODCD delivery identity"}</legend>
      {policy === "paid_associate_day" ? <input name="delivery_performer_mode" type="hidden" value={mode} /> : null}
      {policy === "paid_associate_day" ? <details className="adhoc-pay-info van_driver">
        <summary><span aria-hidden="true">ⓘ</span> DA pay excluded</summary>
        <p>{effect}</p>
      </details> : null}
      <div className="form-grid two">
        {policy === "van_execution" ? (
          <div>
            <label htmlFor="adhoc-delivery-performer">Delivery performer *</label>
            <select id="adhoc-delivery-performer" aria-describedby={vanMode ? "adhoc-payout-hint" : undefined} className="field" name="delivery_performer_mode" onChange={(event) => { setVanMode(event.target.value as typeof vanMode); setConfirmed(false); }} value={vanMode} required>
              <option value="" disabled>Choose who delivered</option>
              {Object.entries(modeCopy).map(([value, copy]) => <option key={value} value={value}>{copy.label}</option>)}
            </select>
            {vanMode ? (
              <details id="adhoc-payout-hint" className={`adhoc-pay-info ${vanMode}`} key={vanMode}>
                <summary><span aria-hidden="true">ⓘ</span> {modeCopy[vanMode].badge}</summary>
                <p>{effect}</p>
              </details>
            ) : null}
          </div>
        ) : null}
        <label>
          Delivery work date *
          <input className="field" name="delivery_work_date" onChange={(event) => setWorkDate(event.target.value)} required type="date" value={workDate} />
        </label>
        {!manual ? (
          <label>
            ID used / mapped owner *
            <SearchableSelect disabled={!locationId || loading} name="delivery_provider_employee_id" onValueChange={value => { setSelected(value); setConfirmed(false); }} options={options} placeholder={loading ? "Loading mapped IDs…" : "Search ID, name or DropX ID"} required value={selected} />
          </label>
        ) : (
          <label>
            {manualWorkforce.length ? "HBSC Workforce person *" : "Exact provider ID *"}
            {manualWorkforce.length ? <SearchableSelect name="delivery_provider_employee_id" onValueChange={value => { setProviderId(value); setConfirmed(false); }} options={manualWorkforce} placeholder="Search name or DropX ID" required value={providerId} /> : <input className="field" maxLength={40} name="delivery_provider_employee_id" onChange={(event) => setProviderId(event.target.value.trim())} pattern="[A-Za-z0-9_-]{2,40}" required value={providerId} />}
          </label>
        )}
      </div>
      {message ? <p role="alert">{message} <button type="button" className="button secondary compact" onClick={() => setRetry(n => n + 1)}>Retry DA list</button></p> : !loading && locationId ? <p className="subtle">{options.length ? `${options.length} mapped delivery IDs · base station and linked XPTs` : "No uniquely mapped DAs for this date. Check the station family's ID Mapping or choose another work date."}</p> : null}
      <button className="button secondary compact" disabled={!locationId || loading} onClick={() => { setManual((current) => !current); setSelected(""); setProviderId(""); }} type="button">
        {manual ? "Choose mapped ID" : manualWorkforce.length ? "Use HBSC Workforce person" : "Enter exact ID"}
      </button>
      <label className="check-row payment-head-option" style={{ marginTop: 12 }}>
        <input name="delivery_identity_confirmed" required type="checkbox" value="yes" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
        <span>I confirm this person used their own listed delivery ID.</span>
      </label>

      <style jsx>{`
        .adhoc-pay-info { margin: 8px 0 0; max-width: 540px; font-size: 13px; }
        .adhoc-pay-info summary { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; list-style: none; border: 1px solid #ccd7e4; border-radius: 20px; padding: 5px 10px; color: #294668; background: #f4f7fb; font-weight: 600; }
        .adhoc-pay-info.van_driver summary { color: #a32424; background: #fff0ef; border-color: #f3b4ae; }
        .adhoc-pay-info.bike_da summary { color: #11633b; background: #ecf9f0; border-color: #a9dcbc; }
        .adhoc-pay-info.existing_odcd summary { color: #86530c; background: #fff7e6; border-color: #edd198; }
        .adhoc-pay-info summary::-webkit-details-marker { display: none; }
        .adhoc-pay-info summary:focus-visible { outline: 2px solid #e85420; outline-offset: 2px; }
        .adhoc-pay-info p { margin: 8px 0 0; color: #52637a; line-height: 1.5; }
      `}</style>
    </fieldset>
  );
}
