# DropX Datoms L2/L3 alerts (Cloudflare Worker + OpsPulse cron)

Polls Datoms IoT events every **10 minutes** from **OpsPulse Vercel (bom1 / India)** via `/api/cron/datoms-alerts`, filters DropX dark-store **L1/L2/L3** cold-chain violations, upserts `ds_datoms_alerts` (even when WhatsApp is muted), and posts a PNG + caption for **L2/L3** to each station war room via the Report Bot worker. Things snapshots (`*/5`) and gravity reports (`*/30`) feed the OpsPulse **DATOMS** Operations hub.

Cloudflare Worker cron is **disabled** on purpose: CF scheduled Workers often egress from US IPs (Datoms then emails “login from United States”). Manual Worker `/run` defaults to **session-reuse only** (`allow_login=1` required to login).

## Session storage (avoid re-login / rate limits)

Auth token + DPoP keypair are stored in:

1. Process memory (hot path)
2. Cloudflare KV `datoms:session:v1` (short cache, when running on CF)
3. **Supabase `ds_datoms_session`** (durable — survives KV TTL / restarts)

As long as Datoms accepts the stored token, polls do **not** call `/accounts/login`.

**Keep-alive:** OpsPulse cron `/api/cron/datoms-session` every **5 minutes** pings Datoms with the stored token over a 90-minute events window (Datoms rejects all-asset reads shorter than 60 minutes) and records `last_keepalive_at`. That prevents idle expiry without logging in again. Alert polling remains every 5 minutes.

Rate-limit / account-lock protections:

- Prefer **stored session + keep-alive**; login only when no durable session exists, or when the stored token itself is confirmed dead
- A 401 is not enough to declare the session dead. Datoms returns `PROOF_REQUIRED` for a live token that still needs DPoP, and `Unauthorized Access` can be transient. If a token-only probe still gets `PROOF_REQUIRED`, keep the stored session and do **not** log in
- Proof failures do not increment the login-fail lock
- After **3 consecutive confirmed auth failures** (or any rate-limit response): stop login, arm **25h backoff**, and WhatsApp ops at `919645881397`. Later failures do not slide that window forward
- After that backoff expires, the 5-minute poll may replace a confirmed-dead stored session with **one** login. Keep-alive still never logs in
- After login, persist the session before verifying the bound DPoP key so a proof mismatch cannot stampede `/accounts/login`
- **Distributed login lock** (`login_lock_until`) so parallel cron ticks cannot stampede login
- UI “Refresh from Datoms” is **session-only** (never logs in)
- Optional kill switch: `DATOMS_ALLOW_LOGIN=0` on OpsPulse
- Ensure Report Bot `DIRECT_ALERT_JIDS` includes `919645881397@s.whatsapp.net`

## Setup

```bash
cd workers/datoms-alerts
npm install
```

Apply migration `supabase/migrations/20261126113000_ds_datoms_session.sql` on the company Supabase project.

## Secrets

### Cloudflare Worker (manual `/run` / health)

```bash
wrangler secret put DATOMS_EMAIL
wrangler secret put DATOMS_PASSWORD       # plaintext account password. Not a hash.
wrangler secret put DATOMS_PASSWORD_NEW   # optional preferred override (same plaintext)
wrangler secret put REPORT_BOT_URL
wrangler secret put REPORT_BOT_TOKEN
wrangler secret put ADMIN_KEY
wrangler secret put SUPABASE_URL
wrangler secret put SUPABASE_SERVICE_ROLE_KEY
```

### OpsPulse Vercel (scheduled poll — India egress)

Set on the OpsPulse project:

- `DATOMS_EMAIL` (or `DATOMS_ID`)
- `DATOMS_PASSWORD` or `DATOMS_PASSWORD_NEW` (plaintext; `NEW` preferred when set; `DATOMS_PASSWORD_HASH` alias accepted)
- Company Supabase URL / service role (already present)
- Report Bot URL/token come from `report_bot_settings` when available

`DATOMS_PASSWORD_HASH` is only a misnamed alias — Datoms still expects the real password on `/accounts/login`.

After a password change or rate-limit lockout: `POST /session/reset` on the Worker with `ADMIN_KEY` clears KV + Supabase session/backoff, then wait for Datoms to unblock before the next login.

## Deploy Worker (HTTP API only)

```bash
npm run deploy
```

## HTTP (Worker)

| Method | Path | Auth |
|--------|------|------|
| GET | `/health` | — (includes KV + Supabase session + login-backoff status) |
| GET | `/alerts?limit=50` | — |
| POST | `/run` | `Authorization: Bearer $ADMIN_KEY` or `x-admin-key` |
| POST | `/session/reset` | Admin — clear KV + Supabase session + login backoff |

`POST /run?dry_run=1` filters events without WhatsApp side effects.

## Tests

```bash
npm test
```
