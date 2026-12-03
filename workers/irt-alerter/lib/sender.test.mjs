import test from "node:test";
import assert from "node:assert/strict";
import { parseGroupMap, resolveGroup, sendImage } from "./sender.mjs";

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
