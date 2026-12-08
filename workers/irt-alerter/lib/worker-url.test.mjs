import test from "node:test";
import assert from "node:assert/strict";
import { clearWorkerUrlCache, fetchWorkerCandidates, pickOpenWorkerUrl, staticFallbacks } from "./worker-url.mjs";

test("staticFallbacks prefers env list then single URL then both Render bots", () => {
  const urls = staticFallbacks({
    WHATSAPP_WORKER_URLS: "https://a.example/,https://b.example",
    WHATSAPP_WORKER_URL: "https://a.example",
  });
  assert.deepEqual(urls.slice(0, 2), ["https://a.example", "https://b.example"]);
  assert.ok(urls.includes("https://dropx-report-bot.onrender.com"));
  assert.ok(urls.includes("https://dropx-report-bot-uald.onrender.com"));
});

test("fetchWorkerCandidates uses portal worker_url + fallbacks first", async () => {
  clearWorkerUrlCache();
  const urls = await fetchWorkerCandidates({
    portalUrl: "https://ops.example",
    token: "rbw_test",
    env: { WHATSAPP_WORKER_URL: "https://dropx-report-bot.onrender.com" },
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        worker_url: "https://dropx-report-bot.onrender.com",
        fallbacks: [
          "https://dropx-report-bot.onrender.com",
          "https://dropx-report-bot-uald.onrender.com",
        ],
      }),
    }),
  });
  assert.equal(urls[0], "https://dropx-report-bot.onrender.com");
  assert.equal(urls[1], "https://dropx-report-bot-uald.onrender.com");
});

test("pickOpenWorkerUrl prefers health state open", async () => {
  const picked = await pickOpenWorkerUrl(
    ["https://closed.example", "https://open.example"],
    {
      fetchImpl: async (url) => {
        const open = String(url).includes("open.example");
        return {
          ok: true,
          json: async () => ({ state: open ? "open" : "closed" }),
        };
      },
    },
  );
  assert.equal(picked, "https://open.example");
});
