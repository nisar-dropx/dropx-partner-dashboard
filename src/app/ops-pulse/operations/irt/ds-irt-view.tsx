"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import {
  IRT_STALE_AFTER_MINUTES,
  snapshotAgeMinutes,
  summarizeIrtStore,
  type IrtTone
} from "@/lib/ops-pulse/irt-snapshot-core";
import type { IrtSnapshotPayload, IrtStoreRow } from "@/lib/ops-pulse/irt-snapshots";
import s from "./irt.module.css";

const REFRESH_MS = 60_000;

function count(n: number | null) {
  return n == null ? "—" : n.toLocaleString("en-IN");
}

function ageLabel(minutes: number | null) {
  if (minutes == null) return "no data";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const h = Math.floor(minutes / 60);
  return `${h}h ${String(minutes % 60).padStart(2, "0")}m ago`;
}

function Metric({ label, value, note, tone }: { label: string; value: string; note?: string; tone: IrtTone }) {
  return (
    <div className={`${s.metric} ${s[tone]}`}>
      <span>{label}</span>
      <strong>{value}</strong>
      {note ? <em>{note}</em> : null}
    </div>
  );
}

function StoreCard({ row, nowMs }: { row: IrtStoreRow; nowMs: number }) {
  const sum = summarizeIrtStore(row.data);
  const age = snapshotAgeMinutes(row.scrapedAt, nowMs);
  const stale = age == null || age > IRT_STALE_AFTER_MINUTES;
  const errors = Object.entries(row.data?.errors ?? {});
  return (
    <article className={s.card} aria-label={`IRT ${row.stationCode}`}>
      <div className={s.cardHead}>
        <div>
          <h3>{row.stationCode}</h3>
          <small>{[row.stationName, row.city].filter(Boolean).join(" · ")}</small>
        </div>
        <span className={`status-pill ${row.data ? (stale ? "warn" : "good") : "bad"}`}>
          {row.data ? (stale ? `Stale · ${ageLabel(age)}` : ageLabel(age)) : "No data"}
        </span>
      </div>
      {row.data ? (
        <>
          <div className={s.metrics}>
            <Metric
              label="Action needed"
              value={count(sum.pendingAcks)}
              note="pending high-value ACKs"
              tone={sum.pendingAcks == null ? "muted" : sum.pendingAcks > 0 ? "bad" : "good"}
            />
            <Metric
              label={`Stow today`}
              value={sum.stowPct == null ? "—" : `${sum.stowPct}%`}
              note={sum.stowReceived ? `${count(sum.stowStowed)} of ${count(sum.stowReceived)} units` : "no arrivals yet"}
              tone={sum.stowTone}
            />
            <Metric
              label="IOL over 7 days"
              value={count(sum.iolOver7)}
              note={sum.iolOver14 ? `${count(sum.iolOver14)} over 14 days` : "units on ground"}
              tone={sum.iolOver7 == null ? "muted" : sum.iolOver7 > 0 ? "bad" : "good"}
            />
            <Metric
              label="Recon issues"
              value={count(sum.reconIssues)}
              note={
                sum.reconIssues == null
                  ? "not loaded yet"
                  : `${sum.reconDate ?? "yesterday"}${sum.reconPending ? ` · ${sum.reconPending} pending` : ""}`
              }
              tone={sum.reconIssues == null ? "muted" : sum.reconIssues > 0 ? "warn" : "good"}
            />
          </div>
          <div className={s.foot}>
            {row.data.iol?.lastRefresh ? <span>IOL refreshed {String(row.data.iol.lastRefresh).slice(0, 16).replace("T", " ")} IST</span> : null}
            {errors.map(([part, msg]) => (
              <span key={part} className={s.errorLine}>
                {part}: {msg}
              </span>
            ))}
          </div>
        </>
      ) : (
        <p className={s.empty}>Waiting for the IRT worker to report this store.</p>
      )}
    </article>
  );
}

export function DsIrtView({ initial }: { initial: IrtSnapshotPayload }) {
  const [payload, setPayload] = useState(initial);
  const [nowMs, setNowMs] = useState(() => Date.parse(initial.generatedAt));
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const inFlight = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setPending(true);
    try {
      const res = await fetch("/api/irt/snapshot", { cache: "no-store", signal: controller.signal });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(String((body as { error?: string }).error ?? "IRT refresh failed"));
      setPayload(body as IrtSnapshotPayload);
      setError(null);
    } catch (err) {
      if ((err as { name?: string }).name === "AbortError") return;
      setError(err instanceof Error ? err.message : "IRT refresh failed");
    } finally {
      if (inFlight.current === controller) setPending(false);
    }
  }, []);

  useEffect(() => {
    const tick = setInterval(() => setNowMs(Date.now()), 30_000);
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, REFRESH_MS);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
      inFlight.current?.abort();
    };
  }, [refresh]);

  useEffect(() => {
    setNowMs(Date.now());
  }, [payload]);

  return (
    <div className={s.report}>
      <div className={s.toolbar}>
        <div className={s.title}>
          <h2>IRT · Inbound reconciliation</h2>
          <p>
            Live from the VM worker (the worker checks about once an hour). This page reloads every minute.
            {error ? <span className={s.errorLine}> {error}</span> : null}
          </p>
        </div>
        <button type="button" className={s.refresh} onClick={() => void refresh()} disabled={pending}>
          {pending ? <Loader2 size={14} aria-hidden /> : <RefreshCw size={14} aria-hidden />}
          Refresh
        </button>
      </div>
      {payload.stores.length ? (
        <div className={s.grid}>
          {payload.stores.map((row) => (
            <StoreCard key={row.stationCode} row={row} nowMs={nowMs} />
          ))}
        </div>
      ) : (
        <p className={s.empty}>No dark stores are in your access scope.</p>
      )}
    </div>
  );
}
