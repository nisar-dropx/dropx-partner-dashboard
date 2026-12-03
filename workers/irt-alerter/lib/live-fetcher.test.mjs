import test from "node:test";
import assert from "node:assert/strict";
import { IrtSessionError, liveFetcher } from "./irt-client.mjs";

function jsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function withFetch(stub, fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    return await fn();
  } finally {
    globalThis.fetch = orig;
  }
}

const opts = { base: "https://irt.test", cookieHeader: "a=b", retryDelaysMs: [1, 1], timeoutMs: 1000 };

test("retries a timeout and then succeeds", async () => {
  let n = 0;
  await withFetch(
    async () => {
      n++;
      if (n === 1) throw Object.assign(new Error("aborted"), { name: "TimeoutError" });
      return jsonRes({ ok: true });
    },
    async () => {
      const f = liveFetcher(opts);
      assert.deepEqual(await f.getJson("/irt/api/x"), { ok: true });
      assert.equal(n, 2);
      assert.equal(f.stats().retried, 1);
    },
  );
});

test("gives up after retries with a clear error", async () => {
  await withFetch(
    async () => {
      throw Object.assign(new Error("aborted"), { name: "TimeoutError" });
    },
    async () => {
      const f = liveFetcher({ ...opts, retries: 1 });
      await assert.rejects(f.getJson("/irt/api/x"), /timeout after 1000ms \(after 2 attempts\)/);
      assert.equal(f.stats().failed, 1);
    },
  );
});

test("retries HTTP 5xx", async () => {
  let n = 0;
  await withFetch(
    async () => (++n < 3 ? new Response("boom", { status: 502 }) : jsonRes({ ok: 1 })),
    async () => {
      assert.deepEqual(await liveFetcher(opts).getJson("/irt/api/x"), { ok: 1 });
      assert.equal(n, 3);
    },
  );
});

test("session problems are never retried", async () => {
  for (const make of [
    () => new Response(null, { status: 302, headers: { location: "https://login" } }),
    () => new Response("no", { status: 401 }),
    () => new Response("<html>login</html>", { status: 200, headers: { "content-type": "text/html" } }),
  ]) {
    let n = 0;
    await withFetch(
      async () => (n++, make()),
      async () => {
        await assert.rejects(liveFetcher(opts).getJson("/irt/api/x"), IrtSessionError);
        assert.equal(n, 1);
      },
    );
  }
});

test("limits requests in flight", async () => {
  let active = 0;
  let peak = 0;
  await withFetch(
    async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 10));
      active--;
      return jsonRes({});
    },
    async () => {
      const f = liveFetcher({ ...opts, maxConcurrent: 2 });
      await Promise.all(Array.from({ length: 8 }, (_, i) => f.getJson(`/irt/api/${i}`)));
      assert.equal(peak, 2);
    },
  );
});
