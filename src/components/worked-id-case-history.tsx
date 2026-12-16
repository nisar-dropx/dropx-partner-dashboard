"use client";

import { useEffect, useState } from "react";
import type { CaseChange } from "@/lib/worked-id-case-history";
import { workedIdRequest } from "@/lib/worked-id-request";
import styles from "./worked-id-case-history.module.css";

type CaseRow = {
  workerId: string;
  stationId: string;
  date?: string;
  updatedAt?: string;
  version?: number;
};
const timestamp = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true,
});

export function WorkedIdCaseHistory({ rows, periodId, month }: {
  rows: CaseRow[];
  periodId?: string;
  month?: string;
}) {
  const [open, setOpen] = useState(false);
  const first = rows[0];
  if (!first) return null;
  const dates = [...new Set(rows.map(r => r.date).filter((d): d is string => !!d))].sort();
  const title = periodId ? "Period history" : dates.length > 1 ? "History · "+dates.length+" dates" : "History";
  return (
    <details className={styles.history} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>{title}</summary>
      {open && <HistoryRequest rows={rows} dates={dates} month={month} periodId={periodId} />}
    </details>
  );
}

function HistoryRequest({ rows, dates, month, periodId }: {
  rows: CaseRow[]; dates: string[]; month?: string; periodId?: string;
}) {
  const first = rows[0];
  const params = new URLSearchParams({
    mode: "history", worker: first.workerId, station: first.stationId,
    month: month || dates[0]?.slice(0, 7),
    ...(periodId ? { periodId } : { dates: dates.join(",") }),
  });
  const revision = rows.map(r => [r.version, r.updatedAt].join("/")).join(",");
  return <Timeline key={params.toString()+revision} url={"/api/provider-mapping/worked-id-review?"+params} />;
}

function Timeline({ url }: {url: string}) {
  const [changes, setChanges] = useState<CaseChange[] | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    workedIdRequest(url, {cache:"no-store",signal:controller.signal}).then(data=>{
      if (!Array.isArray(data.rows)) throw Error("Incomplete response. Please retry.");
      if (!controller.signal.aborted) setChanges(data.rows);
    }).catch(e=>{
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Unable to load history.");
    });
    return () => controller.abort();
  }, [url, attempt]);
  if (error) return <div role="alert">{error}{" "}
    <button type="button" className="button secondary compact" onClick={()=>{setError("");setAttempt(n=>n+1);}}>Retry</button>
  </div>;
  if (!changes) return <div role="status">Loading history…</div>;
  if (!changes.length) return <div role="status">No saved changes for these dates at your permitted stations.</div>;
  return (
    <ol aria-label="Case history, newest first" className={styles.timeline} tabIndex={0}>
      {changes.map((c,i)=>
        <li key={i}>
          <div className={styles.context}>{c.workDate} · {c.station}</div>
          <strong>{c.action}</strong>
          <div className={styles.by}>{c.actor} · <time dateTime={c.at}>{timestamp.format(new Date(c.at))} IST</time></div>
          {c.details.map((detail,j)=><div key={j}>{detail}</div>)}
          {c.note && <div className={styles.note}>{c.note}</div>}
        </li>
      )}
    </ol>
  );
}
