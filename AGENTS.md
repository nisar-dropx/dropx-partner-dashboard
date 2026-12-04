# Notes for AI coding agents

## WhatsApp Report Bot worker is published to a second repository

`workers/whatsapp-report-bot/` is the source of truth for the Report Bot worker, but Render deploys it from the
private repository **DROPX-LOGISTICS/Report-bot-worker** (https://github.com/DROPX-LOGISTICS/Report-bot-worker).

Whenever you change anything in `workers/whatsapp-report-bot/`:

1. Make the change here, run its tests (`npm test` in that folder), and commit it in this repository.
2. Publish it: `pnpm sync:report-bot-worker` (preview with `pnpm sync:report-bot-worker -- --dry-run`).
   This copies the tracked worker files to Report-bot-worker, removes files deleted here, commits with a
   reference to this repository's commit, and pushes. Render then redeploys the worker automatically.
3. Never edit Report-bot-worker directly, except its deploy-only files (`README.md`, `render.yaml`,
   `railway.json`, `AGENTS.md`, `CLAUDE.md`), which the sync leaves alone.

If the worker's HTTP contract changes (endpoints, payloads, auth), update the portal side in the same change:
`src/lib/report-bot/worker-client.ts`, `src/app/api/report-bot/worker/*`, and `src/app/api/report-bot/session`.

## Render account failover

The Report Bot workers can move between two Render accounts (night-window, bandwidth driven). Before
touching `src/lib/render-failover/`, the `render-failover` cron, `report_bot_settings.worker_url` handling or
Render services themselves, read `docs/render-failover.md`. Never resume or deploy a bot manually while
another worker holds the WhatsApp session; use `pnpm render-failover cutover` so the stop/verify/rollback
rules apply.

## Team Ops, People and payroll workflows

Before changing loss recovery, station loss claims, salary holds, exit money checks, payout disputes,
payout cross-checks, the COD cash position, the delivery scorecard or training written answers, read
`docs/team-ops-payroll-workflows.md`. It lists the state machines, recovery keys, payroll rules, the
safe way to apply migrations to the shared Supabase project, and the pending work.

## IRT alerter (Dark Store WhatsApp alerts)

`workers/irt-alerter/` runs on the WorkSpaces VM (Task Scheduler, every 5 minutes, no admin) and is NOT deployed by
Render. It reads the Amazon IRT with the Firefox session and sends PNG alerts through the Report Bot `/send`. Read
`workers/irt-alerter/README.md` before changing it. Rules that must keep holding:

- Nothing is sent to station groups unless `IRT_MODE=live`. `--preview`, `--job` and `--group` runs must never write
  the once-only dedupe state (`state/sent-alerts.json`). A daily job is marked done only after a successful send.
- Never report "all clean" from missing data: a builder returns `retry` when a needed part failed to load.
- `lib/ds-message-policy-rest.mjs` is a vendored copy of `workers/ds-message-policy-rest.mjs`; a test fails when they
  drift. Re-copy it (keep the two header lines).
- The portal side is `src/app/api/irt/snapshot/route.ts` (worker POST with `IRT_WORKER_SECRET`, dashboard GET),
  `src/lib/ops-pulse/irt-snapshot*.ts`, the IRT tab under `src/app/ops-pulse/operations/irt/` and the
  `irt_store_snapshots` migration (also seeds the four `irt_*` message types/policies). Apply the migration the way
  `docs/team-ops-payroll-workflows.md` describes. Change the payload shape on both sides together.
- VM-only secrets (`PORTAL_URL`, `IRT_WORKER_SECRET`) live in `.env.local`, which the deploy zip must never contain, so an
  update cannot blank them. `.env` ships with each zip and `.env.local` overrides it.
- A Report Bot `504 ... did not confirm the message` means the card may already be in the group, and the bot forgets
  the `client_ref` afterwards. Never retry such a send with the same ref in a loop; the runner allows one more try for
  daily cards only. A whole fetch is capped by `SCRAPE_BUDGET_MS` so a gateway outage cannot run into the next poll.
- Tests: `pnpm test:irt`.

## Data-dependent filters across DropX

For every list, register, queue, dashboard and report in People, OpsPulse, Finance,
Recruit/HR, Workforce and Fleet, each filter must show options present in the
current permission-scoped dataset after all OTHER active filters are applied.
Multi-select values are OR within one dimension and AND between dimensions.
Preserve selected zero-match values so users can remove them; never silently
clear a selection or broaden the query. Date, search and permission context apply
before deriving available choices. Do not use the visible pagination page as the
source of available options. Record creation/edit controls and report-format,
sort-order or page-size controls are not data filters.

Do not add record counts to filter labels outside Recruit. Reuse complete data
already loaded, or return compact server-side distinct combinations. Never fetch
full personal/financial records merely to populate filters, issue a query per
option, or bypass authorization. Memoize local derivation and cancel stale search
requests. Verify cross-filter updates, empty results, paging, access scope and
performance before calling a menu complete. A rollout to one menu/product does
not complete the platform-wide rule.
