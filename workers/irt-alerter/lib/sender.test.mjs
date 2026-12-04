import test from "node:test";
import assert from "node:assert/strict";
import { isUnconfirmedDelivery, parseGroupMap, resolveGroup, sendImage } from "./sender.mjs";

test("a Report Bot 504 'did not confirm' is flagged unconfirmed; other failures are not", async () => {
  const send = (status, text) =>
    sendImage({ baseUrl: "https://bot.example", token: "t", to: "g", clientRef: "r", png: Buffer.from("x"), caption: "", fetchImpl: async () => new Response(text, { status }) });
  const unconfirmedBody = JSON.stringify({ error: "WhatsApp did not confirm the message in the group. It may not have been delivered" });
  await assert.rejects(() => send(504, unconfirmedBody), (e) => e.unconfirmed === true && /504/.test(e.message));
  await assert.rejects(() => send(504, JSON.stringify({ error: "WhatsApp did not acknowledge the message in time." })), (e) => e.unconfirmed === true);
  // "never reached the socket" and hard rejections are not unconfirmed deliveries
  await assert.rejects(() => send(504, JSON.stringify({ error: "WhatsApp send timed out before the socket accepted the message." })), (e) => e.unconfirmed === false);
  await assert.rejects(() => send(503, JSON.stringify({ error: "WhatsApp is not connected." })), (e) => e.unconfirmed === false);
  await assert.rejects(() => send(502, unconfirmedBody), (e) => e.unconfirmed === false);
  assert.equal(isUnconfirmedDelivery(504, undefined), false);
});

test("parseGroupMap handles spaces, case and malformed pairs", () => {
  assert.deepEqual(parseGroupMap(" tcd4:123@g.us , TCC3:456@g.us,bad,"), { TCD4: "123@g.us", TCC3: "456@g.us" });
  assert.deepEqual(parseGroupMap(undefined), {});
});

test("resolveGroup priority: test -> station -> fallback -> none", () => {
  const stationMap = { TCD4: "s@g.us" };
  assert.deepEqual(resolveGroup("TCD4", { testGroup: "t@g.us", stationMap, fallback: "f@g.us" }), { to: "t@g.us", via: "test" });
  assert.deepEqual(resolveGroup("tcd4", { stationMap, fallback: "f@g.us" }), { to: "s@g.us", via: "station" });
  assert.deepEqual(resolveGroup("TTA5", { stationMap, fallback: "f@g.us" }), { to: "f@g.us", via: "fallback" });
  assert.deepEqual(resolveGroup("TTA5", { stationMap }), { to: null, via: "none" });
});

test("sendImage posts the Report Bot /send contract and throws on failure", async () => {
  let seen;
  const ok = async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  await sendImage({ baseUrl: "https://bot.example/", token: "t", to: "g@g.us", clientRef: "ref1", png: Buffer.from("abc"), caption: "cap", fetchImpl: ok });
  assert.equal(seen.url, "https://bot.example/send");
  assert.equal(seen.init.headers.Authorization, "Bearer t");
  const body = JSON.parse(seen.init.body);
  assert.deepEqual(body, { client_ref: "ref1", to: "g@g.us", image_base64: Buffer.from("abc").toString("base64"), mime: "image/png", caption: "cap" });

  const bad = async () => new Response("nope", { status: 422 });
  await assert.rejects(() => sendImage({ baseUrl: "https://bot.example", token: "t", to: "g", clientRef: "r", png: Buffer.from("x"), caption: "", fetchImpl: bad }), /422/);
  await assert.rejects(() => sendImage({ baseUrl: "", token: "", to: "g", clientRef: "r", png: Buffer.from("x"), caption: "" }), /not set/);
});
