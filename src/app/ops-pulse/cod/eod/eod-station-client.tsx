'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Search } from 'lucide-react';
import { facetRows } from '@/lib/dependent-filters';
import { toneForCodEodStation } from '@/lib/ops-pulse/cod-eod-status-summary';
import {
  cashSheetLabel,
  clock,
  depositSummaryLabel,
  driverValidationLabel,
  money,
  moneyClass,
  shortExcessLabel,
  type StationEod,
} from './eod-client';
import styles from './eod.module.css';

const PAGE_SIZE = 20;

export function CodEodStationClient({
  stationCode,
  locationId,
}: {
  stationCode: string;
  locationId: string;
}) {
  const [station, setStation] = useState<StationEod | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [opsPulse, setOpsPulse] = useState<string[]>([]);
  const [scc, setScc] = useState<string[]>([]);
  const [page, setPage] = useState(1);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch(
        `/api/ops-pulse/cod/eod-status?station=${encodeURIComponent(stationCode)}`,
        { cache: 'no-store', signal: AbortSignal.timeout(30000) },
      );
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'EOD station status unavailable');
      const rows = (body.stations as StationEod[]).filter((row) => row.locationId === locationId);
      const next = rows[0] ?? null;
      setStation(next);
      // Empty shell (authorized, no evaluation/cash yet) is valid — not an error.
      if (!next) setError('No EOD data for this station today yet.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'EOD station status unavailable');
    } finally {
      setLoading(false);
    }
  }, [locationId, stationCode]);

  useEffect(() => { void load(); }, [load]);

  const drivers = station?.drivers ?? [];

  const facets = useMemo(() => facetRows(
    drivers.map((driver) => ({
      driver,
      opsPulse: String(driver.opsPulseLabel || driver.opsPulseStatus || '—'),
      scc: String(driver.sccStatus || '—'),
    })),
    {
      opsPulse: { selected: opsPulse, values: (row) => row.opsPulse },
      scc: { selected: scc, values: (row) => row.scc },
    },
  ), [drivers, opsPulse, scc]);

  const opsPulseOptions = useMemo(() => {
    const values = [...new Set(drivers.map((row) => String(row.opsPulseLabel || row.opsPulseStatus || '—')))]
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
    return facets.options('opsPulse', values.map((value) => ({ value, label: value })));
  }, [drivers, facets]);

  const sccOptions = useMemo(() => {
    const values = [...new Set(drivers.map((row) => String(row.sccStatus || '—')))]
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
    return facets.options('scc', values.map((value) => ({ value, label: value })));
  }, [drivers, facets]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return drivers.filter((driver) => {
      const ops = String(driver.opsPulseLabel || driver.opsPulseStatus || '—');
      const sccStatus = String(driver.sccStatus || '—');
      if (opsPulse.length && !opsPulse.includes(ops)) return false;
      if (scc.length && !scc.includes(sccStatus)) return false;
      if (!term) return true;
      return [
        driver.driverName,
        driver.driverId,
        ops,
        sccStatus,
      ].some((value) => String(value || '').toLowerCase().includes(term));
    });
  }, [drivers, query, opsPulse, scc]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  useEffect(() => {
    setPage(1);
  }, [query, opsPulse, scc]);

  const status = station ? toneForCodEodStation(station) : 'unavailable';
  const expected = Number(station?.totalExpected) || 0;
  const collected = Number(station?.totalCollected) || 0;
  const shortExcess = Number(station?.shortExcess) || 0;

  return (
    <div className={styles.root}>
      <div className={styles.toolbar}>
        <div>
          <Link className={styles.backLink} href="/cod/eod">
            <ArrowLeft size={14} aria-hidden /> Back to EOD network
          </Link>
          <strong style={{ display: 'block', marginTop: 8 }}>{stationCode}</strong>
          <small>
            {station
              ? `${status === 'attention' ? 'Needs action' : status === 'waiting' ? 'In progress' : status === 'clear' ? 'On track' : 'Not evaluated'} · last evaluated ${clock(station.lastEvaluatedAt)}`
              : loading ? 'Loading…' : 'No evaluation yet'}
          </small>
        </div>
        <button type="button" className={styles.secondary} disabled={loading} onClick={() => void load()}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <div className={styles.moneyKpis} aria-label="Station COD totals">
        <article>
          <span>Total expected</span>
          <strong>{money(expected)}</strong>
          <small>{Number(station?.cashEntryCount) || 0} cash entr{(Number(station?.cashEntryCount) || 0) === 1 ? 'y' : 'ies'}</small>
        </article>
        <article>
          <span>Total collected</span>
          <strong>{money(collected)}</strong>
          <small>Saved on cash sheet</small>
        </article>
        <article>
          <span>Short / excess</span>
          <strong className={moneyClass(shortExcess)}>{shortExcessLabel(shortExcess)}</strong>
          <small>Collected − expected</small>
        </article>
      </div>

      {station ? (
        <div className={styles.stageGrid} aria-label="Station stages">
          <article>
            <span>1 · Cash sheet</span>
            <strong className={station.cashSubmitted ? styles.good : station.incomplete ? styles.bad : styles.warn}>
              {cashSheetLabel(station)}
            </strong>
          </article>
          <article>
            <span>2 · Driver validation</span>
            <strong className={station.driverCleared ? styles.good : station.driverValidationPending ? styles.warn : styles.neutral}>
              {driverValidationLabel(station)}
            </strong>
          </article>
          <article>
            <span>3 · Deposit & summary</span>
            <strong className={station.finalSubmitted ? styles.good : station.depositSummaryPending ? styles.warn : styles.neutral}>
              {depositSummaryLabel(station)}
            </strong>
          </article>
          <article>
            <span>Board RTS</span>
            <strong className={station.rtsComplete ? styles.good : styles.warn}>
              {station.rtsComplete === true ? 'Clear' : station.rtsPending == null ? '—' : `${station.rtsPending} pending`}
            </strong>
          </article>
        </div>
      ) : null}

      {error ? <p className={styles.error} role="alert">{error}</p> : null}

      <div className={styles.filters}>
        <label className={styles.search}>
          <Search size={16} aria-hidden />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search DA name or ID…"
            aria-label="Search DA"
          />
        </label>
        <label>
          OpsPulse
          <select
            value={opsPulse[0] ?? ''}
            onChange={(event) => setOpsPulse(event.target.value ? [event.target.value] : [])}
          >
            <option value="">All</option>
            {opsPulseOptions.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
            {opsPulse[0] && !opsPulseOptions.some((option) => option.value === opsPulse[0]) ? (
              <option value={opsPulse[0]}>{opsPulse[0]}</option>
            ) : null}
          </select>
        </label>
        <label>
          SCC
          <select
            value={scc[0] ?? ''}
            onChange={(event) => setScc(event.target.value ? [event.target.value] : [])}
          >
            <option value="">All</option>
            {sccOptions.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
            {scc[0] && !sccOptions.some((option) => option.value === scc[0]) ? (
              <option value={scc[0]}>{scc[0]}</option>
            ) : null}
          </select>
        </label>
        <span className={styles.filterMeta}>
          <strong>{filtered.length}</strong> of {drivers.length} DAs
        </span>
      </div>

      <div className={styles.tableWrap}>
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
            {pageRows.length ? pageRows.map((driver) => (
              <tr key={`${locationId}-${driver.driverId}`}>
                <td>{driver.driverName || '—'}</td>
                <td>{driver.driverId || '—'}</td>
                <td>{money(driver.expectedAmount)}</td>
                <td>{driver.opsPulseLabel || (driver.opsPulseStatus === 'Missing' ? 'Pending' : (driver.opsPulseStatus || '—'))}</td>
                <td>{driver.sccStatus || '—'}</td>
                <td>{clock(driver.routeCompletedAt)}</td>
                <td>{clock(driver.graceEndsAt)}</td>
              </tr>
            )) : (
              <tr>
                <td className={styles.empty} colSpan={7}>
                  {loading ? 'Loading DA rows…' : 'No DA rows match these filters.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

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
    </div>
  );
}
