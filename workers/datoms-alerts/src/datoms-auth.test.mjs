import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, exportJWK } from "jose";
import { DatomsClient, datomsAuthInternals, isUnboundKey, publicJwkForDpop, toUnixSeconds } from "./datoms.mjs";

const {
  isRateLimited,
  isAuthFailure,
  isProofFailure,
  isRangeTooShort,
  isPlaceholderToken,
  pickToken,
  LOGIN_BACKOFF_SEC,
  MAX_AUTH_FAILURES,
  DATOMS_OPS_ALERT_JID
} = datomsAuthInternals;

async function boundSessionKeys() {
  const { privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true });
  const privateKeyJwk = await exportJWK(privateKey);
  const publicJwk = publicJwkForDpop(await exportJWK(publicKey));
  return { privateKeyJwk, publicJwk };
}

test("isRateLimited detects 429 and Datoms copy", () => {
  assert.equal(isRateLimited(new Error("Datoms POST …: 429 TOO_MANY_REQUESTS")), true);
  assert.equal(isRateLimited(new Error("too many requests")), true);
  assert.equal(isRateLimited(new Error("24-hour login restriction")), true);
  assert.equal(isRateLimited(new Error("401 unauthorized")), false);
});

test("isAuthFailure ignores rate limits", () => {
  assert.equal(isAuthFailure(new Error("Datoms GET …: 401 unauthorized")), true);
  assert.equal(isAuthFailure(new Error("429 too many requests")), false);
});

test("DPoP proof failures are not treated as a dead session", () => {
  const required = new Error("Datoms GET …/events: 401 PROOF_REQUIRED");
  const invalid = new Error("Datoms GET …/events: 401 PROOF_INVALID");
  assert.equal(isProofFailure(required), true);
  assert.equal(isProofFailure(invalid), true);
  assert.equal(isAuthFailure(required), false);
  assert.equal(isAuthFailure(invalid), false);
});

test("short Datoms alert windows are not auth failures", () => {
  const err = new Error("Datoms GET …/events: 400 ALERTS_RANGE_TOO_SHORT");
  assert.equal(isRangeTooShort(err), true);
  assert.equal(isAuthFailure(err), false);
  assert.equal(isAuthFailure(new Error("Datoms GET …/events: 400 bad request")), false);
});

test("pickToken reads nested auth_token", () => {
  assert.equal(pickToken({ data: { auth_token: "abc" } }), "abc");
  assert.equal(pickToken({ session_id: "sid" }), "sid");
});

test("login backoff matches Datoms 24h lock (+buffer)", () => {
  assert.ok(LOGIN_BACKOFF_SEC >= 24 * 60 * 60);
  assert.equal(isPlaceholderToken("none"), true);
  assert.equal(isPlaceholderToken("real-token"), false);
});

test("ops alert JID and fail threshold are fixed", () => {
  assert.equal(MAX_AUTH_FAILURES, 3);
  assert.equal(DATOMS_OPS_ALERT_JID, "919645881397@s.whatsapp.net");
});

test("DPoP header uses the public JWK and drops the private d value", () => {
  const pub = publicJwkForDpop({
    kty: "EC",
    crv: "P-256",
    x: "x-value",
    y: "y-value",
    d: "private-d",
    key_ops: ["sign"]
  });
  assert.deepEqual(pub, {
    crv: "P-256",
    ext: true,
    key_ops: [],
    kty: "EC",
    x: "x-value",
    y: "y-value"
  });
});

test("unbound session marker is distinct from a DPoP private JWK", () => {
  assert.equal(isUnboundKey({ unbound: true }), true);
  assert.equal(isUnboundKey({ kty: "EC", d: "secret" }), false);
  assert.equal(datomsAuthInternals.isUnboundKey({ unbound: true }), true);
});

test("toUnixSeconds matches Datoms HAR event query shape", () => {
  assert.equal(toUnixSeconds("2026-11-27T10:00:00.000Z"), "1795773600");
  assert.equal(toUnixSeconds(1795773600), "1795773600");
  assert.equal(toUnixSeconds(1795773600000), "1795773600");
  assert.equal(toUnixSeconds(""), "");
});

test("a session-store outage does not look like a missing session", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: String(init.method || "GET") });
    return {
      ok: false,
      status: 503,
      json: async () => ({ message: "unavailable" }),
      text: async () => "unavailable"
    };
  };
  try {
    const client = new DatomsClient({
      email: "tech@example.com",
      password: "unused",
      customerId: "17428",
      applicationId: "16",
      companyId: "company-1",
      allowLogin: true,
      supabase: { url: "https://example.supabase.co", serviceKey: "service-key" }
    });
    await assert.rejects(() => client.ensureSession(), /session store read failed: 503/);
    assert.equal(
      calls.some((call) => /accounts\/login/i.test(call.url)),
      false
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("durable Supabase session wins over a stale KV copy", async () => {
  const originalFetch = globalThis.fetch;
  const kvPuts = [];
  globalThis.fetch = async (url) => {
    if (String(url).includes("/rest/v1/ds_datoms_session")) {
      return {
        ok: true,
        status: 200,
        json: async () => ([{
          email: "tech@example.com",
          auth_token: "supabase-token",
          private_key_jwk: { unbound: true },
          public_jwk: null,
          saved_at: "2027-01-02T12:55:11.008Z",
          last_keepalive_at: null,
          login_lock_until: null
        }]),
        text: async () => "[]"
      };
    }
    return { ok: false, status: 500, json: async () => ({}), text: async () => "unexpected" };
  };
  try {
    const client = new DatomsClient({
      email: "tech@example.com",
      password: "unused",
      customerId: "17428",
      applicationId: "16",
      companyId: "company-1",
      allowLogin: false,
      kv: {
        get: async () => ({
          email: "tech@example.com",
          authToken: "stale-kv-token",
          privateKeyJwk: { unbound: true }
        }),
        put: async (key, value) => {
          kvPuts.push({ key, value });
        },
        delete: async () => {}
      },
      supabase: { url: "https://example.supabase.co", serviceKey: "service-key" }
    });
    const row = await client.loadPersistedSession();
    assert.equal(row.authToken, "supabase-token");
    assert.equal(kvPuts.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a rejected stored session does not login while backoff is active", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    calls.push(href);
    if (href.includes("/rest/v1/ds_datoms_session")) {
      return {
        ok: true,
        status: 200,
        json: async () => ([{
          email: "tech@example.com",
          auth_token: "dead-token",
          private_key_jwk: { unbound: true },
          public_jwk: null,
          saved_at: "2027-01-02T12:55:11.008Z",
          last_keepalive_at: null,
          login_backoff_until: future,
          login_lock_until: null,
          login_fail_count: 3
        }]),
        text: async () => "[]"
      };
    }
    if (href.includes("datoms.io")) {
      return {
        ok: false,
        status: 401,
        json: async () => ({ message: "Unauthorized Access!" }),
        text: async () => "{\"status\":\"error\",\"message\":\"Unauthorized Access!\"}"
      };
    }
    return { ok: false, status: 500, json: async () => ({}), text: async () => "unexpected" };
  };
  try {
    const client = new DatomsClient({
      email: "tech@example.com",
      password: "unused",
      customerId: "17428",
      applicationId: "16",
      companyId: "company-1",
      allowLogin: true,
      supabase: { url: "https://example.supabase.co", serviceKey: "service-key" }
    });
    await assert.rejects(
      () => client.fetchEvents({
        generatedAfter: new Date(Date.now() - 90 * 60 * 1000).toISOString(),
        generatedBefore: new Date().toISOString()
      }),
      /session rejected/
    );
    assert.equal(calls.some((href) => /accounts\/login/i.test(href)), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a live stored token is not replaced when Datoms returns Unauthorized Access", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const keys = await boundSessionKeys();
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    const headers = init.headers || {};
    calls.push({ href, dpop: Boolean(headers.dpop) });
    if (href.includes("/rest/v1/ds_datoms_session")) {
      return {
        ok: true,
        status: 200,
        json: async () => ([{
          email: "tech@example.com",
          auth_token: "live-token",
          private_key_jwk: keys.privateKeyJwk,
          public_jwk: keys.publicJwk,
          saved_at: "2027-01-02T13:17:44.674Z",
          last_keepalive_at: null,
          login_backoff_until: null,
          login_lock_until: null,
          login_fail_count: 0
        }]),
        text: async () => "[]"
      };
    }
    if (href.includes("options-single-app") && !headers.dpop) {
      return {
        ok: false,
        status: 401,
        json: async () => ({ status: "error", code: "PROOF_REQUIRED" }),
        text: async () => "{\"status\":\"error\",\"code\":\"PROOF_REQUIRED\"}"
      };
    }
    if (href.includes("datoms.io")) {
      return {
        ok: false,
        status: 401,
        json: async () => ({ status: "error", message: "Unauthorized Access!" }),
        text: async () => "{\"status\":\"error\",\"message\":\"Unauthorized Access!\"}"
      };
    }
    return { ok: false, status: 500, json: async () => ({}), text: async () => "unexpected" };
  };
  try {
    const client = new DatomsClient({
      email: "tech@example.com",
      password: "unused",
      customerId: "17428",
      applicationId: "16",
      companyId: "company-1",
      allowLogin: true,
      supabase: { url: "https://example.supabase.co", serviceKey: "service-key" }
    });
    await assert.rejects(
      () => client.fetchEvents({
        generatedAfter: new Date(Date.now() - 90 * 60 * 1000).toISOString(),
        generatedBefore: new Date().toISOString()
      }),
      /still recognized/
    );
    assert.equal(calls.some((call) => /accounts\/login/i.test(call.href)), false);
    assert.equal(calls.some((call) => /options-single-app/.test(call.href) && !call.dpop), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("PROOF_REQUIRED is retried with DPoP and does not login", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const keys = await boundSessionKeys();
  let eventCalls = 0;
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    const headers = init.headers || {};
    calls.push({ href, dpop: Boolean(headers.dpop) });
    if (href.includes("/rest/v1/ds_datoms_session")) {
      const method = String(init.method || "GET").toUpperCase();
      if (method === "PATCH" || method === "POST") {
        return { ok: true, status: 204, json: async () => [], text: async () => "" };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ([{
          email: "tech@example.com",
          auth_token: "live-token",
          private_key_jwk: keys.privateKeyJwk,
          public_jwk: keys.publicJwk,
          saved_at: "2027-01-02T13:17:44.674Z",
          last_keepalive_at: null,
          login_lock_until: null
        }]),
        text: async () => "[]"
      };
    }
    if (href.includes("/events")) {
      eventCalls += 1;
      if (eventCalls === 1) {
        return {
          ok: false,
          status: 401,
          json: async () => ({ status: "error", code: "PROOF_REQUIRED" }),
          text: async () => "{\"status\":\"error\",\"code\":\"PROOF_REQUIRED\"}"
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: "success", events: [] }),
        text: async () => "{\"status\":\"success\",\"events\":[]}"
      };
    }
    return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" };
  };
  try {
    const client = new DatomsClient({
      email: "tech@example.com",
      password: "unused",
      customerId: "17428",
      applicationId: "16",
      companyId: "company-1",
      allowLogin: true,
      supabase: { url: "https://example.supabase.co", serviceKey: "service-key" }
    });
    const events = await client.fetchEvents({
      generatedAfter: new Date(Date.now() - 90 * 60 * 1000).toISOString(),
      generatedBefore: new Date().toISOString()
    });
    assert.deepEqual(events, []);
    assert.equal(eventCalls >= 2, true);
    assert.equal(calls.some((call) => /accounts\/login/i.test(call.href)), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("keep-alive never logs in when the stored token is confirmed dead", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const keys = await boundSessionKeys();
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    calls.push(href);
    if (href.includes("/rest/v1/ds_datoms_session")) {
      const method = String(init.method || "GET").toUpperCase();
      if (method === "PATCH" || method === "POST") {
        return { ok: true, status: 204, json: async () => [], text: async () => "" };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ([{
          email: "tech@example.com",
          auth_token: "dead-token",
          private_key_jwk: keys.privateKeyJwk,
          public_jwk: keys.publicJwk,
          saved_at: "2027-01-02T12:55:11.008Z",
          last_keepalive_at: null,
          login_backoff_until: null,
          login_lock_until: null,
          login_fail_count: 0
        }]),
        text: async () => "[]"
      };
    }
    if (href.includes("datoms.io")) {
      return {
        ok: false,
        status: 401,
        json: async () => ({ status: "error", message: "Unauthorized Access!" }),
        text: async () => "{\"status\":\"error\",\"message\":\"Unauthorized Access!\"}"
      };
    }
    return { ok: false, status: 500, json: async () => ({}), text: async () => "unexpected" };
  };
  try {
    const client = new DatomsClient({
      email: "tech@example.com",
      password: "unused",
      customerId: "17428",
      applicationId: "16",
      companyId: "company-1",
      allowLogin: true,
      supabase: { url: "https://example.supabase.co", serviceKey: "service-key" }
    });
    const result = await client.keepAlive();
    assert.equal(result.kept_alive, false);
    assert.equal(calls.some((href) => /accounts\/login/i.test(href)), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a confirmed dead stored token still does not login on 401", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const keys = await boundSessionKeys();
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    calls.push(href);
    if (href.includes("/rest/v1/ds_datoms_session")) {
      return {
        ok: true,
        status: 200,
        json: async () => ([{
          email: "tech@example.com",
          auth_token: "dead-token",
          private_key_jwk: keys.privateKeyJwk,
          public_jwk: keys.publicJwk,
          saved_at: "2027-01-02T12:55:11.008Z",
          last_keepalive_at: null,
          login_backoff_until: null,
          login_lock_until: null,
          login_fail_count: 0
        }]),
        text: async () => "[]"
      };
    }
    if (href.includes("datoms.io")) {
      return {
        ok: false,
        status: 401,
        json: async () => ({ status: "error", message: "Unauthorized Access!" }),
        text: async () => "{\"status\":\"error\",\"message\":\"Unauthorized Access!\"}"
      };
    }
    return { ok: false, status: 500, json: async () => ({}), text: async () => "unexpected" };
  };
  try {
    const client = new DatomsClient({
      email: "tech@example.com",
      password: "unused",
      customerId: "17428",
      applicationId: "16",
      companyId: "company-1",
      allowLogin: true,
      supabase: { url: "https://example.supabase.co", serviceKey: "service-key" }
    });
    await assert.rejects(
      () => client.fetchEvents({
        generatedAfter: new Date(Date.now() - 90 * 60 * 1000).toISOString(),
        generatedBefore: new Date().toISOString()
      }),
      /session rejected/
    );
    assert.equal(calls.some((href) => /accounts\/login/i.test(href)), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a confirmed empty session store still allows the first login path", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes("/rest/v1/ds_datoms_session")) {
      return {
        ok: true,
        status: 200,
        json: async () => [],
        text: async () => "[]"
      };
    }
    return {
      ok: false,
      status: 500,
      json: async () => ({}),
      text: async () => "unexpected"
    };
  };
  try {
    const client = new DatomsClient({
      email: "tech@example.com",
      password: "unused",
      customerId: "17428",
      applicationId: "16",
      companyId: "company-1",
      allowLogin: false,
      supabase: { url: "https://example.supabase.co", serviceKey: "service-key" }
    });
    await assert.rejects(
      () => client.ensureSession(),
      /No Datoms session in Supabase\/KV and login is disabled/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
