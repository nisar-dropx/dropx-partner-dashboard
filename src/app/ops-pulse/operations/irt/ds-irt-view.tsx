"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import {
  IRT_STALE_AFTER_MINUTES,
  snapshotAgeMinutes,
  summarizeIrtStore,
  type IrtShipmentCounts,
  type IrtSnapshotData,
  type IrtSummaryDay,
  type IrtTone
} from "@/lib/ops-pulse/irt-snapshot-core";
import type { IrtSnapshotPayload, IrtStoreRow } from "@/lib/ops-pulse/irt-snapshots";
import s from "./irt.module.css";

const REFRESH_MS = 60_000;

const STATUS_LABEL: Record<string, string> = {
  clean: "Clean",
  recon_reason: "Needs reason",
  need_ack: "Needs ACK",
  recon_pending: "Recon pending",
  reconciled_shortage: "Reconciled short",
  stale: "Stale"
};

const IOL_COL_ORDER = ["< 2 days", "0-1 days", "0-2 days", "1-2 days", "2-7 days", "7-14 days", "> 14 days", "Total"];

function count(n: number | null | undefined) {
  if (n == null || Number.isNaN(Number(n))) return "—";
  return Number(n).toLocaleString("en-IN");
}

function pctLabel(n: number | null | undefined) {
  if (n == null || Number.isNaN(Number(n))) return "—";
  return `${Number(n)}%`;
}

function ageLabel(minutes: number | null) {
  if (minutes == null) return "No data";
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const h = Math.floor(minutes / 60);
  return `${h}h ${String(minutes % 60).padStart(2, "0")}m ago`;
}

function dayLabel(iso: string) {
  const d = new Date(`${iso}T00:00:00Z`);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
}

function clockLabel(raw: string | null | undefined) {
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return raw.replace("T", " ").slice(0, 16);
  return new Date(ms).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "Asia/Kolkata"
  });
}

function sortedDates(keys: string[]) {
  return [...keys].filter(Boolean).sort();
}

function toneClass(tone: IrtTone) {
  return s[tone] ?? "";
}

function stowPct(received: number, stowed: number) {
  if (received <= 0) return null;
  return Math.round((stowed / received) * 1000) / 10;
}

function summaryPending(day: IrtSummaryDay) {
  return Math.max(0, (day.received ?? 0) - (day.stow ?? 0) - (day.dmg ?? 0) - (day.short ?? 0) - (day.tsr ?? 0));
}

function iolColumns(data: IrtSnapshotData) {
  const found = new Set<string>();
  for (const row of data.iol?.rows ?? []) {
    for (const key of Object.keys(row.cells ?? {})) found.add(key);
  }
  const known = IOL_COL_ORDER.filter((c) => found.has(c));
  const rest = [...found].filter((c) => !IOL_COL_ORDER.includes(c)).sort();
  return [...known, ...rest];
}

function partLabel(part: string) {
  return { alerts: "ACKs", summary: "Daily summary", shipments: "Shipments", iol: "IOL" }[part] ?? part;
}

export function DsIrtView({ initial }: { initial: IrtSnapshotPayload }) {
  const [payload, setPayload] = useState(initial);
  const [nowMs, setNowMs] = useState(() => Date.parse(initial.generatedAt));
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  const detailRef = useRef<HTMLElement | null>(null);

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

  const stores = payload.stores;
  const live = useMemo(() => stores.filter((row) => row.data), [stores]);
  const waiting = useMemo(() => stores.filter((row) => !row.data), [stores]);
  const current = stores.find((row) => row.stationCode === selected) ?? live[0] ?? stores[0] ?? null;

  const totals = useMemo(() => {
    let acks = 0;
    let ackStores = 0;
    let iol = 0;
    let iolStores = 0;
    let recon = 0;
    let reconStores = 0;
    let pendingUnits = 0;
    for (const row of live) {
      const sum = summarizeIrtStore(row.data);
      if (sum.pendingAcks != null) {
        acks += sum.pendingAcks;
        ackStores += 1;
      }
      if (sum.iolOver7 != null) {
        iol += sum.iolOver7;
        iolStores += 1;
      }
      if (sum.reconIssues != null) {
        recon += sum.reconIssues;
        reconStores += 1;
      }
      const today = row.data?.istDate;
      const stow = today ? row.data?.stowByDate?.[today] : undefined;
      if (stow) pendingUnits += stow.pending ?? 0;
    }
    return { acks, ackStores, iol, iolStores, recon, reconStores, pendingUnits };
  }, [live]);

  function openStore(code: string) {
    setSelected(code);
    if (window.matchMedia("(max-width: 900px)").matches) {
      requestAnimationFrame(() => detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    }
  }

  return (
    <div className={s.report}>
      <div className={s.toolbar}>
        <p className={s.lede}>
          {live.length} of {stores.length} stores reporting. Open a store for the shipment lines, daily totals, recon split and ageing already saved from IRT.
          {error ? <span className={s.errorLine}> {error}</span> : null}
        </p>
        <button type="button" className={s.refresh} onClick={() => void refresh()} disabled={pending}>
          {pending ? <Loader2 size={14} aria-hidden /> : <RefreshCw size={14} aria-hidden />}
          Refresh
        </button>
      </div>

      {stores.length ? (
        <>
          <div className={s.totals}>
            <Total label="Pending ACKs" value={totals.ackStores ? count(totals.acks) : "—"} note="high-value, all stores" />
            <Total label="Still to stow today" value={count(totals.pendingUnits)} note="units past receive, not stowed" />
            <Total label="IOL over 7 days" value={totals.iolStores ? count(totals.iol) : "—"} note="units on ground" />
            <Total label="Recon issues" value={totals.reconStores ? count(totals.recon) : "—"} note="yesterday, all stores" />
          </div>
          <div className={s.layout}>
            <div className={s.rail} aria-label="Dark stores">
              {live.map((row) => (
                <StoreButton key={row.stationCode} row={row} nowMs={nowMs} active={current?.stationCode === row.stationCode} onOpen={openStore} />
              ))}
              {waiting.length ? (
                <div className={s.waiting}>
                  <span>Not reporting yet</span>
                  {waiting.map((row) => (
                    <button
                      key={row.stationCode}
                      type="button"
                      className={current?.stationCode === row.stationCode ? s.waitingOn : undefined}
                      onClick={() => openStore(row.stationCode)}
                    >
                      {row.stationCode}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <section ref={detailRef} className={s.detail} aria-live="polite">
              {current ? <StoreDetail row={current} nowMs={nowMs} /> : <p className={s.empty}>No dark stores are in your access scope.</p>}
            </section>
          </div>
        </>
      ) : (
        <p className={s.empty}>No dark stores are in your access scope.</p>
      )}
    </div>
  );
}

function Total({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className={s.total}>
      <span>{label}</span>
      <strong>{value}</strong>
      <em>{note}</em>
    </div>
  );
}

function StoreButton({
  row,
  nowMs,
  active,
  onOpen
}: {
  row: IrtStoreRow;
  nowMs: number;
  active: boolean;
  onOpen: (code: string) => void;
}) {
  const sum = summarizeIrtStore(row.data);
  const age = snapshotAgeMinutes(row.scrapedAt, nowMs);
  const stale = age == null || age > IRT_STALE_AFTER_MINUTES;
  const today = row.data?.istDate;
  const pendingUnits = today ? row.data?.stowByDate?.[today]?.pending : undefined;
  return (
    <button
      type="button"
      aria-pressed={active}
      className={active ? `${s.store} ${s.storeOn}` : s.store}
      onClick={() => onOpen(row.stationCode)}
    >
      <span className={s.storeTop}>
        <strong>{row.stationCode}</strong>
        <em className={stale ? s.stale : undefined}>{ageLabel(age)}</em>
      </span>
      <span className={s.storeMeta}>{[row.stationName, row.city].filter(Boolean).join(" · ")}</span>
      <span className={s.storeStats}>
        <b className={toneClass(sum.pendingAcks == null ? "muted" : sum.pendingAcks > 0 ? "bad" : "good")}>{count(sum.pendingAcks)} ACK</b>
        <b className={toneClass(sum.stowTone)}>{sum.stowPct == null ? "—" : `${sum.stowPct}% stow`}</b>
        <b>{pendingUnits == null ? "—" : `${count(pendingUnits)} left`}</b>
      </span>
    </button>
  );
}

function StoreDetail({ row, nowMs }: { row: IrtStoreRow; nowMs: number }) {
  const data = row.data;
  const sum = summarizeIrtStore(data);
  const age = snapshotAgeMinutes(row.scrapedAt, nowMs);
  const stale = age == null || age > IRT_STALE_AFTER_MINUTES;
  if (!data) {
    return (
      <div className={s.detailBody}>
        <header className={s.detailHead}>
          <div>
            <h2>{row.stationCode}</h2>
            <p>{[row.stationName, row.city].filter(Boolean).join(" · ")}</p>
          </div>
          <span className="status-pill bad">No data</span>
        </header>
        <p className={s.empty}>Waiting for the IRT worker to report this store.</p>
      </div>
    );
  }

  const acks = data.alerts?.pendingAcks;
  const todayStow = data.istDate ? data.stowByDate?.[data.istDate] : undefined;
  const stowDates = sortedDates(Object.keys(data.stowByDate ?? {}));
  const reconDates = sortedDates(Object.keys(data.shipmentCounts ?? {}));
  const summaryDays = [...(data.summary ?? [])].sort((a, b) => a.date.localeCompare(b.date));
  const rows = [...(data.shipmentRows ?? [])].sort(
    (a, b) => (b.pending ?? 0) - (a.pending ?? 0) || String(a.refId ?? "").localeCompare(String(b.refId ?? ""))
  );
  const listedShipments = Object.values(data.stowByDate ?? {}).reduce((n, d) => n + (d.shipments ?? 0), 0);
  const shipmentHint =
    data.shipmentsComplete === false
      ? "This list is incomplete. A shipment call failed, so nothing was treated as all-clear."
      : rows.length && rows.length < listedShipments
        ? `Showing ${count(rows.length)} of ${count(listedShipments)} shipments, most units still to stow first.`
        : "Yesterday and today. Sorted by units still to stow.";
  const iolCols = iolColumns(data);
  const iolRows = [...(data.iol?.rows ?? [])].sort((a, b) => (a.name === "Grand Total" ? 1 : b.name === "Grand Total" ? -1 : a.name.localeCompare(b.name)));
  const items = data.alerts?.items ?? [];
  const errors = Object.entries(data.errors ?? {});
  const parts = Object.entries(data.partsUpdatedAt ?? {}).sort(([a], [b]) => a.localeCompare(b));

  return (
    <div className={s.detailBody}>
      <header className={s.detailHead}>
        <div>
          <h2>{row.stationCode}</h2>
          <p>
            {[row.stationName, row.city].filter(Boolean).join(" · ")}
            {data.istDate ? ` · IRT day ${dayLabel(data.istDate)}` : ""}
          </p>
        </div>
        <span className={`status-pill ${stale ? "warn" : "good"}`}>{ageLabel(age)}</span>
      </header>

      {errors.length ? (
        <ul className={s.errors}>
          {errors.map(([part, msg]) => (
            <li key={part}>
              <strong>{partLabel(part)}.</strong> {msg}
            </li>
          ))}
        </ul>
      ) : null}

      <div className={s.strip}>
        <Strip
          label="Pending ACKs"
          value={count(sum.pendingAcks)}
          note={acks ? `${count(acks.dmg)} damage · ${count(acks.short)} short · ${count(acks.iog)} IOG` : "not loaded yet"}
          tone={sum.pendingAcks == null ? "muted" : sum.pendingAcks > 0 ? "bad" : "good"}
        />
        <Strip
          label="Stow today"
          value={pctLabel(sum.stowPct)}
          note={sum.stowReceived ? `${count(sum.stowStowed)} stowed of ${count(sum.stowReceived)}` : "no arrivals yet"}
          tone={sum.stowTone}
        />
        <Strip
          label="Still to stow"
          value={todayStow ? count(todayStow.pending) : "—"}
          note={todayStow ? `${count(todayStow.shipments)} shipments received today` : "shipment lines not in this read"}
          tone={!todayStow ? "muted" : todayStow.pending > 0 ? "bad" : "good"}
        />
        <Strip
          label="IOL over 7 days"
          value={count(sum.iolOver7)}
          note={sum.iolOver14 ? `${count(sum.iolOver14)} over 14 days` : data.iol ? "units on ground" : "not loaded yet"}
          tone={sum.iolOver7 == null ? "muted" : sum.iolOver7 > 0 ? "bad" : "good"}
        />
        <Strip
          label="Recon issues"
          value={count(sum.reconIssues)}
          note={sum.reconIssues == null ? "not loaded yet" : `${dayLabel(sum.reconDate ?? "")}${sum.reconPending ? ` · ${count(sum.reconPending)} pending` : ""}`}
          tone={sum.reconIssues == null ? "muted" : sum.reconIssues > 0 ? "warn" : "good"}
        />
      </div>

      <Block title="Stow by receive date" hint="From the shipment list. Pending is units received and not yet stowed, damaged, short or TSR.">
        {stowDates.length ? (
          <div className={s.scroll}>
            <table className={s.gridTable}>
              <thead>
                <tr>
                  <th>Receive date</th>
                  <th>Shipments</th>
                  <th>Received</th>
                  <th>Stowed</th>
                  <th>Pending</th>
                  <th>Stow %</th>
                </tr>
              </thead>
              <tbody>
                {stowDates.map((date) => {
                  const day = data.stowByDate?.[date];
                  if (!day) return null;
                  const pct = stowPct(day.received, day.stow);
                  return (
                    <tr key={date}>
                      <td>{dayLabel(date)}{date === data.istDate ? " · today" : ""}</td>
                      <td className={s.num}>{count(day.shipments)}</td>
                      <td className={s.num}>{count(day.received)}</td>
                      <td className={s.num}>{count(day.stow)}</td>
                      <td className={`${s.num} ${day.pending > 0 ? s.hot : ""}`}>{count(day.pending)}</td>
                      <td className={s.num}>{pctLabel(pct)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className={s.missing}>No stow totals in this snapshot.</p>
        )}
      </Block>

      <Block title="Shipments" hint={shipmentHint}>
        {rows.length ? (
          <div className={s.scroll}>
            <table className={s.gridTable}>
              <thead>
                <tr>
                  <th>Shipment</th>
                  <th>From</th>
                  <th>Received</th>
                  <th>Units</th>
                  <th>Stowed</th>
                  <th>Pending</th>
                  <th>Dmg</th>
                  <th>Short</th>
                  <th>Recon</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((line, i) => (
                  <tr key={line.refId ?? `${line.fc}-${i}`}>
                    <td className={s.ref}>{line.refId || "—"}</td>
                    <td>{line.fc || "—"}</td>
                    <td>{line.receivedOn ? String(line.receivedOn).replace("T", " ").slice(0, 16) : dayLabel(line.receivedDate ?? "")}</td>
                    <td className={s.num}>{count(line.received)}</td>
                    <td className={s.num}>{count(line.stow)}</td>
                    <td className={`${s.num} ${(line.pending ?? 0) > 0 ? s.hot : ""}`}>{count(line.pending)}</td>
                    <td className={s.num}>{count(line.dmg)}</td>
                    <td className={s.num}>{count(line.short)}</td>
                    <td className={s.num}>{line.reconPct == null ? "—" : `${line.reconPct}%`}</td>
                    <td>{STATUS_LABEL[line.status ?? ""] ?? line.status ?? "—"}{line.needsReason ? " · reason" : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className={s.missing}>
            Shipment lines are not in this snapshot yet. Stow and recon totals above are already saved. Lines appear after the next worker post that loads shipments.
          </p>
        )}
      </Block>

      <Block title="Recon by receive date" hint={data.reconThreshold != null ? `A shipment needs a reason when recon is at or below ${data.reconThreshold}% and none is filed.` : "Counts from the shipment list."}>
        {reconDates.length ? (
          <div className={s.scroll}>
            <table className={s.gridTable}>
              <thead>
                <tr>
                  <th>Receive date</th>
                  <th>Shipments</th>
                  <th>Clean</th>
                  <th>Need reason</th>
                  <th>Shortage</th>
                  <th>Need ACK</th>
                  <th>Pending</th>
                  <th>Stale</th>
                </tr>
              </thead>
              <tbody>
                {reconDates.map((date) => {
                  const c = data.shipmentCounts?.[date];
                  if (!c) return null;
                  return <ReconRow key={date} date={date} today={data.istDate} counts={c} />;
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className={s.missing}>Recon counts are not in this snapshot. They are omitted when the recon records or threshold call failed.</p>
        )}
      </Block>

      <Block title="Daily store summary" hint="IRT store summary for the last 7 receive dates, including damage, short, TSR, overage and IOG.">
        {summaryDays.length ? (
          <div className={s.scroll}>
            <table className={s.gridTable}>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Shipments</th>
                  <th>Received</th>
                  <th>Stow</th>
                  <th>Pending</th>
                  <th>Dmg</th>
                  <th>Short</th>
                  <th>TSR</th>
                  <th>Overage</th>
                  <th>IOG</th>
                  <th>Reconciled</th>
                  <th>In progress</th>
                  <th>Overdue</th>
                  <th>ACK pending</th>
                </tr>
              </thead>
              <tbody>
                {summaryDays.map((day) => (
                  <tr key={day.date}>
                    <td>{dayLabel(day.date)}</td>
                    <td className={s.num}>{count(day.shipments)}</td>
                    <td className={s.num}>{count(day.received)}</td>
                    <td className={s.num}>{count(day.stow)}</td>
                    <td className={`${s.num} ${summaryPending(day) > 0 ? s.hot : ""}`}>{count(summaryPending(day))}</td>
                    <td className={s.num}>{count(day.dmg)}</td>
                    <td className={s.num}>{count(day.short)}</td>
                    <td className={s.num}>{count(day.tsr)}</td>
                    <td className={s.num}>{count(day.overage)}</td>
                    <td className={s.num}>{count(day.iog)}</td>
                    <td className={s.num}>{count(day.reconciled)}</td>
                    <td className={s.num}>{count(day.inProgress)}</td>
                    <td className={s.num}>{count(day.overdue)}</td>
                    <td className={s.num}>{count(day.ackPending)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className={s.missing}>Daily summary is not in this snapshot.</p>
        )}
      </Block>

      <Block title="Inventory on ground" hint={data.iol?.lastRefresh ? `IRT refreshed ${clockLabel(data.iol.lastRefresh) ?? data.iol.lastRefresh}.` : undefined}>
        {iolRows.length && iolCols.length ? (
          <div className={s.scroll}>
            <table className={s.gridTable}>
              <thead>
                <tr>
                  <th>Location</th>
                  {iolCols.map((col) => (
                    <th key={col}>{col}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {iolRows.map((line) => (
                  <tr key={line.name} className={line.name === "Grand Total" ? s.totalRow : undefined}>
                    <td>{line.name}</td>
                    {iolCols.map((col) => (
                      <td key={col} className={s.num}>{count(line.cells?.[col] ?? 0)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className={s.missing}>IOL ageing is not in this snapshot.</p>
        )}
      </Block>

      {items.length ? (
        <Block title="Alert items">
          <ul className={s.alerts}>
            {items.map((item, i) => (
              <li key={`${item.title ?? "alert"}-${i}`}>
                <strong>{item.title || item.type || "Alert"}</strong>
                {item.severity ? <em>{item.severity}</em> : null}
                {item.desc ? <span>{item.desc}</span> : null}
              </li>
            ))}
          </ul>
        </Block>
      ) : null}

      {parts.length ? (
        <p className={s.parts}>
          {parts.map(([part, at]) => `${partLabel(part)} ${clockLabel(at) ?? at}`).join(" · ")}
        </p>
      ) : null}
    </div>
  );
}

function Strip({ label, value, note, tone }: { label: string; value: string; note: string; tone: IrtTone }) {
  return (
    <div className={s.stripItem}>
      <span>{label}</span>
      <strong className={toneClass(tone)}>{value}</strong>
      <em>{note}</em>
    </div>
  );
}

function Block({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className={s.block}>
      <header>
        <h3>{title}</h3>
        {hint ? <p>{hint}</p> : null}
      </header>
      {children}
    </section>
  );
}

function ReconRow({ date, today, counts }: { date: string; today?: string; counts: IrtShipmentCounts }) {
  return (
    <tr>
      <td>{dayLabel(date)}{date === today ? " · today" : ""}</td>
      <td className={s.num}>{count(counts.total)}</td>
      <td className={s.num}>{count(counts.clean)}</td>
      <td className={s.num}>{count(counts.needReason)}</td>
      <td className={s.num}>{count(counts.reconciledShortage)}</td>
      <td className={s.num}>{count(counts.needAck)}</td>
      <td className={s.num}>{count(counts.reconPending)}</td>
      <td className={s.num}>{count(counts.stale)}</td>
    </tr>
  );
}
