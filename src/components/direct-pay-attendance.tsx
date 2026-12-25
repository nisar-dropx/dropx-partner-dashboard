"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { dateOffset, validRange, type AttendanceDay } from "@/lib/direct-pay-attendance";
import type { DirectPaymentAllocationRow } from "./direct-payment-allocation-worksheet";
import styles from "./direct-pay-attendance.module.css";

const time = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true });
const dateLabel = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
function punch(value: string | null, day: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return "—";
  const offset = (Date.parse(new Date(Date.parse(value) + 330 * 60000).toISOString().slice(0,10)) - Date.parse(day)) / 86400000;
  return <>{time.format(new Date(value))}{offset !== 0 && <sup title="Different calendar day">{offset > 0 ? "+" : ""}{offset}</sup>}</>;
}

export function DirectPayAttendance({person, audience, today, onClose}: {
  person: DirectPaymentAllocationRow; audience: "workforce" | "helpers"; today: string; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const month = today.slice(0,8) + "01";
  const [period, setPeriod] = useState("MTD");
  const [custom, setCustom] = useState({from: month, to: today});
  const [retry, setRetry] = useState(0);
  const range = period === "Custom" ? custom : {from: period === "MTD" ? month : dateOffset(today,-6), to: today};
  const {from, to} = range;
  const valid = validRange(from,to,today);
  const key = new URLSearchParams({audience,id:person.personId,from,to}).toString();
  const [result,setResult] = useState<{key:string;days?:AttendanceDay[];error?:string;unlinked?:boolean}>();
  const data = valid && result?.key === key ? result : undefined;

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (!valid) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/ops-pulse/direct-pay/attendance?" + key, {signal: controller.signal, cache: "no-store"});
        const body = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok || !Array.isArray(body.days)) throw Error();
        setResult({key,days:body.days,unlinked:body.unlinked});
      } catch {
        if (!controller.signal.aborted) setResult({key,error:"Unable to load attendance. Check your access or try again."});
      }
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  },[valid,key,retry]);

  const days = data?.days;
  const count = (status: string) => days?.filter(day => day.status === status).length;
  return createPortal(<dialog ref={dialog} className={styles.dialog} aria-labelledby="attendance-person"
    onCancel={onClose} onClick={e => {if (e.target === e.currentTarget) onClose();}}>
    <div className={styles.body}>
      <header>
        <div>
          <small>Attendance · {person.dropxId}</small>
          <h2 id="attendance-person">{person.fullName}</h2>
          <span>{person.stationLabel}</span>
        </div>
        <button type="button" onClick={onClose} aria-label="Close attendance"><X size={18}/></button>
      </header>
      <div className={styles.toolbar}>
        <div role="group" aria-label="Attendance period">
          {["MTD","Last 7 days","Custom"].map(p => <button type="button" key={p} aria-pressed={period === p}
            onClick={() => setPeriod(p)}>{p}</button>)}
        </div>
        <span>IST</span>
      </div>
      {period === "Custom" && <div className={styles.dates}>
        <label>From<input type="date" max={today} value={from} onChange={e => setCustom({...custom,from:e.target.value})}/></label>
        <label>To<input type="date" max={today} value={to} onChange={e => setCustom({...custom,to:e.target.value})}/></label>
      </div>}
      <div role="status" className={styles.summary}>
        {!valid ? "Choose up to 366 days ending today or earlier." :
          data?.error ? <>{data.error} <button type="button" onClick={() => {setResult(undefined);setRetry(r=>r+1);}}>Retry</button></> :
          !days ? "Loading attendance…" : data?.unlinked ? "No biometric ID linked for this period." :
          <><b>{days.length} {days.length === 1 ? "day" : "days"}</b><span>Present <b>{count("Present")}</b></span>
          <span>Absent <b>{count("Absent")}</b></span>
          {Boolean(count("Half day")) && <span>Half day <b>{count("Half day")}</b></span>}
          {Boolean(count("No record")) && <span>No record <b>{count("No record")}</b></span>}</>}
      </div>
      {days && <div className={styles.scroll} key={key} tabIndex={0} aria-label="Daily attendance">
        <table><thead><tr><th>Date</th><th>Punch in</th><th>Punch out</th><th>Status</th></tr></thead>
          <tbody>{days.map(day => <tr key={day.date}>
            <td><time dateTime={day.date}>{dateLabel.format(Date.parse(day.date))}{from.slice(0,4)!==to.slice(0,4) && " "+day.date.slice(0,4)}</time></td>
            <td>{punch(day.punchIn,day.date)}</td>
            <td>{day.punchIn && !day.punchOut ? <span className={styles.missing}>{day.date===today?"Pending":"Missing"}</span> : punch(day.punchOut,day.date)}</td>
            <td><span className={styles.pill} data-status={day.status}>{day.status}</span></td>
          </tr>)}</tbody>
        </table>
      </div>}
    </div>
  </dialog>,document.body);
}
