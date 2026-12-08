import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { bearerMatches, chatContent, chatEntry, ChatLog, classifyContent, classifyOperationalContent, cleanMentions, EventQueue, imageMagicOk, Lru, mediaUploadComplete, messageSeconds, myIds, normalizeConfig, normalizeOperationalEvent, participantIsMe, pruneBefore, pruneOlderThan, startOfLocalDayMs, validateSend } from "./lib.mjs";

test("LID-era group roster matches the linked account via Contact.jid, not phoneNumber", () => {
  const mine = myIds({ user: { id: "917902403828:3@s.whatsapp.net", lid: "152170791960762@lid" } });
  assert.equal(participantIsMe({ id: "152170791960762@lid", jid: "917902403828@s.whatsapp.net" }, mine), true);
  assert.equal(participantIsMe({ id: "152170791960762@lid" }, mine), true, "lid-only roster row");
  assert.equal(participantIsMe({ id: "999@lid", jid: "919999999999@s.whatsapp.net" }, mine), false);
  // Legacy code looked at phoneNumber; Baileys Contact uses jid — still accept both.
  assert.equal(participantIsMe({ id: "1@lid", phoneNumber: "917902403828@s.whatsapp.net" }, mine), true);
});

test("chat view: text, captions, replies and mentions are read; reactions and protocol noise are skipped", () => {
  assert.deepEqual(chatContent({ conversation: "Hi team" }), { type: "text", text: "Hi team", context: null });
  assert.equal(chatContent({ imageMessage: { caption: "EOD" } }).type, "image");
  assert.equal(chatContent({ reactionMessage: { text: "👍" } }), null);
  assert.equal(chatContent({ protocolMessage: {} }), null);
  const entry = chatEntry({
    key: { id: "M1", remoteJid: "120363000000000001@g.us", participant: "919876543210@s.whatsapp.net", fromMe: false },
    pushName: "Ravi",
    messageTimestamp: 1760000000,
    message: { extendedTextMessage: { text: "@919800000000 done", contextInfo: { stanzaId: "IMG1", participant: "919800000000@s.whatsapp.net", quotedMessage: { imageMessage: { caption: "EOD" } }, mentionedJid: ["919800000000@s.whatsapp.net"] } } }
  }, { normalize: (message) => message, isBot: () => false });
  assert.deepEqual(entry.quoted, { id: "IMG1", from: "919800000000@s.whatsapp.net", type: "image", text: "EOD" });
  assert.deepEqual(entry.mentions, ["919800000000@s.whatsapp.net"]);
  assert.equal(entry.name, "Ravi");
});

test("chat log is bounded, ordered, de-duplicated and forgets groups that were turned off", () => {
  const log = new ChatLog(3);
  const group = "120363000000000001@g.us";
  for (const [id, ts] of [["a", 5], ["b", 1], ["c", 3], ["d", 7]]) log.add(group, { id, ts, from: "1@s.whatsapp.net", name: "N" });
  assert.deepEqual(log.list(group).map((entry) => entry.id), ["c", "a", "d"], "oldest dropped, sorted by time");
  log.add(group, { id: "a", ts: 5, text: "edited" });
  assert.equal(log.list(group).length, 3);
  assert.deepEqual(log.list(group, 4).map((entry) => entry.id), ["a", "d"]);
  const removed = log.forget([]);
  assert.deepEqual(removed, [group], "forget returns removed group ids");
  assert.deepEqual(log.list(group), []);
});

test("chat log addRaw restores persisted entries on restart", () => {
  const log = new ChatLog(3);
  const group = "120363000000000002@g.us";
  // addRaw loads entries without triggering external side-effects
  log.addRaw(group, { id: "x", ts: 10, from: "2@s.whatsapp.net", name: "Ana", from_me: false, bot: false, type: "text", text: "hi", quoted: null, mentions: [] });
  log.addRaw(group, { id: "y", ts: 20, from: null, name: null, from_me: true, bot: true, type: "text", text: "ok", quoted: null, mentions: [] });
  log.addRaw(group, null); // null entry must not throw
  log.addRaw(group, { id: "bad" }); // missing ts must not throw
  assert.deepEqual(log.list(group).map((e) => e.id), ["x", "y"]);
  assert.equal(log.names.get("2@s.whatsapp.net"), "Ana");
});

test("mentions sent to WhatsApp are limited to real member ids", () => {
  assert.deepEqual(cleanMentions(["919876543210@s.whatsapp.net", "123456@lid", "x@g.us", 5, "evil"]), ["919876543210@s.whatsapp.net", "123456@lid"]);
  assert.deepEqual(cleanMentions(null), []);
});

const GROUP = "120363000000000001@g.us";

test("bearer check is exact and never passes with an empty secret", () => {
  const secret = "rbw_abcdefghijklmnopqrstuvwxyz";
  assert.equal(bearerMatches(`Bearer ${secret}`, secret), true);
  assert.equal(bearerMatches(`Bearer ${secret}x`, secret), false);
  assert.equal(bearerMatches(secret, secret), false);
  assert.equal(bearerMatches("Bearer ", ""), false);
  assert.equal(bearerMatches(undefined, secret), false);
});

test("image magic and media upload completeness", () => {
  assert.equal(imageMagicOk(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), true);
  assert.equal(imageMagicOk(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0])), true);
  assert.equal(imageMagicOk(Buffer.from([0x00, 0x01, 0x02, 0x03, 0, 0, 0, 0, 0, 0, 0, 0])), false);
  assert.equal(mediaUploadComplete({ conversation: "hi" }), true);
  assert.equal(mediaUploadComplete({ imageMessage: { mediaKey: Buffer.from("x"), directPath: "/v/t" } }), true);
  assert.equal(mediaUploadComplete({ imageMessage: { caption: "no upload" } }), false, "stub without mediaKey must not count as sent");
});

test("only images and image documents are classified as media", () => {
  assert.equal(classifyContent({ imageMessage: { mimetype: "image/jpeg", caption: "EOD", fileLength: 12345 } }).kind, "image");
  assert.equal(classifyContent({ documentMessage: { mimetype: "image/png", fileName: "eod.png" } }).caption, "eod.png");
  assert.equal(classifyContent({ documentMessage: { mimetype: "application/pdf" } }), null);
  assert.equal(classifyContent({ conversation: "hello" }), null);
  assert.equal(classifyContent({ stickerMessage: {} }), null);
  assert.equal(classifyContent(null), null);
});

test("operational events: text, captions and quotes are normalised; voice/video/privacy types are dropped", () => {
  assert.equal(classifyOperationalContent({ conversation: "Load Dry 1 received" }).message_type, "text");
  assert.equal(classifyOperationalContent({ audioMessage: { mimetype: "audio/ogg" } }), null);
  assert.equal(classifyOperationalContent({ videoMessage: {} }), null);
  assert.equal(classifyOperationalContent({ stickerMessage: {} }), null);
  assert.equal(classifyOperationalContent({ contactMessage: {} }), null);
  assert.equal(classifyOperationalContent({ locationMessage: {} }), null);
  const image = classifyOperationalContent({ imageMessage: { mimetype: "image/jpeg", caption: "shortage 2 totes", fileLength: 99, contextInfo: { stanzaId: "Q1", participant: "9198@s.whatsapp.net" } } });
  assert.equal(image.needs_media, true);
  assert.equal(image.caption, "shortage 2 totes");
  const group = "120363000000000001@g.us";
  const textEvent = normalizeOperationalEvent({
    key: { id: "T1", remoteJid: group, participant: "919876543210@s.whatsapp.net", fromMe: false },
    pushName: "Ravi",
    messageTimestamp: 1760000000,
    message: { extendedTextMessage: { text: "Handover complete", contextInfo: { stanzaId: "IMG1", participant: "919800000000@s.whatsapp.net" } } }
  }, { groupId: group, groupName: "Testing", normalize: (message) => message, isBot: () => false });
  assert.equal(textEvent.message_type, "text");
  assert.equal(textEvent.text, "Handover complete");
  assert.equal(textEvent.quoted_message_id, "IMG1");
  assert.equal(textEvent.media, undefined);
  assert.equal(textEvent.needs_media, false);
  assert.equal(normalizeOperationalEvent({
    key: { id: "V1", remoteJid: group, fromMe: false },
    message: { audioMessage: {} }
  }, { groupId: group, normalize: (message) => message }), null);
  assert.equal(normalizeOperationalEvent({
    key: { id: "P1", remoteJid: "919876543210@s.whatsapp.net", fromMe: false },
    message: { conversation: "private" }
  }, { groupId: "919876543210@s.whatsapp.net", normalize: (message) => message }), null, "private chats never become events");
  assert.equal(normalizeOperationalEvent({
    key: { id: "BOT1", remoteJid: group, fromMe: true },
    message: { conversation: "bot reply" }
  }, { groupId: group, normalize: (message) => message, isBot: (id) => id === "BOT1" }), null);
});

test("enabled-group filtering stays on the worker config path", () => {
  const live = normalizeConfig({ mode: "live", groups: [GROUP] });
  assert.ok(live.groups.includes(GROUP));
  assert.deepEqual(normalizeConfig({ mode: "listen", groups: [] }).groups, []);
  assert.equal(normalizeConfig({ mode: "off", groups: [GROUP] }).groups.length, 0, "disabled/off forgets groups immediately");
});

test("config: off means no groups; junk ids are dropped", () => {
  assert.deepEqual(normalizeConfig({ mode: "off", groups: [GROUP], include_own_messages: true }), { mode: "off", groups: [], include_own_messages: false });
  assert.deepEqual(normalizeConfig({ mode: "live", groups: [GROUP, GROUP, "x@s.whatsapp.net", 5] }), { mode: "live", groups: [GROUP], include_own_messages: false });
  assert.equal(normalizeConfig(null).mode, "off");
});

test("send is refused unless Live and the group is enabled", () => {
  const live = { mode: "live", groups: [GROUP] };
  const body = { client_ref: "0f8b2c1e-1111-2222-3333-444455556666", to: GROUP, text: "hi" };
  assert.equal(validateSend(body, live), null);
  assert.match(validateSend(body, { ...live, mode: "listen" }), /Live/);
  assert.match(validateSend({ ...body, to: "120363000000000009@g.us" }, live), /not enabled/);
  assert.match(validateSend({ ...body, to: "919876543210@s.whatsapp.net" }, live), /allowlisted|direct/);
  assert.match(validateSend({ ...body, text: " " }, live), /text/);
  assert.match(validateSend({ ...body, client_ref: "x" }, live), /client_ref/);
});

test("send allows allowlisted direct chats for ops alerts", () => {
  const live = { mode: "live", groups: [GROUP], direct_jids: ["919645881397@s.whatsapp.net"] };
  const body = {
    client_ref: "screenlock_alert_001",
    to: "919645881397@s.whatsapp.net",
    text: "WorkSpaces screen lock detected."
  };
  assert.equal(validateSend(body, live), null);
  assert.match(validateSend(body, { ...live, direct_jids: [] }), /allowlisted/);
});

test("send accepts an image with optional caption instead of plain text", () => {
  const live = { mode: "live", groups: [GROUP] };
  const image = {
    client_ref: "0f8b2c1e-1111-2222-3333-444455556666",
    to: GROUP,
    image_base64: Buffer.from("png").toString("base64"),
    mime: "image/png",
    caption: "Station board · Testing"
  };
  assert.equal(validateSend(image, live), null);
  assert.equal(validateSend({ ...image, text: undefined, caption: undefined }, live), null, "image alone is enough");
  assert.match(validateSend({ ...image, mime: "application/pdf" }, live), /mime/);
  assert.match(validateSend({ ...image, caption: "x".repeat(1025) }, live), /caption/);
  assert.match(validateSend({ client_ref: image.client_ref, to: GROUP, text: "" }, live), /text/);
});

test("send accepts an Excel document with a safe filename", () => {
  const error = validateSend({
    client_ref: "edd_region_excel_1",
    to: "120363000000000001@g.us",
    document_base64: Buffer.from("xlsx").toString("base64"),
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    filename: "EDD_KL_2026-11-08.xlsx",
    caption: "Today EDD details",
  }, { mode: "live", groups: ["120363000000000001@g.us"] });
  assert.equal(error, null);
});

test("send rejects documents without a safe filename", () => {
  const error = validateSend({
    client_ref: "edd_region_excel_2",
    to: "120363000000000001@g.us",
    document_base64: Buffer.from("xlsx").toString("base64"),
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    filename: "../secret.xlsx",
  }, { mode: "live", groups: ["120363000000000001@g.us"] });
  assert.match(error, /filename/);
});

test("lru forgets the oldest entries", () => {
  const lru = new Lru(2).set("a", 1).set("b", 2).set("a", 3).set("c", 4);
  assert.deepEqual(lru.entries(), [["a", 3], ["c", 4]]);
  assert.equal(lru.delete("a"), true);
  assert.equal(lru.has("a"), false);
  assert.equal(lru.delete("missing"), false);
});

test("timestamps accept numbers, strings and protobuf Longs", () => {
  assert.equal(messageSeconds(1760000000), 1760000000);
  assert.equal(messageSeconds("1760000000"), 1760000000);
  assert.equal(messageSeconds({ toNumber: () => 1760000001 }), 1760000001);
});

test("event queue is ordered, survives corrupt files, and removes acknowledged events", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "report-bot-queue-"));
  try {
    const queue = new EventQueue(directory);
    await queue.init();
    await queue.push({ n: 1 });
    await queue.push({ n: 2 });
    await writeFile(path.join(directory, "000000000000001-broken.json"), "{not json");
    const batch = await queue.peek(10);
    assert.deepEqual(batch.map((item) => item.event.n), [1, 2], "corrupt file dropped, order kept");
    await queue.remove([batch[0].name]);
    assert.equal(await queue.size(), 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("media pruning removes only expired files", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "report-bot-media-"));
  try {
    await writeFile(path.join(directory, "old.bin"), "x");
    await writeFile(path.join(directory, "new.bin"), "x");
    const old = new Date(Date.now() - 3 * 3600 * 1000);
    await utimes(path.join(directory, "old.bin"), old, old);
    await writeFile(path.join(directory, "old.msg"), "x");
    await utimes(path.join(directory, "old.msg"), old, old);
    assert.equal(await pruneOlderThan(directory, 2 * 3600 * 1000, Date.now(), ".bin"), 1, "only image bytes expire on the short cache");
    assert.equal(await pruneOlderThan(directory, 2 * 3600 * 1000, Date.now(), ".msg"), 1, "message records expire on their own schedule");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("media day prune clears previous local day after midnight", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "report-bot-media-day-"));
  const zone = "Asia/Kolkata";
  try {
    const now = Date.parse("2026-11-25T06:30:00.000Z"); // 12:00 IST
    const midnight = startOfLocalDayMs(zone, now);
    assert.equal(midnight, Date.parse("2026-11-24T18:30:00.000Z"), "IST midnight is previous UTC evening");

    await writeFile(path.join(directory, "yesterday.bin"), "x");
    await writeFile(path.join(directory, "today.bin"), "x");
    await writeFile(path.join(directory, "keep.msg"), "x");
    await utimes(path.join(directory, "yesterday.bin"), new Date(midnight - 60_000), new Date(midnight - 60_000));
    await utimes(path.join(directory, "today.bin"), new Date(midnight + 60_000), new Date(midnight + 60_000));
    await utimes(path.join(directory, "keep.msg"), new Date(midnight - 60_000), new Date(midnight - 60_000));

    assert.equal(await pruneBefore(directory, midnight, ".bin"), 1, "yesterday's photo is cleared");
    assert.equal(await pruneBefore(directory, midnight, ".bin"), 0, "today's photo stays");
    assert.ok(await stat(path.join(directory, "today.bin")));
    assert.ok(await stat(path.join(directory, "keep.msg")), "non-.bin files are left alone");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
