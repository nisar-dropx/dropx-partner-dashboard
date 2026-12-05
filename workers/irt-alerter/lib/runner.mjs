/**
 * One scheduler tick: decide what is due, scrape (with pull retries), build / deliver the alerts, update state.
 * Every side effect is injected (deps) so the whole flow is unit-testable without WhatsApp or Amazon.
 *
 * Delivery modes
 *   live    IRT_MODE=live, no --group   -> send to station war rooms, write dedupe state
 *   test    --group <jid>               -> send to that group only, never write dedupe state
 *   preview anything else               -> render PNGs to out/, send nothing, never write dedupe state
 */
import { createHash } from "node:crypto";
import { addDays, istDate } from "./model.mjs";
import {
  DAILY_JOBS,
  JOB_BY_ID,
  ONCE_DAILY_AT,
  activeDailySlot,
  dueDailyJobs,
  formatSlotMin,
  jobKey,
  pollSlotMs,
  stowPollDue,
} from "./schedule.mjs";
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
// client_ref after that failure). Allow one more try across later ticks, not three.
const MAX_UNCONFIRMED_ATTEMPTS = 2;
const UNCONFIRMED_NOTE = " [unconfirmed: it may already be in the group]";
// After the first full pull: wait, re-fetch only stores whose list/parts failed, one more try, then stop.
// The next hourly / catch-up tick still retries anything still due.
const DEFAULT_PULL_RETRY_GAP_MS = 30_000;
const DEFAULT_PULL_MAX_ATTEMPTS = 3; // first pull + 2 retries of failed stores
// WhatsApp: one in-tick retry is enough (first send + 1). Unconfirmed 504s are not retried in-tick.
const DEFAULT_SEND_RETRY_GAP_MS = 30_000;
const DEFAULT_SEND_MAX_ATTEMPTS = 2;

/** Counts one failed try of a daily job. An earlier unconfirmed send keeps the lower attempt cap for good. */
function bumpAttempt(state, key, nowMs, unconfirmed = false) {
  const prev = state.jobAttempts?.[key];
  const flag = unconfirmed || prev?.unconfirmed === true;
  state.jobAttempts = { ...state.jobAttempts, [key]: { n: (prev?.n ?? 0) + 1, at: nowMs, ...(flag ? { unconfirmed: true } : {}) } };
}

/**
 * A store whose wanted parts errored or whose shipment list is incomplete must be pulled again.
 * @param {object|undefined} snap
 * @param {string[]} parts
 */
export function storeNeedsPullRetry(snap, parts) {
  if (!snap) return true;
  const want = parts ?? [];
  if (want.includes("shipments") && snap.shipmentsComplete === false) return true;
  for (const p of want) {
    if (snap.errors?.[p]) return true;
  }
  return false;
}

/**
 * Replace stores in `base` with any matching stores from `patch` (same store code).
 * Keeps base store order; appends any new codes from the patch.
 */
export function mergeScrapeResult(base, patch) {
  if (!patch?.stores?.length) return base;
  const byCode = new Map((base.stores ?? []).map((s) => [s.store, s]));
  for (const s of patch.stores) byCode.set(s.store, s);
  const order = [];
  const seen = new Set();
  for (const s of base.stores ?? []) {
    order.push(byCode.get(s.store));
    seen.add(s.store);
  }
  for (const s of patch.stores) {
    if (seen.has(s.store)) continue;
    order.push(s);
    seen.add(s.store);
  }
  return {
    ...base,
    scrapedAt: patch.scrapedAt ?? base.scrapedAt,
    freshness: patch.freshness ?? base.freshness,
    errors: { ...(base.errors ?? {}), ...(patch.errors ?? {}) },
    stores: order,
  };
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
  repeatPending: true, // every poll lists all shipments still past SLA, even ones posted before
  catchUpMin: 60,
  // Recon / action / iol: every N minutes from dailyFirstMin through last slot <= dailyRepeatUntilMin (0 = once/day).
  dailyRepeatIntervalMin: 120,
  dailyRepeatUntilMin: 23 * 60,
  dailyFirstMin: 6 * 60,
  maxLateMin: 0, // 0 = off; stow alerts are already gated on IRT data confirmed after each SLA
  minPending: 1,
  sendGapMs: 2000,
  pullRetryGapMs: DEFAULT_PULL_RETRY_GAP_MS,
  pullMaxAttempts: DEFAULT_PULL_MAX_ATTEMPTS,
  sendRetryGapMs: DEFAULT_SEND_RETRY_GAP_MS,
  sendMaxAttempts: DEFAULT_SEND_MAX_ATTEMPTS,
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
  const repeatInterval = Math.floor(Number(opts.dailyRepeatIntervalMin) || 0);
  const resolveSlotMin = (jobId) => {
    if (repeatInterval <= 0) return ONCE_DAILY_AT[jobId] ?? JOB_BY_ID[jobId]?.at ?? opts.dailyFirstMin;
    return (
      activeDailySlot({
        nowMs,
        firstMin: opts.dailyFirstMin,
        intervalMin: repeatInterval,
        untilMin: opts.dailyRepeatUntilMin,
        catchUpMin: opts.catchUpMin,
      }) ?? opts.dailyFirstMin
    );
  };

  let dailyDue = [];
  let runPoll = false;
  if (opts.job) {
    if (opts.job === "stow") runPoll = true;
    else if (JOB_BY_ID[opts.job]) dailyDue = [{ job: JOB_BY_ID[opts.job], stores: codes, slotMin: resolveSlotMin(opts.job) }];
    else throw new Error(`unknown --job ${opts.job} (use recon, action, iol or stow)`);
  } else if (opts.preview) {
    const slotMin = resolveSlotMin("recon");
    dailyDue = DAILY_JOBS.map((job) => ({ job, stores: codes, slotMin }));
    runPoll = true;
  } else {
    dailyDue = dueDailyJobs({
      nowMs,
      stores: codes,
      jobsDone: persistSent ? doneJobKeys(state) : new Set(),
      catchUpMin: opts.catchUpMin,
      intervalMin: repeatInterval,
      untilMin: opts.dailyRepeatUntilMin,
      firstMin: opts.dailyFirstMin,
    });
    // Retry gating: a failed/unavailable job is retried every RETRY_GAP_MIN, at most MAX_ATTEMPTS times (per slot).
    dailyDue = dailyDue
      .map((d) => ({
        ...d,
        stores: d.stores.filter((s) => {
          const a = state.jobAttempts?.[jobKey(today, d.job.id, s, d.slotMin)];
          return !a || (a.n < (a.unconfirmed ? MAX_UNCONFIRMED_ATTEMPTS : MAX_ATTEMPTS) && nowMs - a.at >= RETRY_GAP_MIN * 60_000);
        }),
      }))
      .filter((d) => d.stores.length);
    runPoll = stowPollDue({ nowMs, lastPollAtMs: state.lastPollAt, minute: opts.pollMinute });
  }

  if (!dailyDue.length && !runPoll) {
    log("[irt] nothing due this tick (no data fetched)");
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
  const wantParts = [...parts];
  const needYesterday = scrapeStores.some((s) => yesterdayStores.has(s.code));
  log(
    `[irt] due: ${dailyDue.map((d) => `${d.job.id}@${formatSlotMin(d.slotMin ?? opts.dailyFirstMin)}(${d.stores.join(",")})`).join(" ") || "-"}${runPoll ? " poll" : ""} | parts ${wantParts.join(",")} | yesterday ${needYesterday ? scrapeStores.filter((s) => yesterdayStores.has(s.code)).map((s) => s.code).join(",") : "none open"}`,
  );

  const BOTH = ["yesterday", "today"];
  const scrapeArgsFor = (storeList) => ({
    stores: storeList,
    parts: wantParts,
    shipmentDays: storeList.some((s) => yesterdayStores.has(s.code)) ? BOTH : ["today"],
    shipmentDaysByStore: Object.fromEntries(storeList.map((s) => [s.code, yesterdayStores.has(s.code) ? BOTH : ["today"]])),
  });

  const maxPullAttempts = Math.max(1, Math.min(5, Number(opts.pullMaxAttempts) || DEFAULT_PULL_MAX_ATTEMPTS));
  const pullRetryGapMs = Math.max(0, Number(opts.pullRetryGapMs) || 0);

  let scrape = await deps.scrape(scrapeArgsFor(scrapeStores));
  result.scraped = true;

  for (let attempt = 2; attempt <= maxPullAttempts; attempt++) {
    const byCode = Object.fromEntries((scrape.stores ?? []).map((s) => [s.store, s]));
    const failedStores = scrapeStores.filter((s) => storeNeedsPullRetry(byCode[s.code], wantParts));
    if (!failedStores.length) break;
    if (pullRetryGapMs > 0) {
      log(`[irt] ${failedStores.length} store pull(s) incomplete (${failedStores.map((s) => s.code).join(",")}) — waiting ${Math.round(pullRetryGapMs / 1000)}s then retry ${attempt}/${maxPullAttempts}`);
      await deps.sleep?.(pullRetryGapMs);
    } else {
      log(`[irt] ${failedStores.length} store pull(s) incomplete (${failedStores.map((s) => s.code).join(",")}) — retry ${attempt}/${maxPullAttempts}`);
    }
    const patch = await deps.scrape(scrapeArgsFor(failedStores));
    scrape = mergeScrapeResult(scrape, patch);
  }

  const stillIncomplete = scrapeStores
    .filter((s) => storeNeedsPullRetry(Object.fromEntries((scrape.stores ?? []).map((x) => [x.store, x]))[s.code], wantParts))
    .map((s) => s.code);
  if (stillIncomplete.length) {
    log(`[irt] giving up pull retries for ${stillIncomplete.join(",")} after ${maxPullAttempts} attempt(s) — next poll will try again`);
  }

  const snaps = Object.fromEntries((scrape.stores ?? []).map((s) => [s.store, s]));

  // Yesterday cache: only still-open shipments, so a late-night arrival is still watched after midnight. It is
  // replaced only from a complete read of yesterday; a failed or partial read keeps the old rows, and the stow step
  // below refuses to alert from an incomplete list anyway.
  if (parts.has("shipments")) {
    for (const s of scrape.stores ?? []) {
      if (!yesterdayStores.has(s.store) || !Array.isArray(s.shipments) || s.shipmentsComplete === false) continue;
      state.yesterdayCache[s.store] = { date: yesterday, shipments: s.shipments.filter((x) => x.receivedDate === yesterday && x.pending > 0) };
    }
  }

  const groupOpts = { testGroup: opts.testGroup || opts.routeOverride, stationMap: opts.stationMap, fallback: opts.fallbackGroup };
  let sentCount = 0;
  const maxSendAttempts = Math.max(1, Math.min(5, Number(opts.sendMaxAttempts) || DEFAULT_SEND_MAX_ATTEMPTS));
  const sendRetryGapMs = Math.max(0, Number(opts.sendRetryGapMs) || 0);
  /** @type {Array<{kind:'daily'|'stow', label:string, built:object, store:string, dedupeKey:string, clientRef:string, jobKey?:string, sentNow?:Set<string>, last?:object}>} */
  const retryQueue = [];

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
      // Only WhatsApp /send failures are retried in-tick (once). Render / routing stay final.
      return {
        outcome: "failed",
        reason: String(err?.message ?? err) + (unconfirmed ? UNCONFIRMED_NOTE : ""),
        unconfirmed,
        retryable: true,
      };
    }
    sentCount++;
    if (persistSent) {
      await deps.recordSend?.({ messageType: built.messageType, store, policyVersion: decision.policyVersion, dedupeKey, meta: { via: group.via } });
    }
    return { outcome: "sent", via: group.via };
  }

  function acceptDaily(label, key, built, r) {
    result.sent.push(label);
    if (persistSent) {
      markSent(state, key, { type: built.messageType, store: built.store ?? label.split("/")[1] }, nowMs);
      markJobDone(state, key, nowMs, "sent");
      save();
    }
  }

  function acceptStow(label, built, r) {
    if (r.outcome === "sent") {
      result.sent.push(`${label} x${built.refs.length}`);
      if (persistSent) {
        for (const ref of built.refs) markSent(state, stowKey(ref), { type: built.messageType, store: built.store }, nowMs);
        save();
      }
    } else {
      result.skipped.push(`${label}: preview`);
    }
  }

  function finalizeDailyFailure(label, key, r) {
    result.failed.push(`${label}: ${r.reason}`);
    if (persistSent) bumpAttempt(state, key, nowMs, r.unconfirmed === true);
    save();
  }

  function finalizeStowFailure(label, r) {
    result.failed.push(`${label}: ${r.reason}`);
  }

  /**
   * After cards are built: one WhatsApp retry for plain send failures (not unconfirmed 504s).
   */
  async function flushSendRetries() {
    let pending = retryQueue.splice(0);
    for (let attempt = 2; attempt <= maxSendAttempts && pending.length; attempt++) {
      if (sendRetryGapMs > 0) {
        log(`[irt] ${pending.length} send(s) failed — waiting ${Math.round(sendRetryGapMs / 1000)}s then retry ${attempt}/${maxSendAttempts}`);
        await deps.sleep?.(sendRetryGapMs);
      } else {
        log(`[irt] ${pending.length} send(s) failed — retry ${attempt}/${maxSendAttempts}`);
      }
      const still = [];
      for (const item of pending) {
        const r = await deliver({ built: item.built, store: item.store, dedupeKey: item.dedupeKey, clientRef: item.clientRef });
        item.last = r;
        if (item.kind === "daily") {
          log(`[irt] ${item.label}: ${r.outcome} (retry ${attempt}/${maxSendAttempts})${r.reason ? ` - ${r.reason}` : ""}${r.via ? ` (${r.via})` : ""}`);
          if (r.outcome === "sent") acceptDaily(item.label, item.jobKey, item.built, r);
          else if (r.outcome === "policy") {
            result.skipped.push(`${item.label}: ${r.reason}`);
            if (persistSent) markJobDone(state, item.jobKey, nowMs, "policy");
            save();
          } else if (r.outcome === "failed" && r.retryable && !r.unconfirmed) still.push(item);
          else if (r.outcome === "failed") finalizeDailyFailure(item.label, item.jobKey, r);
          else result.skipped.push(`${item.label}: ${r.outcome}`);
        } else {
          log(`[irt] ${item.label}: ${r.outcome} (retry ${attempt}/${maxSendAttempts}, ${item.built.refs.length} shipment${item.built.refs.length === 1 ? "" : "s"})${r.reason ? ` - ${r.reason}` : ""}`);
          if (r.outcome === "sent" || r.outcome === "preview") {
            item.built.refs.forEach((ref) => item.sentNow?.add(ref));
            acceptStow(item.label, item.built, r);
          } else if (r.outcome === "failed" && r.retryable && !r.unconfirmed) still.push(item);
          else if (r.outcome === "failed") finalizeStowFailure(item.label, r);
          else result.skipped.push(`${item.label}: ${r.outcome}${r.reason ? ` - ${r.reason}` : ""}`);
        }
      }
      pending = still;
    }
    for (const item of pending) {
      const r = item.last ?? { outcome: "failed", reason: "send failed" };
      log(`[irt] ${item.label}: giving up after ${maxSendAttempts} send attempt(s) - ${r.reason ?? r.outcome}`);
      if (item.kind === "daily") finalizeDailyFailure(item.label, item.jobKey, r);
      else finalizeStowFailure(item.label, r);
    }
  }

  // ---- daily jobs ---------------------------------------------------------------------------------------------
  for (const { job, stores: jobStores, slotMin } of dailyDue) {
    const slot = slotMin ?? resolveSlotMin(job.id);
    const slotTag = formatSlotMin(slot);
    for (const store of jobStores) {
      const snap = snaps[store];
      const key = jobKey(today, job.id, store, slot);
      const label = `${job.id}/${store}`;
      if (!snap) {
        result.failed.push(`${label}: no data`);
        continue;
      }
      if (job.id !== "iol" && snap.shipmentsComplete === false) {
        log(`[irt] ${label}: will retry next tick - shipment list incomplete (${snap.errors?.shipments ?? "fetch failed"})`);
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
        log(`[irt] ${label}: will retry next tick - ${built.reason}`);
        if (persistSent) bumpAttempt(state, key, nowMs);
        result.failed.push(`${label}: ${built.reason}`);
        continue;
      }
      // Slot tag keeps each 2h window a distinct Report Bot client_ref (morning send must not block 08:00).
      const clientRef = `irt-${job.id}-${store}-${today}-${slotTag}`;
      const r = await deliver({ built, store, dedupeKey: key, clientRef });
      log(`[irt] ${label}: ${r.outcome}${r.reason ? ` - ${r.reason}` : ""}${r.via ? ` (${r.via})` : ""}`);
      if (r.outcome === "sent") {
        acceptDaily(label, key, built, r);
      } else if (r.outcome === "policy") {
        result.skipped.push(`${label}: ${r.reason}`);
        if (persistSent) markJobDone(state, key, nowMs, "policy");
        save();
      } else if (r.outcome === "failed") {
        // Unconfirmed 504: the card may already be in the group and the bot forgot client_ref — do not retry in-tick.
        if (r.retryable && !r.unconfirmed && maxSendAttempts > 1 && deliverEnabled) {
          retryQueue.push({ kind: "daily", label, built, store, dedupeKey: key, clientRef, jobKey: key, last: r });
        } else {
          finalizeDailyFailure(label, key, r);
        }
      } else {
        result.skipped.push(`${label}: ${r.outcome}`);
      }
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
        const dedupeKey = `stow|${store}|${refsKey}${slot}`;
        const clientRef = `irt-stow-${store}-${refsKey}${slot}`;
        const r = await deliver({ built, store, dedupeKey, clientRef });
        log(`[irt] ${label}: ${r.outcome} (${built.refs.length} shipment${built.refs.length === 1 ? "" : "s"})${r.reason ? ` - ${r.reason}` : ""}`);
        if (r.outcome === "sent" || r.outcome === "preview") {
          built.refs.forEach((ref) => sentNow.add(ref));
          acceptStow(label, built, r);
          continue;
        }
        if (r.outcome === "failed") {
          if (r.retryable && !r.unconfirmed && maxSendAttempts > 1 && deliverEnabled) {
            retryQueue.push({ kind: "stow", label, built, store, dedupeKey, clientRef, sentNow, last: r });
          } else {
            finalizeStowFailure(label, r);
          }
        } else {
          result.skipped.push(`${label}: ${r.outcome}${r.reason ? ` - ${r.reason}` : ""}`);
        }
        break;
      }
    }
    if (persistPoll) state.lastPollAt = nowMs;
  }

  await flushSendRetries();

  // ---- dashboard ----------------------------------------------------------------------------------------------
  if (deps.postPortal && scrape.stores?.length) {
    const p = await deps.postPortal(scrape);
    if (p && !p.ok && !p.skipped) log(`[irt] portal snapshot not saved: ${p.reason}`);
    else if (p?.skipped && p.reason) log(`[irt] portal snapshot skipped: ${p.reason}`);
    else if (p?.ok) log("[irt] portal snapshot saved");
  }

  save();
  return result;
}
