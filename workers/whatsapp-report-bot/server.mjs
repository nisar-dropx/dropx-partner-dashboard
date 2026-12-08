// DropX Report Bot worker: holds one WhatsApp linked-device session, forwards
// report images from portal-enabled groups, and sends what the portal asks.
// It keeps nothing important on its own disk: the WhatsApp login and message records
// live in the portal, so the worker can be redeployed or moved without re-linking.
import http from "node:http";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { Boom } from "@hapi/boom";
import {
  Browsers,
  BufferJSON,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  makeWASocket,
  normalizeMessageContent,
  proto
} from "@whiskeysockets/baileys";
import { clearRemoteSession, hasRemoteSession, useRemoteAuthState } from "./auth-state.mjs";
import {
  backoffMs,
  bearerMatches,
  EventQueue,
  GROUP_JID,
  DIRECT_JID,
  identityKeys,
  parseDirectAllowlist,
  ChatLog,
  chatEntry,
  cleanMentions,
  imageMagicOk,
  Lru,
  MEDIA_REF,
  mediaUploadComplete,
  messageSeconds,
  myIds,
  newRef,
  normalizeConfig,
  normalizeOperationalEvent,
  participantIsMe,
  pruneBefore,
  startOfLocalDayMs,
  readJson,
  validateSend,
  writeJsonAtomic
} from "./lib.mjs";

const PORT = Number(process.env.PORT || 8090);
const WORKER_TOKEN = String(process.env.WORKER_TOKEN || "").trim();
const PORTAL_URL = String(process.env.PORTAL_URL || "https://ops.dropxlogistics.com").trim().replace(/\/+$/, "");
// Hosts publish the service's own address; the worker reports it so nobody copies it by hand.
const PUBLIC_URL = (() => {
  const explicit = String(process.env.WORKER_PUBLIC_URL || "").trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  if (process.env.RAILWAY_PUBLIC_DOMAIN) return `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`;
  if (process.env.RENDER_EXTERNAL_URL) return process.env.RENDER_EXTERNAL_URL.replace(/\/+$/, "");
  if (process.env.FLY_APP_NAME) return `https://${process.env.FLY_APP_NAME}.fly.dev`;
  return null;
})();
// Only a cache: losing it costs a re-download from WhatsApp, never data.
const DATA_DIR = process.env.DATA_DIR || path.join(os.tmpdir(), "dropx-report-bot");
const MEDIA_DIR = path.join(DATA_DIR, "media");
const EVENTS_DIR = path.join(DATA_DIR, "events");
const CHATS_DIR = path.join(DATA_DIR, "chats");
const CONFIG_FILE = path.join(DATA_DIR, "config.json");
const SENT_FILE = path.join(DATA_DIR, "sent-refs.json");
// Photo cache keeps today's images only (local midnight). Override with MEDIA_DAY_TZ.
const MEDIA_DAY_TZ = String(process.env.MEDIA_DAY_TZ || "Asia/Kolkata").trim() || "Asia/Kolkata";
const MAX_MEDIA_BYTES = Math.max(Number(process.env.MAX_MEDIA_BYTES || 12 * 1024 * 1024), 1024 * 1024);
// Matches the portal's cut-off for accepting a message as a new submission.
const MAX_MESSAGE_AGE_SECONDS = 6 * 60 * 60;
// Vercel rejects request bodies over 4.5 MB; stay well under it per event batch.
const MAX_BATCH_BYTES = 3 * 1024 * 1024;
const MAX_RECORD_BYTES = 100_000;
const DEVICE_NAME = String(process.env.DEVICE_NAME || "DropX Report Bot").slice(0, 40);
// Floor WhatsApp started rejecting around 2026-11-30 (405 / no QR). Never fall back below this.
const MIN_WA_VERSION = [2, 3000, 1043857761];
const PINNED_WA_VERSION = [2, 3000, 1056653580];
const logger = pino({ level: process.env.LOG_LEVEL || "info" });
const baileysLogger = logger.child({ module: "baileys" }, { level: process.env.BAILEYS_LOG_LEVEL || "warn" });

function versionAtLeast(version, minimum) {
  for (let i = 0; i < 3; i++) {
    const a = Number(version?.[i] || 0);
    const b = Number(minimum[i] || 0);
    if (a > b) return true;
    if (a < b) return false;
  }
  return true;
}

async function resolveWaWebVersion() {
  const attempts = [];
  try {
    const { version } = await fetchLatestWaWebVersion();
    attempts.push({ source: "wa-web", version: version?.join?.(".") ?? String(version) });
    if (versionAtLeast(version, MIN_WA_VERSION)) {
      return { version, versionSource: "wa-web", attempts };
    }
  } catch (error) {
    attempts.push({ source: "wa-web", error: error instanceof Error ? error.message : String(error) });
  }
  try {
    const { version } = await fetchLatestBaileysVersion();
    attempts.push({ source: "baileys-manifest", version: version?.join?.(".") ?? String(version) });
    if (versionAtLeast(version, MIN_WA_VERSION)) {
      return { version, versionSource: "baileys-manifest", attempts };
    }
  } catch (error) {
    attempts.push({ source: "baileys-manifest", error: error instanceof Error ? error.message : String(error) });
  }
  attempts.push({ source: "pinned", version: PINNED_WA_VERSION.join(".") });
  return { version: PINNED_WA_VERSION, versionSource: "pinned", attempts };
}

if (!WORKER_TOKEN || WORKER_TOKEN.length < 20) {
  logger.fatal("WORKER_TOKEN is missing or too short. Copy it from Ops Pulse → Settings → Report Bot setup.");
  process.exit(1);
}
if (!/^https?:\/\//.test(PORTAL_URL)) {
  logger.fatal("PORTAL_URL must be the portal address, for example https://ops.dropxlogistics.com");
  process.exit(1);
}

const queue = new EventQueue(EVENTS_DIR);
const messageCache = new Lru(500); // recent group messages, for quoting replies
/** Full outbound protos for Baileys getMessage retries (stops "Waiting for this message"). */
const outboundMessages = new Lru(2000); // id -> message proto
// Live chat view for the portal: recent messages per group, persisted across restarts.
const chatLog = new ChatLog(500);
const botMessageIds = new Lru(2000); // ids the bot itself sent, never forwarded back

function rememberOutbound(sent) {
  const id = sent?.key?.id;
  if (!id || !sent?.message) return;
  outboundMessages.set(id, sent.message);
  messageCache.set(id, sent);
  scheduleOutboundPersist();
}

// Debounced chat persistence: a pending write per group, flushed within 2s of a change.
// Files are stored as { groupId, messages } so they can be re-hydrated on restart.
const chatPersistTimers = new Map();
function chatFile(groupId) {
  return path.join(CHATS_DIR, `${groupId.replace(/[^a-z0-9]/gi, "_")}.json`);
}
function scheduleChatPersist(groupId) {
  const existing = chatPersistTimers.get(groupId);
  if (existing) clearTimeout(existing);
  chatPersistTimers.set(groupId, setTimeout(async () => {
    chatPersistTimers.delete(groupId);
    const messages = chatLog.list(groupId);
    await writeJsonAtomic(chatFile(groupId), { groupId, messages }).catch(() => {});
  }, 2000));
}
let sentRefs = new Lru(1000); // client_ref -> result, so a retried /send never posts twice
/** In-flight /send work keyed by client_ref so retries await the same attempt. */
const sendInFlight = new Map();
/** Waiters for WhatsApp server ack (status ≥ SERVER_ACK) keyed by message id. */
const pendingAcks = new Map();
/** Group delivery waiters — only resolve on positive evidence (echo / participant receipt). */
const pendingGroupDeliveries = new Map();
/** Recent status updates so a fast SERVER_ACK before waitForServerAck registers is not missed. */
const recentMessageStatus = new Lru(500);
/** Recent confirmed group deliveries so a fast echo/receipt is not missed. */
const recentGroupDeliveries = new Lru(500);
const SEND_ACK_TIMEOUT_MS = Math.max(5_000, Number(process.env.SEND_ACK_TIMEOUT_MS || 25_000));
/** Groups need longer: media upload + receipt fan-out is slower than DM SERVER_ACK. */
const GROUP_DELIVERY_TIMEOUT_MS = Math.max(SEND_ACK_TIMEOUT_MS, Number(process.env.GROUP_DELIVERY_TIMEOUT_MS || 45_000));
/**
 * Optional: wait for group receipts before ✅. Default OFF — Baileys often never
 * emits group receipts on this linked-device setup, which made Site Summary hang
 * for 120s and still leave "Waiting for this message" stubs from timed-out uploads.
 * False ✅ from accept-id alone is prevented by mediaUploadComplete + stub delete
 * + non-poisoning late-accept handling, not by this wait.
 */
const REQUIRE_GROUP_DELIVERY = /^(1|true|yes)$/i.test(String(process.env.REQUIRE_GROUP_DELIVERY || ""));
/**
 * After Baileys returns an id, wait this long for a real group receipt before ✅.
 * Accept-id alone was logging Site Summary success while war rooms stayed empty
 * (linked-device fan-out often never happens). Keep short so cold sockets fail fast.
 * Set 0 to disable. Full REQUIRE_GROUP_DELIVERY still uses GROUP_DELIVERY_TIMEOUT_MS.
 */
const GROUP_RECEIPT_WAIT_MS = Math.max(0, Number(process.env.GROUP_RECEIPT_WAIT_MS || 15_000));
/**
 * Hard cap for sock.sendMessage. Give media uploads enough time to finish in-request
 * so we do not abandon mid-upload (that creates permanent Waiting stubs in the group).
 */
const SEND_ACCEPT_TIMEOUT_MS = Math.max(5_000, Number(process.env.SEND_ACCEPT_TIMEOUT_MS || 60_000));
const SEND_ACCEPT_GRACE_MS = Math.max(0, Number(process.env.SEND_ACCEPT_GRACE_MS || 15_000));
/** One WhatsApp outbound at a time so a hung upload cannot starve the next Site Summary send. */
let sendChain = Promise.resolve();
function withSendLock(work) {
  const run = sendChain.then(() => work(), () => work());
  sendChain = run.then(() => undefined, () => undefined);
  return run;
}
/** Wedged companion: repeated accept timeouts → soft reconnect (keeps link, clears hung uploads). */
let consecutiveAcceptTimeouts = 0;
function noteAcceptSuccess() {
  consecutiveAcceptTimeouts = 0;
}
function noteAcceptTimeout() {
  consecutiveAcceptTimeouts += 1;
  if (consecutiveAcceptTimeouts < 2) return;
  consecutiveAcceptTimeouts = 0;
  logger.error("recycling WhatsApp socket after consecutive accept timeouts");
  setTimeout(() => {
    if (session.manualStop || session.reconnectTimer) return;
    closeSocket(true);
    scheduleReconnect();
  }, 250);
}
const SERVER_ACK = proto.WebMessageInfo.Status.SERVER_ACK;
const ERROR_STATUS = proto.WebMessageInfo.Status.ERROR;
let config = normalizeConfig(null);
const OUTBOUND_FILE = path.join(DATA_DIR, "outbound-messages.json");
let outboundPersistTimer = null;

function scheduleOutboundPersist() {
  if (outboundPersistTimer) clearTimeout(outboundPersistTimer);
  outboundPersistTimer = setTimeout(async () => {
    outboundPersistTimer = null;
    try {
      const rows = outboundMessages.entries().slice(-500).map(([id, message]) => ({ id, message }));
      await mkdir(path.dirname(OUTBOUND_FILE), { recursive: true });
      const temp = `${OUTBOUND_FILE}.${process.pid}.tmp`;
      // BufferJSON keeps mediaKey bytes intact so getMessage retries can re-relay media.
      await writeFile(temp, JSON.stringify(rows, BufferJSON.replacer));
      await rename(temp, OUTBOUND_FILE);
    } catch {
      /* ignore persist failures */
    }
  }, 1500);
}

async function loadOutboundPersist() {
  try {
    const raw = await readFile(OUTBOUND_FILE, "utf8");
    const rows = JSON.parse(raw, BufferJSON.reviver);
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (row?.id && row?.message) outboundMessages.set(row.id, row.message);
    }
    logger.info({ count: outboundMessages.entries().length }, "loaded outbound message store for getMessage retries");
  } catch {
    /* first boot */
  }
}

function noteMessageStatus(messageId, status) {
  if (!messageId || status == null) return;
  recentMessageStatus.set(messageId, status);
  const waiter = pendingAcks.get(messageId);
  if (waiter) {
    if (status === ERROR_STATUS) {
      waiter.reject(Object.assign(new Error("WhatsApp rejected the message (group may be admin-only or the bot was removed)."), { status: 502 }));
    } else if (status >= SERVER_ACK) {
      waiter.resolve(status);
    }
  }
  const groupWaiter = pendingGroupDeliveries.get(messageId);
  if (groupWaiter) {
    if (status === ERROR_STATUS) {
      groupWaiter.reject(Object.assign(new Error("WhatsApp rejected the message (group may be admin-only or the bot was removed)."), { status: 502 }));
    } else if (status >= SERVER_ACK) {
      // Rare for groups, but if WhatsApp does emit status, treat it as delivery proof.
      recentGroupDeliveries.set(messageId, groupWaiter.groupJid);
      groupWaiter.resolve(true);
    }
  }
}

function noteGroupDelivery(messageId, groupJid) {
  if (!messageId || !groupJid || !GROUP_JID.test(groupJid)) return;
  recentGroupDeliveries.set(messageId, groupJid);
  const waiter = pendingGroupDeliveries.get(messageId);
  if (waiter && waiter.groupJid === groupJid) waiter.resolve(true);
}

function waitForServerAck(messageId, seedStatus = null) {
  if (seedStatus === ERROR_STATUS) {
    return Promise.reject(Object.assign(new Error("WhatsApp rejected the message (group may be admin-only or the bot was removed)."), { status: 502 }));
  }
  const known = seedStatus ?? recentMessageStatus.get(messageId);
  if (known === ERROR_STATUS) {
    return Promise.reject(Object.assign(new Error("WhatsApp rejected the message (group may be admin-only or the bot was removed)."), { status: 502 }));
  }
  if (known != null && known >= SERVER_ACK) return Promise.resolve(known);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingAcks.delete(messageId);
      reject(Object.assign(new Error("WhatsApp did not acknowledge the message in time. Check that the bot is still in the group and allowed to post."), { status: 504 }));
    }, SEND_ACK_TIMEOUT_MS);
    pendingAcks.set(messageId, {
      resolve(status) {
        clearTimeout(timer);
        pendingAcks.delete(messageId);
        resolve(status);
      },
      reject(error) {
        clearTimeout(timer);
        pendingAcks.delete(messageId);
        reject(error);
      }
    });
    const again = recentMessageStatus.get(messageId);
    if (again === ERROR_STATUS) {
      pendingAcks.get(messageId)?.reject(Object.assign(new Error("WhatsApp rejected the message (group may be admin-only or the bot was removed)."), { status: 502 }));
    } else if (again != null && again >= SERVER_ACK) {
      pendingAcks.get(messageId)?.resolve(again);
    }
  });
}

/**
 * Group sends: Baileys usually does not emit messages.update SERVER_ACK for groups.
 * Require a real receipt / server status — never a local fromMe upsert echo.
 * Upsert-only "success" made Site Summary / PPI log ✅ while war rooms stayed empty.
 */
function waitForGroupDelivery(messageId, groupJid, timeoutMs = GROUP_DELIVERY_TIMEOUT_MS) {
  if (recentGroupDeliveries.get(messageId) === groupJid) return Promise.resolve(true);
  const known = recentMessageStatus.get(messageId);
  if (known === ERROR_STATUS) {
    return Promise.reject(Object.assign(new Error("WhatsApp rejected the message (group may be admin-only or the bot was removed)."), { status: 502 }));
  }
  if (known != null && known >= SERVER_ACK) return Promise.resolve(true);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingGroupDeliveries.delete(messageId);
      reject(Object.assign(new Error("WhatsApp did not confirm the message in the group. It may not have been delivered — check the bot is still a member and allowed to post."), { status: 504 }));
    }, timeoutMs);
    pendingGroupDeliveries.set(messageId, {
      groupJid,
      resolve(value) {
        clearTimeout(timer);
        pendingGroupDeliveries.delete(messageId);
        resolve(value);
      },
      reject(error) {
        clearTimeout(timer);
        pendingGroupDeliveries.delete(messageId);
        reject(error);
      }
    });
    if (recentGroupDeliveries.get(messageId) === groupJid) {
      pendingGroupDeliveries.get(messageId)?.resolve(true);
    } else {
      const again = recentMessageStatus.get(messageId);
      if (again === ERROR_STATUS) {
        pendingGroupDeliveries.get(messageId)?.reject(Object.assign(new Error("WhatsApp rejected the message (group may be admin-only or the bot was removed)."), { status: 502 }));
      } else if (again != null && again >= SERVER_ACK) {
        pendingGroupDeliveries.get(messageId)?.resolve(true);
      }
    }
  });
}

const session = {
  sock: null,
  state: "idle",
  qr: null,
  pairingCode: null,
  pairingPhone: null,
  lastError: null,
  manualStop: false,
  reconnectFailures: 0,
  reconnectTimer: null,
  /** Full Baileys group metadata — feeds cachedGroupMetadata so sends skip slow IQs. */
  groupMetadata: new Map(),
  connectedAt: 0, // ms since epoch when state went "open"
  groups: new Map(), // id -> { subject, size, announce }
  waVersion: null,
  waVersionSource: null
};

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(payload), "cache-control": "no-store" });
  res.end(payload);
}

function readBody(req, limit = 100_000) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > limit) {
        reject(Object.assign(new Error("Request body too large."), { status: 413 }));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error("Body must be JSON."), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

async function portalFetch(pathname, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    return await fetch(`${PORTAL_URL}${pathname}`, {
      ...init,
      headers: { authorization: `Bearer ${WORKER_TOKEN}`, "content-type": "application/json", ...(init.headers ?? {}) },
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

/** The WhatsApp login store in the portal. Throws on failure so a key is never assumed saved. */
async function authCall(body) {
  const response = await portalFetch("/api/report-bot/worker/auth", { method: "POST", body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`Portal session store returned HTTP ${response.status}`);
  return response.json();
}

function statusEvent() {
  return {
    type: "status",
    state: session.state,
    me: session.sock?.user ? { id: session.sock.user.id, name: session.sock.user.name ?? null } : null,
    error: session.lastError,
    public_url: PUBLIC_URL
  };
}

function setState(state, error = null) {
  session.state = state;
  session.lastError = error;
  if (state !== "qr") session.qr = null;
  if (state !== "pairing") session.pairingCode = null;
  queue.push(statusEvent()).catch(() => {});
}

async function wipeSession() {
  await clearRemoteSession(authCall).catch((error) => logger.error({ err: error }, "could not clear the saved session"));
  session.groups.clear();
  session.groupMetadata.clear();
}

function closeSocket(graceful = false) {
  if (session.reconnectTimer) clearTimeout(session.reconnectTimer);
  session.reconnectTimer = null;
  const sock = session.sock;
  session.sock = null;
  if (sock) {
    sock.ev.removeAllListeners();
    try {
      // A graceful close (shutdown/reconnect) tells WhatsApp the device is restarting.
      // WhatsApp then sends RECENT history on the next connection so chat history restores.
      // A non-graceful close (logout/wipe) passes undefined to avoid sending anything.
      sock.end(graceful ? new Boom("Restart", { statusCode: DisconnectReason.restartRequired }) : undefined);
    } catch {
      // already closed
    }
  }
}

let groupsRefresh = null;
const groupMetaInflight = new Map(); // jid -> Promise
async function refreshGroups() {
  if (!session.sock || session.state !== "open") return [];
  // Deduplicate — parallel groupFetchAllParticipating calls wedge the companion.
  if (groupsRefresh) return groupsRefresh;
  groupsRefresh = (async () => {
    const all = await session.sock.groupFetchAllParticipating();
    session.groups.clear();
    // Keep prior metadata cache entries that still participate (avoid re-IQ on every refresh).
    const nextMeta = new Map();
    let withParticipants = 0;
    for (const group of Object.values(all)) {
      const prev = session.groupMetadata.get(group.id);
      const use = (Array.isArray(group.participants) && group.participants.length > 0)
        ? group
        : (prev && Array.isArray(prev.participants) && prev.participants.length > 0 ? prev : group);
      nextMeta.set(group.id, use);
      const size = Array.isArray(use.participants) ? use.participants.length : 0;
      if (size > 0) withParticipants += 1;
      session.groups.set(group.id, { subject: use.subject ?? "", size, announce: Boolean(use.announce) });
    }
    session.groupMetadata.clear();
    for (const [id, meta] of nextMeta) session.groupMetadata.set(id, meta);
    logger.info({ groups: session.groups.size, withParticipants }, "refreshed participating groups for send cache");
    return [...session.groups.entries()].map(([id, group]) => ({ id, ...group }));
  })();
  try {
    return await groupsRefresh;
  } finally {
    groupsRefresh = null;
  }
}

function groupParticipants(meta) {
  const raw = meta?.participants;
  const list = Array.isArray(raw) ? raw : (raw && typeof raw === "object" ? Object.values(raw) : []);
  // War rooms are addressingMode=lid. Baileys 6.7 maps participants.map(p => p.id) into
  // getUSyncDevices; feeding @lid ids yields empty device lists → local message id, no
  // fan-out, no receipts (Site Summary ✅ while TTB3 stays empty). Prefer PN jid for
  // device enum and force pn addressing in prepareGroupMetaForSend().
  const preferPn = meta?.addressingMode === "lid";
  return list.map((participant) => {
    if (!participant || typeof participant !== "object") return participant;
    const pn = participant.jid || participant.phoneNumber || null;
    const lid = participant.lid || (String(participant.id || "").includes("@lid") ? participant.id : null);
    const id = preferPn
      ? (pn || participant.id || lid)
      : (participant.id || pn || lid);
    return { ...participant, id, jid: pn || participant.jid || null, lid: lid || participant.lid || null };
  }).filter((participant) => participant?.id);
}

/** Copy of group metadata shaped so Baileys 6.7 can fan out to LID war rooms. */
function prepareGroupMetaForSend(meta) {
  if (!meta) return meta;
  const participants = groupParticipants(meta);
  if (meta.addressingMode !== "lid") {
    return { ...meta, participants };
  }
  return {
    ...meta,
    addressingMode: "pn",
    participants: participants.map((participant) => ({
      ...participant,
      // Device sync + skmsg addressing on 6.7 work with PN ids for these groups.
      id: participant.jid || participant.id
    })).filter((participant) => participant.id)
  };
}

/** One groupMetadata IQ per jid, cached — Baileys needs participants[] or it re-fetches every send. */
async function ensureGroupSendCache(jid) {
  const hit = session.groupMetadata.get(jid);
  if (hit && groupParticipants(hit).length > 0) {
    return prepareGroupMetaForSend(hit);
  }
  if (!session.sock || session.state !== "open") return null;
  const existing = groupMetaInflight.get(jid);
  if (existing) return existing;
  const pending = (async () => {
    // Cold cache: IQ once, store raw, return PN-shaped copy for Baileys 6.7 fan-out.
    const meta = await rawGroupMetadataSafe(jid);
    session.groupMetadata.set(jid, meta);
    const parts = groupParticipants(meta);
    session.groups.set(jid, {
      subject: meta.subject ?? session.groups.get(jid)?.subject ?? "",
      size: parts.length,
      announce: Boolean(meta.announce)
    });
    logger.info({
      jid,
      participants: parts.length,
      addressingMode: meta.addressingMode ?? null
    }, "warmed group metadata for send cache");
    return prepareGroupMetaForSend(meta);
  })();
  groupMetaInflight.set(jid, pending);
  try {
    return await pending;
  } finally {
    groupMetaInflight.delete(jid);
  }
}

/** Raw Baileys groupMetadata without our send-shaping patch (set after socket starts). */
let rawGroupMetadataSafe = async (jid) => {
  if (!session.sock) throw new Error("no socket");
  return session.sock.groupMetadata(jid);
};

async function forwardMessage(msg) {
  const groupId = msg.key?.remoteJid;
  // Private chats and disabled groups are never forwarded.
  if (!groupId || !GROUP_JID.test(groupId) || !config.groups.includes(groupId)) return;
  const messageId = msg.key.id;
  if (!messageId || botMessageIds.has(messageId)) return;
  if (msg.key.fromMe && !config.include_own_messages) return;
  // History replayed after a re-link is not a fresh report; the portal would drop it
  // anyway, so don't spend bandwidth downloading its images.
  if (Date.now() / 1000 - messageSeconds(msg.messageTimestamp) > MAX_MESSAGE_AGE_SECONDS) return;
  messageCache.set(messageId, msg);
  const base = normalizeOperationalEvent(msg, {
    groupId,
    groupName: session.groups.get(groupId)?.subject ?? null,
    normalize: normalizeMessageContent,
    isBot: (id) => botMessageIds.has(id)
  });
  if (!base) return; // voice, video, stickers, contacts, location, reactions, …
  if (!base.needs_media) {
    await queue.push({
      ...base,
      media: null,
      message_record: null
    });
    return;
  }
  if (base.size && base.size > MAX_MEDIA_BYTES) {
    logger.info({ groupId, messageId, size: base.size }, "skipping oversized image");
    return;
  }
  // Download now while WhatsApp's link is fresh; the bytes are only a local cache.
  const buffer = await downloadMediaMessage(msg, "buffer", {}, { logger: baileysLogger, reuploadRequest: session.sock.updateMediaMessage });
  if (!buffer?.length || buffer.length > MAX_MEDIA_BYTES) return;
  const ref = newRef();
  await writeFile(path.join(MEDIA_DIR, `${ref}.bin`), buffer);
  // The message record (a few KB) lets any worker download this image again later.
  const record = JSON.stringify({ key: msg.key, message: msg.message, messageTimestamp: msg.messageTimestamp }, BufferJSON.replacer);
  await queue.push({
    ...base,
    caption: base.caption,
    media: { ref, mime: base.mime, size: buffer.length },
    message_record: record.length <= MAX_RECORD_BYTES ? record : null
  });
}

function scheduleReconnect() {
  if (session.manualStop || session.reconnectTimer) return;
  const delay = backoffMs(session.reconnectFailures++);
  logger.info({ delay }, "reconnecting");
  session.reconnectTimer = setTimeout(() => {
    session.reconnectTimer = null;
    startSocket({ method: "qr" }).catch((error) => {
      logger.error({ err: error }, "reconnect failed");
      scheduleReconnect();
    });
  }, delay);
}

async function startSocket({ method, phone = null }) {
  closeSocket(true);
  session.manualStop = false;
  session.pairingPhone = method === "code" ? phone : null;
  const { state: authState, saveCreds, registered } = await useRemoteAuthState(authCall);
  // Prefer live web.whatsapp.com revision. fetchLatestBaileysVersion() can report
  // isLatest:true while returning a stale build that WhatsApp rejects (405 / no QR).
  const { version, versionSource, attempts } = await resolveWaWebVersion();
  session.waVersion = version.join(".");
  session.waVersionSource = versionSource;
  logger.info({ version: session.waVersion, versionSource, attempts }, "whatsapp web version");
  const sock = makeWASocket({
    version,
    // Cache keys in memory so every message doesn't round-trip to the portal.
    auth: { creds: authState.creds, keys: makeCacheableSignalKeyStore(authState.keys, baileysLogger) },
    logger: baileysLogger,
    browser: Browsers.ubuntu(DEVICE_NAME),
    printQRInTerminal: false,
    // Companion must look online or WhatsApp often accepts local group sends
    // without fan-out / receipts (Site Summary ✅ while war rooms stay empty).
    markOnlineOnConnect: true,
    syncFullHistory: false,
    // Allow RECENT history sync (last ~50 messages per group on reconnect, like WhatsApp Web).
    // Block INITIAL_BOOTSTRAP and FULL which send thousands of messages and cause decrypt floods.
    shouldSyncHistoryMessage: (msg) => {
      const t = proto.HistorySync.HistorySyncType;
      return msg.syncType === t.RECENT || msg.syncType === t.PUSH_NAME;
    },
    // Allow Baileys to request re-keying from senders when group session keys
    // are stale after a long offline period ("No session found" errors).
    retryRequestDelayMs: 250,
    // Give WhatsApp more time to respond on slow connections / after long sleep.
    connectTimeoutMs: 60_000,
    // Allow 2 minutes for each init query (fetchProps etc.) on reconnect.
    // The default is 60s, which is too short when Render wakes from sleep.
    defaultQueryTimeoutMs: 120_000,
    // Re-fire init queries on every reconnect so WhatsApp re-delivers any
    // pending group events missed while the socket was down.
    fireInitQueries: true,
    // Peers ask for the original ciphertext/media when decrypt fails. Without this they
    // show "Waiting for this message" forever (especially group media after a cold send).
    maxMsgRetryCount: 5,
    getMessage: async (key) => {
      const id = key?.id;
      if (!id) return undefined;
      const outbound = outboundMessages.get(id);
      if (outbound) return outbound;
      const cached = messageCache.get(id)?.message;
      if (cached) return cached;
      logger.warn({ id, remoteJid: key?.remoteJid ?? null }, "getMessage miss — peer cannot recover media");
      return undefined;
    },
    // Prevent per-send groupMetadata IQ (war rooms were 40–90s; Testing ~1s).
    // Baileys only uses this when Array.isArray(participants) && length — normalize first.
    cachedGroupMetadata: async (jid) => {
      const hit = session.groupMetadata.get(jid);
      if (!hit || groupParticipants(hit).length === 0) return undefined;
      return prepareGroupMetaForSend(hit);
    },
  });
  // Baileys may still call the internal groupMetadata helper; patch the public method
  // and keep the cache normalized for the socket-level callback above.
  const rawGroupMetadata = sock.groupMetadata.bind(sock);
  rawGroupMetadataSafe = rawGroupMetadata;
  sock.groupMetadata = async (jid) => {
    const hit = session.groupMetadata.get(jid);
    if (hit && groupParticipants(hit).length > 0) {
      return prepareGroupMetaForSend(hit);
    }
    const meta = await rawGroupMetadata(jid);
    if (meta?.id) {
      session.groupMetadata.set(meta.id, meta);
      session.groups.set(meta.id, {
        subject: meta.subject ?? "",
        size: groupParticipants(meta).length,
        announce: Boolean(meta.announce)
      });
      return prepareGroupMetaForSend(meta);
    }
    return meta;
  };
  session.sock = sock;
  setState("connecting");
  logger.info({ registered }, "starting whatsapp socket");
  let pairingRequested = false;

  sock.ev.on("creds.update", () => saveCreds().catch((error) => logger.error({ err: error }, "could not save credentials")));

  sock.ev.on("connection.update", async (update) => {
    if (session.sock !== sock) return;
    const { connection, lastDisconnect, qr } = update;
    if (qr) {
      if (session.pairingPhone && !pairingRequested) {
        pairingRequested = true;
        try {
          const code = await sock.requestPairingCode(session.pairingPhone);
          setState("pairing");
          session.pairingCode = code?.match(/.{1,4}/g)?.join("-") ?? code;
        } catch (error) {
          logger.error({ err: error }, "pairing code request failed");
          setState("idle", "Could not get a pairing code. Check the number, or use the QR code.");
          closeSocket();
        }
      } else if (!session.pairingPhone) {
        setState("qr");
        session.qr = qr;
      }
    }
    if (connection === "open") {
      session.reconnectFailures = 0;
      session.pairingPhone = null;
      session.connectedAt = Date.now();
      setState("open");
      sock.sendPresenceUpdate("available").catch(() => {});
      // Await participating groups before the first /send so Baileys cachedGroupMetadata
      // is warm — otherwise the first war-room post blocks on groupFetchAllParticipating.
      try {
        await refreshGroups();
        sock.sendPresenceUpdate("available").catch(() => {});
      } catch (error) {
        logger.warn({ err: error }, "group refresh failed");
      }
      logger.info({ me: sock.user?.id, groups: session.groups.size }, "whatsapp connected");
    }
    if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;
      const boomMsg = String(lastDisconnect?.error?.message || "");
      const wasRegistered = Boolean(sock.authState?.creds?.registered || sock.authState?.creds?.me?.id);
      session.sock = null;
      logger.warn(
        {
          code,
          boomMsg: boomMsg.slice(0, 200),
          wasRegistered,
          waVersion: session.waVersion,
          waVersionSource: session.waVersionSource
        },
        "whatsapp connection closed"
      );
      if (code === DisconnectReason.loggedOut) {
        await wipeSession();
        setState("logged_out", "WhatsApp unlinked this device. Link again from the portal.");
      } else if (code === DisconnectReason.connectionReplaced) {
        setState("closed", "This WhatsApp session was opened by another worker. Only one worker may run per number.");
      } else if (code === DisconnectReason.restartRequired) {
        // Normal right after linking: WhatsApp asks for a fresh connection.
        startSocket({ method: "qr" }).catch(() => scheduleReconnect());
      } else if (!wasRegistered) {
        const tooOld = code === 405 || /405|client.?too.?old|outdated/i.test(boomMsg);
        setState(
          "idle",
          tooOld
            ? "WhatsApp rejected this worker build (client too old). Redeploy Report Bot, then click Link again."
            : `Linking timed out (${code ?? "no-code"}). Click Link again in the portal.`
        );
      } else if (!session.manualStop) {
        setState("closed", lastDisconnect?.error?.message ?? "Connection lost.");
        scheduleReconnect();
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    for (const msg of messages ?? []) {
      const groupId = msg?.key?.remoteJid;
      if (groupId && GROUP_JID.test(groupId)) {
        // Do NOT treat fromMe upsert as delivery — it is only a local echo and
        // caused Site Summary/PPI to report war-room sends that never appeared.
        if (config.groups.includes(groupId)) {
          const entry = chatEntry(msg, { normalize: normalizeMessageContent, isBot: (id) => botMessageIds.has(id) });
          if (entry) {
            chatLog.add(groupId, entry);
            scheduleChatPersist(groupId);
          }
        } else {
          logger.info({ groupId, type, configGroups: config.groups.length }, "group message not in config.groups — not shown in chat");
        }
      }
      try {
        await forwardMessage(msg);
      } catch (error) {
        logger.warn({ err: error, id: msg?.key?.id }, "could not forward message");
      }
    }
  });

  // Load WhatsApp's own RECENT history on reconnect (last ~50 messages per group).
  // Only RECENT/PUSH_NAME syncs are allowed by shouldSyncHistoryMessage above,
  // so this never fires for the large INITIAL_BOOTSTRAP or FULL syncs.
  sock.ev.on("messaging-history.set", ({ messages }) => {
    if (!Array.isArray(messages)) return;
    let loaded = 0;
    let skippedGroup = 0;
    const groupsInHistory = new Set();
    for (const msg of messages) {
      const groupId = msg?.key?.remoteJid;
      if (!groupId || !GROUP_JID.test(groupId)) continue;
      groupsInHistory.add(groupId);
      if (!config.groups.includes(groupId)) { skippedGroup++; continue; }
      const entry = chatEntry(msg, { normalize: normalizeMessageContent, isBot: (id) => botMessageIds.has(id) });
      if (!entry) continue;
      chatLog.addRaw(groupId, entry); // addRaw: no persist trigger (bulk load)
      loaded += 1;
    }
    logger.info({ total: messages.length, loaded, skippedGroup, configGroups: config.groups.length, groupsInHistory: groupsInHistory.size }, "messaging-history.set processed");
    if (loaded) {
      // Persist all affected groups after bulk load
      const groups = new Set(messages.map((m) => m?.key?.remoteJid).filter((id) => id && GROUP_JID.test(id) && config.groups.includes(id)));
      for (const groupId of groups) scheduleChatPersist(groupId);
    }
  });

  sock.ev.on("messages.update", (updates) => {
    for (const update of updates ?? []) {
      noteMessageStatus(update?.key?.id, update?.update?.status);
    }
  });

  // Group fan-out: receipts (with or without participant / LID userJid) count as delivery.
  // Local fromMe upsert alone does not.
  sock.ev.on("message-receipt.update", (updates) => {
    for (const update of updates ?? []) {
      const id = update?.key?.id;
      const remoteJid = update?.key?.remoteJid || update?.key?.remoteJidAlt;
      // fromMe false is another participant's receipt about their own message — ignore.
      // fromMe true/undefined are our outbound bookkeeping (Baileys omits the flag on some acks).
      if (!id || update.key?.fromMe === false || !remoteJid) continue;
      const participant =
        update.key?.participant
        || update.key?.participantAlt
        || update.receipt?.userJid
        || update.receipt?.participant
        || null;
      if (GROUP_JID.test(remoteJid)) {
        logger.info({
          id,
          remoteJid,
          participant,
          receiptKeys: update.receipt ? Object.keys(update.receipt) : [],
          hasReceiptTimestamp: Boolean(update.receipt?.receiptTimestamp)
        }, "group message-receipt.update");
        // Any receipt update for our outbound group message means WhatsApp accepted
        // fan-out bookkeeping — participant may be omitted on server/device acks.
        noteGroupDelivery(id, remoteJid);
        noteMessageStatus(id, SERVER_ACK);
      } else {
        noteMessageStatus(id, SERVER_ACK);
      }
    }
  });

  sock.ev.on("groups.update", (updates) => {
    for (const update of updates ?? []) {
      if (!update.id || !GROUP_JID.test(update.id)) continue;
      const known = session.groups.get(update.id) ?? { subject: "", size: 0, announce: false };
      session.groups.set(update.id, { ...known, ...(update.subject ? { subject: update.subject } : {}), ...(update.announce !== undefined ? { announce: Boolean(update.announce) } : {}) });
      if (config.groups.includes(update.id)) queue.push({ type: "group_updated", group_id: update.id, group_name: session.groups.get(update.id).subject }).catch(() => {});
    }
  });

  sock.ev.on("group-participants.update", ({ id, participants, action }) => {
    const mine = myIds(sock);
    const removedMe = action === "remove" && (participants ?? []).some((participant) => {
      if (participant && typeof participant === "object") return participantIsMe(participant, mine);
      return [...identityKeys(participant)].some((key) => mine.has(key));
    });
    if (removedMe) {
      session.groups.delete(id);
      session.groupMetadata.delete(id);
      queue.push({ type: "group_left", group_id: id }).catch(() => {});
    }
  });
}

async function sendToGroup(body) {
  const cached = sentRefs.get(body.client_ref);
  // Only short-circuit on a completed send with a real WhatsApp id.
  if (cached && !cached.pending && cached.id) {
    // Unconfirmed = socket gave an id but the group never acknowledged. Do not pretend
    // success (Site Summary logged ✅ while war rooms stayed empty) and do not re-post.
    if (cached.unconfirmed) {
      throw Object.assign(
        new Error("WhatsApp did not confirm the message in the group. It may not have been delivered — check the bot is still a member and allowed to post."),
        { status: 504, id: cached.id }
      );
    }
    return cached;
  }
  // Drop a stranded pending claim left by a crashed attempt (no live in-flight work).
  if (cached?.pending && !sendInFlight.has(body.client_ref)) sentRefs.delete(body.client_ref);

  const existing = sendInFlight.get(body.client_ref);
  if (existing) {
    try {
      return await existing;
    } catch {
      // Previous attempt failed — allow a fresh try with the same client_ref.
    }
  }

  const work = withSendLock(async () => {
    // Claim the idempotency key before the pre-send delay so a retried cron cannot
    // double-post while the first call is still composing.
    sentRefs.set(body.client_ref, { id: null, pending: true });
    try {
      if (!session.sock || session.state !== "open") throw Object.assign(new Error("WhatsApp is not connected."), { status: 503 });
      const isDirect = DIRECT_JID.test(body.to);
      const timing = { ensure_ms: 0, accept_ms: 0, participants: 0 };
      if (!isDirect) {
        // Membership from participating list; participants[] cached per jid for Baileys.
        if (!session.groups.has(body.to)) await refreshGroups();
        if (!session.groups.has(body.to)) {
          throw Object.assign(new Error("The linked number is not a member of this group."), { status: 422 });
        }
        const ensureStarted = Date.now();
        try {
          await ensureGroupSendCache(body.to);
        } catch (error) {
          logger.warn({ to: body.to, err: error?.message || String(error) }, "group metadata cache warm failed; send may be slow");
        }
        timing.ensure_ms = Date.now() - ensureStarted;
        timing.participants = groupParticipants(session.groupMetadata.get(body.to)).length;
      }
      const quotedId = body.quoted?.id && typeof body.quoted.id === "string" ? body.quoted.id : null;
      const quoted = quotedId
        ? messageCache.get(quotedId) ?? { key: { remoteJid: body.to, id: quotedId, fromMe: false, participant: body.quoted.participant || undefined }, message: { conversation: "" } }
        : undefined;
      // Mark online; a brief composing pulse helps cold linked-device fan-out on Render.
      session.sock.sendPresenceUpdate("available").catch(() => {});
      if (!isDirect) session.sock.sendPresenceUpdate("composing", body.to).catch(() => {});
      const mentions = cleanMentions(body.mentions);
      const hasImage = typeof body.image_base64 === "string" && body.image_base64.length > 0;
      const hasDocument = typeof body.document_base64 === "string" && body.document_base64.length > 0;
      let payload;
      let messageType = "text";
      let messageText = body.text;
      if (hasDocument) {
        const bytes = Buffer.from(body.document_base64, "base64");
        if (!bytes.length) throw Object.assign(new Error("document_base64 is empty."), { status: 422 });
        if (bytes.length > MAX_MEDIA_BYTES) throw Object.assign(new Error("document is too large."), { status: 413 });
        const caption = String(body.caption ?? "").trim().slice(0, 1024);
        payload = { document: bytes, fileName: body.filename, mimetype: body.mime, caption, ...(mentions.length ? { mentions } : {}) };
        messageType = "document";
        messageText = caption || body.filename;
      } else if (hasImage) {
        const bytes = Buffer.from(body.image_base64, "base64");
        if (!bytes.length) throw Object.assign(new Error("image_base64 is empty."), { status: 422 });
        if (bytes.length > MAX_MEDIA_BYTES) throw Object.assign(new Error("image is too large."), { status: 413 });
        if (!imageMagicOk(bytes)) throw Object.assign(new Error("image_base64 is not a valid PNG/JPEG/WebP."), { status: 422 });
        const caption = String(body.caption ?? body.text ?? "").trim().slice(0, 1024);
        payload = { image: bytes, caption, mimetype: body.mime || "image/jpeg", ...(mentions.length ? { mentions } : {}) };
        messageType = "image";
        messageText = caption || null;
      } else {
        payload = { text: body.text, ...(mentions.length ? { mentions } : {}) };
      }
      const raceAccept = (promise) => Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(
          () => reject(Object.assign(new Error("WhatsApp send timed out before the socket accepted the message."), { status: 504 })),
          SEND_ACCEPT_TIMEOUT_MS
        ))
      ]);
      const deleteStub = async (messageId) => {
        if (!messageId || !session.sock) return;
        try {
          await session.sock.sendMessage(body.to, { delete: { remoteJid: body.to, fromMe: true, id: messageId } });
          logger.warn({ messageId, to: body.to }, "deleted incomplete WhatsApp media stub");
        } catch (err) {
          logger.warn({ messageId, to: body.to, err: err?.message || String(err) }, "could not delete incomplete media stub");
        }
      };
      const rememberLateAccept = (promise) => {
        promise.then(async (late) => {
          const lateId = late?.key?.id;
          if (!lateId) return;
          if ((hasImage || hasDocument) && !mediaUploadComplete(late.message)) {
            logger.warn({ client_ref: body.client_ref, messageId: lateId, to: body.to }, "late send still missing media upload — deleting stub");
            await deleteStub(lateId);
            return;
          }
          // Keep proto for getMessage retries so peers can recover media if it did land.
          botMessageIds.set(lateId, true);
          rememberOutbound(late);
          if (late.status != null) noteMessageStatus(lateId, late.status);
          // Do NOT mark client_ref as a successful send. The HTTP caller already got 504;
          // writing {id} here made Site Summary's same-ref retry return ✅ while war rooms
          // stayed empty (cached late id, no new post, and often no visible message).
          logger.warn({ client_ref: body.client_ref, messageId: lateId, to: body.to }, "send finished after accept timeout (not claimed as success)");
        }).catch(() => {});
      };
      const acceptStarted = Date.now();
      const sendPromise = session.sock.sendMessage(body.to, payload, {
        ...(quoted ? { quoted } : {}),
        // Force the socket-level cache path; without participants Baileys still IQs metadata.
        useCachedGroupMetadata: true
      });
      let sent;
      try {
        sent = await raceAccept(sendPromise);
        timing.accept_ms = Date.now() - acceptStarted;
      } catch (acceptError) {
        timing.accept_ms = Date.now() - acceptStarted;
        if (acceptError?.status !== 504) throw acceptError;
        // Do not open a second sendMessage (that double-posts). Give the in-flight upload
        // more time — abandoning mid-upload leaves "Waiting for this message" stubs.
        logger.warn({ client_ref: body.client_ref, to: body.to, graceMs: SEND_ACCEPT_GRACE_MS }, "accept timeout; waiting on in-flight send");
        try {
          sent = await Promise.race([
            sendPromise,
            new Promise((_, reject) => setTimeout(() => reject(acceptError), SEND_ACCEPT_GRACE_MS))
          ]);
        } catch (graceError) {
          rememberLateAccept(sendPromise);
          noteAcceptTimeout();
          throw graceError;
        }
      }
      noteAcceptSuccess();
      session.sock.sendPresenceUpdate("paused", body.to).catch(() => {});
      const messageId = sent?.key?.id ?? null;
      if (!messageId) throw Object.assign(new Error("WhatsApp did not return a message id."), { status: 502 });
      if (sent.status === ERROR_STATUS) {
        throw Object.assign(new Error("WhatsApp rejected the message (group may be admin-only or the bot was removed)."), { status: 502 });
      }
      // Stub without mediaKey/directPath → chats show "Waiting for this message" and never load.
      if ((hasImage || hasDocument) && !mediaUploadComplete(sent.message)) {
        logger.error({ messageId, to: body.to, client_ref: body.client_ref }, "media upload incomplete after sendMessage");
        await deleteStub(messageId);
        throw Object.assign(new Error("WhatsApp did not finish uploading the image. Try again."), { status: 502 });
      }
      // Record this id before any optional delivery wait. The group echo must not enter report analysis.
      // Keep the full proto in outboundMessages so getMessage can satisfy peer media retries.
      botMessageIds.set(messageId, true);
      rememberOutbound(sent);
      if (sent.status != null) noteMessageStatus(messageId, sent.status);
      const result = { id: messageId, timing };
      logger.info({
        client_ref: body.client_ref,
        to: body.to,
        messageId,
        ...timing,
        media: hasImage || hasDocument ? mediaUploadComplete(sent.message) : null
      }, "send accepted");
      // Group fan-out proof: Baileys often returns an id while war rooms stay empty on Render
      // (old Railway host in dropx-monitor.zip was faster/more reliable). Do not ✅ without a receipt.
      if (!isDirect && GROUP_RECEIPT_WAIT_MS > 0) {
        const waitMs = REQUIRE_GROUP_DELIVERY ? GROUP_DELIVERY_TIMEOUT_MS : GROUP_RECEIPT_WAIT_MS;
        try {
          await waitForGroupDelivery(messageId, body.to, waitMs);
        } catch (confirmError) {
          sentRefs.set(body.client_ref, { id: messageId, unconfirmed: true });
          await writeJsonAtomic(SENT_FILE, sentRefs.entries()).catch(() => {});
          logger.warn({
            client_ref: body.client_ref,
            messageId,
            to: body.to,
            waitMs,
            err: confirmError instanceof Error ? confirmError.message : String(confirmError)
          }, "WhatsApp accepted the message but delivery was not confirmed in time");
          throw Object.assign(
            confirmError instanceof Error ? confirmError : new Error(String(confirmError)),
            { status: 504, id: messageId }
          );
        }
      } else if (isDirect && REQUIRE_GROUP_DELIVERY) {
        try {
          await waitForServerAck(messageId, sent.status ?? null);
        } catch (confirmError) {
          sentRefs.set(body.client_ref, { id: messageId, unconfirmed: true });
          await writeJsonAtomic(SENT_FILE, sentRefs.entries()).catch(() => {});
          throw Object.assign(
            confirmError instanceof Error ? confirmError : new Error(String(confirmError)),
            { status: 504, id: messageId }
          );
        }
      }
      // Persist only after confirmation (or when group receipt wait is disabled).
      sentRefs.set(body.client_ref, result);
      await writeJsonAtomic(SENT_FILE, sentRefs.entries()).catch(() => {});
      const quotedEntry = quotedId ? chatLog.list(body.to).find((entry) => entry.id === quotedId) : null;
      chatLog.add(body.to, {
        id: messageId, from: null, name: null, from_me: true, bot: true, ts: Math.floor(Date.now() / 1000), type: messageType, text: messageText,
        quoted: quotedId ? { id: quotedId, from: body.quoted?.participant ?? null, type: quotedEntry?.type ?? "image", text: quotedEntry?.text ?? null } : null,
        mentions
      });
      scheduleChatPersist(body.to);
      return result;
    } catch (error) {
      // Release only a still-pending claim so a completed send is never forgotten.
      if (sentRefs.get(body.client_ref)?.pending) sentRefs.delete(body.client_ref);
      throw error;
    } finally {
      sendInFlight.delete(body.client_ref);
    }
  });

  sendInFlight.set(body.client_ref, work);
  return work;
}

/** Retract one message previously sent by this linked account. The caller must
 * supply both the enabled group and the exact WhatsApp message id recorded by
 * the portal, so this cannot be used to delete arbitrary chat history. */
async function deleteFromGroup(body) {
  const to = typeof body?.to === "string" ? body.to : "";
  const id = typeof body?.id === "string" ? body.id.trim() : "";
  if (!GROUP_JID.test(to) || !config.groups.includes(to)) {
    throw Object.assign(new Error("This group is not enabled in the portal."), { status: 422 });
  }
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) {
    throw Object.assign(new Error("A valid sent WhatsApp message id is required."), { status: 422 });
  }
  if (!session.sock || session.state !== "open") {
    throw Object.assign(new Error("WhatsApp is not connected."), { status: 503 });
  }
  await session.sock.sendMessage(to, { delete: { remoteJid: to, fromMe: true, id } });
  botMessageIds.set(id, true);
  return { ok: true, id };
}

/** Image bytes: from the local cache, otherwise downloaded from WhatsApp using the saved record. */
async function mediaBytes(ref, record) {
  const file = path.join(MEDIA_DIR, `${ref}.bin`);
  if (await stat(file).catch(() => null)) return { status: 200, bytes: await readFile(file) };
  if (typeof record !== "string" || !record) return { status: 404, error: "This image was received before the portal kept message records." };
  if (!session.sock || session.state !== "open") return { status: 503, error: "WhatsApp is not connected, so the image cannot be fetched right now." };
  let message;
  try {
    message = JSON.parse(record, BufferJSON.reviver);
  } catch {
    return { status: 404, error: "The saved message record is unreadable." };
  }
  try {
    const bytes = await downloadMediaMessage(message, "buffer", {}, { logger: baileysLogger, reuploadRequest: session.sock.updateMediaMessage });
    if (!bytes?.length) return { status: 404, error: "WhatsApp returned an empty image." };
    await writeFile(file, bytes).catch(() => {});
    return { status: 200, bytes };
  } catch (error) {
    logger.warn({ err: error, ref }, "download from WhatsApp failed");
    return { status: 404, error: "WhatsApp no longer has this image (deleted or expired on the sender's phone)." };
  }
}

async function handle(req, res) {
  const url = new URL(req.url, "http://worker");
  if (req.method === "GET" && url.pathname === "/health") {
    return json(res, 200, {
      ok: true,
      state: session.state,
      groups: config.groups.length,
      mode: config.mode,
      wa_version: session.waVersion,
      wa_version_source: session.waVersionSource,
      require_group_delivery: REQUIRE_GROUP_DELIVERY,
      send_accept_ms: SEND_ACCEPT_TIMEOUT_MS,
      build: "wa-version-pin-2026-12-01"
    });
  }
  if (!bearerMatches(req.headers.authorization, WORKER_TOKEN)) return json(res, 401, { error: "Unauthorized" });

  if (req.method === "GET" && url.pathname === "/session") {
    return json(res, 200, {
      state: session.state,
      qr: session.state === "qr" ? session.qr : null,
      pairing_code: session.state === "pairing" ? session.pairingCode : null,
      me: session.sock?.user ? { id: session.sock.user.id, name: session.sock.user.name ?? null } : null,
      last_error: session.lastError
    });
  }
  if (req.method === "POST" && url.pathname === "/session/connect") {
    const body = await readBody(req);
    if (session.state === "open") return json(res, 409, { error: "Already connected. Unlink first to switch numbers." });
    const method = body.method === "code" ? "code" : "qr";
    const phone = String(body.phone ?? "").replace(/\D/g, "");
    if (method === "code" && (phone.length < 10 || phone.length > 15)) return json(res, 400, { error: "Phone number must be 10 to 15 digits with country code." });
    if (method === "code" && (await hasRemoteSession(authCall))) return json(res, 409, { error: "A session is already saved. Unlink first." });
    await startSocket({ method, phone: method === "code" ? phone : null });
    return json(res, 202, { ok: true, state: session.state });
  }
  if (req.method === "POST" && url.pathname === "/session/logout") {
    session.manualStop = true;
    const sock = session.sock;
    // Try even while reconnecting, so the phone's Linked devices list is cleaned up too.
    if (sock) await Promise.race([sock.logout().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 5000))]);
    closeSocket();
    await wipeSession();
    setState("logged_out", null);
    return json(res, 200, { ok: true });
  }
  // Soft reconnect: keep saved credentials, reopen the socket. Use when group fan-out
  // stalls (local send ids without receipts) without forcing a phone re-pair.
  if (req.method === "POST" && url.pathname === "/session/reconnect") {
    if (!(await hasRemoteSession(authCall))) {
      return json(res, 409, { error: "No saved WhatsApp session. Link from the portal first." });
    }
    session.manualStop = false;
    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
      session.reconnectTimer = null;
    }
    await startSocket({ method: "qr" });
    return json(res, 202, { ok: true, state: session.state });
  }
  if (req.method === "GET" && url.pathname === "/chats") {
    const group = url.searchParams.get("group") ?? "";
    if (!GROUP_JID.test(group) || !config.groups.includes(group)) return json(res, 404, { error: "This group is not enabled in the portal." });
    const after = Number(url.searchParams.get("after") || 0);
    return json(res, 200, {
      messages: chatLog.list(group, Number.isFinite(after) ? after : 0),
      names: Object.fromEntries(chatLog.names),
      since: chatLog.startedAt,
      connected: session.state === "open",
      subject: session.groups.get(group)?.subject ?? null,
      size: session.groups.get(group)?.size ?? null
    });
  }
  if (req.method === "GET" && url.pathname === "/groups") {
    if (session.state !== "open") return json(res, 503, { error: "WhatsApp is not connected." });
    return json(res, 200, { groups: await refreshGroups() });
  }
  // Auth'd diagnostic: participant id shape for one group (Site Summary fan-out debugging).
  if (req.method === "GET" && url.pathname === "/debug/group-cache") {
    const jid = String(url.searchParams.get("jid") || "");
    if (!GROUP_JID.test(jid)) return json(res, 400, { error: "jid required" });
    if (session.state !== "open") return json(res, 503, { error: "WhatsApp is not connected." });
    if (!session.groups.has(jid)) await refreshGroups();
    await ensureGroupSendCache(jid).catch(() => null);
    const meta = session.groupMetadata.get(jid);
    const parts = groupParticipants(meta);
    return json(res, 200, {
      jid,
      cached: Boolean(meta),
      participant_count: parts.length,
      addressing_mode: meta?.addressingMode ?? null,
      sample: parts.slice(0, 5).map((p) => ({
        id: p?.id ?? null,
        lid: p?.lid ?? null,
        jid: p?.jid ?? null,
        phoneNumber: p?.phoneNumber ?? null,
        admin: p?.admin ?? null
      }))
    });
  }
  if (req.method === "POST" && url.pathname === "/config") {
    const incoming = normalizeConfig(await readBody(req));
    // Reject a push that would wipe a healthy config (same guard as fetchConfig).
    if (incoming.mode !== "off" && incoming.groups.length === 0 && config.groups.length > 0) {
      return json(res, 422, { error: "Incoming config has 0 groups but current config is non-empty — ignoring to protect live session." });
    }
    config = incoming;
    for (const id of chatLog.forget(config.groups)) { import("node:fs/promises").then(({ unlink }) => unlink(chatFile(id)).catch(() => {})); }
    await writeJsonAtomic(CONFIG_FILE, config).catch(() => {});
    return json(res, 200, { ok: true, groups: config.groups.length });
  }
  if (req.method === "POST" && url.pathname === "/send") {
    // Text sends are tiny; image flashes carry base64 (up to ~16 MB JSON).
    const body = await readBody(req, 17_000_000);
    const invalid = validateSend(body, {
      ...config,
      direct_jids: parseDirectAllowlist(process.env.DIRECT_ALERT_JIDS || "")
    });
    if (invalid) return json(res, 422, { error: invalid });
    try {
      return json(res, 200, await sendToGroup(body));
    } catch (error) {
      const payload = { error: error instanceof Error ? error.message : "Unable to send the message." };
      if (typeof error?.id === "string" && error.id) payload.id = error.id;
      return json(res, Number(error?.status) || 500, payload);
    }
  }
  if (req.method === "POST" && url.pathname === "/delete") {
    const body = await readBody(req);
    try {
      return json(res, 200, await deleteFromGroup(body));
    } catch (error) {
      return json(res, Number(error?.status) || 500, { error: error instanceof Error ? error.message : "Unable to delete the message." });
    }
  }
  if (req.method === "POST" && url.pathname === "/media") {
    // The record arrives JSON-encoded inside this body, where escaping can triple its size.
    const body = await readBody(req, MAX_RECORD_BYTES * 3 + 1000);
    if (typeof body.ref !== "string" || !MEDIA_REF.test(body.ref)) return json(res, 400, { error: "Invalid media reference." });
    const result = await mediaBytes(body.ref, body.record);
    if (result.status !== 200) return json(res, result.status, { error: result.error });
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": result.bytes.length, "cache-control": "no-store" });
    return res.end(result.bytes);
  }
  return json(res, 404, { error: "Not found" });
}

let deliveryFailures = 0;
let lastDelivery = 0;
async function deliverLoop() {
  try {
    const peeked = await queue.peek(50);
    // Keep each request under the portal's body limit; always send at least one event.
    const batch = [];
    let bytes = 0;
    for (const item of peeked) {
      const size = Buffer.byteLength(JSON.stringify(item.event));
      if (batch.length && bytes + size > MAX_BATCH_BYTES) break;
      batch.push(item);
      bytes += size;
    }
    // An empty batch every minute is the heartbeat that tells the portal we are alive.
    const heartbeatDue = Date.now() - lastDelivery > 60_000;
    if (batch.length || heartbeatDue) {
      const events = batch.length ? batch.map((item) => item.event) : [statusEvent()];
      const response = await portalFetch("/api/report-bot/worker/events", { method: "POST", body: JSON.stringify({ events }) });
      if (response.ok || response.status === 400) {
        if (response.status === 400) logger.error({ body: await response.text() }, "portal rejected an event batch; dropping it");
        await queue.remove(batch.map((item) => item.name));
        deliveryFailures = 0;
        lastDelivery = Date.now();
      } else {
        throw new Error(`Portal returned HTTP ${response.status}`);
      }
    }
    setTimeout(deliverLoop, batch.length < peeked.length || peeked.length === 50 ? 200 : 2_000);
  } catch (error) {
    const delay = backoffMs(deliveryFailures++);
    logger.warn({ err: error.message, delay }, "event delivery failed");
    setTimeout(deliverLoop, delay);
  }
}

async function loadPersistedChats() {
  const { readdir } = await import("node:fs/promises");
  const files = await readdir(CHATS_DIR).catch(() => []);
  let loaded = 0;
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    const data = await readJson(path.join(CHATS_DIR, file), null);
    if (!data?.groupId || !Array.isArray(data.messages)) continue;
    for (const entry of data.messages) chatLog.addRaw(data.groupId, entry);
    loaded += 1;
  }
  if (loaded) logger.info({ loaded }, "restored chat history from disk");
}

/** One config fetch: updates config and returns true on success, false on failure.
 *  On failure the existing config is KEPT — groups are never cleared by a transient error. */
async function fetchConfig() {
  try {
    const response = await portalFetch("/api/report-bot/worker/config");
    if (response.ok) {
      const fresh = normalizeConfig(await response.json());
      // Only update if the portal returned a non-empty group list (or mode=off).
      // A portal restart that briefly returns [] must not wipe a healthy config.
      if (fresh.mode === "off" || fresh.groups.length > 0 || config.groups.length === 0) {
        config = fresh;
        for (const id of chatLog.forget(config.groups)) { import("node:fs/promises").then(({ unlink }) => unlink(chatFile(id)).catch(() => {})); }
        await writeJsonAtomic(CONFIG_FILE, config).catch(() => {});
      } else {
        logger.warn({ returned: fresh.groups.length, current: config.groups.length }, "portal returned 0 groups but current config is non-empty — keeping current");
      }
      return true;
    } else {
      logger.warn({ status: response.status }, response.status === 401 ? "the portal rejected WORKER_TOKEN; copy it again from Report Bot setup" : "config refresh failed — keeping current config");
      return false;
    }
  } catch (error) {
    logger.warn({ err: error.message }, "config refresh failed — keeping current config");
    return false;
  }
}

async function configLoop() {
  await fetchConfig();
  // 30s refresh keeps the group list fresh without hammering the portal.
  setTimeout(configLoop, 30_000);
}

/** Reconnect a saved WhatsApp login on boot, retrying while the portal is unreachable. */
async function resumeSavedSession(attempt = 0) {
  try {
    if (await hasRemoteSession(authCall)) await startSocket({ method: "qr" });
  } catch (error) {
    const delay = backoffMs(attempt);
    logger.warn({ err: error.message, delay }, "could not check the saved session; retrying");
    setTimeout(() => resumeSavedSession(attempt + 1), delay);
  }
}

async function main() {
  await mkdir(MEDIA_DIR, { recursive: true });
  await mkdir(CHATS_DIR, { recursive: true });
  await queue.init();
  config = normalizeConfig(await readJson(CONFIG_FILE, null));
  await loadPersistedChats();
  await loadOutboundPersist();
  sentRefs = new Lru(1000);
  for (const [key, value] of await readJson(SENT_FILE, [])) {
    // Ignore incomplete claims — only completed sends (with ids) are idempotent.
    if (value && typeof value === "object" && value.id && !value.pending) {
      sentRefs.set(key, value);
      botMessageIds.set(value.id, true);
    }
  }
  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      logger.error({ err: error }, "request failed");
      if (!res.headersSent) json(res, error.status ?? 500, { error: error.status ? error.message : "Worker error" });
    });
  });
  server.listen(PORT, () => logger.info({ port: PORT, portal: PORTAL_URL, publicUrl: PUBLIC_URL }, "report bot worker listening"));
  deliverLoop();
  // Eagerly fetch config from the portal before starting the WhatsApp socket.
  // messaging-history.set fires within seconds of connection; if config.groups
  // is still empty at that point, all RECENT history messages are silently dropped.
  // Retry up to 8 times (with backoff) if the portal is temporarily unavailable on cold start.
  for (let attempt = 0; attempt < 8; attempt++) {
    await fetchConfig();
    if (config.groups.length > 0 || config.mode === "off") break;
    const delay = backoffMs(attempt);
    logger.warn({ attempt, delay }, "config.groups empty after fetch; retrying before starting socket");
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  if (config.groups.length === 0 && config.mode !== "off") {
    logger.error("config.groups still empty after all retries — starting socket anyway; configLoop will recover");
  }
  // Start the config refresh loop; fire quickly on boot so any startup miss is caught fast.
  setTimeout(configLoop, config.groups.length > 0 ? 30_000 : 5_000);
  const prune = () => pruneBefore(MEDIA_DIR, startOfLocalDayMs(MEDIA_DAY_TZ), ".bin").catch(() => {});
  setInterval(prune, 15 * 60 * 1000);
  prune();
  resumeSavedSession();

  // Watchdog: if the socket went "open" but the underlying WebSocket is no longer
  // connected (e.g. init queries timed out silently), force a reconnect after 5 min.
  setInterval(() => {
    if (session.manualStop || session.reconnectTimer) return;
    if (session.state !== "open") return;
    const ws = session.sock?.ws;
    if (!ws?.isOpen) {
      logger.warn("watchdog: socket state is 'open' but WebSocket is not alive; reconnecting");
      scheduleReconnect();
    }
  }, 5 * 60 * 1000);

  const shutdown = () => {
    session.manualStop = true;
    closeSocket(true); // graceful: tells WhatsApp the device is restarting so it sends RECENT history on next connect
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((error) => {
  logger.fatal({ err: error }, "worker failed to start");
  process.exit(1);
});
