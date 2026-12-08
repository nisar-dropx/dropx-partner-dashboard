// Pure helpers for the Report Bot worker. No WhatsApp or network code here, so it is unit-testable.
import crypto from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export const GROUP_JID = /^[0-9-]+@g\.us$/;
export const DIRECT_JID = /^\d{10,15}@s\.whatsapp\.net$/;
export const MEDIA_REF = /^[A-Za-z0-9_-]{8,128}$/;

/** Normalize +91... / 91... / bare local into WhatsApp direct JID. */
export function toDirectJid(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) return "";
  return `${digits}@s.whatsapp.net`;
}

export function parseDirectAllowlist(value) {
  return String(value || "")
    .split(",")
    .map((part) => toDirectJid(part.trim()))
    .filter(Boolean);
}

/** "9198...:12@s.whatsapp.net" and "1234@lid" both reduce to their user part. */
export function bareId(value) {
  return String(value ?? "").split("@")[0].split(":")[0];
}

/** Expand one WhatsApp id into the keys we may need to match against another addressing mode. */
export function identityKeys(value) {
  const bare = bareId(value);
  if (!bare) return [];
  const digits = bare.replace(/\D/g, "");
  return digits && digits !== bare ? [bare, digits] : [bare];
}

/**
 * Groups may list this account by phone JID, LID, or Contact.jid after the LID migration.
 * Baileys Contact uses `jid` (PN) — not `phoneNumber`.
 */
export function myIds(sock) {
  const keys = new Set();
  for (const value of [sock?.user?.id, sock?.user?.lid, sock?.user?.jid]) {
    for (const key of identityKeys(value)) keys.add(key);
  }
  return keys;
}

/** True when a group participant row refers to the linked account under any addressing mode. */
export function participantIsMe(participant, mine) {
  if (!participant || !mine?.size) return false;
  for (const value of [participant.id, participant.lid, participant.jid, participant.phoneNumber]) {
    for (const key of identityKeys(value)) {
      if (mine.has(key)) return true;
    }
  }
  return false;
}

/** Constant-time bearer check. An unset secret never authorises anything. */
export function bearerMatches(header, secret) {
  if (!secret || typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice(7).trim());
  const expected = Buffer.from(secret);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

export function newRef() {
  return crypto.randomBytes(18).toString("base64url");
}

/** PNG / JPEG / WebP magic — reject garbage before WhatsApp uploads a broken blob. */
export function imageMagicOk(bytes) {
  if (!bytes || bytes.length < 12) return false;
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const webp = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  return png || jpeg || webp;
}

/**
 * Baileys peers ask getMessage to re-relay media. If upload never finished, imageMessage
 * lacks mediaKey/directPath and chats show "Waiting for this message" forever.
 */
export function mediaUploadComplete(message) {
  if (!message || typeof message !== "object") return false;
  const media = message.imageMessage || message.documentMessage || message.videoMessage || message.audioMessage || message.stickerMessage;
  if (!media) return true; // plain text / non-media
  const key = media.mediaKey;
  const hasKey = Boolean(key && (typeof key === "string" ? key.length : key.length || key.byteLength || key.data?.length));
  const hasLoc = Boolean(media.directPath || media.url);
  return hasKey && hasLoc;
}

/** Insertion-ordered map that forgets the oldest entries past `max`. */
export class Lru {
  constructor(max) {
    this.max = max;
    this.map = new Map();
  }
  get(key) {
    return this.map.get(key);
  }
  has(key) {
    return this.map.has(key);
  }
  set(key, value) {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    return this;
  }
  delete(key) {
    return this.map.delete(key);
  }
  entries() {
    return [...this.map.entries()];
  }
}

/**
 * Picks what the portal cares about from an already-unwrapped message
 * (ephemeral / view-once / document-with-caption wrappers removed).
 * Returns null for anything that is not an image or an image-like document.
 */
export function classifyContent(content) {
  if (!content || typeof content !== "object") return null;
  if (content.imageMessage) {
    const image = content.imageMessage;
    return { kind: "image", node: "imageMessage", mime: image.mimetype || "image/jpeg", caption: image.caption || null, size: Number(image.fileLength ?? 0) || null };
  }
  if (content.documentMessage) {
    const document = content.documentMessage;
    const mime = String(document.mimetype || "").toLowerCase();
    if (!mime.startsWith("image/")) return null;
    return { kind: "document", node: "documentMessage", mime, caption: document.caption || document.fileName || null, size: Number(document.fileLength ?? 0) || null };
  }
  return null;
}

/**
 * Operational events the portal may ingest: plain text and report images only.
 * Voice, video, stickers, contacts, location and other types are never forwarded.
 * `normalize` unwraps ephemeral/view-once wrappers (Baileys normalizeMessageContent).
 */
export function classifyOperationalContent(content) {
  if (!content || typeof content !== "object") return null;
  if (typeof content.conversation === "string" && content.conversation.trim()) {
    return { message_type: "text", kind: "text", text: content.conversation.slice(0, 4000), caption: null, mime: null, size: null, needs_media: false, context: null };
  }
  if (content.extendedTextMessage) {
    const node = content.extendedTextMessage;
    const text = typeof node.text === "string" ? node.text : "";
    if (!text.trim()) return null;
    return { message_type: "text", kind: "text", text: text.slice(0, 4000), caption: null, mime: null, size: null, needs_media: false, context: node.contextInfo ?? null };
  }
  const media = classifyContent(content);
  if (!media) return null;
  const node = content[media.node];
  return {
    message_type: media.kind,
    kind: media.kind,
    text: media.caption ? String(media.caption).slice(0, 4000) : null,
    caption: media.caption,
    mime: media.mime,
    size: media.size,
    needs_media: true,
    context: node?.contextInfo ?? null
  };
}

/** Compact portal event fields shared by text and image forwards. */
export function normalizeOperationalEvent(msg, { groupId, groupName, normalize, isBot } = {}) {
  if (!msg?.key?.id || !groupId || !GROUP_JID.test(groupId)) return null;
  if (isBot?.(msg.key.id)) return null;
  const content = normalize ? normalize(msg.message) : msg.message;
  const classified = classifyOperationalContent(content);
  if (!classified) return null;
  const context = classified.context;
  const quotedId = typeof context?.stanzaId === "string" ? context.stanzaId.slice(0, 128) : null;
  return {
    type: "message",
    group_id: groupId,
    group_name: groupName ?? null,
    message_id: msg.key.id,
    sender_jid: msg.key.fromMe ? null : msg.key.participant || msg.participant || null,
    sender_name: msg.pushName || null,
    from_me: Boolean(msg.key.fromMe),
    sent_by_bot: false,
    timestamp: messageSeconds(msg.messageTimestamp),
    kind: classified.kind,
    message_type: classified.message_type,
    text: classified.text,
    caption: classified.caption,
    quoted_message_id: quotedId,
    quoted_participant: typeof context?.participant === "string" ? context.participant.slice(0, 120) : null,
    needs_media: classified.needs_media,
    mime: classified.mime,
    size: classified.size
  };
}

/** WhatsApp timestamps are seconds, sometimes a protobuf Long. */
export function messageSeconds(value) {
  if (value === null || value === undefined) return Math.floor(Date.now() / 1000);
  if (typeof value === "number") return value;
  if (typeof value === "object" && typeof value.toNumber === "function") return value.toNumber();
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Math.floor(Date.now() / 1000);
}

export function backoffMs(failures) {
  return Math.min(60_000, 2_000 * 2 ** Math.max(0, Math.min(failures, 5)));
}

/**
 * Durable event queue: one JSON file per event so a crash or restart never
 * loses a message the portal has not acknowledged.
 */
export class EventQueue {
  constructor(directory) {
    this.directory = directory;
    this.sequence = 0;
  }
  async init() {
    await mkdir(this.directory, { recursive: true });
  }
  async push(event) {
    const name = `${Date.now().toString().padStart(15, "0")}-${String(this.sequence++).padStart(6, "0")}-${newRef()}.json`;
    const temp = path.join(this.directory, `${name}.tmp`);
    await writeFile(temp, JSON.stringify(event));
    await rename(temp, path.join(this.directory, name));
  }
  async peek(limit) {
    const names = (await readdir(this.directory)).filter((name) => name.endsWith(".json")).sort().slice(0, limit);
    const items = [];
    for (const name of names) {
      try {
        items.push({ name, event: JSON.parse(await readFile(path.join(this.directory, name), "utf8")) });
      } catch {
        // A corrupt file would block the queue forever; drop it.
        await rm(path.join(this.directory, name), { force: true });
      }
    }
    return items;
  }
  async remove(names) {
    await Promise.all(names.map((name) => rm(path.join(this.directory, name), { force: true })));
  }
  async size() {
    return (await readdir(this.directory)).filter((name) => name.endsWith(".json")).length;
  }
}

export async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

export async function writeJsonAtomic(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(value));
  await rename(temp, file);
}

/** Deletes files in `directory` older than `maxAgeMs` (optionally only names ending in `suffix`); returns how many. */
export async function pruneOlderThan(directory, maxAgeMs, now = Date.now(), suffix = "") {
  let removed = 0;
  for (const name of await readdir(directory).catch(() => [])) {
    if (suffix && !name.endsWith(suffix)) continue;
    const file = path.join(directory, name);
    const info = await stat(file).catch(() => null);
    if (info?.isFile() && now - info.mtimeMs > maxAgeMs) {
      await rm(file, { force: true });
      removed += 1;
    }
  }
  return removed;
}

/** Local calendar date `YYYY-MM-DD` in `timeZone` for `now`. */
export function localDayKey(timeZone, now = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date(now));
}

/**
 * UTC ms of local midnight for the calendar day of `now` in `timeZone`.
 * Used so photo cache clears previous days after 12:00 local, not on a rolling TTL.
 */
export function startOfLocalDayMs(timeZone, now = Date.now()) {
  const day = localDayKey(timeZone, now);
  // Walk back from local noon so DST / fixed offsets both land on midnight.
  let probe = Date.parse(`${day}T12:00:00.000Z`);
  for (let i = 0; i < 36; i += 1) {
    const t = probe - i * 3600 * 1000;
    if (localDayKey(timeZone, t) !== day) continue;
    if (localDayKey(timeZone, t - 3600 * 1000) === day) continue;
    // `t` is in the first local hour of `day`; refine to the first ms.
    let lo = t - 3600 * 1000;
    let hi = t;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (localDayKey(timeZone, mid) === day) hi = mid;
      else lo = mid;
    }
    return hi;
  }
  return Date.parse(`${day}T00:00:00.000Z`);
}

/** Deletes files last written before `cutoffMs` (optionally only `suffix`); returns how many. */
export async function pruneBefore(directory, cutoffMs, suffix = "") {
  let removed = 0;
  for (const name of await readdir(directory).catch(() => [])) {
    if (suffix && !name.endsWith(suffix)) continue;
    const file = path.join(directory, name);
    const info = await stat(file).catch(() => null);
    if (info?.isFile() && info.mtimeMs < cutoffMs) {
      await rm(file, { force: true });
      removed += 1;
    }
  }
  return removed;
}

const CONTENT_TYPES = [
  ["conversation", "text"],
  ["extendedTextMessage", "text"],
  ["imageMessage", "image"],
  ["videoMessage", "video"],
  ["documentMessage", "document"],
  ["audioMessage", "audio"],
  ["stickerMessage", "sticker"],
  ["locationMessage", "location"],
  ["contactMessage", "contact"],
  ["pollCreationMessage", "poll"],
  ["pollCreationMessageV3", "poll"]
];

/** What a (normalised) message is, for the chat view. null for reactions, edits and protocol noise. */
export function chatContent(content) {
  if (!content || typeof content !== "object") return null;
  const match = CONTENT_TYPES.find(([key]) => content[key] !== undefined && content[key] !== null);
  if (!match) return null;
  const [key, type] = match;
  const node = content[key];
  const text = typeof node === "string"
    ? node
    : node?.text ?? node?.caption ?? (type === "document" ? node?.fileName : null) ?? (type === "poll" ? node?.name : null) ?? null;
  const context = typeof node === "object" ? node?.contextInfo ?? null : null;
  return { type, text: text ? String(text).slice(0, 4000) : null, context };
}

function quotedSummary(context, normalize) {
  if (!context?.stanzaId) return null;
  const quoted = context.quotedMessage ? chatContent(normalize ? normalize(context.quotedMessage) : context.quotedMessage) : null;
  return { id: context.stanzaId, from: context.participant ?? null, type: quoted?.type ?? "text", text: quoted?.text?.slice(0, 300) ?? null };
}

/**
 * One chat-view entry from a WhatsApp message. `normalize` unwraps ephemeral/view-once
 * wrappers (Baileys' normalizeMessageContent); injectable so this stays testable.
 */
export function chatEntry(msg, { normalize, isBot }) {
  const content = chatContent(normalize ? normalize(msg?.message) : msg?.message);
  if (!content || !msg?.key?.id) return null;
  const mentions = Array.isArray(content.context?.mentionedJid) ? content.context.mentionedJid.filter((jid) => typeof jid === "string").slice(0, 20) : [];
  return {
    id: msg.key.id,
    from: msg.key.fromMe ? null : msg.key.participant || msg.participant || null,
    name: msg.pushName || null,
    from_me: Boolean(msg.key.fromMe),
    bot: Boolean(isBot?.(msg.key.id)),
    ts: messageSeconds(msg.messageTimestamp),
    type: content.type,
    text: content.text,
    quoted: quotedSummary(content.context, normalize),
    mentions
  };
}

/** Recent messages per group, newest last, bounded; persisted to disk across restarts. */
export class ChatLog {
  constructor(perGroup = 500) {
    this.perGroup = perGroup;
    this.groups = new Map();
    this.names = new Map();
    this.startedAt = Math.floor(Date.now() / 1000);
  }
  _upsert(groupId, entry) {
    const list = this.groups.get(groupId) ?? [];
    const existing = list.findIndex((item) => item.id === entry.id);
    if (existing >= 0) list[existing] = { ...list[existing], ...entry, bot: list[existing].bot || entry.bot };
    else list.push(entry);
    list.sort((a, b) => a.ts - b.ts);
    while (list.length > this.perGroup) list.shift();
    this.groups.set(groupId, list);
  }
  add(groupId, entry) {
    if (!entry) return;
    this._upsert(groupId, entry);
    if (entry.from && entry.name) this.names.set(entry.from, entry.name);
  }
  /** Load a persisted entry without triggering a re-persist (used on startup). */
  addRaw(groupId, entry) {
    if (!entry || typeof entry.id !== "string" || typeof entry.ts !== "number") return;
    this._upsert(groupId, entry);
    if (entry.from && entry.name) this.names.set(entry.from, entry.name);
  }
  markBot(groupId, id) {
    const item = (this.groups.get(groupId) ?? []).find((entry) => entry.id === id);
    if (item) item.bot = true;
  }
  list(groupId, after = 0) {
    return (this.groups.get(groupId) ?? []).filter((entry) => entry.ts > after);
  }
  /** Returns group ids that were removed (caller should delete their disk files). */
  forget(keepGroupIds) {
    const removed = [];
    for (const id of [...this.groups.keys()]) {
      if (!keepGroupIds.includes(id)) { this.groups.delete(id); removed.push(id); }
    }
    return removed;
  }
}

/** Mentions the portal asked for: real member JIDs only, a handful at most. */
export function cleanMentions(value) {
  return Array.isArray(value) ? value.filter((jid) => typeof jid === "string" && /^\d{5,20}@(s\.whatsapp\.net|lid)$/.test(jid)).slice(0, 10) : [];
}

export function normalizeConfig(body) {
  const mode = ["off", "listen", "live"].includes(body?.mode) ? body.mode : "off";
  const groups = Array.isArray(body?.groups) ? body.groups.filter((id) => typeof id === "string" && GROUP_JID.test(id)).slice(0, 500) : [];
  return { mode, groups: mode === "off" ? [] : [...new Set(groups)], include_own_messages: mode !== "off" && body?.include_own_messages === true };
}

const SEND_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const SEND_DOCUMENT_MIMES = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/csv",
]);

/** Text and optional image/caption for portal-driven flashes (station board, etc.). */
export function validateSend(body, config) {
  if (!body || typeof body !== "object") return "Body must be a JSON object.";
  if (typeof body.client_ref !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(body.client_ref)) return "client_ref is required.";
  if (typeof body.to !== "string") return "to is required.";
  if (config.mode !== "live") return "The bot is not in Live mode.";

  const isGroup = GROUP_JID.test(body.to);
  const isDirect = DIRECT_JID.test(body.to);
  if (!isGroup && !isDirect) return "to must be a group id or an allowlisted direct chat.";
  if (isGroup && !config.groups.includes(body.to)) return "This group is not enabled in the portal.";
  if (isDirect) {
    const allowed = Array.isArray(config.direct_jids) ? config.direct_jids : [];
    if (!allowed.includes(body.to)) return "This direct chat is not allowlisted for alerts.";
  }

  const hasImage = typeof body.image_base64 === "string" && body.image_base64.length > 0;
  const hasDocument = typeof body.document_base64 === "string" && body.document_base64.length > 0;
  if (hasImage && hasDocument) return "Send either an image or a document, not both.";
  if (hasDocument) {
    const mime = typeof body.mime === "string" ? body.mime : "";
    if (!SEND_DOCUMENT_MIMES.has(mime)) return "Unsupported document mime type.";
    if (body.document_base64.length > 16_000_000) return "document is too large.";
    if (typeof body.filename !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._ -]{0,119}$/.test(body.filename)) return "filename is required for a document.";
    const caption = typeof body.caption === "string" ? body.caption : "";
    if (caption.length > 1024) return "caption must be at most 1024 characters.";
    return null;
  }
  if (hasImage) {
    const mime = typeof body.mime === "string" ? body.mime : "image/jpeg";
    if (!SEND_IMAGE_MIMES.has(mime)) return "mime must be image/jpeg, image/png or image/webp.";
    // Base64 expands ~4/3; reject before allocating a huge buffer in the send path.
    if (body.image_base64.length > 16_000_000) return "image is too large.";
    const caption = typeof body.caption === "string" ? body.caption : typeof body.text === "string" ? body.text : "";
    if (caption.length > 1024) return "caption must be at most 1024 characters.";
    return null;
  }

  if (typeof body.text !== "string" || !body.text.trim() || body.text.length > 4000) return "text must be 1 to 4000 characters.";
  return null;
}
