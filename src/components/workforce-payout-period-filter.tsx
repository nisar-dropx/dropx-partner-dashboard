"use client";

import { useState, useTransition, type FormEvent } from "react";
import { usePathname, useRouter } from "next/navigation";
import { validPayoutSelectionPeriod, payoutSelectionMonthEnd, PAYOUT_SELECTION_PERIOD_ERROR } from "@/lib/payout-publication-period";

type PayoutPeriodMode = "monthly" | "daily" | "range";

type WorkforcePayoutPeriodFilterProps = {
  title: string;
  audience?: "workforce" | "helpers";
  mode: PayoutPeriodMode;
  month: string;
  day: string;
  from: string;
  to: string;
};

export function WorkforcePayoutPeriodFilter({ title, audience = "workforce", mode: initialMode, month, day, from, to }: WorkforcePayoutPeriodFilterProps) {
  const router=useRouter(),pathname=usePathname();
  const [pending,startTransition]=useTransition();
  const [mode, setMode] = useState<PayoutPeriodMode>(initialMode);
  const [selectedMonth, setSelectedMonth] = useState(month);
  const [selectedDay, setSelectedDay] = useState(day);
  const [selectedFrom, setSelectedFrom] = useState(from);
  const [selectedTo, setSelectedTo] = useState(to);
  const invalidRange = mode === "range" && !validPayoutSelectionPeriod(selectedFrom, selectedTo);

  function applyPeriod(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();if(pending)return;
    const query=new URLSearchParams();
    new FormData(event.currentTarget).forEach((value,key)=>query.set(key,String(value)));
    if (mode === "monthly") {
      const monthFrom = /^\d{4}-\d{2}$/.test(selectedMonth) ? `${selectedMonth}-01` : "";
      const monthTo = monthFrom ? payoutSelectionMonthEnd(monthFrom) : undefined;
      if (!monthTo) return;
      query.set("from", monthFrom);
      query.set("to", monthTo);
    }
    if (mode === "range" && !validPayoutSelectionPeriod(query.get("from") ?? "", query.get("to") ?? "")) return;
    const target=`${pathname}?${query}`;
    startTransition(()=>{
      if(target===window.location.pathname+window.location.search)router.refresh();
      else router.push(target);
    });
  }
  return <>
    <div className="panel-head payout-period-head">
      <h2>{title}</h2>
      <form className="payout-period-filter" method="get" onSubmit={applyPeriod} aria-busy={pending}>
        <input name="audience" type="hidden" value={audience} />
        <label>
          View by
          <select className="field" name="period" value={mode} onChange={(event) => setMode(event.target.value as PayoutPeriodMode)}>
            <option value="monthly">Month</option>
            <option value="daily">Single day</option>
            <option value="range">Date range</option>
          </select>
        </label>
        {mode === "monthly" ? <label>
          Month
          <input className="field" type="month" name="month" value={selectedMonth} onChange={(event) => setSelectedMonth(event.target.value)} />
        </label> : null}
        {mode === "daily" ? <label>
          Day
          <input className="field" type="date" name="day" value={selectedDay} onChange={(event) => setSelectedDay(event.target.value)} />
        </label> : null}
        {mode === "range" ? <>
          <label>
            From
            <input className="field" type="date" name="from" required value={selectedFrom} onChange={(event) => setSelectedFrom(event.target.value)} />
          </label>
          <label>
            To
            <input className="field" type="date" name="to" required min={selectedFrom || undefined} max={payoutSelectionMonthEnd(selectedFrom)} value={selectedTo} onChange={(event) => setSelectedTo(event.target.value)} />
          </label>
        </> : null}
        {mode !== "monthly" ? <input type="hidden" name="month" value={selectedMonth} /> : null}
        {mode !== "daily" ? <input type="hidden" name="day" value={selectedDay} /> : null}
        {mode !== "range" ? <><input type="hidden" name="from" value={selectedFrom} /><input type="hidden" name="to" value={selectedTo} /></> : null}
        <button className="button secondary" type="submit" disabled={pending || invalidRange}>{pending?'Loading payout…':'Apply period'}</button>
      </form>
    </div>
    {invalidRange ? <p className="payout-inline-message error" role="alert">{PAYOUT_SELECTION_PERIOD_ERROR}</p> : null}
    {pending ? <div className="payout-inline-message payout-payment-status-loading">
      <span>Loading payout worksheet…</span>
      <progress aria-label="Loading payout worksheet" />
    </div> : null}
  </>;
}

