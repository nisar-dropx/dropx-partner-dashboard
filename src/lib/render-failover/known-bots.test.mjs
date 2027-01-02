import test from "node:test";
import assert from "node:assert/strict";
import { buildWorkerUrlFallbacks, workerEndpointPayload, RENDER_BOT_URLS, isActiveRenderBotUrl } from "./known-bots.ts";

test("active A puts Render A before B and keeps the published worker first", () => {
  const list = buildWorkerUrlFallbacks({
    workerUrl: "https://dropx-report-bot.onrender.com/",
    publishedBotUrl: "https://dropx-report-bot.onrender.com",
    activeProvider: "A",
  });
  assert.deepEqual(list, [RENDER_BOT_URLS.A, RENDER_BOT_URLS.B]);
});

test("active B prefers B then A", () => {
  const list = buildWorkerUrlFallbacks({
    workerUrl: RENDER_BOT_URLS.B,
    activeProvider: "B",
  });
  assert.deepEqual(list, [RENDER_BOT_URLS.B, RENDER_BOT_URLS.A]);
});

test("external / missing provider still offers both Render bots after the live URL", () => {
  const list = buildWorkerUrlFallbacks({
    workerUrl: "https://dropx-report-bot-production.up.railway.app",
    activeProvider: "external",
  });
  assert.deepEqual(list, [
    "https://dropx-report-bot-production.up.railway.app",
    RENDER_BOT_URLS.A,
    RENDER_BOT_URLS.B,
  ]);
});

test("only the active Render bot may publish worker_url", () => {
  assert.equal(isActiveRenderBotUrl({ provider: "A", publicUrl: RENDER_BOT_URLS.A }), true);
  assert.equal(isActiveRenderBotUrl({ provider: "A", publicUrl: RENDER_BOT_URLS.B }), false);
  assert.equal(isActiveRenderBotUrl({
    provider: "B",
    publicUrl: "https://dropx-report-bot-uald.onrender.com/",
    publishedBotUrl: RENDER_BOT_URLS.B,
  }), true);
  assert.equal(isActiveRenderBotUrl({ provider: "B", publicUrl: RENDER_BOT_URLS.A, publishedBotUrl: RENDER_BOT_URLS.B }), false);
  assert.equal(isActiveRenderBotUrl({ provider: "external", publicUrl: "https://example.up.railway.app" }), true);
});

test("endpoint payload exposes worker_url, fallbacks and active_provider", () => {
  const payload = workerEndpointPayload({
    workerUrl: RENDER_BOT_URLS.A,
    publishedBotUrl: RENDER_BOT_URLS.A,
    activeProvider: "A",
  });
  assert.equal(payload.worker_url, RENDER_BOT_URLS.A);
  assert.deepEqual(payload.fallbacks, [RENDER_BOT_URLS.A, RENDER_BOT_URLS.B]);
  assert.equal(payload.active_provider, "A");
});
