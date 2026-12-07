/**
 * Alert 2 - Stow Pendency. Polled hourly (:50 IST start, 24/7). Each poll lists EVERY shipment still past its SLA with
 * units pending, including ones already posted on an earlier poll (STOW_REPEAT=0 restores once-per-shipment).
 *
 * The SLA is judged on the wall clock, but the IRT numbers lag it by hours (they refresh in batches). So a shipment
 * is only alerted from numbers that were first seen AFTER its SLA time: the batch carrying them was published after
 * the previous poll, and that poll was already past the SLA (confirmedAfterSla). Until such a batch arrives the
 * shipment waits; nothing is inferred from stale numbers.
 *
 * Cross-check: Grocery Central inbound tranship (ARCHIVED / 100% complete) or IRT recon_done means the receive/stow
 * ticket is already closed — those shipments are never listed even if IRT still shows a residual pending count.
 */
import { CATEGORY_LABEL, CATEGORY_ORDER, SLA_DEFAULTS, dueStowAlerts } from "../lib/sla.mjs";
import { fmtIstArrival, fmtIstClock, fmtDuration, shortRef, subtitleLine } from "../lib/format.mjs";

export const MESSAGE_TYPE = "irt_stow_pendency";
export const stowKey = (ref) => `stow|${ref}`;

/** WhatsApp text under the image. Counts every shipment past SLA, not only the ones drawn on this image. */
export function stowCaption(store, due) {
  const qty = due.reduce((n, d) => n + (d.shipment.pending ?? 0), 0);
  const worst = [...due].sort((a, b) => b.elapsedMin - b.slaMin - (a.elapsedMin - a.slaMin) || b.shipment.pending - a.shipment.pending)[0];
  const n = due.length;
  return [
    store,
    "Stowing pendency:",
    `- ${n} shipment${n === 1 ? "" : "s"} past SLA, total quantity: ${qty.toLocaleString("en-IN")}`,
    `- Worst: ${shortRef(worst.shipment.refId)} \u00b7 ${worst.shipment.pending.toLocaleString("en-IN")} pending \u00b7 ${fmtDuration(worst.elapsedMin - worst.slaMin)} over SLA`,
  ].join("\n");
}

// Keeps the image readable in WhatsApp; the runner sends further messages for the rest.
export const MAX_SHIPMENTS_PER_MESSAGE = 5;

/**
 * Store-level signature of the IRT shipment numbers. A change means a new IRT batch has been seen.
 * Covers the same set on every poll (today's fetch + cached open yesterday shipments), so a poll that skips the
 * yesterday fetch does not look like a new batch.
 */
export function stowFingerprint(snap, extra = []) {
  const seen = new Set();
  const rows = [...(snap.shipments ?? []), ...extra].filter((s) => {
    if (seen.has(s.refId)) return false;
    seen.add(s.refId);
    return true;
  });
  const stow = rows.reduce((n, s) => n + s.stow, 0);
  const pending = rows.reduce((n, s) => n + s.pending, 0);
  const latest = rows.map((s) => s.receivedOn).filter(Boolean).sort().at(-1) ?? "";
  return `${rows.length}|${stow}|${pending}|${latest}`;
}

/**
 * True when the numbers in `watch` can be dated after this shipment's SLA time. watch.prevSeenAt is the last poll
 * that still showed the previous numbers; the current numbers were published after it.
 * Residual limit: IRT does not say how old a batch's contents are, so this is "published after the SLA", not
 * "measured after the SLA".
 */
export function confirmedAfterSla(d, watch) {
  if (!watch || !Number.isFinite(watch.prevSeenAt)) return false;
  const slaAtMs = d.shipment.receivedAtMs + d.slaMin * 60_000;
  return slaAtMs <= watch.prevSeenAt;
}

/**
 * @param opts.sent          (ref) => boolean, true to leave the shipment out (already listed in this run, or once-only mode)
 * @param opts.announced     (ref) => boolean, true if it was alerted on an earlier poll (counts as confirmed)
 * @param opts.watch         {changedAt, prevSeenAt} from touchStowWatch / peekStowWatch (required to alert)
 * @param opts.maxLateMin    optional: ignore breaches older than this (0 = off)
 */
export function buildStowPendency(
  snap,
  { nowMs, sent, announced = () => false, watch, maxLateMin = 0, minPending = 1, extraShipments = [], cfg = SLA_DEFAULTS },
) {
  const { store } = snap;
  if (!snap.shipments) return { status: "retry", reason: `shipments unavailable (${snap.errors?.shipments ?? "not fetched"})` };

  // extraShipments: still-open shipments from yesterday, cached so a late-night arrival is still watched after midnight.
  const seen = new Set(snap.shipments.map((s) => s.refId));
  const shipments = [...snap.shipments, ...extraShipments.filter((s) => !seen.has(s.refId))];
  const alreadyAlerted = new Set(shipments.filter((s) => sent(s.refId)).map((s) => s.refId));

  const breached = dueStowAlerts(shipments, nowMs, { alreadyAlerted, minPending, cfg }).filter(
    (d) => maxLateMin <= 0 || d.elapsedMin - d.slaMin <= maxLateMin,
  );
  if (!breached.length) return { status: "skip", reason: "no shipment past its SLA with pending units" };

  // A shipment that was already announced was confirmed back then, so it stays listed while units are pending.
  const due = breached.filter((d) => announced(d.shipment.refId) || confirmedAfterSla(d, watch));
  if (!due.length) {
    const since = watch ? `IRT numbers last changed ${fmtIstClock(watch.changedAt)} IST` : "no IRT history yet";
    return {
      status: "skip",
      reason: `${breached.length} past SLA, waiting for an IRT refresh published after their SLA time (${since})`,
      waiting: breached.length,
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

  return {
    status: "send",
    messageType: MESSAGE_TYPE,
    store,
    refs: shown.map((d) => d.shipment.refId),
    moreCount: due.length - shown.length,
    caption: stowCaption(store, due),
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
      dataAsOf: watch ? `${fmtIstClock(watch.changedAt)} IST` : undefined,
    },
  };
}
