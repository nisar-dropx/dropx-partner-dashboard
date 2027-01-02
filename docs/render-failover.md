# Dual Render account failover (Report Bot workers)

Keeps the Report Bot workers inside Render's free monthly bandwidth by moving them between two
Render accounts, only at night, with a verified cutover and an automatic rollback.

Code: `src/lib/render-failover/`, cron `src/app/api/cron/render-failover/route.ts` (every 5 min),
operator CLI `scripts/dual-render-failover.mjs` (`pnpm render-failover <command>`), state tables
`render_failover_state` / `render_failover_events` (migration `20261202120000`). Tests:
`pnpm test:render-failover`.

## Accounts and services

| | Env key | Role |
| --- | --- | --- |
| A | `render_api_key` | Primary. Always preferred when the billing month changes. |
| B | `render_api_key_2` | Spare. Standby services exist but stay suspended. |

Workers moved together: `dropx-report-bot` (mandatory), `dropx-report-image-ocr`,
`dropx-challan-parivahan-worker` (optional; OCR falls back to local Tesseract). `Report-worker-py` and
`Report-auto-worker` are never touched. Render bills the **workspace**, so usage is the sum of every
service in it, queried per service (a bulk query fails with `multiple_regions`).

## Rules

- Window: the bandwidth check runs once per night at the first run inside **01:00-03:00 IST**. A live
  account that Render has billing-suspended is an outage: every 5-minute tick switches to the other
  account immediately, including outside that window. An unfinished switch is always continued.
- While one account is live, the other account's bot, OCR and challan stay suspended. Every live
  tick re-suspends them if Render (or an operator) started them again. If the idle bot is the one
  whose `/health` is `open` and the recorded account is not, the tick follows the live WhatsApp
  session instead of suspending it. Only the active account's bot may publish `worker_url`.
- Included bandwidth defaults to 5120 MB (Hobby). Warn at **80%**, hard limit **90%**.
- Switch when: usage >= hard limit, **or** usage >= warn **and** usage + projected next-day usage >= hard
  limit. The projection is the busiest of the trailing 24 h, 72 h and month-to-date daily rates, times a
  1.25 margin, so a recent burst cannot hide a risk.
- A switch needs the other account to be startable (bot exists, not billing-suspended) **and** itself under
  its warn level. Otherwise it stays, logs `switch_blocked` (error) and retries next night.
- Month change: while on B, the first night after the **UTC** month changes returns to A.
  Render bills by UTC month, so a 01:30 IST check on the 1st still sees the old month; the return to A
  happens one night later. That is correct, not a bug.

## Cutover (one switch, resumable)

`stopping_source` -> `starting_target` -> `verifying` -> `idle`. Each phase is persisted and idempotent,
so a crash or timeout continues on the next 5-minute run.

1. Suspend the active workers (bot first) and confirm the old bot is no longer connected. Only one worker
   may hold the WhatsApp login.
2. The standby bot is created **without `WORKER_TOKEN`** so it can never start by accident. Now it is given
   the current token from the portal, resumed, and **deployed** (resume alone does not deploy).
3. Verify: `/health` says `open` **and** the portal saw a heartbeat newer than the start. Then the portal
   `worker_url` and `render_failover_state.endpoints` are updated and the state records the new account.
4. Failure at any step (resume refused, deploy failed, not healthy within 40 min, old bot cannot be
   stopped) -> **rollback**: stop the target, resume the old workers, confirm healthy, record a 20 h
   cooldown. If even that fails the provider becomes `external` and an operator must act; automation does
   nothing more until `adopt`.

`external` means "not on Render, or unknown" (today: Railway). The cron only observes and logs it. Moving
off it needs `cutover`, which refuses while the worker at the portal's `worker_url` is still connected.

## Setup

1. Migration applied (`20261202120000`). State starts as `external`, mode `dry-run`.
2. Vercel env on the **dropx-ops-pulse** project (Production), because `/api/cron/render-failover`
   runs only on OpsPulse: `RENDER_API_KEY`, `RENDER_API_KEY_2` (lower-case names also work),
   `RENDER_FAILOVER_MODE=live`. Without those keys the cron logs `API key not configured` and never
   switches. `CRON_SECRET` already exists. A database `mode live` override is not enough if the
   environment keys are missing. Keys on `dropx-partner-dashboard` alone do not run this cron.
3. Standby services on B: `pnpm render-failover provision --yes --bot-repo monorepo`. Without
   `--bot-repo`, the bot is built from `DROPX-LOGISTICS/Report-bot-worker` like A, which needs account B's
   Render GitHub app to be granted that repository. With `monorepo` the standby bot builds from
   `workers/whatsapp-report-bot` in this repository (`main`), so it always cuts over to the latest pushed code.
4. `pnpm render-failover status` shows state, events, service states and bandwidth for both accounts.

Optional env: `RENDER_A_INCLUDED_MB`, `RENDER_B_INCLUDED_MB`, `RENDER_BW_WARN_PCT`, `RENDER_BW_HARD_PCT`,
`RENDER_FAILOVER_SAFETY`, `RENDER_FAILOVER_WINDOW_START_IST` / `_END_IST`, `RENDER_FAILOVER_COOLDOWN_HOURS`,
`RENDER_FAILOVER_VERIFY_MINUTES`, `RENDER_FAILOVER_MAX_TRANSITION_HOURS`.
`RENDER_FAILOVER_MODE=off` disables the cron entirely; a database override (`mode`) can pause or enable it
without a redeploy (the environment's `off` always wins).

## Commands

```text
pnpm render-failover status
pnpm render-failover check                      # what tonight's check would do now; never acts
pnpm render-failover provision [--yes] [--bot-repo monorepo]
pnpm render-failover adopt <A|B|external> --yes # record where workers run; touches nothing
pnpm render-failover cutover --to <A|B> --yes   # manual switch with the same verify/rollback
pnpm render-failover mode <off|dry-run|live|clear>
pnpm render-failover pin <A|B> --until YYYY-MM-DD --yes
pnpm render-failover unpin --yes
pnpm render-failover unlock                     # clear a stale lock
```

To see how a decision looks without waiting for real usage, run `check` with a small allowance, e.g.
`$env:RENDER_A_INCLUDED_MB=100; pnpm render-failover check` (dry-run only).

## Things that can bite

- **Billing suspension does not clear by itself.** On 2 Dec 2026 account A's services were still
  `suspended[billing]` after the month reset with 0 MB used, and the API refuses to resume them ("only
  services suspended by a user can be resumed"). Until Render lifts it (or the workspace owner resumes
  them in the dashboard), A is "not ready": a month-reset return is `blocked` and B keeps serving.
  On 26 Dec 2026 A was billing-suspended at 150% bandwidth and B did not start: Vercel Production had
  no Render API keys, so every night check failed with `API key not configured`. The live account being
  billing-suspended now triggers an immediate switch, and a repeated cron error is logged again each night.
- **Pin.** `pin B --until 2027-01-05` holds B through that IST date so a January month-reset cannot
  send the workers back to a still-suspended A. After the pin expires, month-reset still waits if A
  cannot start.
- **Unsuspend of the idle account.** On 2 Jan 2027 Render unsuspended account A while state still
  said B. A's bot came back, took the WhatsApp session, and both accounts ran together until a
  cutover recorded A and suspended B. The cron now re-suspends the idle account on every live tick.
- Free web services sleep after 15 minutes without traffic. The `report-bot` cron pings `worker_url` every
  minute except 20:00-22:59 UTC (01:30-04:30 IST), so the worker may be asleep in that gap on either
  account. Free instance hours (750/month per workspace) are enough for one always-on bot.
- Standby env vars are copied at provisioning. After changing an env var on A, re-run `provision --yes`
  (adds only missing keys) or set it on B in the dashboard. The bot's token is always refreshed at cutover.
- Consumers:
  - **Back (portal):** `/api/report-bot/worker/endpoint` returns `{ worker_url, fallbacks, active_provider }`
    — live URL first, then Render A/B (`src/lib/render-failover/known-bots.ts`). OCR follows published
    `ocr_url`, else the active account’s known OCR URL, else `REPORT_IMAGE_OCR_URL`.
  - **Front:** Site Summary extension, `lock-alert.ps1`, and IRT ask that endpoint (5 min cache), probe
    `/health` for `state === "open"`, and only then fall back through the static Render A/B list. Same
    `client_ref` on retry so cutover cannot double-post.
  - Still fixed unless updated: `workers/dark-store-ppi/.env`, `workers/amazon-scc-playwright/.env.station-summary`,
    and the `dropx-datoms-alerts` Cloudflare secret `REPORT_BOT_URL` (portal push already updates Datoms when
    `worker_url` changes).
- Only one WhatsApp session can exist. Never run two bots (Render A + B, or Render + Railway) at once.
- The cron is a plain Vercel cron: the account keys live in Vercel env. Rotate them there and in `.env`.
