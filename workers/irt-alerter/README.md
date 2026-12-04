# IRT alerter (WorkSpaces VM)

Reads the Amazon Now IRT (Inbound Reconciliation Tool) with the Amazon login from Firefox and sends PNG alerts to each
dark store's WhatsApp war room through the Report Bot worker. Also pushes the latest per-store numbers to the portal
dashboard (Dark Store → IRT).

| Alert | When (IST) | Sent when |
|---|---|---|
| Recon Status | 06:00 daily | always |
| Action Needed | 06:30 daily | only if high-value pending ACKs exist |
| IOL Ageing | 07:00 daily | always |
| Stow Pendency | poll hourly at :50 (sent by :05), 24/7 | every hour after the full 6-store fetch finishes, lists all shipments past SLA with units still pending, including ones already posted (STOW_REPEAT=0 = once per shipment) |

SLA: Frozen (FC `HCI3*`) 60 min. Everything else is treated as Dry Grocery: 4 h up to 1,500 units, +1 h per extra 650
units, pro-rata. FNV cannot be identified from IRT data and is skipped. The clock starts at the shipment's `received_on`.

## Run on the VM

Node ≥ 22.13, no admin rights needed.

```
cd D:\irt-alerter
npm install
copy .env.example .env        (then fill in .env; leave IRT_MODE empty for now)

node irt-alerter.mjs --preview                  # render every card to out\*.png, sends nothing
node irt-alerter.mjs --job recon --store TCD4 --group <test group jid>   # send ONE alert to a test group
node irt-alerter.mjs --job stow  --store TCD4 --group <test group jid>

powershell -ExecutionPolicy Bypass -File .\schedule-windows.ps1          # create the 5-minute hidden task
```

Go live: set `IRT_MODE=live` in `.env`. Until then the scheduled task only renders to `out\`.

Useful: `Get-Content irt.log -Tail 40`, `state\health.json` (last run), `state\sent-alerts.json` (what was sent),
`state\freshness.jsonl` (how often IRT data changes).

## Behaviour to know

- A daily alert is marked done only after WhatsApp accepted it. A failed send is retried every 10 minutes (max 4 tries)
  while the 60-minute window after the scheduled time is open; a 06:00 report is never sent at 09:00.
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
