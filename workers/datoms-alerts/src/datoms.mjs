import { generateKeyPair, exportJWK, SignJWT, importJWK } from "jose";

const API_BASE = "https://app.datoms.io/-/api/iot-platform/v1.1.0";
const SESSION_KV_KEY = "datoms:session:v1";
const LOGIN_BACKOFF_KV_KEY = "datoms:login_backoff";
/** KV is a short cache only; durable truth lives in Supabase ds_datoms_session. */
const SESSION_KV_TTL_SEC = 12 * 60 * 60;
/**
 * Datoms support: ~100 logins → 24h account lock. Match that window (+1h buffer)
 * so our poller never retries login during the restriction.
 */
const LOGIN_BACKOFF_SEC = 25 * 60 * 60;
/** Exclusive login lease so two cron ticks cannot login in parallel. */
const LOGIN_LOCK_SEC = 90;
/** After this many consecutive auth failures, stop logging in and alert ops. */
const MAX_AUTH_FAILURES = 3;
/** Ops WhatsApp direct chat for Datoms auth failure alerts. */
export const DATOMS_OPS_ALERT_JID = "919645881397@s.whatsapp.net";

/** Datoms rejects bare Worker fetches with LOGIN_CLIENT_NOT_ALLOWED without browser-like headers. */
const BROWSER_HEADERS = {
  accept: "application/json, text/javascript, */*; q=0.01",
  "accept-language": "en-IN,en-GB;q=0.9,en-US;q=0.8,en;q=0.7",
  "content-type": "application/json",
  origin: "https://app.datoms.io",
  referer: "https://app.datoms.io/accounts/login?rd=https://app.datoms.io/",
  "sec-ch-ua": '"Not-A.Brand";v="99", "Google Chrome";v="157", "Chromium";v="157"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"',
  "sec-fetch-dest": "empty",
  "sec-fetch-mode": "cors",
  "sec-fetch-site": "same-origin",
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36",
  "x-requested-with": "XMLHttpRequest"
};

function pickToken(body) {
  return (
    body?.auth_token
    ?? body?.session_id
    ?? body?.token
    ?? body?.data?.auth_token
    ?? body?.data?.session_id
    ?? null
  );
}

function isRateLimited(error) {
  const msg = String(error?.message ?? error ?? "");
  return /\b429\b|too\s*many\s*requests|rate\s*limit|TOO_MANY|24\s*-?\s*hour|login\s*restriction/i.test(msg);
}

function isRangeTooShort(error) {
  const msg = String(error?.message ?? error ?? "");
  return /\b400\b/.test(msg) && /ALERTS_RANGE_TOO_SHORT|range.?too.?short/i.test(msg);
}

function isProofFailure(error) {
  const msg = String(error?.message ?? error ?? "");
  return /PROOF_REQUIRED|PROOF_INVALID/i.test(msg);
}

function isProofRequired(error) {
  return /PROOF_REQUIRED/i.test(String(error?.message ?? error ?? ""));
}

function isAuthFailure(error) {
  const msg = String(error?.message ?? error ?? "");
  if (isRateLimited(error) || isRangeTooShort(error) || isProofFailure(error) || /\b400\b/.test(msg)) return false;
  return /\b401\b|\b403\b|unauthorized|auth[_ ]?token|session\s*(expired|invalid)|LOGIN_/i.test(msg);
}

function isPlaceholderToken(token) {
  const value = String(token ?? "");
  return !value || value === "backoff" || value === "none";
}

/** Unbound sessions keep a marker JWK so durable storage can omit a DPoP private key. */
export function isUnboundKey(jwk) {
  return Boolean(jwk && typeof jwk === "object" && jwk.unbound === true);
}

function hasUsablePrivateKey(jwk) {
  return Boolean(jwk && typeof jwk === "object" && jwk.d && jwk.x && jwk.y);
}

/** Datoms events API expects unix seconds (HAR), not ISO timestamps. */
export function toUnixSeconds(value) {
  if (value == null || value === "") return "";
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value > 1e12 ? Math.floor(value / 1000) : Math.floor(value));
  }
  const text = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(text)) {
    const n = Number(text);
    if (!Number.isFinite(n)) return text;
    return String(n > 1e12 ? Math.floor(n / 1000) : Math.floor(n));
  }
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) return text;
  return String(Math.floor(ms / 1000));
}

async function jsonFetch(url, { method = "GET", headers = {}, body } = {}) {
  const res = await fetch(url, {
    method,
    headers: { ...BROWSER_HEADERS, ...headers },
    body: body == null ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const parts = [data?.code, data?.message ?? data?.error]
      .filter((value) => value != null && String(value).trim())
      .map((value) => String(value).trim());
    const msg = parts.length
      ? [...new Set(parts)].join(" ")
      : (text?.slice(0, 200) ?? res.statusText);
    throw new Error(`Datoms ${method} ${url}: ${res.status} ${msg}`);
  }
  return data;
}

/** DPoP proofs carry the public JWK only. Cloudflare imports keys as non-extractable. */
export function publicJwkForDpop(jwk) {
  if (!jwk || typeof jwk !== "object" || !jwk.kty || !jwk.crv || !jwk.x || !jwk.y) {
    throw new Error("Datoms DPoP public JWK missing");
  }
  return {
    crv: jwk.crv,
    ext: true,
    key_ops: [],
    kty: jwk.kty,
    x: jwk.x,
    y: jwk.y
  };
}

async function mintDpop(privateKey, method, url, publicJwk) {
  const u = new URL(url);
  const htu = `${u.origin}${u.pathname}`;
  return new SignJWT({ htm: method.toUpperCase(), htu })
    .setProtectedHeader({ typ: "dpop+jwt", alg: "ES256", jwk: publicJwkForDpop(publicJwk) })
    .setIssuedAt()
    .setJti(crypto.randomUUID())
    .sign(privateKey);
}

/**
 * @param {{
 *   email: string,
 *   password: string,
 *   customerId: string,
 *   applicationId: string,
 *   companyId?: string,
 *   allowLogin?: boolean,
 *   kv?: { get: Function, put: Function, delete: Function } | null,
 *   supabase?: { url: string, serviceKey: string } | null
 * }} cfg
 */
export class DatomsClient {
  constructor(cfg) {
    this.email = cfg.email;
    this.password = cfg.password;
    this.customerId = String(cfg.customerId);
    this.applicationId = String(cfg.applicationId);
    this.companyId = String(cfg.companyId || "").trim() || null;
    this.allowLogin = cfg.allowLogin !== false;
    this.kv = cfg.kv ?? null;
    this.supabase = cfg.supabase?.url && cfg.supabase?.serviceKey
      ? {
          url: String(cfg.supabase.url).replace(/\/$/, ""),
          serviceKey: String(cfg.supabase.serviceKey)
        }
      : null;
    this.authToken = null;
    this.privateKey = null;
    this.publicJwk = null;
    this.privateKeyJwk = null;
    this.sessionBound = false;
    this._loginInflight = null;
  }

  sbHeaders(extra = {}) {
    if (!this.supabase) return null;
    return {
      apikey: this.supabase.serviceKey,
      Authorization: `Bearer ${this.supabase.serviceKey}`,
      "Content-Type": "application/json",
      ...extra
    };
  }

  sessionFingerprint() {
    return String(this.email || "").trim().toLowerCase();
  }

  async readBackoffUntil() {
    if (this.kv) {
      const raw = await this.kv.get(LOGIN_BACKOFF_KV_KEY, "json");
      const until = Number(raw?.untilMs ?? 0);
      if (Number.isFinite(until) && until > Date.now()) return until;
    }
    const headers = this.sbHeaders();
    if (!headers || !this.companyId) return 0;
    const qs = new URLSearchParams({
      company_id: `eq.${this.companyId}`,
      select: "login_backoff_until",
      limit: "1"
    });
    const res = await fetch(`${this.supabase.url}/rest/v1/ds_datoms_session?${qs}`, { headers });
    if (!res.ok) return 0;
    const rows = await res.json().catch(() => []);
    const iso = rows?.[0]?.login_backoff_until;
    const ms = iso ? Date.parse(iso) : 0;
    return Number.isFinite(ms) ? ms : 0;
  }

  async writeLoginBackoff(reason, seconds = LOGIN_BACKOFF_SEC) {
    const existingUntil = await this.readBackoffUntil();
    if (existingUntil > Date.now()) return existingUntil;
    const untilMs = Date.now() + seconds * 1000;
    const reasonText = String(reason ?? "").slice(0, 200);
    if (this.kv) {
      await this.kv.put(
        LOGIN_BACKOFF_KV_KEY,
        JSON.stringify({ untilMs, reason: reasonText, at: new Date().toISOString() }),
        { expirationTtl: seconds + 60 }
      );
    }
    const headers = this.sbHeaders({ Prefer: "resolution=merge-duplicates,return=minimal" });
    if (!headers || !this.companyId) return;
    // Upsert backoff without wiping a real token when we already have one in memory/store.
    let existing = null;
    try {
      existing = await this.loadSessionFromSupabase({ allowPlaceholder: true });
    } catch {
      // Never upsert a placeholder token over a live session we failed to read.
      await fetch(
        `${this.supabase.url}/rest/v1/ds_datoms_session?company_id=eq.${this.companyId}`,
        {
          method: "PATCH",
          headers: this.sbHeaders({ Prefer: "return=minimal" }),
          body: JSON.stringify({
            login_backoff_until: new Date(untilMs).toISOString(),
            login_backoff_reason: reasonText,
            updated_at: new Date().toISOString()
          })
        }
      ).catch(() => null);
      return untilMs;
    }
    await fetch(`${this.supabase.url}/rest/v1/ds_datoms_session?on_conflict=company_id`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        company_id: this.companyId,
        email: this.sessionFingerprint(),
        auth_token: this.authToken || existing?.authToken || "none",
        private_key_jwk: this.privateKeyJwk || existing?.privateKeyJwk || {},
        public_jwk: this.publicJwk || existing?.publicJwk || null,
        login_backoff_until: new Date(untilMs).toISOString(),
        login_backoff_reason: reasonText,
        updated_at: new Date().toISOString()
      })
    }).catch(() => null);
  }

  async clearLoginBackoff() {
    if (this.kv) {
      try {
        await this.kv.delete(LOGIN_BACKOFF_KV_KEY);
      } catch {
        /* ignore */
      }
    }
    const headers = this.sbHeaders({ Prefer: "return=minimal" });
    if (!headers || !this.companyId) return;
    await fetch(
      `${this.supabase.url}/rest/v1/ds_datoms_session?company_id=eq.${this.companyId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          login_backoff_until: null,
          login_backoff_reason: null,
          login_lock_until: null,
          login_fail_count: 0,
          ops_alerted_at: null,
          updated_at: new Date().toISOString()
        })
      }
    ).catch(() => null);
  }

  async readAuthFailCount() {
    const headers = this.sbHeaders();
    if (!headers || !this.companyId) return 0;
    const qs = new URLSearchParams({
      company_id: `eq.${this.companyId}`,
      select: "login_fail_count,ops_alerted_at",
      limit: "1"
    });
    const res = await fetch(`${this.supabase.url}/rest/v1/ds_datoms_session?${qs}`, { headers });
    if (!res.ok) return 0;
    const rows = await res.json().catch(() => []);
    return {
      count: Number(rows?.[0]?.login_fail_count ?? 0) || 0,
      opsAlertedAt: rows?.[0]?.ops_alerted_at ?? null
    };
  }

  /**
   * Bump consecutive auth failure count. At MAX_AUTH_FAILURES arm 25h backoff
   * and signal that ops should get a WhatsApp alert (once per backoff window).
   */
  async recordAuthFailure(reason) {
    let existing = null;
    let storeReadable = true;
    try {
      existing = await this.loadSessionFromSupabase({ allowPlaceholder: true });
    } catch {
      storeReadable = false;
    }
    const prev = await this.readAuthFailCount();
    const count = Math.min((prev.count || 0) + 1, MAX_AUTH_FAILURES);
    const headers = this.sbHeaders({ Prefer: "resolution=merge-duplicates,return=minimal" });
    if (headers && this.companyId) {
      if (!storeReadable) {
        await fetch(
          `${this.supabase.url}/rest/v1/ds_datoms_session?company_id=eq.${this.companyId}`,
          {
            method: "PATCH",
            headers: this.sbHeaders({ Prefer: "return=minimal" }),
            body: JSON.stringify({
              login_fail_count: count,
              updated_at: new Date().toISOString()
            })
          }
        ).catch(() => null);
      } else {
        await fetch(`${this.supabase.url}/rest/v1/ds_datoms_session?on_conflict=company_id`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            company_id: this.companyId,
            email: this.sessionFingerprint(),
            auth_token: this.authToken || existing?.authToken || "none",
            private_key_jwk: this.privateKeyJwk || existing?.privateKeyJwk || {},
            public_jwk: this.publicJwk || existing?.publicJwk || null,
            login_fail_count: count,
            updated_at: new Date().toISOString()
          })
        }).catch(() => null);
      }
    }

    const rateLimited = isRateLimited(reason);
    const tripped = count >= MAX_AUTH_FAILURES || rateLimited;
    if (tripped) {
      await this.writeLoginBackoff(
        rateLimited
          ? String(reason ?? "rate limited")
          : `Stopped after ${count} consecutive Datoms auth failures`,
        LOGIN_BACKOFF_SEC
      );
    }

    const alreadyAlerted = Boolean(prev.opsAlertedAt)
      && (await this.readBackoffUntil()) > Date.now();
    return {
      count,
      tripped,
      shouldAlert: tripped && !prev.opsAlertedAt,
      alreadyAlerted,
      reason: String(reason ?? "").slice(0, 300)
    };
  }

  async markOpsAlerted() {
    const headers = this.sbHeaders({ Prefer: "return=minimal" });
    if (!headers || !this.companyId) return;
    await fetch(
      `${this.supabase.url}/rest/v1/ds_datoms_session?company_id=eq.${this.companyId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          ops_alerted_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        })
      }
    ).catch(() => null);
  }

  async resetAuthFailures() {
    const headers = this.sbHeaders({ Prefer: "return=minimal" });
    if (!headers || !this.companyId) return;
    await fetch(
      `${this.supabase.url}/rest/v1/ds_datoms_session?company_id=eq.${this.companyId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          login_fail_count: 0,
          ops_alerted_at: null,
          updated_at: new Date().toISOString()
        })
      }
    ).catch(() => null);
  }

  async acquireLoginLock() {
    const headers = this.sbHeaders({ Prefer: "return=representation" });
    if (!headers || !this.companyId) return true; // no durable lock available
    const untilIso = new Date(Date.now() + LOGIN_LOCK_SEC * 1000).toISOString();
    let existing = null;
    try {
      existing = await this.loadSessionFromSupabase({ allowPlaceholder: true });
    } catch {
      return false;
    }
    if (existing?.loginLockUntil && Date.parse(existing.loginLockUntil) > Date.now()) {
      return false;
    }
    const res = await fetch(`${this.supabase.url}/rest/v1/ds_datoms_session?on_conflict=company_id`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        company_id: this.companyId,
        email: this.sessionFingerprint(),
        auth_token: this.authToken || existing?.authToken || "none",
        private_key_jwk: this.privateKeyJwk || existing?.privateKeyJwk || {},
        public_jwk: this.publicJwk || existing?.publicJwk || null,
        login_lock_until: untilIso,
        updated_at: new Date().toISOString()
      })
    });
    return res.ok;
  }

  async releaseLoginLock() {
    const headers = this.sbHeaders({ Prefer: "return=minimal" });
    if (!headers || !this.companyId) return;
    await fetch(
      `${this.supabase.url}/rest/v1/ds_datoms_session?company_id=eq.${this.companyId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ login_lock_until: null, updated_at: new Date().toISOString() })
      }
    ).catch(() => null);
  }

  async loadSessionFromSupabase({ allowPlaceholder = false } = {}) {
    const headers = this.sbHeaders();
    if (!headers || !this.companyId) return null;
    const qs = new URLSearchParams({
      company_id: `eq.${this.companyId}`,
      select: "email,auth_token,private_key_jwk,public_jwk,saved_at,last_keepalive_at,login_backoff_until,login_lock_until",
      limit: "1"
    });
    const res = await fetch(`${this.supabase.url}/rest/v1/ds_datoms_session?${qs}`, { headers });
    if (!res.ok) {
      // A store outage is not a missing session. Returning null here would
      // let allowLogin runs call /accounts/login and send another New Login email.
      throw new Error(`Datoms session store read failed: ${res.status}`);
    }
    const rows = await res.json().catch(() => null);
    if (!Array.isArray(rows)) {
      throw new Error("Datoms session store read failed: invalid response");
    }
    const row = rows?.[0];
    if (!row) return null;
    if (!allowPlaceholder && (
      isPlaceholderToken(row.auth_token)
      || (!hasUsablePrivateKey(row.private_key_jwk) && !isUnboundKey(row.private_key_jwk))
    )) {
      return null;
    }
    if (row.email && String(row.email).toLowerCase() !== this.sessionFingerprint()) return null;
    return {
      email: String(row.email || this.sessionFingerprint()),
      authToken: row.auth_token,
      privateKeyJwk: row.private_key_jwk,
      publicJwk: row.public_jwk ?? null,
      savedAt: row.saved_at ?? null,
      lastKeepAliveAt: row.last_keepalive_at ?? null,
      loginLockUntil: row.login_lock_until ?? null
    };
  }

  async loadPersistedSession() {
    // Supabase is the durable source of truth. A Cloudflare KV copy can lag
    // behind an OpsPulse login and must not win over a newer stored session.
    if (this.supabase && this.companyId) {
      try {
        const sb = await this.loadSessionFromSupabase();
        if (sb) {
          if (this.kv) {
            await this.kv.put(SESSION_KV_KEY, JSON.stringify(sb), { expirationTtl: SESSION_KV_TTL_SEC }).catch(() => null);
          }
          return sb;
        }
        return null;
      } catch (error) {
        const cached = globalThis.__datomsCache;
        if (cached?.authToken && cached?.privateKeyJwk && cached?.email === this.sessionFingerprint()) {
          return cached;
        }
        if (this.kv) {
          const row = await this.kv.get(SESSION_KV_KEY, "json");
          if (row?.authToken && row?.privateKeyJwk && (!row.email || row.email === this.sessionFingerprint())) {
            return row;
          }
        }
        throw error;
      }
    }
    const cached = globalThis.__datomsCache;
    if (cached?.authToken && cached?.privateKeyJwk && cached?.email === this.sessionFingerprint()) {
      return cached;
    }
    if (this.kv) {
      const row = await this.kv.get(SESSION_KV_KEY, "json");
      if (row?.authToken && row?.privateKeyJwk && (!row.email || row.email === this.sessionFingerprint())) {
        return row;
      }
    }
    return this.loadSessionFromSupabase();
  }

  async applySession(row) {
    if (isPlaceholderToken(row.authToken) || !row.privateKeyJwk) {
      throw new Error("Datoms session placeholder cannot be applied");
    }
    this.authToken = row.authToken;
    this.privateKeyJwk = row.privateKeyJwk;
    if (isUnboundKey(row.privateKeyJwk) || !hasUsablePrivateKey(row.privateKeyJwk)) {
      this.privateKey = null;
      this.publicJwk = null;
      this.privateKeyJwk = { unbound: true };
      this.sessionBound = false;
    } else {
      this.publicJwk = row.publicJwk?.x ? row.publicJwk : publicJwkForDpop(row.privateKeyJwk);
      this.privateKey = await importJWK(row.privateKeyJwk, "ES256", { extractable: true });
      this.sessionBound = true;
    }
    globalThis.__datomsCache = {
      email: this.sessionFingerprint(),
      authToken: this.authToken,
      privateKeyJwk: this.privateKeyJwk,
      publicJwk: this.publicJwk,
      sessionBound: this.sessionBound,
      savedAt: row.savedAt ?? null
    };
  }

  async persistSession() {
    const savedAt = new Date().toISOString();
    const row = {
      email: this.sessionFingerprint(),
      authToken: this.authToken,
      privateKeyJwk: this.privateKeyJwk,
      publicJwk: this.publicJwk,
      savedAt
    };
    globalThis.__datomsCache = row;
    if (this.kv) {
      await this.kv.put(SESSION_KV_KEY, JSON.stringify(row), { expirationTtl: SESSION_KV_TTL_SEC });
    }
    const headers = this.sbHeaders({ Prefer: "resolution=merge-duplicates,return=minimal" });
    if (!headers || !this.companyId) return;
    const res = await fetch(`${this.supabase.url}/rest/v1/ds_datoms_session?on_conflict=company_id`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        company_id: this.companyId,
        email: row.email,
        auth_token: row.authToken,
        private_key_jwk: row.privateKeyJwk,
        public_jwk: row.publicJwk,
        login_lock_until: null,
        saved_at: savedAt,
        updated_at: savedAt
      })
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error("[datoms] supabase session upsert failed:", res.status, body.slice(0, 200));
    } else {
      await this.resetAuthFailures();
    }
  }

  /** Clear in-memory/KV only — keep Supabase token unless replace=true after a confirmed dead session. */
  async clearLocalSession() {
    this.authToken = null;
    this.privateKey = null;
    this.publicJwk = null;
    this.privateKeyJwk = null;
    this.sessionBound = false;
    globalThis.__datomsCache = null;
    if (this.kv) {
      try {
        await this.kv.delete(SESSION_KV_KEY);
      } catch {
        /* ignore */
      }
    }
  }

  async clearSession() {
    await this.clearLocalSession();
    const headers = this.sbHeaders({ Prefer: "return=minimal" });
    if (!headers || !this.companyId) return;
    await fetch(
      `${this.supabase.url}/rest/v1/ds_datoms_session?company_id=eq.${this.companyId}`,
      { method: "DELETE", headers }
    ).catch(() => null);
  }

  async loginAndBind() {
    if (!this.allowLogin) {
      throw new Error("Datoms login is disabled for this run (session-reuse only).");
    }
    const backoffUntil = await this.readBackoffUntil();
    if (backoffUntil > Date.now()) {
      const waitHrs = Math.ceil((backoffUntil - Date.now()) / 3600000);
      throw new Error(
        `Datoms login backed off for ~${waitHrs}h after rate limiting / account lock. Reusing stored session only until then.`
      );
    }

    const fails = await this.readAuthFailCount();
    if (fails.count >= MAX_AUTH_FAILURES) {
      const previousUntil = await this.readBackoffUntil();
      // After the 25h window elapses, allow one recovery login. Re-arming here
      // would trap a dead stored session forever.
      if (previousUntil > Date.now() || previousUntil === 0) {
        if (previousUntil === 0) {
          await this.writeLoginBackoff(
            `Stopped after ${fails.count} consecutive Datoms auth failures`,
            LOGIN_BACKOFF_SEC
          );
        }
        throw new Error(
          `Datoms login blocked after ${fails.count} consecutive failures. Ops alert path engaged; will not keep trying.`
        );
      }
    }

    const locked = await this.acquireLoginLock();
    if (!locked) {
      // Another process is logging in — wait briefly then load their session.
      await new Promise((r) => setTimeout(r, 2500));
      const row = await this.loadPersistedSession();
      if (row) {
        await this.applySession(row);
        return;
      }
      throw new Error("Datoms login already in progress on another worker. Try again shortly.");
    }

    try {
      // Re-check durable session under the lock — winner of a race may have finished.
      const raced = await this.loadPersistedSession();
      if (raced) {
        await this.applySession(raced);
        return;
      }

      const loginBody = {
        email_id: this.email,
        password: this.password,
        source: "website",
        source_id: 1,
        target: "https://app.datoms.io/"
      };

      const { privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true });
      this.privateKey = privateKey;
      const rawPublic = await exportJWK(publicKey);
      this.publicJwk = {
        crv: rawPublic.crv,
        ext: true,
        key_ops: [],
        kty: rawPublic.kty,
        x: rawPublic.x,
        y: rawPublic.y
      };
      this.privateKeyJwk = await exportJWK(privateKey);

      const loginUrl = `${API_BASE}/accounts/login`;
      let login;
      try {
        // Match the Datoms web login: always attach a DPoP proof when a key exists.
        const loginDpop = await mintDpop(privateKey, "POST", loginUrl, this.publicJwk);
        login = await jsonFetch(loginUrl, {
          method: "POST",
          headers: { dpop: loginDpop },
          body: loginBody
        });
      } catch (error) {
        const failure = await this.recordAuthFailure(error?.message || error);
        error.datomsFailure = failure;
        throw error;
      }

      this.authToken = pickToken(login);
      if (!this.authToken) throw new Error("Datoms login returned no auth token");

      const cookie = `PHPSESSID=${this.authToken}`;
      const challengeUrl = `${API_BASE}/accounts/bind/challenge`;
      const challengeDpop = await mintDpop(privateKey, "GET", challengeUrl, this.publicJwk);
      let alreadyBound = false;
      let challenge = null;
      try {
        challenge = await jsonFetch(challengeUrl, {
          headers: { auth_token: this.authToken, dpop: challengeDpop, cookie }
        });
      } catch (error) {
        if (!/ALREADY_BOUND/i.test(String(error?.message ?? error))) throw error;
        alreadyBound = true;
      }
      if (!alreadyBound) {
        const bindNonce =
          challenge?.bindNonce
          ?? challenge?.bind_nonce
          ?? challenge?.nonce
          ?? challenge?.data?.bindNonce;
        if (!bindNonce) throw new Error("Datoms bind challenge returned no bindNonce");

        const bindUrl = `${API_BASE}/accounts/bind`;
        const bindDpop = await mintDpop(privateKey, "POST", bindUrl, this.publicJwk);
        try {
          await jsonFetch(bindUrl, {
            method: "POST",
            headers: { auth_token: this.authToken, dpop: bindDpop, cookie },
            body: { jwk: this.publicJwk, bindNonce }
          });
        } catch (error) {
          if (!/ALREADY_BOUND/i.test(String(error?.message ?? error))) throw error;
        }
      }
      this.sessionBound = true;

      await this.persistSession();
      // Persist first so a later proof mismatch cannot trigger another login.
      try {
        await this.verifyBoundSession();
      } catch (error) {
        if (await this.storedTokenStillRecognized()) {
          throw new Error(
            "Datoms rejected the DPoP proof for the stored session. The stored token is still recognized; this request will not sign in again."
          );
        }
        throw error;
      }
    } finally {
      await this.releaseLoginLock();
    }
  }

  hasLiveSession() {
    return Boolean(this.authToken && (this.privateKey || isUnboundKey(this.privateKeyJwk)));
  }

  async ensureSession({ forceLogin = false } = {}) {
    if (!forceLogin && this.hasLiveSession()) return;

    if (!forceLogin) {
      const row = await this.loadPersistedSession();
      if (row) {
        await this.applySession(row);
        return;
      }
    }

    if (!this.allowLogin) {
      throw new Error("No Datoms session in Supabase/KV and login is disabled for this run.");
    }

    if (this._loginInflight) {
      await this._loginInflight;
      if (this.hasLiveSession()) return;
    }
    this._loginInflight = this.loginAndBind().finally(() => {
      this._loginInflight = null;
    });
    await this._loginInflight;
  }

  async authedFetch(path, { method = "GET", query = {}, body } = {}) {
    await this.ensureSession();
    const run = async (withDpop) => {
      // Most IoT routes live under API_BASE; gravity table-data is under /web-api/v1 (HAR).
      const base = String(path).startsWith("/web-api/")
        ? "https://app.datoms.io"
        : API_BASE;
      const u = new URL(String(path).startsWith("http") ? path : `${base}${path}`);
      for (const [k, v] of Object.entries(query)) {
        if (v != null && v !== "") u.searchParams.set(k, String(v));
      }
      const headers = {
        auth_token: this.authToken,
        cookie: `PHPSESSID=${this.authToken}`
      };
      if (withDpop && this.privateKey && this.publicJwk) {
        headers.dpop = await mintDpop(this.privateKey, method, u.toString(), this.publicJwk);
      }
      return jsonFetch(u.toString(), {
        method,
        headers,
        body
      });
    };

    try {
      return await run(this.sessionBound);
    } catch (error) {
      if (isProofRequired(error) && this.privateKey) {
        try {
          return await run(true);
        } catch (proofRetryError) {
          error = proofRetryError;
        }
      }
      if (!isAuthFailure(error) && !isProofFailure(error)) throw error;

      // Stale local copy — reload the durable session once. Never mint a new login here.
      await this.clearLocalSession();
      const fresh = await this.loadPersistedSession();
      if (fresh) {
        await this.applySession(fresh);
        try {
          return await run(this.sessionBound || Boolean(this.privateKey));
        } catch (retryError) {
          if (isProofRequired(retryError) && this.privateKey) {
            try {
              return await run(true);
            } catch (proofRetryError) {
              retryError = proofRetryError;
            }
          }
          if (!isAuthFailure(retryError) && !isProofFailure(retryError)) throw retryError;
          error = retryError;
        }
      }

      // A 401 is not automatically a dead token. Datoms returns PROOF_REQUIRED
      // for a live token that still needs DPoP, and can briefly return
      // Unauthorized Access while a bound proof is settling.
      if (await this.storedTokenStillRecognized()) {
        throw new Error(
          "Datoms rejected the DPoP proof for the stored session. The stored token is still recognized; this request will not sign in again."
        );
      }

      // A 401 never deletes the stored session and never calls /accounts/login.
      // Login remains available only when ensureSession finds no durable session.
      throw new Error(
        "Datoms session rejected. Reuse the stored session or wait for the login lock; this request will not sign in again."
      );
    }
  }

  async storedTokenStillRecognized() {
    if (!this.authToken) return false;
    const url = `${API_BASE}/customers/${this.customerId}/options-single-app`;
    try {
      await jsonFetch(url, { headers: { auth_token: this.authToken } });
      return true;
    } catch (error) {
      if (isProofRequired(error)) return true;
      const msg = String(error?.message ?? error ?? "");
      // Only a confirmed token-only Unauthorized response means the session is dead.
      // Probe outages, 403, 404, 5xx, and Sorry responses must not trigger a login.
      if (/\b401\b/.test(msg) && /unauthorized/i.test(msg) && !isProofFailure(error)) return false;
      return true;
    }
  }

  async verifyBoundSession() {
    // Direct request: authedFetch here could treat a proof miss as a dead
    // session and log in again immediately after persist.
    const url = `${API_BASE}/customers/${this.customerId}/options-single-app`;
    const headers = { auth_token: this.authToken };
    if (this.privateKey && this.publicJwk) {
      headers.dpop = await mintDpop(this.privateKey, "GET", url, this.publicJwk);
    }
    await jsonFetch(url, { headers });
  }

  async fetchEvents({ generatedAfter, generatedBefore } = {}) {
    const path = `/customers/${this.customerId}/applications/${this.applicationId}/events`;
    const beforeSec = Number(toUnixSeconds(generatedBefore) || Math.floor(Date.now() / 1000));
    let afterSec = Number(toUnixSeconds(generatedAfter) || beforeSec - 90 * 60);
    // Datoms rejects all-asset alert reads shorter than 60 minutes.
    if (!Number.isFinite(afterSec) || beforeSec - afterSec < 61 * 60) {
      afterSec = beforeSec - 90 * 60;
    }
    const data = await this.authedFetch(path, {
      query: {
        get_details: "true",
        // HAR captures send unix seconds — ISO strings return an empty list.
        generated_after: String(afterSec),
        generated_before: String(beforeSec)
      }
    });
    const list =
      data?.events
      ?? data?.data?.events
      ?? data?.data
      ?? (Array.isArray(data) ? data : []);
    await this.touchKeepAlive();
    return Array.isArray(list) ? list : [];
  }

  /** Panel / list asset catalog (HAR: clients/.../things/list with paging). */
  async fetchThingsList(query = {}) {
    const path = `/clients/${this.customerId}/applications/${this.applicationId}/things/list`;
    const pageSize = Math.min(Math.max(Number(query.results_per_page) || 12, 1), 100);
    const startPage = Math.max(Number(query.page_no) || 1, 1);
    const singlePage = query.page_no != null && query.paginate === false;
    const all = [];
    let page = startPage;
    for (let guard = 0; guard < 50; guard += 1) {
      const data = await this.authedFetch(path, {
        query: {
          page_no: String(page),
          results_per_page: String(pageSize),
          site: query.site ?? "",
          thing_category: query.thing_category ?? "",
          search: query.search ?? "",
          online_offline_status: query.online_offline_status ?? ""
        }
      });
      const list =
        data?.things
        ?? data?.data?.things
        ?? data?.data
        ?? data?.list
        ?? (Array.isArray(data) ? data : []);
      const rows = Array.isArray(list) ? list : [];
      all.push(...rows);
      if (singlePage || rows.length < pageSize) break;
      page += 1;
    }
    await this.touchKeepAlive();
    return all;
  }

  /**
   * Live readings (HAR: POST clients/.../things/data).
   * Returns one merged row per thing_id with latest parameter_values.
   */
  async fetchThingsData({
    thingIds = [],
    parameters = [
      "mc_st", "mt_power", "mvol", "mcurr", "mvolt_p",
      "mt_energy", "ma_energy", "mr_energy", "mpf", "mfreq",
      "mpow_r", "mpow_y", "mpow_b",
      "mvol_r", "mvol_y", "mvol_b",
      "mcur_ir", "mcur_iy", "mcur_ib"
    ],
    lookbackSeconds = 30 * 60
  } = {}) {
    const path = `/clients/${this.customerId}/applications/${this.applicationId}/things/data`;
    const ids = [...new Set((thingIds || []).map((id) => Number(id)).filter((n) => Number.isFinite(n)))];
    if (!ids.length) return [];
    const now = Math.floor(Date.now() / 1000);
    const data = await this.authedFetch(path, {
      method: "POST",
      body: {
        data_type: "raw",
        aggregation_period: 0,
        parameters,
        parameter_attributes: [],
        things: ids,
        from_time: now - Math.max(60, lookbackSeconds),
        upto_time: now
      }
    });
    const rows = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
    const latestByThing = new Map();
    for (const row of rows) {
      const id = String(row?.thing_id ?? row?.id ?? "");
      if (!id) continue;
      const prev = latestByThing.get(id);
      const time = Number(row?.time ?? 0);
      if (!prev || time >= Number(prev.time ?? 0)) latestByThing.set(id, row);
    }
    await this.touchKeepAlive();
    return [...latestByThing.entries()].map(([id, row]) => {
      const values = row?.parameter_values && typeof row.parameter_values === "object"
        ? row.parameter_values
        : {};
      const parametersOut = Object.entries(values).map(([key, value]) => ({
        key,
        name: key,
        value,
        unit: ""
      }));
      return {
        id,
        thing_id: id,
        parameters: parametersOut,
        data: values,
        status: values.mc_st != null && Number(values.mc_st) > 0 ? "online" : undefined,
        last_data_received_time: row?.time
          ? new Date(Number(row.time) * 1000).toISOString()
          : null
      };
    });
  }

  /** Hourly energy trend for Detailed view (HAR graph-data series shape). */
  async fetchThingEnergyTrend(thingId, { hours = 24, parameter = "calculated_mains_energy" } = {}) {
    const id = Number(thingId);
    if (!Number.isFinite(id)) return null;
    const now = Math.floor(Date.now() / 1000);
    const from = now - Math.max(1, hours) * 3600;
    const path = `/gravity-apis/${this.customerId}/graph-data`;
    const data = await this.authedFetch(path, {
      method: "POST",
      body: {
        series: [
          {
            data: [],
            unit: true,
            api_type: "data",
            data_key: "stackedColumnChart",
            apiConfig: {
              aggregation_period: 3600,
              data_type: "aggregate",
              summarize: [],
              parameters: [parameter],
              data_source: "new",
              parameter_attributes: ["sum"],
              things: [id],
              from_time: from,
              upto_time: now
            },
            lineWidth: 1,
            dataSource: "new",
            keyPathExp: "time",
            valPathExp: `parameter_values.${parameter}.sum`,
            dataPathExp: "result.data"
          }
        ]
      }
    });
    await this.touchKeepAlive();
    return data?.data ?? data ?? null;
  }

  /** Gravity chart payload for Reports (HAR: POST). */
  async fetchGraphData(body = {}) {
    const path = `/gravity-apis/${this.customerId}/graph-data`;
    const data = await this.authedFetch(path, {
      method: "POST",
      body: body && typeof body === "object" ? body : {}
    });
    await this.touchKeepAlive();
    return data?.data ?? data ?? {};
  }

  async fetchTableData(body = {}) {
    // HAR: POST /web-api/v1/gravity-apis/{customer}/table-data (not under iot-platform).
    const path = `/web-api/v1/gravity-apis/${this.customerId}/table-data`;
    const data = await this.authedFetch(path, {
      method: "POST",
      body: body && typeof body === "object" ? body : {}
    });
    await this.touchKeepAlive();
    return data ?? {};
  }

  /**
   * Lightweight authenticated ping so Datoms does not idle-expire the session.
   * Never calls /accounts/login — session-reuse only.
   */
  async keepAlive() {
    const previousAllow = this.allowLogin;
    this.allowLogin = false;
    try {
      const row = await this.loadPersistedSession();
      if (!row) {
        return {
          ok: false,
          kept_alive: false,
          reason: "no_stored_session",
          session: await this.sessionStatus()
        };
      }
      await this.applySession(row);
      const now = Date.now();
      // Datoms rejects all-asset reads shorter than 60 minutes.
      await this.fetchEvents({
        generatedAfter: new Date(now - 90 * 60 * 1000).toISOString(),
        generatedBefore: new Date(now).toISOString()
      });
      return {
        ok: true,
        kept_alive: true,
        session: await this.sessionStatus()
      };
    } catch (error) {
      return {
        ok: false,
        kept_alive: false,
        reason: error instanceof Error ? error.message : String(error),
        session: await this.sessionStatus().catch(() => null)
      };
    } finally {
      this.allowLogin = previousAllow;
    }
  }

  async touchKeepAlive() {
    const at = new Date().toISOString();
    if (globalThis.__datomsCache) {
      globalThis.__datomsCache.lastKeepAliveAt = at;
    }
    await this.clearLoginBackoff();
    const headers = this.sbHeaders({ Prefer: "return=minimal" });
    if (!headers || !this.companyId) return;
    await fetch(
      `${this.supabase.url}/rest/v1/ds_datoms_session?company_id=eq.${this.companyId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          last_keepalive_at: at,
          updated_at: at
        })
      }
    ).catch(() => null);
  }

  async sessionStatus() {
    const memory = globalThis.__datomsCache;
    let kv = null;
    if (this.kv) kv = await this.kv.get(SESSION_KV_KEY, "json");
    let sb = null;
    try {
      sb = await this.loadSessionFromSupabase({ allowPlaceholder: true });
    } catch {
      sb = null;
    }
    const backoffUntil = await this.readBackoffUntil();
    const usable = !isPlaceholderToken(sb?.authToken) && sb?.privateKeyJwk;
    const row = usable ? sb : memory?.authToken ? memory : kv?.authToken ? kv : null;
    return {
      has_memory_session: Boolean(memory?.authToken),
      has_kv_session: Boolean(kv?.authToken),
      has_supabase_session: Boolean(usable),
      allow_login: this.allowLogin,
      session_email: row?.email ?? sb?.email ?? null,
      saved_at: row?.savedAt ?? sb?.savedAt ?? null,
      last_keepalive_at: memory?.lastKeepAliveAt ?? sb?.lastKeepAliveAt ?? null,
      login_backoff_until: backoffUntil > Date.now() ? new Date(backoffUntil).toISOString() : null,
      login_lock_until: sb?.loginLockUntil && Date.parse(sb.loginLockUntil) > Date.now()
        ? sb.loginLockUntil
        : null
    };
  }
}

export const datomsAuthInternals = {
  SESSION_KV_KEY,
  LOGIN_BACKOFF_KV_KEY,
  SESSION_KV_TTL_SEC,
  LOGIN_BACKOFF_SEC,
  LOGIN_LOCK_SEC,
  MAX_AUTH_FAILURES,
  DATOMS_OPS_ALERT_JID,
  isRateLimited,
  isAuthFailure,
  isProofFailure,
  isProofRequired,
  isRangeTooShort,
  isPlaceholderToken,
  isUnboundKey,
  pickToken
};
