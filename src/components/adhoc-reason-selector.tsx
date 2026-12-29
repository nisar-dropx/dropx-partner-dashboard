"use client";
import { useEffect, useState } from "react";
import {
  adhocStatusLabel,
  adhocVehicleLabel,
  eligibleAdhocVehicles,
  isBreakdownVehicleReason,
  requiredAdhocStatuses,
  usesAdhocVehicleDropdown,
  type AdhocContext,
} from "@/lib/adhoc-vehicle-policy";

export function AdhocReasonSelector({
  name,
  location,
  date,
  onChange,
}: {
  name: string;
  location: string;
  date: string;
  onChange: (value: string) => void;
}) {
  const [data, setData] = useState<AdhocContext | null>(null);
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setReason("");
    onChange("");
    setError("");
    if (location && date) {
      fetch(`/api/payments/adhoc-context?${new URLSearchParams({ location, date })}`, {
        signal: controller.signal,
        cache: "no-store",
      })
        .then(async (r) => {
          const b = await r.json();
          if (!r.ok) throw new Error(b.error);
          setData(b);
        })
        .catch((e) => {
          if (!controller.signal.aborted) setError(e.message);
        });
    }
    return () => controller.abort();
    // onChange only reports resets; changing its identity must not reload the selector.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location, date, retry]);

  const rule = data?.rules.find((r) => r.label === reason);
  const vehicles = rule && data ? eligibleAdhocVehicles(rule, data.vehicles, date) : [];
  const breakdown = isBreakdownVehicleReason(rule);
  const showDropdown = usesAdhocVehicleDropdown(rule);
  const leaveRule = data?.rules.find(r => r.reason_key === "company_driver_leave");

  return (
    <span style={{ display: "grid", gap: 8 }}>
      <select
        className="field"
        name={name}
        required
        value={reason}
        onChange={(e) => {
          setReason(e.target.value);
          onChange(e.target.value);
        }}
      >
        <option value="">
          {!location || !date
            ? "Select station and date first"
            : !data
              ? "Loading vehicle checks…"
              : "Select reason"}
        </option>
        {data?.rules.map((r) => (
          <option key={r.reason_key} value={r.label}>
            {r.label}
          </option>
        ))}
      </select>
      {error ? (
        <span role="alert">
          {error}{" "}
          <button type="button" onClick={() => setRetry(retry + 1)}>
            Retry
          </button>
        </span>
      ) : null}

      {leaveRule && rule === leaveRule && (
        <small>Use for a replacement van when the driver is on leave. Enter the driver’s name in remarks. For a driver alone, use Ad hoc Driver.</small>
      )}
      {breakdown && rule?.source_code === "OWN" && leaveRule && (
        <small role="status">For vehicle failure only. If the driver is on leave, select “{leaveRule.label}”.</small>
      )}
      {showDropdown ? (
        <>
          <span>{breakdown ? "Vehicle being replaced *" : "Vehicle / partner being replaced *"}</span>
          <select
            className="field"
            key={`${reason}:${location}:${date}`}
            name="adhoc_vehicle_id"
            required
            defaultValue=""
          >
            <option value="">{breakdown ? "Select unavailable Fleet vehicle" : "Select vehicle / partner"}</option>
            {vehicles.map((v) => (
              <option key={v.id} value={v.id}>
                {adhocVehicleLabel(rule?.reason_key === "odcd_absent" ? {...v, partner:v.odcdWorker || ""} : v)}
              </option>
            ))}
          </select>
          {rule?.reason_key === "odcd_absent" && <small>Only mapped DAs with daily van rent, per-shipment pay and verified deliveries in the previous 15 days qualify.</small>}
          {!vehicles.length ? (
            <small role="alert">
              {breakdown ? "No eligible non-operational Fleet vehicle. Request blocked." : requiredAdhocStatuses(rule!).length
                ? `No eligible vehicles recorded as ${requiredAdhocStatuses(rule!)
                    .map(adhocStatusLabel)
                    .join(" or ")}. Request blocked.`
                : "No eligible vehicle available for this date."}{" "}
              Contact Fleet Manager{data?.contact ? " · " + data.contact : ""}.
            </small>
          ) : breakdown ? (
            <small>Fleet non-operational vehicles only{rule?.block_rent ? " · vehicle rent excluded for this day" : ""}.</small>
          ) : rule?.effect_status ? (
            <small>
              Records {rule.effect_status === "on_leave" ? "On Leave" : "Breakdown"} for {date}
              {rule.block_rent ? " · vehicle rent excluded for this day" : ""}.
            </small>
          ) : null}
        </>
      ) : null}

    </span>
  );
}
