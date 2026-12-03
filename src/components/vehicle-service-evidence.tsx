import type { VehicleServiceEvidence } from '@/lib/adhoc-driver';

export function serviceTime(value: string | null | undefined) {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Not recorded';
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(value)) + ' IST';
}

export function VehicleServiceEvidenceDetails({ evidence, snapshotAt }: { evidence: VehicleServiceEvidence; snapshotAt?: string }) {
  return <section className="payment-request-facts" aria-label="Vehicle service evidence">
    <strong>Service / breakdown details</strong>
    <dl><div><dt>Unavailable since</dt><dd>{serviceTime(evidence.started_at)}</dd></div>
      <div><dt>Unavailable period ended</dt><dd>{evidence.ended_at ? serviceTime(evidence.ended_at) : 'No end recorded'}</dd></div></dl>
    <details><summary>Fleet updates · {evidence.timeline.length}</summary>
      {evidence.timeline.map(event => <div key={event.id}>
        <strong>{event.label || event.status.replaceAll('_', ' ')}</strong> · {serviceTime(event.started_at)}
        <p>{event.reason || 'No reason recorded'}{event.comment ? ` · ${event.comment}` : ''}</p>
        <small>Recorded by {event.actor} · {serviceTime(event.recorded_at)}{event.expected_operational_date ? ` · Expected return: ${event.expected_operational_date}` : ''}</small>
      </div>)}
    </details>
    {snapshotAt ? <small>Evidence saved with request · {serviceTime(snapshotAt)}</small> : null}
  </section>;
}
