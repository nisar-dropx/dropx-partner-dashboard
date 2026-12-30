# Workforce lifecycle and rejoining

The OpsPulse Workforce Register now has **Lifecycle & exits** (`/work-force-register?section=lifecycle`). The register retains inactive and offboarded identities, including closed-station records. The mobile field on a new request looks up an exact existing mobile within the operator's station scope and links to Rejoin instead of creating another identity.

## Decisions

- **Registration overdue:** more than 15 days since creation, return for corrections or rejoin. Only pending/returned registrations with no submission, invitation, provider ID, pay/work history, punch or recent draft qualify for automatic offboarding. The legacy `provider_id_status = pending` default is not proof of a provider delay.
- **No deliveries:** a known mapped last delivery older than 30 days, with all 30 station-date partitions present for the current and linked stations. Newer attendance, other activity, approved leave and an existing exit case protect the profile. Unknown delivery history is never treated as zero work.
- **Exceptions:** conflicting registration evidence, provider processing, recent responses, stale/incomplete feeds, newer work and leave are held for review.
- **Manual actions:** Finance Accounts/Finance Manager/Finance Head, Managing Partner or National Head may individually inactivate, reactivate, offboard or rejoin within their existing Workforce edit/station scope. Preview mode cannot write.
- **Rejoin:** retain the same DropX ID, mobile and historical records; reopen registration for review. Reactivate is available for inactive profiles whose registration is already complete. Neither action reopens closed payment periods across the inactive interval. Review current station, partner readiness and an effective-dated pay period.

## Boundaries

These actions change the canonical **DropX** lifecycle. Amazon commands remain in the existing station-scoped Amazon onboarding desk, with its fresh profile checks, allowed reasons and confirmation history. The UI explicitly labels partner action as separate; a DropX state change never claims Amazon confirmed an exit. Automatic registration offboarding excludes any known provider association/invitation. There is no destructive delete.

Profiles can still have historical `lifecycle_status = onboarding` while registration is active. The audit does not treat that stale field as an unfinished application. Existing submitted exit cases are not bypassed. Inactivation is not final offboarding.

## Storage and automation

`workforce_lifecycle_audit(company)` scans source shipments, effective-dated mappings, attendance and registration evidence once per company. It returns one canonical row per DropX ID. `workforce_lifecycle_transition` locks that row, checks the observed timestamp and lifecycle version, rechecks automatic eligibility, applies the transition and writes immutable history atomically. An authoritative status guard prevents late legacy syncs reopening inactive/offboarded profiles. Financial history is retained; existing direct-pay cutoff logic remains in force.

`workforce_lifecycle_sweep` processes up to 30 eligible rows per enabled company under an advisory lock. `/api/cron/workforce-lifecycle` runs hourly at minute 10 and requires a configured CRON_SECRET. Company rollout is controlled by `workforce_lifecycle_automation_settings.enabled`; the migration defaults it off. Exceptions are never silently changed. Failed transitions return errors for the run, with no partial profile transition.

## Review-first rollout (8 November 2026)

Automatic execution is **paused** for the company while the Managing Partner reviews the Excel backlog. The scheduler remains implemented; do not enable the setting or run status transitions merely to validate the UI. The first batch had already changed 17 IDs to offboarded and 11 to inactive before the review-first instruction. Those immutable events are explicitly included in the review file.

The lifecycle desk now displays the actual automation setting, a compact flow explanation, closed-station exit candidates and per-person retry failures. The same canonical record drives the shared Workforce registration/status views. Scheduled automation rechecks eligibility before each transition and retains failed attempts with an hourly retry delay, so one failing person cannot indefinitely starve the queue.

ERSE, AWEZ, SBPD and JUGE were explicitly confirmed closed. They are stored as closure evidence rather than inferred from a stale feed. Exit candidates require known mapped delivery history older than 30 days, no newer work on the linked ID at any station, no recent punch, no approved leave, no duplicate mobile and no existing exit case. IDs delivering elsewhere are retained. Missing mappings remain exceptions. Financial attribution continues to use effective-dated station mappings; the cross-station scan is only a protective check, never a new payment attribution.

The biometric canonicalization trigger writes `profile_type = workforce` and clears legacy owner columns. Its owner constraint now accepts that exact shape; all prior ownership shapes and restrictions remain enforced. This resolves the two first-batch failures without changing either associate's status.

Tests additionally cover canonical biometric owners, conflicting owners, cross-station deliveries, inactive profiles with stale pending registration, disabled scheduler, closed-location eligibility and persistent failure retry/recovery.

`pnpm run test:workforce-lifecycle` runs a real PGlite migration twice and verifies response/submission protection, disabled unfinished registrations, missing feed data, recent attendance, identity-preserving rejoin, late-sync protection, stale-version rejection, API-role policy and immutable/private history. Registration policy regression tests also pass.

## FIN controls from 25 December 2026

The December migration supersedes the automatic decisions above. The 30-day register view remains diagnostic. The hourly job uses fin_da_due for both mapped and unmapped DA, PTDA, DCD and ODCD records. It requires a full 15 completed IST days without activity before inactivation and 60 before archiving an inactive ID. It checks linked stations and dated feeds. Gaps, recent activity, duplicate identities, approved leave, protected work, unresolved payments and open exits hold changes. The existing locked transition preserves the ID and audit trail. To pause, disable the company's workforce_lifecycle_automation_settings row.

An active, scoped Finance Accounts Executive or Finance Manager can restore a DA through FIN → Payment Process → Reactivate DA ID. Confirm station and identity and supply a reason. Returning archived associates restart registration. Closed pay periods and provider mappings require separate review. The DCD leave selector requires an active DA or DCD and verified deliveries at that station in the seven days preceding leave. ODCD vehicle absence requires an effective daily van rent plus per-packet scheme, both positive rates, a unique Fleet match and delivery evidence within 15 days. An automatically created absence is never independent evidence of leave.

After payment details are submitted, use Review to compare the actual beneficiary, remaining amount, reason, DA activity and proof of service. Return mismatches. Finance approval is independent of the requester and applies to one payment snapshot. Changed amounts, account details or supporting answers require another review. The payment transfer and bank file steps remain separate. Existing bank credit reconciliation remains available for transfers already sent. Account screening checks registered Team Lead bank numbers and cannot verify ownership of unrelated UPI handles or external payment portals.

Run node scripts/test-fin-da-controls.mjs before release. Deploy the payment page and install the matching migration together. Check fin_review_list and a scoped fin_restore_options call, then inspect fin_da_due counts before enabling the scheduled sweep. No backfill or retrospective payment approvals.

### Salary advances skip the second review (30 December 2026)

A salary advance whose manager and Finance steps were approved in the DropX app goes straight to Ready to pay. `fin_review_state` reports it as approved with `appApproved: true` and names the app approver, so the queue, `fin_gate` and bank export all follow one rule. No `fin_payment_reviews` row is written, and advances already waiting move without a backfill. The app approvals themselves are unchanged.

The exemption covers only the payment linked to an approved advance, for exactly the approved amount, by account transfer to the worker's own registered bank account, IFSC and name. An edited amount, a different account, an incomplete approval chain or any other payment still needs Finance review. Migration: `20261230110000_fin_app_approved_advances_ready.sql`.

`20261230111500_fin_advance_release_from_approved.sql` also requires the stored payment to be releasable before the write, so a stale click cannot release an advance that was just returned, rejected or cancelled. If the worker's registered account changes while a transfer is processing, bank response reconciliation still settles it; a manual Processed needs Finance review.

### People reimbursements in Payment Process

Migration `20261230180000_fin_verified_reimbursements.sql` reuses the final Finance
decision for a linked People employee or contractor reimbursement. It checks
the approved request, all configured steps, Finance actor, handoff event,
payment approval, approved line amounts, processor roles and registered payee
at review and release. A policy cap may reduce the payable total below the
original claim. Only the approved total is eligible. A returned or edited
instruction falls back to the existing review. Ad hoc, station and recruiter
expenses retain their checks. No money moves and no reviews are inserted by
the migration. Run `node scripts/test-fin-da-controls.mjs` to verify both paths.
