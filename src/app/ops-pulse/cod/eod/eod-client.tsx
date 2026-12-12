'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronRight, Search } from 'lucide-react';
import { facetRows } from '@/lib/dependent-filters';
import {
  summarizeCodEodNetworkTotals,
  toneForCodEodStation,
  type CodEodNetworkTotals,
} from '@/lib/ops-pulse/cod-eod-status-summary';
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

export type StationEod = {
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
  totalExpected?: number;
  totalCollected?: number;
  shortExcess?: number;
  cashEntryCount?: number;
  drivers?: DriverEod[];
};

type ToneFilter = 'attention' | 'waiting' | 'clear' | 'unavailable';
type SortKey = 'shortExcess' | 'totalExpected' | 'incomplete' | 'rtsPending' | 'stationCode';

const PAGE_SIZE = 12;

const toneLabel: Record<ToneFilter, string> = {
  attention: 'Needs action',
  waiting: 'In progress',
  clear: 'On track',
  unavailable: 'Not evaluated',
};

export function money(n: number) {
  return `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

export function moneyClass(n: number) {
  if (n < -0.009) return styles.bad;
  if (n > 0.009) return styles.warn;
  return styles.good;
}

export function shortExcessLabel(n: number) {
  if (n < -0.009) return `Short ${money(Math.abs(n))}`;
  if (n > 0.009) return `Excess ${money(n)}`;
  return money(0);
}

export function clock(value: string | null | undefined) {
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

export function cashSheetLabel(station: StationEod) {
  if (station.cashSubmitted) return 'Submitted';
  if (station.incomplete > 0) return 'Pending';
  if (station.waitingGrace > 0) return 'In grace';
  return 'Open';
}

export function driverValidationLabel(station: StationEod) {
  if (!station.cashSubmitted) return 'Locked';
  if (station.driverCleared) return station.driverCheckStatus || 'Cleared';
  return station.driverCheckStatus || 'Pending';
}

export function depositSummaryLabel(station: StationEod) {
  if (!station.cashSubmitted) return 'Locked';
  if (!station.driverCleared) return 'Locked';
  if (station.finalSubmitted) return 'Final submitted';
  if (station.depositSummaryPending) {
    const deposit = String(station.depositCheckStatus || '').trim();
    if (deposit === 'Passed' || deposit === 'Exception approved') return 'Awaiting final';
    return deposit || 'Pending';
  }
  return station.depositCheckStatus || 'Pending';
}

function emptyTotals(): CodEodNetworkTotals {
  return summarizeCodEodNetworkTotals([]);
}

export function CodEodClient({ locationIds }: { locationIds: string[] }) {
  const [stations, setStations] = useState<StationEod[]>([]);
  const [totals, setTotals] = useState<CodEodNetworkTotals>(emptyTotals);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [query, setQuery] = useState('');
  const [tone, setTone] = useState<string[]>([]);
  const [sortKey, setSortKey] = useState<SortKey>('shortExcess');
  const [page, setPage] = useState(1);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/ops-pulse/cod/eod-status', { cache: 'no-store', signal: AbortSignal.timeout(30000) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'EOD status unavailable');
      const rows = (body.stations as StationEod[]).filter((row) => locationIds.includes(row.locationId));
      setStations(rows);
      // Always recompute from the permission-filtered rows so location-scoped
      // viewers never inherit a broader network total from the API payload.
      setTotals(summarizeCodEodNetworkTotals(rows));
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

  const ranked = useMemo(
    () => stations.map((station) => ({
      ...station,
      tone: toneForCodEodStation(station),
      totalExpected: Number(station.totalExpected) || 0,
      totalCollected: Number(station.totalCollected) || 0,
      shortExcess: Number(station.shortExcess) || 0,
      rtsPending: station.rtsPending ?? 0,
    })),
    [stations],
  );

  const facets = useMemo(() => facetRows(
    ranked.map((station) => ({ station, tone: station.tone })),
    {
      tone: {
        selected: tone,
        values: (row) => row.tone,
      },
    },
  ), [ranked, tone]);

  const toneOptions = useMemo(() => {
    const available = new Set(facets.options('tone', (Object.keys(toneLabel) as ToneFilter[]).map((value) => ({
      value,
      label: toneLabel[value],
    }))).map((option) => option.value));
    return (Object.keys(toneLabel) as ToneFilter[])
      .filter((value) => available.has(value) || tone.includes(value))
      .map((value) => ({ value, label: toneLabel[value] }));
  }, [facets, tone]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    let rows = ranked;
    if (term) {
      rows = rows.filter((row) => row.stationCode.toLowerCase().includes(term));
    }
    if (tone.length) {
      rows = rows.filter((row) => tone.includes(row.tone));
    }
    rows = [...rows].sort((a, b) => {
      if (sortKey === 'stationCode') return a.stationCode.localeCompare(b.stationCode);
      if (sortKey === 'shortExcess') {
        const byAbs = Math.abs(b.shortExcess) - Math.abs(a.shortExcess);
        return byAbs || a.stationCode.localeCompare(b.stationCode);
      }
      if (sortKey === 'totalExpected') {
        const diff = b.totalExpected - a.totalExpected;
        return diff || a.stationCode.localeCompare(b.stationCode);
      }
      if (sortKey === 'incomplete') {
        const diff = b.incomplete - a.incomplete;
        return diff || a.stationCode.localeCompare(b.stationCode);
      }
      const diff = Number(b.rtsPending ?? 0) - Number(a.rtsPending ?? 0);
      return diff || a.stationCode.localeCompare(b.stationCode);
    });
    return rows;
  }, [ranked, query, tone, sortKey]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  useEffect(() => {
    setPage(1);
  }, [query, tone, sortKey]);

  // Keep page in range when the filtered set shrinks without a filter change
  // (e.g. refresh returns fewer stations).
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const visibleTotals = useMemo(
    () => summarizeCodEodNetworkTotals(filtered),
    [filtered],
  );

  // Prefer filtered money when search/status narrow the list; otherwise network totals.
  const moneyTotals = query.trim() || tone.length ? visibleTotals : totals;

  return (
    <div className={styles.root}>
      <div className={styles.toolbar}>
        <div>
          <strong>Live COD · EOD</strong>
          <small>Expected, collected, and short/excess for your stations. Open a station for DA detail.</small>
        </div>
        <div className={styles.toolbarActions}>
          <button type="button" className={styles.refresh} disabled={running || loading} onClick={() => void runNow()}>
            {running ? 'Evaluating…' : 'Run evaluation'}
          </button>
          <button type="button" className={styles.secondary} disabled={loading || running} onClick={() => void load()}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      <div className={styles.moneyKpis} aria-label="Live COD totals">
        <article>
          <span>Total expected</span>
          <strong>{money(moneyTotals.totalExpected)}</strong>
          <small>{moneyTotals.stationCount} station{moneyTotals.stationCount === 1 ? '' : 's'}</small>
        </article>
        <article>
          <span>Total collected</span>
          <strong>{money(moneyTotals.totalCollected)}</strong>
          <small>{moneyTotals.cashEntryCount} cash entr{moneyTotals.cashEntryCount === 1 ? 'y' : 'ies'}</small>
        </article>
        <article>
          <span>Short / excess</span>
          <strong className={moneyClass(moneyTotals.shortExcess)}>{shortExcessLabel(moneyTotals.shortExcess)}</strong>
          <small>Collected − expected</small>
        </article>
      </div>

      <div className={styles.stageKpis} aria-label="EOD stage totals">
        <article><span>Cash sheet pending</span><strong className={moneyTotals.incomplete ? styles.bad : styles.good}>{moneyTotals.incomplete}</strong></article>
        <article><span>Driver validation</span><strong className={moneyTotals.driverValidationPending ? styles.warn : styles.good}>{moneyTotals.driverValidationPending}</strong></article>
        <article><span>Deposit & summary</span><strong className={moneyTotals.depositSummaryPending ? styles.warn : styles.good}>{moneyTotals.depositSummaryPending}</strong></article>
        <article><span>RTS pending</span><strong className={moneyTotals.rtsPending ? styles.warn : styles.good}>{moneyTotals.rtsPending}</strong></article>
      </div>

      <div className={styles.filters}>
        <label className={styles.search}>
          <Search size={16} aria-hidden />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search station…"
            aria-label="Search station"
          />
        </label>
        <div className={styles.toneChips} role="group" aria-label="Status">
          {(Object.keys(toneLabel) as ToneFilter[]).map((value) => {
            const active = tone.includes(value);
            const available = toneOptions.some((option) => option.value === value);
            return (
              <button
                key={value}
                type="button"
                className={`${styles.chip} ${active ? styles.chipActive : ''}`}
                disabled={!available && !active}
                onClick={() => {
                  setTone((current) => (
                    current.includes(value)
                      ? current.filter((item) => item !== value)
                      : [...current, value]
                  ));
                }}
              >
                {toneLabel[value]}
              </button>
            );
          })}
          {tone.length ? (
            <button type="button" className={styles.chipClear} onClick={() => setTone([])}>Clear</button>
          ) : null}
        </div>
        <label>
          Sort
          <select
            value={sortKey}
            onChange={(event) => setSortKey(event.target.value as SortKey)}
            aria-label="Sort stations"
          >
            <option value="shortExcess">Short / excess</option>
            <option value="totalExpected">Expected</option>
            <option value="incomplete">Cash sheet pending</option>
            <option value="rtsPending">RTS pending</option>
            <option value="stationCode">Station</option>
          </select>
        </label>
        <span className={styles.filterMeta}>
          <strong>{filtered.length}</strong> of {stations.length} stations
        </span>
      </div>

      {error && <p className={styles.error} role="alert">{error}</p>}
      {!error && !stations.length && !loading && (
        <p className={styles.note}>
          No EOD evaluations yet for today. Click <strong>Run evaluation</strong> or wait for the next 15-minute cron run.
        </p>
      )}

      {!!pageRows.length && (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Station</th>
                <th>Status</th>
                <th>Expected</th>
                <th>Collected</th>
                <th>Short / excess</th>
                <th>Cash sheet</th>
                <th>Driver validation</th>
                <th>Deposit</th>
                <th>Incomplete</th>
                <th>RTS</th>
                <th aria-label="Open" />
              </tr>
            </thead>
            <tbody>
              {pageRows.map((station) => {
                const status = station.tone;
                return (
                  <tr key={station.locationId}>
                    <td>
                      <Link className={styles.stationLink} href={`/cod/eod/${encodeURIComponent(station.stationCode)}`}>
                        <strong>{station.stationCode}</strong>
                      </Link>
                    </td>
                    <td>
                      <span className={status === 'attention' ? styles.bad : status === 'waiting' ? styles.warn : status === 'clear' ? styles.good : styles.neutral}>
                        {toneLabel[status]}
                      </span>
                    </td>
                    <td>{money(station.totalExpected)}</td>
                    <td>{money(station.totalCollected)}</td>
                    <td><span className={moneyClass(station.shortExcess)}>{shortExcessLabel(station.shortExcess)}</span></td>
                    <td>{cashSheetLabel(station)}</td>
                    <td>{driverValidationLabel(station)}</td>
                    <td>{depositSummaryLabel(station)}</td>
                    <td>{station.incomplete}</td>
                    <td>{station.rtsComplete === true ? 'Clear' : station.rtsPending == null ? '—' : `${station.rtsPending} pending`}</td>
                    <td>
                      <Link className={styles.rowOpen} href={`/cod/eod/${encodeURIComponent(station.stationCode)}`} aria-label={`Open ${station.stationCode}`}>
                        <ChevronRight size={16} aria-hidden />
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {filtered.length > PAGE_SIZE ? (
        <div className={styles.pager}>
          <button type="button" className={styles.secondary} disabled={safePage <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))}>
            Previous
          </button>
          <span>Page {safePage} of {totalPages}</span>
          <button type="button" className={styles.secondary} disabled={safePage >= totalPages} onClick={() => setPage((current) => Math.min(totalPages, current + 1))}>
            Next
          </button>
        </div>
      ) : null}

      {!loading && !error && stations.length > 0 && !filtered.length && (
        <p className={styles.empty}>No stations match these filters.</p>
      )}
    </div>
  );
}
