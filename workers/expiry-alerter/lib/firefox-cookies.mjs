/**
 * Reads the Amazon login cookies for the IRT host straight from Firefox's
 * cookies.sqlite (same approach as workers/dark-store-ppi). No export, no admin.
 *
 * The DB is copied (with -wal/-shm) to a temp file first because Firefox keeps it locked.
 * WorkSpaces often has profiles on both C: and D:, so every profile is scanned and the
 * newest cookie (by lastAccessed) wins.
 */
import { existsSync, copyFileSync, unlinkSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

export const IRT_COOKIE_NAMES = ["AWSELBAuthSessionCookie-0", "AWSELBAuthSessionCookie-1", "session"];
/** `session` is optional: it is not visible as persistent in the HAR. ALB cookies are required. */
export const REQUIRED_COOKIES = ["AWSELBAuthSessionCookie-0", "AWSELBAuthSessionCookie-1"];

export function firefoxProfileRoots(env = process.env) {
  const user = env.USERNAME;
  const bases = [
    env.APPDATA,
    env.APPDATA?.replace(/^C:/i, "D:"),
    env.APPDATA?.replace(/^D:/i, "C:"),
    user ? `D:\\Users\\${user}\\AppData\\Roaming` : null,
    user ? `C:\\Users\\${user}\\AppData\\Roaming` : null,
  ].filter(Boolean);
  const roots = [];
  const seen = new Set();
  for (const base of bases) {
    const root = join(base, "Mozilla", "Firefox", "Profiles");
    const key = root.toLowerCase();
    if (seen.has(key) || !existsSync(root)) continue;
    seen.add(key);
    roots.push(root);
  }
  return roots;
}

/** Firefox stores expiry in seconds (older builds: ms). Returns epoch ms, or null for 0/unknown. */
export function normalizeExpiryMs(expiry) {
  const n = Number(expiry);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 1e12 ? n : n * 1000;
}

/** lastAccessed is microseconds since epoch. */
export function normalizeLastAccessedMs(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n > 1e15 ? Math.floor(n / 1000) : n;
}

async function openSqlite() {
  try {
    return (await import("node:sqlite")).DatabaseSync;
  } catch (err) {
    throw new Error(
      `node:sqlite is unavailable (${err?.message ?? err}). Use Node >= 22.13 on the VM, or set IRT_COOKIE_HEADER in .env.`,
    );
  }
}

/**
 * @param host   cookie host (e.g. amazonnow-ops.tez.amazon.dev or grocerycentral.amazon.dev)
 * @param names  cookie names to collect
 * @param requiredNames  which of those must be present (defaults to IRT ALB pair)
 * @returns {{cookies: Record<string,string>, expiryMs: Record<string,number|null>, profile: string|null,
 *            found: string[], missingRequired: string[]}}
 */
export async function readIrtCookies(host, names = IRT_COOKIE_NAMES, requiredNames = REQUIRED_COOKIES) {
  const DatabaseSync = await openSqlite();
  const best = new Map(); // name -> { value, lastAccessedMs, expiryMs, profile }
  const required = requiredNames?.length ? requiredNames : REQUIRED_COOKIES;

  for (const profilesDir of firefoxProfileRoots()) {
    const profiles = readdirSync(profilesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    for (const profileName of profiles) {
      const dbSrc = join(profilesDir, profileName, "cookies.sqlite");
      if (!existsSync(dbSrc)) continue;
      const dbTmp = join(tmpdir(), `irt-ff-cookies-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`);
      copyFileSync(dbSrc, dbTmp);
      for (const ext of ["-wal", "-shm"]) {
        if (existsSync(dbSrc + ext)) copyFileSync(dbSrc + ext, dbTmp + ext);
      }
      try {
        const db = new DatabaseSync(dbTmp);
        try {
          db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        } catch {
          /* ignore */
        }
        const stmt = db.prepare(
          "SELECT name, value, lastAccessed, expiry FROM moz_cookies WHERE (host = ? OR host = ?) AND name = ? ORDER BY lastAccessed DESC LIMIT 1",
        );
        for (const name of names) {
          const row = stmt.get(host, `.${host}`, name);
          if (!row?.value) continue;
          const lastAccessedMs = normalizeLastAccessedMs(row.lastAccessed);
          const prev = best.get(name);
          if (!prev || lastAccessedMs > prev.lastAccessedMs) {
            best.set(name, {
              value: String(row.value),
              lastAccessedMs,
              expiryMs: normalizeExpiryMs(row.expiry),
              profile: join(profilesDir, profileName),
            });
          }
        }
        db.close();
      } catch {
        /* try the next profile */
      } finally {
        try {
          unlinkSync(dbTmp);
        } catch {
          /* ignore */
        }
        for (const ext of ["-wal", "-shm"]) {
          try {
            unlinkSync(dbTmp + ext);
          } catch {
            /* ignore */
          }
        }
      }
    }
  }

  const cookies = {};
  const expiryMs = {};
  for (const [name, v] of best) {
    cookies[name] = v.value;
    expiryMs[name] = v.expiryMs;
  }
  const first = best.get(required[0]) ?? [...best.values()][0] ?? null;
  return {
    cookies,
    expiryMs,
    profile: first?.profile ?? null,
    found: Object.keys(cookies),
    missingRequired: required.filter((n) => !cookies[n]),
  };
}

export function buildCookieHeader(cookies) {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

/** Earliest known expiry among the required cookies (epoch ms) or null. */
export function earliestExpiryMs(expiryMs) {
  const vals = REQUIRED_COOKIES.map((n) => expiryMs[n]).filter((v) => typeof v === "number");
  return vals.length ? Math.min(...vals) : null;
}
