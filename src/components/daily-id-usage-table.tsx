"use client";
import { WorkedIdCaseHistory } from "./worked-id-case-history";
import { ChevronRight } from "lucide-react";
import styles from "./daily-id-usage-table.module.css";
import { useEffect, useMemo, useState } from "react";
import {
  workedIdChecks,
  workedIdDailyNeedsReview as mismatch,
  workedIdDayCount,
} from "@/lib/worked-id-history";
import { dailyUsageStatus } from "@/lib/daily-id-usage";
import {
  dailyIdAvailableDays,
  dailyIdChooseStation,
  dailyIdDay,
  dailyIdEditable,
} from "@/lib/daily-id-usage-selection";

export function DailyIdUsageTable({
  rows,
  onReview,
}: {
  rows: any[];
  onReview: (rows: any[]) => void;
}) {
  const [by, setBy] = useState("associate"),
    [expanded, setExpanded] = useState<Set<string>>(() => new Set()),
    [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const entries = useMemo(() => {
    const groups = new Map<
      string,
      { name: string; detail: string; rows: any[] }
    >();
    for (const r of rows) {
      const entries =
        by === "associate"
          ? [{ key: r.workerId, name: r.name, detail: r.dropxId }]
          : (r.usages?.length
              ? r.usages
              : [{ providerId: "", providerName: "No provider ID", client: "" }]
            ).map((u: any) => ({
              key: `${r.stationId}|${u.client}|${u.providerId}`,
              name: u.providerId || "No provider ID",
              detail: `${u.providerName || ""} · ${r.stationCode}`,
            }));
      for (const e of entries) {
        const g: { name: string; detail: string; rows: any[] } = groups.get(
          e.key,
        ) || { name: e.name, detail: e.detail, rows: [] };
        if (!g.rows.some((x) => x.key === r.key)) g.rows.push(r);
        groups.set(e.key, g);
      }
    }
    return [...groups.entries()]
      .sort((a, b) => a[1].name.localeCompare(b[1].name))
      .map(([key, group]) => [key, {
        ...group,
        gapDays: workedIdDayCount(group.rows.filter(mismatch)),
        lockedDays: workedIdDayCount(group.rows.filter((r) => r.paymentLocked)),
      }] as const);
  }, [rows, by]);
  useEffect(() => {
    setPage(0);
    setExpanded(new Set());
    setSelected({});
  }, [rows, by]);
  const isSelected = (r: any) => selected[dailyIdDay(r)] === r.key && dailyIdEditable(r);
  const picked = rows.filter(isSelected);
  const validSelection =
    picked.length > 0 &&
    picked.length <= 31 &&
    new Set(picked.map((r) => r.workerId)).size === 1;
  const pageEntries = entries.slice(page * 30, (page + 1) * 30);
  const days = useMemo(() => workedIdDayCount(rows), [rows]);
  const metrics = useMemo(() => [
    [new Set(rows.map((r) => r.workerId)).size, "Associates"],
    [workedIdDayCount(rows.filter((r) => r.punches || r.linkedPunchStations?.length)), "Days with biometric punch"],
    [workedIdDayCount(rows.filter(mismatch)), "Attendance / delivery gaps"],
    [workedIdDayCount(rows.filter((r) => r.paymentLocked)), "Payment-locked days"],
  ], [rows]);
  return (
    <div className={styles.desk}>
      <div className={styles.overview}>
        {metrics.map(([value, label]) => (
          <div className={styles.metric} key={label}>
            <strong>{Number(value).toLocaleString("en-IN")}</strong>
            <span>{label}</span>
          </div>
        ))}
      </div>
      <div className={styles.toolbar}>
        <div className={styles.segmented} aria-label="Group daily usage">
          <button
            aria-pressed={by === "associate"}
            onClick={() => setBy("associate")}
          >
            By associate
          </button>
          <button
            aria-pressed={by === "provider"}
            onClick={() => setBy("provider")}
          >
            By provider ID
          </button>
        </div>
        <span>
          {entries.length.toLocaleString("en-IN")}{" "}
          {by === "associate" ? "associates" : "IDs"} ·{" "}
          {days.toLocaleString("en-IN")} associate {days === 1 ? "day" : "days"}
        </span>
        <button
          className="button secondary compact"
          onClick={() => setExpanded(new Set(pageEntries.map(([key]) => key)))}
        >
          Expand page
        </button>
        <button
          className="button secondary compact"
          onClick={() => setExpanded(new Set())}
        >
          Collapse all
        </button>
      </div>
      {pageEntries.map(([key, g]) => (
        <details key={key} open={expanded.has(key)} className={styles.group}>
          <summary
            onClick={(e) => {
              e.preventDefault();
              setExpanded((v) => {
                const next = new Set(v);
                next.has(key) ? next.delete(key) : next.add(key);
                return next;
              });
            }}
          >
            <span className={styles.avatar}>
              {by === "provider"
                ? "ID"
                : g.name
                    .split(" ")
                    .slice(0, 2)
                    .map((v: string) => v[0])
                    .join("")}
            </span>
            <span className={styles.identity}>
              <strong>{g.name}</strong>
              <small>{g.detail}</small>
            </span>
            <span className={styles.groupMeta}>
              <span>{new Set(g.rows.map((r) => r.date)).size} days</span>
              <span>
                {new Set(g.rows.map((r) => r.stationCode)).size} stations
              </span>
              {g.gapDays > 0 && (
                <span className={styles.status} data-tone="warning">
                  {g.gapDays} {g.gapDays === 1 ? "gap" : "gaps"}
                </span>
              )}
              {g.lockedDays > 0 && (
                <span className={styles.status} data-tone="locked">
                  {g.lockedDays} locked
                </span>
              )}
            </span>
            <ChevronRight
              size={17}
              className={styles.chevron}
              aria-hidden="true"
            />
          </summary>
          {expanded.has(key) && (
            <>
              {by === "associate" && <WorkedIdCaseHistory rows={g.rows} />}
              <div className={styles.groupActions}>
                {by === "associate" && (
                  <button
                    className="button secondary compact"
                    onClick={() =>
                      setSelected((previous) => dailyIdAvailableDays(g.rows, previous))
                    }
                  >
                    Select available days
                  </button>
                )}
                <span>
                  For dates with multiple stations, choose one manually. Locked days stay read-only.
                </span>
              </div>
              <div className={styles.tableWrap}>
                <table>
                  <thead>
                    <tr>
                      <th aria-label="Select day"></th>
                      <th>Date / station</th>
                      <th>
                        {by === "associate"
                          ? "Provider ID / owner"
                          : "Actual associate"}
                      </th>
                      <th>Attendance</th>
                      <th>Deliveries</th>
                      <th>Payment structure / status</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.rows.map((r) => (
                      <tr key={r.key} data-selected={isSelected(r)}>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`Select ${r.name} ${r.date} ${r.stationCode}`}
                            checked={isSelected(r)}
                            disabled={!dailyIdEditable(r)}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setSelected((previous) => dailyIdChooseStation(previous, r, checked));
                            }}
                          />
                        </td>
                        <td>
                          {new Date(`${r.date}T12:00:00Z`).toLocaleDateString(
                            "en-GB",
                            { day: "2-digit", month: "short" },
                          )}
                          <small>{r.stationCode}</small>
                        </td>
                        <td>
                          {by === "provider" ? (
                            <>
                              <strong>{r.name}</strong>

                              <small>{r.dropxId}</small>
                            </>
                          ) : (
                            (r.usages || []).map((u: any, i: number) => (
                              <div key={i}>
                                <strong>{u.providerId}</strong> {u.providerName}
                                <small>
                                  {u.borrowed ? "Used from" : "Owner"}:{" "}
                                  {u.ownerName} · {u.ownerDropxId}
                                </small>
                              </div>
                            ))
                          )}
                        </td>
                        <td>
                          {r.punches
                            ? `${r.punches} biometric punches`
                            : r.linkedPunchStations?.length ? "Punch at " + r.linkedPunchStations.join(", ")
                            : r.unlocatedPunch ? "Check punch location"
                            : r.bulkPeriods?.length
                              ? "Bulk · period total"
                              : "No biometric punch"}
                        </td>
                        <td>
                          <strong>
                            {by === "provider"
                              ? (r.usages || [])
                                  .filter(
                                    (u: any) =>
                                      `${r.stationId}|${u.client}|${u.providerId}` ===
                                      key,
                                  )
                                  .reduce(
                                    (sum: number, u: any) =>
                                      sum + Number(u.deliveries || 0),
                                    0,
                                  )
                              : (r.adjustedDeliveries ?? r.ownDeliveries)}
                          </strong>

                          <small>
                            {by === "provider"
                              ? "On this ID"
                              : `${r.ownDeliveries} on own IDs + ${r.receivedDeliveries || 0} allocated − ${r.givenDeliveries || 0} reassigned`}
                          </small>
                        </td>
                        <td>
                          {r.payMethod || "Not configured"}

                          <div>
                            <span
                              className={styles.status}
                              data-tone={
                                r.lockReason
                                  ? "locked"
                                  : mismatch(r)
                                    ? "warning"
                                    : ["worked", "not_worked"].includes(
                                          r.decision,
                                        )
                                      ? "success"
                                      : ""
                              }
                            >
                              {workedIdChecks(r).join(" · ") || dailyUsageStatus(r)}
                            </span>
                          </div>
                          <WorkedIdCaseHistory rows={[r]} />
                          {r.lockReason && (
                            <details>
                              <summary>Why read-only?</summary>
                              <small>{r.lockReason}</small>
                            </details>
                          )}
                        </td>
                        <td>
                          <button
                            className="button secondary compact"
                            onClick={() => onReview([r])}
                          >
                            {r.lockReason ? "View details" : "Review"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </details>
      ))}
      {!entries.length && (
        <div className={styles.empty}>
          <strong>No matching days</strong>
          <p>Change or clear the filters to see more records.</p>
        </div>
      )}
      {entries.length > 30 && (
        <div className={styles.pagination}>
          <button
            className="button secondary compact"
            disabled={!page}
            onClick={() => setPage((p) => p - 1)}
          >
            Previous
          </button>
          <span>
            Page {page + 1} of {Math.ceil(entries.length / 30)}
          </span>
          <button
            className="button secondary compact"
            disabled={(page + 1) * 30 >= entries.length}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </button>
        </div>
      )}
      {picked.length > 0 && (
        <div className={styles.selection}>
          <span>
            {picked.length} {picked.length === 1 ? "day" : "days"} selected
            {validSelection ? ` · ${picked[0].name}` : ""}
          </span>
          {!validSelection && (
            <span role="alert">Choose up to 31 days for one associate.</span>
          )}
          <button
            className="button secondary compact"
            onClick={() => setSelected({})}
          >
            Clear
          </button>
          <button
            className="button primary compact"
            disabled={!validSelection}
            onClick={() => onReview(picked)}
          >
            Review selected days
          </button>
        </div>
      )}
    </div>
  );
}
