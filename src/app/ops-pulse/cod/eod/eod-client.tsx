'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { facetRows } from '@/lib/dependent-filters';
import { CompactFilter } from '../status/compact-filter';
import { toneForCodEodStation } from '@/lib/ops-pulse/cod-eod-status-summary';
import styles from './eod.module.css';

type DriverEod = {
  driverId: string;
  driverName: string | null;
  expectedAmount: number;
  opsPulseStatus: string | null;
  opsPulseLabel?: string | null;
  sccStatus: string | null;
  routeCompletedAt: string | null;
  graceEndsAt: string | null;
  incompleteAlertCount: number;
  cashSheetPending?: boolean;
};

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
  cashSubmitted?: boolean;
  driverCleared?: boolean;
  depositCleared?: boolean;
  finalSubmitted?: boolean;
  driverValidationPending?: boolean;
  depositSummaryPending?: boolean;
  cashSubmittedAt?: string | null;
  driverClearedAt?: string | null;
  cashSubmissionStatus?: string | null;
  driverCheckStatus?: string | null;
  depositCheckStatus?: string | null;
  lastEvaluatedAt: string | null;
  drivers?: DriverEod[];
};

type ToneFilter = 'attention' | 'waiting' | 'clear' | 'unavailable';

const toneLabel: Record<ToneFilter, string> = {
  attention: 'Needs action',
  waiting: 'In progress',
  clear: 'On track',
  unavailable: 'Not evaluated',
};

function money(n: number) {
  return `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function clock(value: string | null | undefined) {
  if (!value) return '—';
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function cashSheetLabel(station: StationEod) {
  if (station.cashSubmitted) return 'Submitted';
  if (station.incomplete > 0) return 'Pending';
  if (station.waitingGrace > 0) return 'In grace';
  return 'Open';
}

function driverValidationLabel(station: StationEod) {
  if (!station.cashSubmitted) return 'Locked';
  if (station.driverCleared) return station.driverCheckStatus || 'Cleared';
  return station.driverCheckStatus || 'Pending';
}

function depositSummaryLabel(station: StationEod) {
  if (!station.cashSubmitted) return 'Locked';
  if (!station.driverCleared) return 'Locked';
  if (station.finalSubmitted) return 'Final submitted';
  // Deposit gate can be Passed while final submit is still open — match depositSummaryPending KPI.
  if (station.depositSummaryPending) {
    const deposit = String(station.depositCheckStatus || '').trim();
    if (deposit === 'Passed' || deposit === 'Exception approved') return 'Awaiting final';
    return deposit || 'Pending';
  }
  return station.depositCheckStatus || 'Pending';
}

export function CodEodClient({ locationIds }: { locationIds: string[] }) {
  const [stations, setStations] = useState<StationEod[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [tone, setTone] = useState<string[]>([]);
  const [codes, setCodes] = useState<string[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);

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

  const runNow = useCallback(async () => {
    setRunning(true);
    setError('');
    try {
      const response = await fetch('/api/ops-pulse/cod/eod-status', { method: 'POST', signal: AbortSignal.timeout(120000) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'EOD evaluation failed');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'EOD evaluation failed');
    } finally {
      setRunning(false);
    }
  }, [load]);

  useEffect(() => { void load(); }, [load]);

  const facets = useMemo(() => facetRows(stations.map((station) => ({
    station,
    tone: toneForCodEodStation(station),
  })), {
    station: { selected: codes, values: (row) => row.station.stationCode },
    tone: { selected: tone, values: (row) => row.tone },
  }), [stations, codes, tone]);

  const visible = stations
    .filter((station) => (!codes.length || codes.includes(station.stationCode)) && (!tone.length || tone.includes(toneForCodEodStation(station))))
    .sort((a, b) => a.stationCode.localeCompare(b.stationCode));

  const openStation = visible.find((station) => station.locationId === openId) || null;

  const totals = {
    incomplete: stations.reduce((n, s) => n + s.incomplete, 0),
    missingScc: stations.reduce((n, s) => n + s.missingScc, 0),
    waitingGrace: stations.reduce((n, s) => n + s.waitingGrace, 0),
    driverValidationPending: stations.filter((s) => s.driverValidationPending).length,
    depositSummaryPending: stations.filter((s) => s.depositSummaryPending).length,
    rtsPending: stations.reduce((n, s) => n + (s.rtsPending ?? 0), 0),
    certificates: stations.filter((s) => s.certificateSent).length,
  };

  return (
    <div className={styles.root}>
      <div className={styles.toolbar}>
        <div>
          <strong>Today’s EOD cash · RTS</strong>
          <small>
            Cash sheet (route close + 1h) → driver validation (+30m) → deposit & summary (+30m) → BoardRTS · certificate at DA close.
            Pending KPIs move with each completed step. WhatsApp alerts route to each station’s war room.
          </small>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className={styles.refresh} disabled={running || loading} onClick={() => void runNow()}>
            {running ? 'Evaluating…' : 'Run evaluation'}
          </button>
          <button type="button" className={styles.refresh} disabled={loading || running} onClick={() => void load()}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>
      <div className={styles.kpis} aria-label="EOD totals">
        <article><span>Cash sheet pending</span><strong className={totals.incomplete ? styles.bad : styles.good}>{totals.incomplete}</strong></article>
        <article><span>Missing on SCC</span><strong className={totals.missingScc ? styles.bad : styles.good}>{totals.missingScc}</strong></article>
        <article><span>In 1h grace</span><strong className={styles.active}>{totals.waitingGrace}</strong></article>
        <article><span>Driver validation pending</span><strong className={totals.driverValidationPending ? styles.warn : styles.good}>{totals.driverValidationPending}</strong></article>
        <article><span>Deposit & summary pending</span><strong className={totals.depositSummaryPending ? styles.warn : styles.good}>{totals.depositSummaryPending}</strong></article>
        <article><span>RTS pending</span><strong className={totals.rtsPending ? styles.warn : styles.good}>{totals.rtsPending}</strong></article>
        <article><span>Certificates sent</span><strong className={styles.neutral}>{totals.certificates}</strong></article>
      </div>
      <div className={styles.filters}>
        <CompactFilter label="Stations" values={codes} onChange={setCodes} options={facets.options('station', stations.map((s) => ({ value: s.stationCode, label: s.stationCode })))} />
        <CompactFilter label="Status" values={tone} onChange={setTone} options={facets.options('tone', (Object.keys(toneLabel) as ToneFilter[]).map((value) => ({ value, label: toneLabel[value] })))} />
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {!error && !stations.length && !loading && (
        <p className={styles.note}>No EOD evaluations yet for today. Click <strong>Run evaluation</strong> above or wait for the next 15-minute cron run.</p>
      )}
      {!!visible.length && (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Station</th>
                <th>Status</th>
                <th>Cash sheet</th>
                <th>Driver validation</th>
                <th>Deposit & summary</th>
                <th>Incomplete</th>
                <th>SCC miss</th>
                <th>RTS</th>
                <th>Certificate</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((station) => {
                const status = toneForCodEodStation(station);
                const selected = openId === station.locationId;
                return (
                  <tr
                    key={station.locationId}
                    className={selected ? styles.selectedRow : undefined}
                    onClick={() => setOpenId(selected ? null : station.locationId)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        setOpenId(selected ? null : station.locationId);
                      }
                    }}
                    tabIndex={0}
                    role="button"
                    aria-expanded={selected}
                    aria-label={`${station.stationCode} EOD details`}
                  >
                    <td><strong>{station.stationCode}</strong></td>
                    <td><span className={status === 'attention' ? styles.bad : status === 'waiting' ? styles.warn : status === 'clear' ? styles.good : styles.neutral}>{toneLabel[status]}</span></td>
                    <td>{cashSheetLabel(station)}</td>
                    <td>{driverValidationLabel(station)}</td>
                    <td>{depositSummaryLabel(station)}</td>
                    <td>{station.incomplete}</td>
                    <td>{station.missingScc}</td>
                    <td>{station.rtsComplete === true ? 'Clear' : station.rtsPending == null ? '—' : `${station.rtsPending} pending`}</td>
                    <td>{station.certificateSent ? 'Sent' : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {openStation && (
        <section className={styles.detail} aria-label={`${openStation.stationCode} detail`}>
          <div className={styles.detailHead}>
            <div>
              <strong>{openStation.stationCode}</strong>
              <small>
                Cash {openStation.cashSubmitted ? `submitted ${clock(openStation.cashSubmittedAt)}` : cashSheetLabel(openStation)}
                {' · '}
                Driver {openStation.driverCleared ? `cleared ${clock(openStation.driverClearedAt)}` : driverValidationLabel(openStation)}
                {' · '}
                Deposit {depositSummaryLabel(openStation)}
                {' · '}
                RTS {openStation.rtsComplete === true ? 'clear' : openStation.rtsPending == null ? 'unknown' : `${openStation.rtsPending} pending`}
              </small>
            </div>
            <button type="button" className={styles.closeDetail} onClick={() => setOpenId(null)}>Close</button>
          </div>
          <div className={styles.stageGrid}>
            <article><span>1 · Cash sheet</span><strong className={openStation.cashSubmitted ? styles.good : openStation.incomplete ? styles.bad : styles.warn}>{cashSheetLabel(openStation)}</strong></article>
            <article><span>2 · Driver validation</span><strong className={openStation.driverCleared ? styles.good : openStation.driverValidationPending ? styles.warn : styles.neutral}>{driverValidationLabel(openStation)}</strong></article>
            <article><span>3 · Deposit & summary</span><strong className={openStation.finalSubmitted ? styles.good : openStation.depositSummaryPending ? styles.warn : styles.neutral}>{depositSummaryLabel(openStation)}</strong></article>
            <article><span>Board RTS</span><strong className={openStation.rtsComplete ? styles.good : styles.warn}>{openStation.rtsComplete === true ? 'Clear' : openStation.rtsPending == null ? '—' : `${openStation.rtsPending} pending`}</strong></article>
          </div>
          <div className={styles.detailTableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>DA name</th>
                  <th>DA ID</th>
                  <th>COD due</th>
                  <th>OpsPulse</th>
                  <th>SCC</th>
                  <th>Route closed</th>
                  <th>Grace ends</th>
                </tr>
              </thead>
              <tbody>
                {(openStation.drivers || []).length ? (openStation.drivers || []).map((driver) => (
                  <tr key={`${openStation.locationId}-${driver.driverId}`}>
                    <td>{driver.driverName || '—'}</td>
                    <td>{driver.driverId || '—'}</td>
                    <td>{money(driver.expectedAmount)}</td>
                    <td>{driver.opsPulseLabel || (driver.opsPulseStatus === 'Missing' ? 'Pending' : (driver.opsPulseStatus || '—'))}</td>
                    <td>{driver.sccStatus || '—'}</td>
                    <td>{clock(driver.routeCompletedAt)}</td>
                    <td>{clock(driver.graceEndsAt)}</td>
                  </tr>
                )) : (
                  <tr><td colSpan={7}>No DA rows evaluated for this station yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {!loading && !error && stations.length > 0 && !visible.length && (
        <p className={styles.empty}>No stations match these filters.</p>
      )}
    </div>
  );
}
