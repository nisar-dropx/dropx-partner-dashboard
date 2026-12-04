/**
 * One scheduler tick: decide what is due, scrape once, build / deliver the alerts, update state.
 * Every side effect is injected (deps) so the whole flow is unit-testable without WhatsApp or Amazon.
 *
 * Delivery modes
 *   live    IRT_MODE=live, no --group   -> send to station war rooms, write dedupe state
 *   test    --group <jid>               -> send to that group only, never write dedupe state
 *   preview anything else               -> render PNGs to out/, send nothing, never write dedupe state
 */
import { createHash } from "node:crypto";
import { addDays, istDate } from "./model.mjs";
import { DAILY_JOBS, JOB_BY_ID, dueDailyJobs, isQuietHour, jobKey, pollSlotMs, stowPollDue } from "./schedule.mjs";
import { resolveGroup } from "./sender.mjs";
import { doneJobKeys, hasSent, markJobDone, markSent, peekStowWatch, pruneState, touchStowWatch } from "./state.mjs";
import { buildReconStatus } from "../alerts/recon-status.mjs";
import { buildActionNeeded } from "../alerts/action-needed.mjs";
import { buildIolAgeing } from "../alerts/iol-ageing.mjs";
import { buildStowPendency, stowFingerprint, stowKey } from "../alerts/stow-pendency.mjs";

const JOB_PARTS = {
  recon: ["summary", "shipments"],
  action: ["alerts", "summary", "shipments"],
  iol: ["iol"],
};
const JOB_BUILDERS = { recon: buildReconStatus, action: buildActionNeeded, iol: buildIolAgeing };
const ALL_PARTS = ["alerts", "summary", "shipments", "iol"];

const MAX_STOW_MESSAGES = 3;
const RETRY_GAP_MIN = 10;
const MAX_ATTEMPTS = 4;
// A send the Report Bot could not confirm may still be in the group, and a retry posts it again (the bot forgets the
// client_ref after that failure). Allow one more try, not three.
const MAX_UNCONFIRMED_ATTEMPTS = 2;
const UNCONFIRMED_NOTE = " [unconfirmed: it may already be in the group]";

/** Counts one failed try of a daily job. An earlier unconfirmed send keeps the lower attempt cap for good. */
function bumpAttempt(state, key, nowMs, unconfirmed = false) {
  const prev = state.jobAttempts?.[key];
  const flag = unconfirmed || prev?.unconfirmed === true;
  state.jobAttempts = { ...state.jobAttempts, [key]: { n: (prev?.n ?? 0) + 1, at: nowMs, ...(flag ? { unconfirmed: true } : {}) } };
}

export const DEFAULT_OPTS = Object.freeze({
  live: false,
  preview: false,
  offline: false, // HAR replay: never persists anything
  job: null,
  testGroup: "", // --group: send everything to this group, no dedupe state (manual test)
  routeOverride: "", // TESTING_GROUP_JID: pilot routing, real run (state IS written so nothing repeats)
  stationMap: {},
  fallbackGroup: "",
  pollMinute: 50, // stow poll starts once an hour at :50 IST so all stores finish and send by :05
  quietStartHour: 2, // quiet hours 02:00–06:00 IST (4h): no scheduled fetch or WhatsApp sends
  quietEndHour: 6,
  repeatPending: true, // every poll lists all shipments still past SLA, even ones posted before
  catchUpMin: 60,
  maxLateMin: 0, // 0 = off; stow alerts are already gated on IRT data confirmed after each SLA
  minPending: 1,
  sendGapMs: 2000,
});

const hash = (s) => createHash("sha1").update(s).digest("hex").slice(0, 12);
/**
 * @param ctx.stores  [{code, city}]
 * @param ctx.deps    { scrape, render, send, policy, recordSend, postPortal, saveState, writePreview, sleep }
 * @returns {Promise<{ran: boolean, sent: string[], skipped: string[], failed: string[], scraped: boolean}>}
 */
export async function runTick({ nowMs, stores, state, deps, opts: o = {}, log = console.log }) {
  const opts = { ...DEFAULT_OPTS, ...o };
  const deliverEnabled = opts.live || Boolean(opts.testGroup);
  const persistSent = opts.live && !opts.testGroup && !opts.preview;
  const persistPoll = !opts.job && !opts.preview && !opts.testGroup && !opts.offline;
  const result = { ran: false, sent: [], skipped: [], failed: [], scraped: false };
  const codes = stores.map((s) => s.code);
  const today = istDate(nowMs);
  const yesterday = addDays(today, -1);

  // Preview / --job / --group runs never touch state (they must not consume real dedupe slots).
  const save = () => {
    if (persistSent || persistPoll) deps.saveState(state);
  };

  pruneState(state, nowMs);

  // ---- what is due -------------------------------------------------------------------------------------------
  let dailyDue = [];
  let runPoll = false;
  if (opts.job) {
    if (opts.job === "stow") runPoll = true;
    else if (JOB_BY_ID[opts.job]) dailyDue = [{ job: JOB_BY_ID[opts.job], stores: codes }];
    else throw new Error(`unknown --job ${opts.job} (use recon, action, iol or stow)`);
  } else if (opts.preview) {
    dailyDue = DAILY_JOBS.map((job) => ({ job, stores: codes }));
    runPoll = true;
  } else {
    dailyDue = dueDailyJobs({ nowMs, stores: codes, jobsDone: persistSent ? doneJobKeys(state) : new Set(), catchUpMin: opts.catchUpMin });
    // Retry gating: a failed/unavailable job is retried every RETRY_GAP_MIN, at most MAX_ATTEMPTS times.
    dailyDue = dailyDue
      .map((d) => ({
        ...d,
        stores: d.stores.filter((s) => {
          const a = state.jobAttempts?.[jobKey(today, d.job.id, s)];
          return !a || (a.n < (a.unconfirmed ? MAX_UNCONFIRMED_ATTEMPTS : MAX_ATTEMPTS) && nowMs - a.at >= RETRY_GAP_MIN * 60_000);
        }),
      }))
      .filter((d) => d.stores.length);
    runPoll = stowPollDue({
      nowMs,
      lastPollAtMs: state.lastPollAt,
      minute: opts.pollMinute,
      quietStartHour: opts.quietStartHour,
      quietEndHour: opts.quietEndHour,
    });
  }

  if (!dailyDue.length && !runPoll) {
    const quiet = !opts.job && !opts.preview && isQuietHour(nowMs, opts.quietStartHour, opts.quietEndHour);
    log(
      quiet
        ? `[irt] quiet hours (${String(opts.quietStartHour).padStart(2, "0")}:00-${String(opts.quietEndHour).padStart(2, "0")}:00 IST) - nothing due this tick (no data fetched)`
        : "[irt] nothing due this tick (no data fetched)",
    );
    return result;
  }
  result.ran = true;

  // ---- scrape plan -------------------------------------------------------------------------------------------
  const parts = new Set();
  const wantStores = new Set();
  // Stores whose yesterday shipments must be fetched this run. Yesterday's numbers keep moving while its shipments
  // still have units to stow (a shipment received at 09:00 can still be stowing the next evening), so a store with
  // open yesterday shipments is re-read on EVERY poll. Reusing the cached rows after a cut-off hour made the cards
  // show stow numbers hours out of date. A store with nothing open (or not read yet today) costs no extra call.
  state.yesterdayCache ??= {};
  const yesterdayOpen = (code) => {
    const cached = state.yesterdayCache[code];
    return cached?.date !== yesterday || cached.shipments.length > 0;
  };
  const yesterdayStores = new Set();
  for (const d of dailyDue) {
    JOB_PARTS[d.job.id].forEach((p) => parts.add(p));
    d.stores.forEach((s) => wantStores.add(s));
    if (d.job.id !== "iol") d.stores.forEach((s) => yesterdayStores.add(s));
  }
  if (runPoll) {
    ALL_PARTS.forEach((p) => parts.add(p));
    codes.forEach((s) => wantStores.add(s));
    for (const code of codes) if (opts.preview || yesterdayOpen(code)) yesterdayStores.add(code);
  }
  const scrapeStores = stores.filter((s) => wantStores.has(s.code));
  const needYesterday = scrapeStores.some((s) => yesterdayStores.has(s.code));
  log(
    `[irt] due: ${dailyDue.map((d) => `${d.job.id}(${d.stores.join(",")})`).join(" ") || "-"}${runPoll ? " poll" : ""} | parts ${[...parts].join(",")} | yesterday ${needYesterday ? scrapeStores.filter((s) => yesterdayStores.has(s.code)).map((s) => s.code).join(",") : "none open"}`,
  );

  const BOTH = ["yesterday", "today"];
  const scrape = await deps.scrape({
    stores: scrapeStores,
    parts: [...parts],
    shipmentDays: needYesterday ? BOTH : ["today"],
    shipmentDaysByStore: Object.fromEntries(scrapeStores.map((s) => [s.code, yesterdayStores.has(s.code) ? BOTH : ["today"]])),
  });
  result.scraped = true;
  const snaps = Object.fromEntries(scrape.stores.map((s) => [s.store, s]));

  // Yesterday cache: only still-open shipments, so a late-night arrival is still watched after midnight. It is
  // replaced only from a complete read of yesterday; a failed or partial read keeps the old rows, and the stow step
  // below refuses to alert from an incomplete list anyway.
  if (parts.has("shipments")) {
    for (const s of scrape.stores) {
      if (!yesterdayStores.has(s.store) || !Array.isArray(s.shipments) || s.shipmentsComplete === false) continue;
      state.yesterdayCache[s.store] = { date: yesterday, shipments: s.shipments.filter((x) => x.receivedDate === yesterday && x.pending > 0) };
    }
  }

  const groupOpts = { testGroup: opts.testGroup || opts.routeOverride, stationMap: opts.stationMap, fallback: opts.fallbackGroup };
  let sentCount = 0;

  async function deliver({ built, store, dedupeKey, clientRef }) {
    const decision = await deps.policy(built.messageType, store, nowMs);
    if (!decision.allowSend) return { outcome: "policy", reason: decision.reason };
    let png;
    try {
      png = await deps.render(built.card);
    } catch (err) {
      return { outcome: "failed", reason: `render failed: ${String(err?.message ?? err)}` };
    }
    if (!deliverEnabled) {
      deps.writePreview?.(`${store}-${built.card.kind}.png`, png);
      return { outcome: "preview" };
    }
    const group = resolveGroup(store, groupOpts);
    if (!group.to) return { outcome: "failed", reason: "no WhatsApp group configured for this store" };
    if (sentCount > 0 && opts.sendGapMs) await deps.sleep?.(opts.sendGapMs);
    try {
      // The Report Bot treats a repeated client_ref as a retry and returns the cached result WITHOUT posting.
      // A manual --group test must always post, so it gets a one-off ref (real runs keep the stable ref so a
      // retry can never post twice).
      const ref = opts.testGroup ? `${clientRef}-t${Date.now().toString(36)}`.slice(0, 64) : clientRef;
      await deps.send({ to: group.to, clientRef: ref, png, caption: built.caption });
    } catch (err) {
      const unconfirmed = err?.unconfirmed === true;
      return { outcome: "failed", reason: String(err?.message ?? err) + (unconfirmed ? UNCONFIRMED_NOTE : ""), unconfirmed };
    }
    sentCount++;
    if (persistSent) {
      await deps.recordSend?.({ messageType: built.messageType, store, policyVersion: decision.policyVersion, dedupeKey, meta: { via: group.via } });
    }
    return { outcome: "sent", via: group.via };
  }

  // ---- daily jobs ---------------------------------------------------------------------------------------------
  for (const { job, stores: jobStores } of dailyDue) {
    for (const store of jobStores) {
      const snap = snaps[store];
      const key = jobKey(today, job.id, store);
      const label = `${job.id}/${store}`;
      if (!snap) {
        result.failed.push(`${label}: no data`);
        continue;
      }
      if (job.id !== "iol" && snap.shipmentsComplete === false) {
        log(`[irt] ${label}: will retry - shipment list incomplete (${snap.errors?.shipments ?? "fetch failed"})`);
        if (persistSent) bumpAttempt(state, key, nowMs);
        result.failed.push(`${label}: shipment list incomplete`);
        continue;
      }
      let built;
      try {
        built = JOB_BUILDERS[job.id](snap, { nowMs });
      } catch (err) {
        // One store with unexpected data must not stop the other stores.
        log(`[irt] ${label}: build error - ${err?.message ?? err}`);
        result.failed.push(`${label}: build error ${err?.message ?? err}`);
        continue;
      }
      if (built.status === "skip") {
        log(`[irt] ${label}: skipped - ${built.reason}`);
        if (persistSent) markJobDone(state, key, nowMs, "skipped");
        result.skipped.push(`${label}: ${built.reason}`);
        continue;
      }
      if (built.status === "retry") {
        log(`[irt] ${label}: will retry - ${built.reason}`);
        if (persistSent) bumpAttempt(state, key, nowMs);
        result.failed.push(`${label}: ${built.reason}`);
        continue;
      }
      const r = await deliver({ built, store, dedupeKey: key, clientRef: `irt-${job.id}-${store}-${today}` });
      log(`[irt] ${label}: ${r.outcome}${r.reason ? ` - ${r.reason}` : ""}${r.via ? ` (${r.via})` : ""}`);
      if (r.outcome === "sent") {
        result.sent.push(label);
        if (persistSent) {
          markSent(state, key, { type: built.messageType, store }, nowMs);
          markJobDone(state, key, nowMs, "sent");
        }
      } else if (r.outcome === "policy") {
        result.skipped.push(`${label}: ${r.reason}`);
        if (persistSent) markJobDone(state, key, nowMs, "policy");
      } else if (r.outcome === "failed") {
        result.failed.push(`${label}: ${r.reason}`);
        if (persistSent) bumpAttempt(state, key, nowMs, r.unconfirmed === true);
      } else {
        result.skipped.push(`${label}: ${r.outcome}`);
      }
      save();
    }
  }

  // ---- stow pendency ------------------------------------------------------------------------------------------
  if (runPoll) {
    for (const store of codes) {
      const snap = snaps[store];
      const label = `stow/${store}`;
      if (!snap) continue;
      if (snap.shipmentsComplete === false) {
        log(`[irt] ${label}: skip - shipment list incomplete (${snap.errors?.shipments ?? "fetch failed"})`);
        result.failed.push(`${label}: shipment list incomplete`);
        continue;
      }
      const cached = state.yesterdayCache[store];
      const extraShipments = cached?.date === yesterday ? cached.shipments : [];
      // Preview / --group runs read the saved watch but never move it, so they cannot fake a confirmation.
      const fp = stowFingerprint(snap, extraShipments);
      const watch = persistPoll ? touchStowWatch(state, store, fp, nowMs) : peekStowWatch(state, store, fp, nowMs);
      // A message holds a few shipments; if more are due, up to MAX_STOW_MESSAGES follow in the same tick.
      // `sentNow` keeps this loop from repeating shipments when nothing is persisted (preview / test runs).
      const sentNow = new Set();
      for (let round = 0; round < MAX_STOW_MESSAGES; round++) {
        let built;
        try {
          built = buildStowPendency(snap, {
            nowMs,
            // repeatPending: list every shipment still past SLA each hour, even if already posted.
            sent: (ref) => sentNow.has(ref) || (!opts.repeatPending && hasSent(state, stowKey(ref))),
            announced: (ref) => hasSent(state, stowKey(ref)),
            watch,
            maxLateMin: opts.maxLateMin,
            minPending: opts.minPending,
            extraShipments,
          });
        } catch (err) {
          log(`[irt] ${label}: build error - ${err?.message ?? err}`);
          result.failed.push(`${label}: build error ${err?.message ?? err}`);
          break;
        }
        if (built.status !== "send") {
          if (round === 0) log(`[irt] ${label}: ${built.status} - ${built.reason}`);
          if (built.status === "retry") result.failed.push(`${label}: ${built.reason}`);
          break;
        }
        // The same list is posted again every hour, so the poll slot is part of the refs: a retry inside one slot
        // can never double-post, while the next hour (even after a late catch-up) is a new message.
        const slot = opts.repeatPending ? `-h${Math.floor((pollSlotMs(nowMs, opts.pollMinute) + 330 * 60_000) / 3_600_000)}` : "";
        const refsKey = hash([...built.refs].sort().join(","));
        const r = await deliver({ built, store, dedupeKey: `stow|${store}|${refsKey}${slot}`, clientRef: `irt-stow-${store}-${refsKey}${slot}` });
        log(`[irt] ${label}: ${r.outcome} (${built.refs.length} shipment${built.refs.length === 1 ? "" : "s"})${r.reason ? ` - ${r.reason}` : ""}`);
        if (r.outcome === "sent" || r.outcome === "preview") {
          built.refs.forEach((ref) => sentNow.add(ref));
          if (r.outcome === "sent") {
            result.sent.push(`${label} x${built.refs.length}`);
            if (persistSent) {
              for (const ref of built.refs) markSent(state, stowKey(ref), { type: built.messageType, store }, nowMs);
              save();
            }
            continue;
          }
          result.skipped.push(`${label}: preview`);
          continue;
        }
        if (r.outcome === "failed") result.failed.push(`${label}: ${r.reason}`);
        else result.skipped.push(`${label}: ${r.outcome}${r.reason ? ` - ${r.reason}` : ""}`);
        break;
      }
    }
    if (persistPoll) state.lastPollAt = nowMs;
  }

  // ---- dashboard ----------------------------------------------------------------------------------------------
  if (deps.postPortal && scrape.stores.length) {
    const p = await deps.postPortal(scrape);
    if (p && !p.ok && !p.skipped) log(`[irt] portal snapshot not saved: ${p.reason}`);
    else if (p?.skipped && p.reason) log(`[irt] portal snapshot skipped: ${p.reason}`);
    else if (p?.ok) log("[irt] portal snapshot saved");
  }

  save();
  return result;
}
