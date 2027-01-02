'use client';
import { useEffect, useState } from 'react';
import { VehicleServiceEvidenceDetails, serviceTime } from '@/components/vehicle-service-evidence';
import {
  adhocDriverDetails,
  adhocDriverEmptyLeaveMessage,
  adhocDriverPersonFieldLabel,
  alternateAdhocDriverLeaveReason,
  peopleForAdhocDriverReason,
  vehicleServiceDateBounds,
  type VehicleServiceEvidence,
  type AdhocDriverPerson,
  type AdhocDriverReason
} from '@/lib/adhoc-driver';
type Vehicle = { id: string; vehicle_no: string; status: string; service_episode_id: string; service_evidence: VehicleServiceEvidence; existing_request: string | null };
export function AdhocDriverFields({ locationId, saved, locked = false }: { locationId: string; saved?: unknown; locked?: boolean }) {
  const initial = adhocDriverDetails(saved);
  const frozen = locked;
  const { today, yesterday } = vehicleServiceDateBounds();
  const [reason, setReason] = useState(initial?.reason_key ?? '');
  const [day, setDay] = useState(initial?.work_date ?? today);
  const [person, setPerson] = useState(initial?.workforce_id ?? '');
  const [vehicle, setVehicle] = useState(initial?.service_episode_id ?? '');
  const [data, setData] = useState<{ reasons: AdhocDriverReason[]; people: AdhocDriverPerson[]; vehicles: Vehicle[] } | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (frozen) return;
    setData(null); setError('');
    if (!locationId) return;
    const controller = new AbortController();
    fetch(`/api/payments/adhoc-driver-context?location=${encodeURIComponent(locationId)}&date=${encodeURIComponent(day)}`, { signal: controller.signal, cache: 'no-store' })
      .then(async r => { let body: { error?: string } & Record<string, unknown> = {}; try { body = await r.json(); } catch { throw new Error('Driver directory unavailable.'); } if (!r.ok) throw new Error(body.error || 'Driver directory unavailable.'); return body; })
      .then(body => {
        if (controller.signal.aborted) return;
        setData({
          reasons: Array.isArray(body?.reasons) ? body.reasons : [],
          people: Array.isArray(body?.people) ? body.people : [],
          vehicles: Array.isArray(body?.vehicles) ? body.vehicles : []
        });
      })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [locationId, day, frozen, attempt]);
  const service = reason === 'vehicle_service';
  const selectedVehicle = data?.vehicles.find(v => v.service_episode_id === vehicle);
  const selectedReason = data?.reasons.find(r => r.reason_key === reason);
  const people = peopleForAdhocDriverReason(data?.people, selectedReason);
  const alternateLeave = data && !service && reason && people.length === 0
    ? alternateAdhocDriverLeaveReason(data.reasons, data.people, reason)
    : null;
  const alternateCount = alternateLeave ? peopleForAdhocDriverReason(data?.people, alternateLeave).length : 0;
  const personLabel = adhocDriverPersonFieldLabel(reason);
  if (frozen && !initial) return <small className="helper-text">Existing approved request · original details retained.</small>;
  if (frozen) return <><div className="notice"><strong>{initial!.reason_label}</strong> · {initial!.work_date} · {initial!.person_name || initial!.vehicle_no}{initial!.workforce_id ? ' · Absent; day pay excluded' : ''}</div>{initial!.service_evidence ? <VehicleServiceEvidenceDetails evidence={initial!.service_evidence} snapshotAt={initial!.service_evidence_recorded_at} /> : null}</>;
  return <section aria-label="Adhoc Driver details"><div className="form-grid three">
    <label>Sub-reason *<select className="field" name="driver_reason" required value={selectedReason ? reason : ''} onChange={e => { setReason(e.target.value); setPerson(''); setVehicle(''); }}><option value="">{!locationId ? 'Select station first' : error ? 'Could not load reasons' : !data ? 'Loading reasons…' : 'Select reason'}</option>{data?.reasons.map(r => <option key={r.reason_key} value={r.reason_key}>{r.label}</option>)}</select></label>
    <label>Deployment date *<input className="field" name="driver_work_date" type="date" required min={service ? yesterday : initial?.work_date ?? today} max={today} value={day} onChange={e => { setDay(e.target.value); setPerson(''); setVehicle(''); }} /></label>
    {service ? <label>Vehicle under service / breakdown *<input type="hidden" name="driver_vehicle_id" value={selectedVehicle?.id ?? ''} /><select className="field" name="driver_service_episode_id" required value={selectedVehicle ? vehicle : ''} onChange={e => setVehicle(e.target.value)}><option value="">{error ? 'Could not load vehicles' : !data ? 'Loading vehicles…' : data.vehicles.length ? 'Select Fleet vehicle' : 'No eligible vehicles'}</option>{data?.vehicles.map(v => <option key={v.service_episode_id} value={v.service_episode_id} disabled={Boolean(v.existing_request && v.service_episode_id !== initial?.service_episode_id)}>{v.vehicle_no} · {v.status.replaceAll('_', ' ')} · {serviceTime(v.service_evidence.started_at)}{v.existing_request ? ` · Request ${v.existing_request}` : ''}</option>)}</select></label>
      : <label>{personLabel} *<select className="field" name="driver_workforce_id" required value={people.some(p => p.id === person) ? person : ''} onChange={e => setPerson(e.target.value)}><option value="">{!reason ? 'Select sub-reason first' : error ? 'Could not load people' : !data ? 'Loading people…' : people.length ? 'Select person' : 'No eligible people'}</option>{people.map(p => <option key={p.id} value={p.id}>{p.full_name} · {p.dropx_id}</option>)}</select></label>}
  </div>{reason && !service ? <small role="note" className="helper-text">{reason === "dcd_leave" ? "Only active DA or DCD staff with verified station deliveries in the previous 7 days are listed. " : ""}On submission, the selected person is marked Absent for {day}. That day’s fixed / MG and per-package pay will be excluded. Recorded work or finalized pay must be reviewed first.</small> : null}
  {reason && !service && data && people.length === 0 ? <p role="alert" className="payment-form-warning">{adhocDriverEmptyLeaveMessage(reason, day, alternateLeave, alternateCount)}</p> : null}
  {service ? <small className="helper-text">Today or yesterday only (IST). One request per recorded service / breakdown episode.</small> : null}
  {service && selectedVehicle ? <VehicleServiceEvidenceDetails evidence={selectedVehicle.service_evidence} /> : null}
  {service && data && data.vehicles.length === 0 ? <p role="alert" className="payment-form-warning">No recorded service / breakdown at this station covers {day} within the allowed dates.</p> : null}
  {error ? <p role="alert">{error} <button type="button" className="button secondary compact" onClick={() => setAttempt(a => a + 1)}>Retry</button></p> : null}</section>;
}
