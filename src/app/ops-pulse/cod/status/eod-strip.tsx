'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { facetRows } from '@/lib/dependent-filters';
import { CompactFilter } from './compact-filter';
import styles from './status.module.css';

type StationEod = {
  locationId: string;
  stationCode: string;
  incomplete: number;
  missingScc: number;
  waitingGrace: number;
  completed: number;
  rtsPending: number | null;
  rtsComplete: boolean | null;
  certificateSent: boolean;
  lastEvaluatedAt: string | null;
};

type ToneFilter = 'attention' | 'waiting' | 'clear' | 'unavailable';

function toneFor(station: StationEod): ToneFilter {
  if (station.incomplete > 0 || station.missingScc > 0 || (station.rtsPending ?? 0) > 0) return 'attention';
  if (station.waitingGrace > 0 || (!station.certificateSent && station.rtsComplete !== true)) return 'waiting';
  if (station.certificateSent && station.rtsComplete === true) return 'clear';
  if (station.lastEvaluatedAt) return 'clear';
  return 'unavailable';
}

const toneLabel: Record<ToneFilter, string> = {
  attention: 'Needs action',
  waiting: 'In progress',
  clear: 'On track',
  unavailable: 'Not evaluated',
};

export function CodEodStrip({ locationIds }: { locationIds: string[] }) {
  const [stations, setStations] = useState<StationEod[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [tone, setTone] = useState<string[]>([]);
  const [codes, setCodes] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/ops-pulse/cod/eod-status', { cache: 'no-store', signal: AbortSignal.timeout(30000) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'EOD status unavailable');
      const rows = (body.stations as StationEod[]).filter((row) => locationIds.includes(row.locationId));
      setStations(rows);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'EOD status unavailable');
    } finally {
      setLoading(false);
    }
  }, [locationIds]);

  useEffect(() => { void load(); }, [load]);

  const facets = useMemo(() => facetRows(stations.map((station) => ({
    station,
    tone: toneFor(station),
  })), {
    station: { selected: codes, values: (row) => row.station.stationCode },
    tone: { selected: tone, values: (row) => row.tone },
  }), [stations, codes, tone]);

  const visible = stations
    .filter((station) => (!codes.length || codes.includes(station.stationCode)) && (!tone.length || tone.includes(toneFor(station))))
    .sort((a, b) => a.stationCode.localeCompare(b.stationCode));

  const totals = {
    incomplete: stations.reduce((n, s) => n + s.incomplete, 0),
    missingScc: stations.reduce((n, s) => n + s.missingScc, 0),
    waitingGrace: stations.reduce((n, s) => n + s.waitingGrace, 0),
    rtsPending: stations.reduce((n, s) => n + (s.rtsPending ?? 0), 0),
    certificates: stations.filter((s) => s.certificateSent).length,
  };

  return (
    <section className={styles.eodStrip} aria-label="EOD cash and RTS">
      <div className={styles.eodHead}>
        <div>
          <strong>EOD cash · RTS</strong>
          <small>Route close + 1h grace → OpsPulse Completed · SCC roster · BoardRTS · certificate at DA close time. Alerts go to Dark Store Testing until production unlock.</small>
        </div>
        <button type="button" className={styles.refresh} disabled={loading} onClick={() => void load()}>
          {loading ? 'Refreshing…' : 'Refresh EOD strip'}
        </button>
      </div>
      <div className={styles.eodKpis}>
        <article><span>Incomplete entries</span><strong className={totals.incomplete ? styles.bad : styles.good}>{totals.incomplete}</strong></article>
        <article><span>Missing on SCC</span><strong className={totals.missingScc ? styles.bad : styles.good}>{totals.missingScc}</strong></article>
        <article><span>In 1h grace</span><strong className={styles.active}>{totals.waitingGrace}</strong></article>
        <article><span>RTS pending</span><strong className={totals.rtsPending ? styles.warn : styles.good}>{totals.rtsPending}</strong></article>
        <article><span>Certificates sent</span><strong className={styles.neutral}>{totals.certificates}</strong></article>
      </div>
      <div className={styles.filters}>
        <CompactFilter label="EOD stations" values={codes} onChange={setCodes} options={facets.options('station', stations.map((s) => ({ value: s.stationCode, label: s.stationCode })))} />
        <CompactFilter label="EOD status" values={tone} onChange={setTone} options={facets.options('tone', (Object.keys(toneLabel) as ToneFilter[]).map((value) => ({ value, label: toneLabel[value] })))} />
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {!error && !stations.length && !loading && <p className={styles.note}>No EOD evaluations yet for today. The 15-minute cron fills this after the first run (`/api/cron/cod-eod-reconciliation?test=1`).</p>}
      {!!visible.length && (
        <div className={styles.eodTableWrap}>
          <table className={styles.eodTable}>
            <thead>
              <tr>
                <th>Station</th>
                <th>Status</th>
                <th>Incomplete</th>
                <th>SCC miss</th>
                <th>Grace</th>
                <th>RTS</th>
                <th>Certificate</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((station) => {
                const status = toneFor(station);
                return (
                  <tr key={station.locationId}>
                    <td><strong>{station.stationCode}</strong></td>
                    <td><span className={status === 'attention' ? styles.bad : status === 'waiting' ? styles.warn : status === 'clear' ? styles.good : styles.neutral}>{toneLabel[status]}</span></td>
                    <td>{station.incomplete}</td>
                    <td>{station.missingScc}</td>
                    <td>{station.waitingGrace}</td>
                    <td>{station.rtsComplete === true ? 'Clear' : station.rtsPending == null ? '—' : `${station.rtsPending} pending`}</td>
                    <td>{station.certificateSent ? 'Sent' : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
