/**
 * Alert 2 - Stow Pendency. Evaluated on every poll (default every 30 min, 24/7).
 * Fires once per shipment, when its SLA time is reached while units are still pending.
 *
 * Safety: if a store's stow numbers have not changed for STOW_STALE_AFTER_MIN minutes the data is treated as
 * stale and no alert is sent for that store (IRT refreshes in batches; stale numbers would give false alerts).
 */
import { CATEGORY_LABEL, CATEGORY_ORDER, SLA_DEFAULTS, dueStowAlerts } from "../lib/sla.mjs";
import { fmtIstArrival, fmtIstClock, fmtDuration, shortRef, subtitleLine } from "../lib/format.mjs";

export const MESSAGE_TYPE = "irt_stow_pendency";
export const stowKey = (ref) => `stow|${ref}`;

// Keeps the image readable in WhatsApp; the runner sends further messages for the rest.
export const MAX_SHIPMENTS_PER_MESSAGE = 5;

export function stowFingerprint(snap) {
  const rows = snap.shipments ?? [];
  const stow = rows.reduce((n, s) => n + s.stow, 0);
  const latest = rows.map((s) => s.receivedOn).filter(Boolean).sort().at(-1) ?? "";
  return `${rows.length}|${stow}|${latest}`;
}

/**
 * @param opts.sent          (ref) => boolean, true if already alerted
 * @param opts.watch         {changedAt, staleMin} from touchStowWatch
 * @param opts.staleAfterMin 0 disables the guard
 */
export function buildStowPendency(
  snap,
  { nowMs, sent, watch, staleAfterMin = 0, maxLateMin = 180, minPending = 1, extraShipments = [], cfg = SLA_DEFAULTS, clock = "now" },
) {
  const { store } = snap;
  if (!snap.shipments) return { status: "retry", reason: `shipments unavailable (${snap.errors?.shipments ?? "not fetched"})` };

  // clock "data": judge the SLA at the moment the IRT data describes (data_until), never later than now. The
  // IRT lags the wall clock by hours, so judging at "now" would report shipments as unstowed that were already
  // stowed. A breach is then reported when a refresh still shows units pending past the SLA.
  let evalMs = nowMs;
  if (clock === "data") {
    if (!Number.isFinite(snap.dataUntilMs)) return { status: "retry", reason: "IRT data-freshness (data_until) unavailable" };
    evalMs = Math.min(nowMs, snap.dataUntilMs);
  }

  // extraShipments: still-open shipments from yesterday, cached so a late-night arrival is still watched after midnight.
  const seen = new Set(snap.shipments.map((s) => s.refId));
  const shipments = [...snap.shipments, ...extraShipments.filter((s) => !seen.has(s.refId))];
  const alreadyAlerted = new Set(shipments.filter((s) => sent(s.refId)).map((s) => s.refId));
  // maxLateMin: a shipment that breached its SLA long ago is old news (and on the very first run would flood the
  // group with every historic shipment), so only shipments that breached within the last maxLateMin minutes alert.
  const due = dueStowAlerts(shipments, evalMs, { alreadyAlerted, minPending, cfg }).filter(
    (d) => maxLateMin <= 0 || d.elapsedMin - d.slaMin <= maxLateMin,
  );
  if (!due.length) return { status: "skip", reason: "no shipment past its SLA with pending units" };

  if (staleAfterMin > 0 && watch && watch.staleMin > staleAfterMin) {
    return {
      status: "skip",
      reason: `stow data unchanged for ${Math.round(watch.staleMin)} min (> ${staleAfterMin}) - not alerting on possibly stale numbers`,
      suppressed: due.length,
    };
  }

  const shown = due.slice(0, MAX_SHIPMENTS_PER_MESSAGE);
  const groups = CATEGORY_ORDER.map((category) => ({
    category,
    label: CATEGORY_LABEL[category],
    items: shown
      .filter((d) => d.category === category)
      .map((d) => ({
        ref: shortRef(d.shipment.refId),
        arrived: fmtIstArrival(d.shipment.receivedAtMs),
        received: d.shipment.received,
        stowed: d.shipment.stow,
        pending: d.shipment.pending,
        elapsed: fmtDuration(d.elapsedMin),
        sla: fmtDuration(d.slaMin),
        over: fmtDuration(d.elapsedMin - d.slaMin),
        status: d.status,
      })),
  })).filter((g) => g.items.length);

  const breachedLabels = groups.map((g) => g.label);
  const dataAsOf =
    clock === "data"
      ? `${fmtIstClock(evalMs)} IST${Number.isFinite(snap.dataRefreshedAtMs) ? ` (IRT refreshed ${fmtIstClock(snap.dataRefreshedAtMs)})` : ""}`
      : null;

  return {
    status: "send",
    messageType: MESSAGE_TYPE,
    store,
    refs: shown.map((d) => d.shipment.refId),
    moreCount: due.length - shown.length,
    caption: `${store} - Stow pendency: ${shown.length} shipment${shown.length === 1 ? "" : "s"} past SLA`,
    card: {
      kind: "stow",
      store,
      city: snap.city,
      title: `Stow Pendency Alert \u00b7 ${store}`,
      subtitle: subtitleLine(snap.city, nowMs),
      clockNote: "SLA clock starts at vehicle arrival. Stow immediately upon unloading.",
      groups,
      moreCount: due.length - shown.length,
      escalate: `Escalate immediately – ${breachedLabels.join(", ")} SLA breached.`,
      dataAsOf,
    },
  };
}
