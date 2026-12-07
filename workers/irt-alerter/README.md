# IRT alerter (WorkSpaces VM)

Reads the Amazon Now IRT (Inbound Reconciliation Tool) with the Amazon login from Firefox and sends PNG alerts to each
dark store's WhatsApp war room through the Report Bot worker. Also pushes the latest per-store numbers to the portal
dashboard (Dark Store → IRT).

| Alert | When (IST) | Sent when |
|---|---|---|
| Recon Status | every 2h from 06:00 through 22:00 (until 23:00) | always (each slot) |
| Action Needed | same slots as Recon | only if high-value pending ACKs exist |
| IOL Ageing | same slots as Recon | always (each slot) |
| Stow Pendency | poll hourly at :50 (sent by :05), 24/7 | every hour after the full 6-store fetch finishes, lists all shipments past SLA with units still pending, including ones already posted (STOW_REPEAT=0 = once per shipment) |

Set `DAILY_REPEAT_INTERVAL_MIN=0` to restore once-per-day (Recon 06:00 / Action 06:30 / IOL 07:00).

SLA: Frozen (FC `HCI3*`) 60 min. Everything else is treated as Dry Grocery: 4 h up to 1,500 units, +1 h per extra 650
units, pro-rata. FNV cannot be identified from IRT data and is skipped. The clock starts at the shipment's `received_on`.

## Run on the VM

Node ≥ 22.13, no admin rights needed.

```
cd D:\irt-alerter
npm install
copy .env.example .env        (then fill in .env; leave IRT_MODE empty for now)
copy .env.local.example .env.local   (once; put PORTAL_URL and IRT_WORKER_SECRET here, see below)

node irt-alerter.mjs --preview                  # render every card to out\*.png, sends nothing
node irt-alerter.mjs --job recon --store TCD4 --group <test group jid>   # send ONE alert to a test group
node irt-alerter.mjs --job stow  --store TCD4 --group <test group jid>

powershell -ExecutionPolicy Bypass -File .\schedule-windows.ps1          # create the 5-minute hidden task
```

Go live: set `IRT_MODE=live` in `.env`. Until then the scheduled task only renders to `out\`.

Useful: `Get-Content irt.log -Tail 40`, `state\health.json` (last run), `state\sent-alerts.json` (what was sent),
`state\freshness.jsonl` (how often IRT data changes).

## Update on the VM (inbound reconcile + code zip)

1. Extract `irt-alerter-live.zip` over `D:\irt-alerter` (overwrite code + `.env`).
2. **Keep** `D:\irt-alerter\.env.local` (portal URL/secret) — it is not in the zip.
3. Do **not** re-run `schedule-windows.ps1` unless the scheduled task is missing.
4. In Firefox on the VM, open once and finish Midway login:
   - `https://amazonnow-ops.tez.amazon.dev/irt/my-stores` (IRT — already required)
   - `https://grocerycentral.amazon.dev/ihm-transship-dashboards` (inbound tranship — **new**, needed for stow suppress)
5. Confirm next tick log shows `grocery-central cookies from firefox` and `inbound tranship: checked N store(s)`.
   If cookies are missing, log warns and stow falls back to IRT-only (fail-open).
6. Optional smoke: `node irt-alerter.mjs --job stow --store TCD4 --group <test-jid>` — reconciled ARCHIVED shipments must not appear.

## Settings files

- `.env` ships inside each deploy zip and is replaced on every update.
- `.env.local` exists only on the VM and is never in the zip. Keep machine secrets here: `PORTAL_URL` and
  `IRT_WORKER_SECRET` (same value as the portal's `IRT_WORKER_SECRET`). It overrides `.env`; a blank value in it is
  ignored. Without these two the dashboard feed is skipped and the log says `portal snapshot skipped: ...`.
- Real environment variables beat both files.

## Behaviour to know

- Recon / Action / IOL share 2-hour slots (`DAILY_REPEAT_INTERVAL_MIN`, default 120) from `DAILY_FIRST_MIN` (06:00)
  through the last slot at or before `DAILY_REPEAT_UNTIL_MIN` (23:00 → last send 22:00). Each slot has its own dedupe
  key and `client_ref` (`…-0600`, `…-0800`, …). Action Needed still skips when there are no high-value ACKs.
- After the first full data pull, any store whose shipment list (or other wanted part) failed waits 30 seconds
  (`PULL_RETRY_GAP_MS`) and is pulled again (up to `PULL_MAX_ATTEMPTS`, default 3 total tries including the first).
  Only then are cards built/sent. Incomplete stores still skip send for this tick; the next hourly / catch-up poll
  tries the pull again.
- A daily alert is marked done only after WhatsApp accepted it (per slot). A plain WhatsApp send failure gets one
  in-tick retry (`SEND_MAX_ATTEMPTS=2`, `SEND_RETRY_GAP_MS`); unconfirmed 504s are not retried in-tick. Failed daily
  sends are also retried every 10 minutes (max 4 tries) while that slot’s 60-minute catch-up window is open. Stow
  failures wait for the next hourly poll.

- Report Bot `504 ... did not confirm the message in the group` means the card was written to WhatsApp but the bot never
  saw it confirmed, so it may already be in the group. The bot forgets the `client_ref` after that error, so a retry
  can post the card again. Such a daily card therefore gets one more try (2 attempts), and the log line ends with
  `[unconfirmed: it may already be in the group]`. Check the group before resending by hand. Stow cards are not retried
  within the hour; the next hourly poll lists the still-pending shipments again anyway.
- The whole fetch is capped at `SCRAPE_BUDGET_MS` (default 20 minutes; normal hours take 5-12). If the IRT gateway is
  down, no new store is started once the cap is reached; those stores show `not fetched: run time budget reached`,
  send nothing (never "all clean") and are tried at the next poll. `0` turns the cap off.
- `--job` / `--group` / `--preview` runs never consume the real once-only slots.
- Message policies (mute, quiet hours, cooldown) come from the portal's message policies for `irt_*`; if Supabase is
  unreachable the alert is sent (defaults: enabled, immediate).
- If the Amazon login expires the run exits with code 2 and `state\health.json` shows it. Open IRT in Firefox and sign in.
- Stores are fetched one at a time, 30 seconds apart (`STORE_GAP_MS`). Cards are sent only after every store has been fetched. A shipment call that returns HTTP 504 is retried after 30 seconds (`IRT_RETRY_GAP_MS`, up to `IRT_RETRIES` extra tries) and the store is fetched once more at the end. If it still fails, that store is skipped this hour and tried again next hour. No card is sent from a half-loaded shipment list.
- Stow Pendency starts pulling once an hour at :50 (IST, `STOW_POLL_MINUTE`) so all stores finish with the 30s gaps
  and retries and WhatsApp messages go out by :05. IRT refreshes its shipment numbers in batches
  with an unknown lag, so a breach is only alerted from numbers that were first seen after the shipment's SLA time
  (the previous poll was already past the SLA). Until then the log says `waiting for an IRT refresh`. Expect an alert
  one to two hours after a breach, depending on when IRT refreshes. The card states when the numbers changed.
- Yesterday's shipments that still have units to stow are fetched again on every poll (per store; a store with nothing
  open costs no extra call), so cards never show numbers from an earlier hour. Until 2026-12-04 they were only
  refreshed before 12:00, which left evening cards with stale stow counts (TTG9 showed 4,623 pending while IRT had 2,520).
  A failed yesterday read keeps the old cache and that store sends nothing that hour.
- Stow Pendency cross-checks Grocery Central inbound tranship (`getTransshipmentsV2` via `GC_BASE`). If a shipment is
  `ARCHIVED`, `percentageCompletion >= 100`, or IRT `recon_done`, it is **not** listed — even when IRT still shows
  residual pending units (e.g. HCI2_TCD4_1459de9e was SHIPMENT_CLOSED on inbound while IRT still showed 308 pending).
  Needs Midway cookies in Firefox for `grocerycentral.amazon.dev` (open `/ihm-transship-dashboards` once after login).
  `STOW_INBOUND_CHECK=0` turns the cross-check off. If GC cookies/API fail, the run fails open (IRT-only).
- If IRT stops refreshing shipment numbers, stow alerts wait; check `state\freshness.jsonl` (the `shipmentsStowTotal`
  column must keep changing).

Tests: `npm test`. Syntax check: `npm run check`.

## Pilot: send everything to the Dark Store Testing group

Set `TESTING_GROUP_JID=120363429732355530@g.us` in `.env` (with `IRT_MODE=live`) and leave `AMAZON_STATION_GROUP_JIDS` empty.
Every alert then goes to that one group, and the dedupe state is still written, so nothing repeats.
The start-up line shows `LIVE -> testing group ...` to confirm it. To go to production: clear `TESTING_GROUP_JID`, fill
`AMAZON_STATION_GROUP_JIDS`, and delete `state\sent-alerts.json`.

Manual test of one card (never writes state): `node irt-alerter.mjs --job recon --store TCD4 --group <group-jid>`.
A stow message holds at most 5 shipments; if more are due, up to 3 messages follow in the same tick and the rest on the next poll.
