## One approvals follow the People reporting line — 28 December 2026

Dark-store staff (picker, QC, Shift/Store Incharge, Process Expert, housekeeping) report directly
to their Store Manager in People. Requests go Store Manager, then the next manager, then HR or
Finance where the workflow has that stage. Exits use the reporting line, never job titles, and skip
Team Leads and Shift/Store Incharges as approvers. Abdul is second only where no City Manager exists.

A promotion at the same location moves the team to the manager's new assignment. Leave or trip
cover still sends a request to the covering manager.

**Managers who leave or join** (`dropx-hrms` migration `20261228140000_manager_change_follow_through.sql`,
function `hr_follow_manager_changes`, run every 5 minutes by the HRMS `approval-emails` cron):

- The day after an approved last working day, the team moves to another live Store Manager at the same
  dark store, otherwise to the next live manager up the line. Undecided manager steps move too.
- A new SM or SRSM at a dark store gets the store team once per posting. Staff of another Store Manager
  or under an incharge stay. A later manual change in People is not undone. Undecided exits, trips and
  expense requests follow; leave, WFH and attendance are re-resolved by their HRMS routers.
- A Store Manager who transfers leaves the store team at the store. Other managers keep their team.
- Suspension moves nothing. HR, Finance and decided steps are never changed, and nobody approves twice.
- `managers_without_successor` and `approvals_unresolved` in the cron log need HR to choose a manager.

HRMS test: `pnpm test:manager-changes`.

Migration `20261228120000_people_report_handover_and_store_routes.sql`; one-time correction
`scripts/operations/20261228-one-approval-reporting-line-remap.sql` (audit source
`one_approval_remap_20261228`). Tests: `pnpm test:one-approval-routing`.

## Later Amazon approval after rejection — 24 December 2026

In Redispute, select the original loss month, then paste or upload the newer Non-recoverable
outcome with its date and reason. Verify the previous rejection and tick the replacement for
each matching shipment before confirming. Only scoped reviewers other than the station
submitter may correct a reviewed NL rejection. The case stays closed. The new event retains
the previous decision, evidence and original ticket. Existing recovery history, closed periods,
wrong stations, stale versions, future dates and repeated decisions remain blocked.
Finance must review any existing allocation or deduction separately.

Migration `20261224105539_redispute_later_approval.sql`. Tests in test-unified-redispute,
test-redispute-template and test-lsc-bulk-api.

## Direct redispute outcomes — 16 December 2026

A scoped loss reviewer can close a submitted response with a final Amazon decision in one action from
the form, file upload or pasted template rows. The station submitter cannot review their own submission.
For awaiting_review, the transition checks the original period and saved station evidence, then records
reviewed_by and the decision in one versioned event. Missing evidence, returned submissions, disabled
cases and stale versions stay blocked. Existing reviewed cases retain late-outcome support. Separate
approval remains available for raising tickets before an outcome is known. No history is backfilled.
File and paste use the same preview, date validation, per-row result and recovery rules.
Migration `20261216153620_direct_redispute_outcomes.sql`. Tests in test-unified-redispute, test-redispute-template,
test-lsc-bulk-api, test-redispute-response-attachment and loss-response-actions.

## Published payout input corrections — 10 December 2026

Workforce bulk and manual payout input edits may correct a published snapshot in
any payout status, including bank processing and approved/paid payroll. The
validated import records the correction and refreshes its publication revision;
it does not rewrite an existing bank instruction or payment ledger entry. A
conflicting Worked ID review can be reopened only as an automatic part of that
validated import. Direct provider ID mapping and review edits still follow their
normal mapping lock. Location, input validation, notification sending, mapping
correction, and audit guards remain in force. Migrations:
`20261210110000_allow_published_payout_input_import.sql` and
`20261210130000_allow_payout_input_edits_for_all_statuses.sql`.

## Payout location isolation — 8 December 2026

Provider-backed worksheet holds target the selected provider/station source even
for all-location editors. A processing instruction blocks only its allocated
location, including cross-batch generation and source-hold changes; complete
profile allocation reconciliation and immutable instructions remain enforced.
Aggregate attendance Replace/Clear and overlap identities now include station.
The same worker may have distinct totals in different locations for the same
period; edits and clears cannot overwrite the other location's record. Existing
global holds remain effective until explicitly released, and are never silently
converted. Migrations: `20261208122000_payout_attendance_location_scope.sql` and
`20261208122100_payout_processing_location_scope.sql`.

## Confirmed work mapping edits — 8 December 2026

Provider mappings can now change dates, payment terms, station or owner without
reopening confirmed Worked ID reviews. The confirmed review/evidence remains
recorded. Allocation serialization, independent publication/bank locks, ordinary
write permissions and mapping history remain in place. Migration:
`20261208114000_allow_confirmed_work_mapping_changes.sql`.

## Direct dispute approval — 8 December 2026

Assigned reviewers can Approve a review-stage dispute directly. It closes as
`approved`, leaves pending queues, and appears in Approved disputes/history.
This accepts the dispute without applying a source correction or claiming a
verified payout change. Existing correction processing remains available separately.
Company/location scope, stage roles, optimistic versions, final-stage independence
and the applied-source guard remain enforced. Approval notes are optional; every
decision retains actor/time and an immutable event. Migration:
`20261208110000_payout_dispute_direct_approval.sql`.

## Explicit excluded-count inclusion — 7 December 2026

The day-wise exclusion popup can replace the payable production count for one
worker, station, date and field/rate, including a partial count. The original
exclusion and source count remain intact; attendance and other components stay
excluded. Source identity, count bounds, location edit permissions and the monthly
bank-processing lock are checked server-side. Each save requires a remark and
retains an immutable before/after audit. Saved overrides contribute to the payout
dependency hash and enqueue publication refresh; a changed exclusion/source/rate
invalidates the old override. No override means the prior dependency hash remains
unchanged. Migration: `20261207092434_payout_excluded_count_inclusions.sql`.
Checks: `scripts/test-payout-count-inclusion.mjs`, count-inclusion calculation and
API tests. This does not modify the separate ad hoc payment request.

## Negative Workforce payout net — 7 December 2026

The user's updated policy keeps due advance and shipment-loss deductions in full,
even when deductions exceed earnings. Show the arithmetic negative net in the
worksheet and export. An old advance allocation exceeding recalculated pay must
not block the worksheet. Prefer its original station; if that payout row no longer
exists, allocate within the same worker's available payout rows. Never exceed the
current advance due or duplicate recovery keys. Existing processing bank files
still freeze new deductions, and bank selection continues to require positive pay.
Monthly deduction eligibility and source/tenant scope remain unchanged. This is a
calculation change; it does not rewrite paid bank instructions or recovery history.

## Relative payout inputs — 5 December 2026

Workforce bulk templates and manual editing offer Replace, Addition and Reduction.
Legacy UPSERT and CLEAR files still work. Relative actions read the live calculated
worksheet for the exact person, location, field and date range; an absent field
starts at zero. Attendance adjusts shown days/hours, production uses reported units
before thresholds, payment fields adjust their rate, additional payments adjust
input units/amount and manual deductions adjust their amount. Changing dated rates
requires separate ranges. Existing additional-payment rates remain unless supplied.
Preview shows before/change/after. Commit recomputes and compares the dependency
hash under the allocation lock, then uses the original importer and its scope,
policy, overlap, payment-lock and idempotency checks. An immutable service-only
action audit retains original action and values; canonical input audits retain
absolute normalized values. Relative manual edits use one atomic batch (up to
10,000 lines), avoiding cross-chunk stale snapshots. November exclusion policy is
unchanged. Helper inputs retain replacement/clear only. Migration:
`20261205053025_payout_relative_input_actions.sql`.

## Worked ID review: dated pickers and imported attendance — 3 December 2026

The user's later November instruction overrides imported attendance for DropX
company `43866344-b550-4e8a-9a2d-9d23f3d8a997`, 1–30 November 2026 only.
`20261203144122_exclude_november_manual_attendance.sql` retains the original uploads
but excludes them from reviewed payout inputs and Worked ID import-conflict guards.
Biometric facts and confirmed review decisions remain authoritative. Other months
and tenants are unchanged; undated totals crossing this boundary must be split.
The private policy table records the reason. Existing payroll/bank locks remain.
Regression: `scripts/test-worked-id-manual-exclusion.mjs`, included in Worked ID tests.

Review pickers show DropX ID, workforce name and provider ID. Selected alternative
IDs remain visible, and common-date choices keep distinct dated owners separate.
Mapped-worker confirmation shows the existing worker immediately and loads change
options only on demand. Fixed/MG eligibility is retained independently of the
general Daily ID usage view; pure production, inactive and zero fixed components
cannot qualify for any of the three review queues or performer choices.

An aggregate attendance upload does not identify which dates its total includes.
Day review therefore requires an explicit total adjustment: absent minus one or
already excluded; confirmed work plus one or already included. These are versioned
review overlays, never edits to the original upload/punches. Payout and CPS readers
use the reviewed attendance views. Reopening removes the overlay; repeated saves
replace it, and stale input/versions, negative/excess totals and locked payroll
remain blocked atomically. Bulk hours require dated attendance. Owner reassignment
with imported attendance requires the owner's explicit absence review first.

Migration `20261203135808_worked_id_imported_attendance_review.sql` is additive and
must be applied individually before the app release. Older clients cannot submit
imported attendance corrections without the new explicit adjustment payload.
Regression: `scripts/test-worked-id-review.mjs` includes the SQL migration twice,
15→14 and keep-total cases, reopen, stale data, atomic rollback, raw preservation,
daily override exclusion and owner-to-actual-worker conservation. No production
payroll decisions are made for testing.

## Advance payroll month filter and open deduction reallocation — 3 December 2026

The register payroll-month facet derives actual deducted months from recovery
history and includes the scheduled month for remaining balances. Options follow
other filters and preserve selected zero-match months. The same bulk month
action warns before moving deductions already included in open payroll. The
server verifies the observed deduction ledger and due month, reverses only
open reservations, audits their original evidence, and excludes replaced months
from taking the advance again. Old payroll snapshots are ignored in the register
until refreshed; People and Workforce refresh through the existing pipelines.
Confirmed/waived recoveries are never relabelled or reversed. Paid/processing
bank files and reviewed/approved/locked payroll require their original correction
workflow. Older five-argument clients remain remaining-balance-only. Migration:
`20261203080244_advance_recovery_reallocation.sql`.

## Bulk advance recovery month — 3 December 2026

Advance Register editors can select up to 100 paid advances and submit a payroll
month for the unconfirmed remaining balance. Money, paid date, original
installment plan and completed recoveries remain immutable. A service-only
override plus audit events stores the chosen month; HRMS and Workforce use the
same due function. Explicitly scheduled outstanding balance carries forward
from that month until recovered, subject to normal payroll capacity. Unedited
advances retain existing installment/month rules. Draft reservations, Workforce
bank processing and approved/locked HRMS payroll reject scheduling atomically.
The server rechecks tenant, worker location, current due month and confirmed
balance under locks. Workforce dependency revisions and affected publications
refresh after a schedule change; open HRMS payroll must be recalculated.
Migration: `20261203064522_paid_advance_bulk_recovery_month.sql`.

## Nill Map replaces overlapping mapping coverage — 3 December 2026

Saving Nill Map now replaces the exact company/provider/station/member mapping
coverage in its Effective From–To interval. Blank To replaces all upcoming
coverage until explicitly remapped. Earlier dates are retained; a bounded Nill
period also retains dates after To. Replaced rows are cancelled or shortened,
never deleted; replacement events retain the original dates and mapping ID.
Normal publication, bank-processing and finalized-payment triggers still apply,
and any failure rolls back the whole Nill save. No existing mapping is changed
by deploying the migration; replacement happens only on an authorized Save.
Migration: `20261203051426_provider_nil_map_supersedes_overlaps.sql`.

## Redispute final-outcome download reference columns — 3 December 2026

Download outcomes includes the original loss period/type (for example September
2026 · NL) and numeric shipment value in rupees. Both come from the scoped case
matched by original month and case key, including selected-row downloads. Missing
values stay blank; zero is retained. The existing seven upload columns, outcome
dropdown and old-file support are preserved. The additional columns are reference
only and cannot change the saved loss amount or month when uploaded.

## Redispute month and optional response files — 1 December 2026

Loss month is the first filter and defaults to the latest permission-scoped NL
source month, independently of the calendar and payroll months. An explicit month
in a case link takes precedence; Reset returns to the latest source month. Empty
months remain selected with an explicit all-month option. Each card labels the
original loss month, separately from the NL recovery month. Exports use the same
filtered rows.

Final outcomes require a response / SLP remark (10–4000 characters). Attachments
are optional for individual and bulk updates; users can choose a file or paste a
copied image into the attachment area. The same 4 MB/type and access checks apply
on both upload paths. One shared file remains linked to each selected TID's history.
For direct decisions, see the 16 December workflow above.

## Redispute stages, Excel and NL recovery cycle — 1 December 2026

Redispute has separate station-submission and Amazon-stage filters. All-results
export includes every matching case; Download for TT includes only approved
station submissions awaiting filing, with station reasons and evidence. Download
never changes ticket state. Existing ticket recording remains optional and final
outcomes require an authorised reviewer and station evidence.

Outcome workbooks contain every selected/filtered TID (no 100-row truncation),
station, original month and current status, a README sheet, and a validated outcome
dropdown. Blank outcomes are skipped. Uploaded station identifiers are checked;
legacy templates remain supported. Up to 10,000 rows / 2 MB are previewed and sent
in batches of 100. Row failures remain visible; ambiguous network results stop
later batches and require refresh rather than an automatic retry.

`recovery_cycle_month` is the operational NL period, independent of `recovery_month`
(the existing payroll target). A final rejected NL redispute is projected into the
latest published final NL period open for its station, even without an allocation.
Original month/case keys, deductions, approval guards and source rows stay intact.
Original-month cohorts in the monthly summary remain historical. Both NL loaders
use composite month/TID keys so repeated TIDs cannot inherit another month's plan.
No open NL cycle is shown as awaiting an open period; a read-only fallback resolves
it once a period is available. Closed original-period edits still require the
existing controlled review; this release does not unlock historical records.

Migration: `20261201160000_redispute_nl_recovery_cycle.sql`. Tests cover real SQL
transitions with no payroll/allocation, closed and pending-source periods, audit,
permission grants, month projections, repeated TIDs, workbook validation, all-row
exports, cascading filters, and partial/uncertain uploads.

## Redispute final outcomes and recovery follow-up — 30 November 2026

Recovery → All-month follow-up and Monthly / YTD summary are available to scoped
Losses users except LOCATION accounts. Rows retain the original loss month, show
an earlier-month badge, loss reason, final Amazon response/date, original payroll
and effective recovery month. The summary groups current balances by original
loss-month cohorts; it is not a historical cash-flow statement. Paused and draft
balances are subsets of outstanding. Source-cleared/won amounts, write-offs and
confirmed payroll/bank collections remain separate. Data refreshes on demand and
every two minutes while the page is visible. Filters cascade over the full scoped
set, preserve selected zero matches, and exports use the same filtered set.

LSC follow-up supports selected-row final updates and Excel upload (100 TIDs per
batch). Preview validates the recorded ticket, original month, final response,
response date, outcome and chosen current/future payroll. Every row uses scope,
role, source, ticket-state and optimistic-version checks; partial results are
explicit and payroll refresh runs once per company. Unchanged source Recoverable
status never counts as an Amazon redispute rejection. Final updates remain limited
to SLP Manager, National Head, Finance Manager and Managing Partner.

Migrations 20261130045938 and 20261130051156 preserve recovery keys, original plans,
recorded LSC links and all deductions.
The effective due month includes the final redispute recovery month, so an older
open payroll cannot strand the resumed line. Only unapplied keys resume, retaining
instalment rules and payable caps. Known closed/processing/no-pay payroll targets
are rejected for unpaid allocations. No allocation is fabricated: such cases show
Allocation required. Late ticket tracking and final outcomes can be recorded on
already approved tickets after loss-period closure; ordinary plan edits and closed
payroll history remain protected. Closed-period cases needing a new allocation
still require a controlled period review; this migration does not reopen periods.

Validation: test-redispute-recovery-followup.mjs exercises the real pre-change due
function and migration with both People and Workforce partial deductions;
test-loss-followup-view.cjs covers cohort totals, facets, deduplication and Excel
validation; test-lsc-bulk-api.cjs covers permissions, stale rows and partial results.

## Loss TID tracking, tickets and replies — 29 November 2026

Clicking a TID or History opens a read-only inline view with Tickets & replies,
SCC tracking and Change history. Details load only when expanded; SCC loads only
on its own tab and cancels a dismissed lookup. The saved Amazon submission and
reply include author, timestamp and round; repeated imported snapshots are merged
for display. Earlier ticket updates remain in history. Missing reply text is never
presented as a received response, and a desk submission is not proof of filing.
The compact response filter uses the currently scoped case data, including search
and other status filters. Shared station accounts retain the existing restriction
on management redispute/ticket breakdowns. No approval, payroll or source data is
changed. History queries now include month to use their existing company/month/case
indexes; query failures no longer incorrectly blame a missing migration. No database
migration is needed. Tests: loss-correspondence, loss-pid-history and its scoped API/
workbook regression script.

## Recovery table column alignment — 29 November 2026

Shared report tables now preserve full React fragment key paths when flattening
headers and row groups. Repeated local keys previously left duplicate headings
after a column/filter change, displaying non-recoverable amounts under Write-off.
This is a presentation correction only: no recovery, waiver or payroll records
are changed. Regression coverage checks stable unique column identities; DOM
verification covers Initial/Final, compact/full, redispute visibility, filtering,
sorting, totals and Excel header/value alignment.

## NL / SLP / Challan bank deposit and forward payroll month — 26 November 2026

Recovery action **Bank deposit** restores outcome `already_recovered` for Cluster Manager
and above on NL Final, SLP Final, Recovery queue and station cases that share
`RecoveryForm`: full deposited amount, transaction number, received date and a required
screenshot. Saves stay proposed until SLP/Finance/NH/MP verification; approval marks the
case recovered with no payroll deduction. Partials stay outstanding. Workbooks still
exclude this path. Challan recovery has the same Cluster submit → SLP verify path via
`fleet_challan_recovery_bank_deposit_v1` / `fleet_challan_recovery_bank_review_v1`
(status `bank_pending` → `recovered`). Deduct next month continues to pin only the next
payroll month after current (October loss → November current; December needs the enabled
exception). **Forward month is not a Cluster Manager menu item:** only SLP/Finance/NH/MP
enable Deduct next month in Exceptions; Cluster then sees that month in Recovery payroll
month. Migrations `20261126180000_loss_bank_deposit_proof.sql` and
`20261126183000_challan_bank_deposit.sql`. Validate with
`node scripts/test-loss-bank-deposit-proof.mjs` and `loss-recovery-controls` unit tests.

## Workforce bank-file eligibility — 26 November 2026

Registration and employment status alone no longer block payment of an otherwise
eligible published Workforce balance. This includes pending/returned registration,
resignation pending and inactive/departed profiles. Both profile and location-row
candidate writers retain deleted-profile exclusion, publication freshness, balances,
existing processing/paid instructions, bank details, PAN, holds, location scope and
company access. Helper policy is unchanged. No profiles are reactivated. Migration:
`20261126104243_workforce_bank_pay_nonactive_profiles.sql`.

# Team Ops, People and payroll workflows (October 2026)

## Four profile statuses and Active-only Workforce bank files — 26 November 2026

Profile status is Pending, Under Review, Active, Returned or Inactive. Registration submitted,
and approved-awaiting-activation display as Pending; under_review displays as Under Review (restored 28 November). Rejected/returned
registration displays as Returned. A completed registration with its enabled flag
and pending resignation/termination/settlement stays Active until its exit is
completed or the profile is explicitly deactivated. Completed exits, suspension,
archival and inactive flags display Inactive. Exit case status/history is retained
separately; no request is silently approved, rejected or discarded.
People registers and payout rows share this status projection. Workforce bank files
again require Active, including pending exits, with all existing publication, PAN,
bank, balance, hold and payment-processing checks. Pending/Returned/Inactive cannot
generate files. Helper bank policy is unchanged. This supersedes the earlier
non-active bank allowance. Migration: `20261126112024_workforce_four_profile_statuses_active_bank.sql`.

## Provider-member Nill Map — 25 November 2026

Unregistered provider members can be marked **Nill Map** below the DropX ID
selector without an associate or payment method. Use the existing Effective from
and Effective to controls: From is required, To is optional and cannot precede From. The optional Remark remains
editable. Nill Map stays active until explicitly cleared or replaced by a real
associate mapping when To is blank; a supplied To limits the Nill period.
The shared date controls edit Nill dates while checked and normal mapping dates otherwise. Persisted Nill
rows leave Not linked and are available under Nill mapped. Draft/failed saves stay
visible. Scoped service-only RPCs validate tenant, provider, location and source
identity under the company payment mutex. Real mappings automatically clear the
marker and retain its remark in audit. Nill dates are validated in the client, server and service-only RPC.
A new real mapping clears the marker without a Nill-date overlap block. Historical date columns
and audit records are preserved. Migration: `20261125100607_provider_nil_map_optional_end.sql`.

## Selected-period payout publication — 24 November 2026

Publish Payment accepts the exact daily/custom date range shown in the worksheet,
including Flipkart 1–15 and 16–month-end cycles. Confirmation shows both dates.
The page, signed snapshot validation and Workforce/Helper database publication
writers share ordered, valid-date semantics. Reviews, notifications, revisions,
mapping unlock/relock and publication refresh retain the exact selected range.
Location access, calculation freshness and dispute deadlines stay enforced.
Bank previews, generation, history, cancellation, holds and re-download also
accept the selected date range. Reference versions share the whole start-month
namespace, so adjacent cycles cannot reuse a bank reference. Candidate checks
reject a different overlapping period with paid/processing money at the same
location (effective paid credits follow mapping transfers); exact-period delta
payments retain existing balance rules. Both creators and previews share this
check, and creators retain the company payment mutex. Finalization matches the
stored instruction without adding new business-eligibility checks.
Calculation rules remain unchanged; automatic monthly advance recovery is still
part of full-month worksheets and is not added to partial-period calculations.
Migration `20261124124400_publish_payout_selected_periods.sql` relaxes only
publication/review lifecycle guards and their period constraints. Migration
`20261124132000_selected_period_bank_payments.sql` extends the bank lifecycle.
Existing
snapshots and recovery records are not rewritten.
Tests cover real PostgreSQL publication writes for both half-month cycles,
single-day and cross-month ranges, plus malformed/reversed dates, permissions,
notification settings, snapshot freshness and repeatable migration.

## Category-scoped contact duplicates — 24 November 2026

Email and mobile may be reused across People/Workforce categories. Duplicate
contacts block only within the same company and category/register. Email compares
case-insensitively; mobile compares digits plus country code (legacy blank codes
mean India). The shared onboarding checks query only the target register.
Migration `20261124105416_category_scoped_people_contacts.sql` enforces the same
rule for direct saves and imports across existing configured profile tables,
including custom category tables. Advisory locks serialize matching claims.
Existing duplicates are not modified and remain editable when their contact and
company are unchanged. This supersedes the older unrestricted same-category
shared-mobile policy; DropX and biometric identity guards remain independent.
Checks: `node --test src/lib/workforce-contact-availability.test.mjs` and
`node scripts/test-category-scoped-people-contacts.mjs`.

## Flipkart RD production export — 24 November 2026

Flipkart production imports prefer `created_at` (column Y in the RD export) for
the work date and `casper_employee_id` for the provider ID, regardless of earlier
alias columns. Excel timestamps retain the displayed calendar day. Older exports
without `created_at` retain the sheet-create-date fallback. `ODH` is accepted as
the vendor-name column alongside `ODH Vendor`; the company vendor check remains.
BP_RUNSHEET completed counts are deliveries; BP_PICKUPSHEET completed counts are
customer returns. Existing station access, full-cycle and newest-sheet checks
remain. Verified the supplied 2,798-row export for 1–15 November: 585 daily rows,
19,678 deliveries and 2,164 customer returns, with zero parser issues.

## Manually paid advance imports — 23 November 2026

Canonical matching follows All People category precedence: Workforce first,
Independent Contractor before legacy Employee copies of the same DropX ID.
Migration `20261123130149_canonical_paid_advance_person_match.sql` fixes false
ambiguity for converted profiles such as DROPX500; multiple matches within the
canonical category still block import.

Payments → Advance Register offers Bulk upload paid advances to users with
Payment Process add access. The Excel/CSV upload accepts registered People and
Workforce IDs, paid date, amount, already deducted amount, reference, mode and
remark. Preview writes nothing; commit revalidates and atomically inserts paid
principal and confirmed opening recovery into the unified ledger. No payment
request or bank instruction is created. Recovery begins in the paid date month.
Unknown or ambiguous profiles and out-of-scope locations are rejected. Workforce
is canonical when a migrated source profile shares its ID. Imports are limited
to 500 rows / 5 MB and serialize per company; stable business keys and existing
reference/date/amount checks prevent repeat imports. Provenance includes actor,
file hash and source row. Existing paid entries remain immutable.

Migration `20261123123149_import_manually_paid_advances.sql` is service-only.
Regression: `node scripts/test-manually-paid-advance-import.mjs` plus the
workforce-advance-import and paid-advance-register library tests.

## Completed payment finalization — 21 November 2026

Manual finalization also records actual payments without rechecking overlapping
ad hoc, monthly payroll or pending bank-file eligibility. The delivery settlement
hook retains allocation locking and payout dependency refresh. Frozen delivery
identity, bank amount/UTR validation, processor access and audit remain enforced.
Migration `20261121111428_finalize_completed_delivery_payments.sql` changes no
payment records. Covered by `scripts/test-adhoc-delivery-station-family.mjs`.

## Inline re-dispute tracking — 7 November 2026

Exceptions → Redispute tracking uses compact expandable cards instead of a wide table.
Review and history stay inside the selected shipment. `LossCaseResponse.inline` changes
presentation only; unlike `embedded` it does not force the station-only evidence editor.
Existing scoped APIs, independent review, version checks and evidence rules remain authoritative.
Successful updates refresh the card from the returned window. Filters, sorting, scoped Excel
export and batch disabling remain available.

Supporting files and CCTV use the shared in-app preview, including image/PDF zoom, video
controls and source-host Google Drive/document previews. Full size expands inside the app;
opening the original file in a new window remains explicit. Restricted/unsupported source
files retain a fallback link; preview never changes sharing or proxies files through a third party.

## Actual bank credits and partial payments — 7 November 2026

Verified bank credits for released ad hoc payments reconcile even when a paid
ad hoc request or Workforce payout now overlaps. The delivery identity trigger
still checks for conflicts on manual settlement. Bank identity matching,
immutable credit evidence and UTR replay checks still apply.

Central bank-response finalization matches the reference, beneficiary account and
IFSC. A positive paid credit may be below the issued amount; it may not exceed
the unpaid approved balance. Bank value/debit-account fields remain evidence,
not identity matching fields. UTR uniqueness, tenant/station/processor access,
approval, ledger locks and replay protection remain enforced.

Regular requests retain their original amount. Immutable
`payment_request_bank_settlements` rows hold each actual credit and UTR;
`bank_paid_amount` is their guarded cumulative balance. A partial request keeps
the internal `processing` / `PROCESSING` workflow state, while Process displays
**Partial Payment**, paid-to-date and the remainder. Its next bank export pays
only the remainder. Only a fully credited request becomes `processed` and sends
the full-payment notification. A failed remaining attempt never erases earlier
credits. Legacy processed requests with a NULL cumulative field retain their
full-paid interpretation. The global UTR registry permits multiple UTRs for one
request while retaining company/UTR uniqueness and one UTR per payroll line.

Workforce and Helpers use their existing actual `settled_amount` and balance
calculations. People payroll bank lines retain `instruction_amount` as the
original instruction and use `amount` for the actual paid credit; the existing
People bank exporter subtracts those actual credits from the approved net.
Paid payroll evidence is immutable. No payroll earnings or approved request
amount is changed by partial reconciliation.

Migration `partial_bank_settlements` is additive and individually applied.
New partial credits require the server-added `supports_partial_settlement`
capability, so an older app cannot create them before its balance-aware export
is deployed. Regression coverage is in `test:central-bank-response`, including
the actual Workforce/Helper finalizers and evidence-capture triggers, repeated
migration, ₹20,000 → ₹5,000 + ₹15,000, replay and overpayment/beneficiary guards.

## Legacy van bank-file export — 5 November 2026

Completed payment details saved before the delivery-identity policy was enabled
remain eligible to move from approved to processing. The compatibility exception
requires unchanged company, station, payment head, source, amounts, bank details,
work date and delivery identity. New requests, expense-only approvals gaining an
amount, and financial/identity edits still run the full guard. Confirmed identity
and duplicate-payout protections remain unchanged; no identity is inferred and
no request is marked paid by the migration.

Migration `20261105121205_preserve_approved_delivery_bank_exports.sql` extends the
previous processing-only exception, fixing whole-file export failures caused by
legacy approved van requests. Both Dashboard and Fin use the same database trigger.
Regression: `node scripts/test-approved-delivery-bank-export.mjs` (actual guard,
old-failure reproduction, idempotent migration, export/re-download/settlement and
negative checks). Included in `verify:adhoc-da`.

## Equivalent NL source labels — 5 November 2026

Amazon live and historic exports use `Recoverable - Missed SLA by eDSP`,
`eDSP1` and `eDSP2` for the same recoverable outcome. Compare these exact
aliases through `recoverySourceStatusKey` / `nl_recovery_source_status_key`
when checking saved recovery updates and source drift. Retain the raw source
label; do not normalize unrelated outcomes or dispute-stage permissions.
Amount changes and genuinely different outcomes still require review.

Migration `20261105052211_loss_recovery_source_status_aliases.sql` restores
only the incident rows with matching source-event evidence and the last audited
workflow state. Approved plans stay approved; proposed plans remain pending.
It appends a lifecycle event with before/after and plan snapshots, without
changing allocations, payroll months, recovery keys or published payments.
Lifecycle changes now invalidate the Workforce payout dependency cache.
Regression: `node scripts/test-loss-source-status-migration.mjs`.

Follow-up `20261105124500_loss_exception_source_status_aliases.sql` makes
`nl_loss_exception_allowed` use the same alias key, and syncs enabled
exception grant labels when only the eDSP alias drifts. Without it, Installments
/ Next-month saves fail after a harmless Amazon label refresh.
Regression: `node scripts/test-loss-exception-source-status-aliases.mjs`.

## Recovery from calculated Workforce pay — 30 October 2026

Pending route distance excludes only the unknown fuel allowance from calculated pay;
it does not make an otherwise valid mapped payout unavailable for loss recovery.
Recovery uses the payout engine's calculated net, then subtracts bank-paid amounts and
other recovery reservations. Publication remains required for payment, not assignment.
Configuration errors take precedence over route-pending status, including across merged
provider segments. Missing payment details, invalid amounts, closed/processing payroll
and the configured ready-pay policy still block use. Recovery shows the actual payout
blocker instead of reporting every unavailable payout as missing mapping.

## Bank upload reconciliation — 30 October 2026

The Dashboard bank uploader finalizes at most 20 rows per database transaction,
with a request deadline. Already committed batches survive a later timeout;
retrying the same bank evidence remains idempotent. Account, IFSC, amount, UTR,
approval, company, location and processor-role checks still apply. Canonical
reference indexes avoid repeated full scans during ownership/finalization.

Bank reconciliation permits exact terminal-result replays through the existing
DB validator; it does not allow processed payments to be exported for payment
again. Results distinguish Updated, Already recorded, Needs attention and
Unmatched/unavailable. Row diagnostics identify the original Excel row, column
and cell where applicable, and can be downloaded. Server/access failures do not
suggest changing bank amounts. The report refreshes on focus and every 30 seconds;
confirmed paid records display Paid with their UTR retained.

## Reviewed supplemental ad hoc payments — 30 October 2026

A bank-paid supplementary payment for an already paid work date requires an
immutable entry in `payment_adhoc_supplement_reviews`. Finance must establish the
original request, exact supplementary amount and bank UTR, and retain the user's
confirmation. Only trusted backend reconciliation can insert this review.
The bank finalizer still validates account, IFSC, amount, approval and unique UTR.
Unreviewed duplicates and finalized payroll conflicts remain blocked. Both
requests retain the `work_day` policy, so the paid day is excluded once and no
additional cash recovery is created. Migration:
`20261030061933_reviewed_adhoc_supplement.sql`.

## Salary-month visibility — 29 October 2026

Recovery assignments display each person's saved salary month independently from the shipment's
loss month. Saved recovery updates and actual Payroll deductions both offer an Earlier salary months
filter and matching Excel export. Earlier means before the current IST calendar month; it does not
change the fifth-day cutoff, approval, eligibility or payroll rules. Saved assignments show a planned
start (including recurring schedules), never a confirmed debit. Actual payroll history uses its recorded
salary month and keeps confirmed and draft amounts separate. The One detail opens with the planned
salary month and retains actual month-by-month history. Export permissions and station scope match
OpsPulse's recovery screen.


## September bank reconciliation — 29 October 2026

The recovery master now starts at September 2026, following reconciliation of manual
September salary payments. Open-payroll, processing and available-pay checks still apply.
Payroll windows subtract actual settled credits from `workforce_payout_effective_paid_allocations`,
including ownership transfers, rather than the original instruction amount.

`scripts/reconcile-historical-workforce-settlements.sql` records already-made bank payments
against inspected published payroll evidence and finalizes them through the existing payment RPC.
It skips matching paid UTRs, refuses conflicting evidence, and records the file hash and source row
in payment history. No bank file is produced. Supply private evidence outside the repository;
run the rollback-only dry run first. The optional master boundary change is in the same transaction.
## Ad hoc bank confirmation before Workforce mapping — 29 October 2026

A missing Workforce mapping must not reject a bank-confirmed ad hoc payment.
For `work_day` requests, retain the immutable station, provider ID and work date;
the payout loader excludes that paid day using those keys even when mapping is
entered later. Never also create a cash deduction for a paid work day.
`reconcile_adhoc_da_recoveries()` now includes unresolved paid work-day requests.
The existing five-minute OpsPulse reminder job calls it; a unique effective-date
mapping links the payment and queues one payout refresh. Unresolved/ambiguous
identities remain paid and pending mapping. Duplicate payments and finalized
payroll guards remain enforced; closed-payroll conflicts remain for review.
Migration: `20261029210001_adhoc_paid_day_deferred_workforce.sql`.

## Recovery assignment and deduction display — 29 October 2026

People employees and contractors can be assigned recovery without a calculated salary.
Employment, station scope, allocation, schedule and exception checks still apply on save.
The People payroll engine enforces available take-home when deducting; unfunded whole
lines remain due. Workforce continues to check payout eligibility when saving.
Migration `20261029143000_loss_people_assignment_and_managers.sql` restores the mapped
Cluster Manager / AOM directory ceiling without exposing People pay amounts.
Migration `20261029160000_loss_parent_child_recipients.sql` adds the configured active,
same-provider EDSP/XPT parent–child scope to both the picker and save validation.
An XPT includes its EDSP parent, not sibling XPTs. The picker shows source station codes
and deduplicates people by recovery reference. Higher management stays excluded.

Workforce and People show one expandable loss total. Underlying recovery keys remain
individual, so history, carry-forward and exactly-once deductions are unchanged. Payslips
show one **Loss Recovery** line. DropX One assignment notices expire after seven days
and leave the home screen as soon as read; shipment details remain in Salary Calculation
or Payments.

## Live payroll refresh — 28 October 2026

Routine recovery saves require no separate approval. Individual saves/removals and bulk workbook
updates notify People through `/api/internal/loss-payroll-refresh` with a company-scoped,
purpose-bound, one-minute HMAC. People uses its existing payroll calculation engine for changed
open runs and compares run, due-line and bank-state versions before committing. Closed payroll and
issued/paid figures stay protected. A failed refresh is shown as pending without failing the saved
recovery. An open editable People payroll page retries automatically every 30 seconds.

Release dependency: apply HRMS migration `20261028233000_loss_payroll_live_refresh.sql` individually
and deploy People before this relay. The station recovery table shows draft payroll separately;
draft amounts remain included in pending recovery until payroll confirms the deduction.
Workforce's monthly payout loader already reads `nl_loss_recovery_due` on each calculation.

A guide for developers and AI agents working on loss recovery, station loss claims, salary holds,
offboarding money checks, payout disputes, payout cross-checks, the COD cash position, the delivery
scorecard and training written answers. It explains how each piece works, where the code and database
objects live, the rules that must not be broken, and the work still open.

The partner dashboard (this repo) and People/HRMS (`dropx-hrms`) share **one Supabase project**
(`uimajyffojydenqsegjv`). Tables created in one repo are read and written by the other, so a change to a
shared table, function or status value must be checked in both repos.

## Ground rules

- **Money moves only through payroll.** A loss, a salary hold or its release changes pay only by appearing
  in an HRMS payroll run (`hr_payroll_run_items`) or a published Workforce payout
  (`workforce_payout_publications.snapshot`). Never write amounts anywhere else.
- **Exactly once.** Every Ops loss deduction carries a `recovery_key`. A key that any other payroll
  already carries is never due again. Keep the key formats below stable: they are stored in payroll
  history.
- **State changes go through one database function per workflow.** That function enforces the state
  machine, the version (no lost updates) and that nobody decides their own request, and it writes an
  append-only history row. Do not `update` status columns directly from app code.
- **The app decides who may act; the database decides what may happen.** Approver checks (cluster manager
  of the station, permissions, station scope) are done on the server for every request and never trusted
  from the client. The database function then refuses invalid transitions.
- **Migrations are applied one file at a time.** Many local migrations in this repo are not in the remote
  history under the same version, so a blanket `supabase db push` is unsafe. Apply a single file with
  `supabase db query --linked -f <file>`, then record it with
  `supabase migration repair --status applied <version> --linked`. Check that the version number is not
  already used by another file in either repo.
- **Every migration must be safe to run twice.** Each one has a PGlite test that applies it twice.

## Driver absence station eligibility — 8 December 2026

Adhoc Driver leave choices require the person's home station, a dated direct payment
allocation, or a dated non-NIL provider mapping. NIL-only provider IDs support
reporting and do not authorize another station to mark the person absent.

For a confirmed wrong-station selection, the service-only
`revoke_wrong_station_driver_absence` records the original request and attendance
in `payment_adhoc_driver_events` and releases the absence through the existing
request guard. It retains bank payments, refuses finalized/issued Workforce pay,
preserves actual punches, removes only request-owned absence marks and queues
normal payout refreshes. A matching revocation event prevents later request updates
from recreating the same absence. Valid station assignments require confirmation;
different names in remarks or provider activity alone do not authorize a reversal.

Validation: `node scripts/test-adhoc-driver-station-absence.mjs` exercises repeat
application, NIL and real cross-station mappings, bank/payroll locks, audit rollback,
punch preservation, idempotency, non-reactivation and service-only permissions.

## Recovery save timeout and payment locks — 3 December 2026

Routine recovery no longer needs a second approval solely because an allocated person
is inactive or has left. The save must still pass station/period eligibility, unpaid
available balance, allocation amounts and processing-payment locks. Deposit evidence,
source changes and explicitly returned/review-required cases retain their own checks.
Migration `20261203082549_loss_unpaid_balance_without_departure_review.sql` removes
only that last employment-status approval gate. Its service-only reconciliation RPC
previews/releases unchanged saved full-debit proposals with the legacy generic
eligibility note, preserving amounts, month, recovery keys and audit history.
Releasing an old proposal authorizes its existing plan; it does not debit payroll.
Plans without enough unpaid pay remain outstanding under the payroll engine's caps.
Changed source, closed periods and in-flight payments are not released by that RPC.

The recovery directory scopes former People payroll checks to the selected station before
calculating payable. Each save loads its station directory once for the complete split,
preserving linked-station scope, role exclusions and all existing amount/eligibility checks.
Previously a five-person split repeated a company-wide payroll calculation per person.

Workforce allocations acquire the payment-allocation company lock before reading bank state.
Processing payments block recovery for that person and the selected payroll month, including
overlapping partial-period bank instructions, even if the cached paid amount is absent.
Other months and other people's processing instructions do not trigger this guard.
Existing paid-deduction, closed-payroll and available-pay protections remain unchanged.
Migration: `20261203080127_scope_recovery_directory_and_processing_guard.sql`.
Regression: `scripts/test-loss-recovery-directory-timeout.mjs` (applied twice).

## Loss recovery (Team Ops → Losses)

Files: `supabase/migrations/20261015130000_loss_recovery_payroll_deductions.sql`,
`20261016161000_loss_recovery_installments.sql`, `20261022120000_nl_slp_loss_lifecycle.sql`,
`20261022121000_loss_recovery_action_digest.sql`; `src/lib/ops-pulse/nl-loss-policy.ts`,
`nl-loss-lifecycle*.ts`, `nl-recovery-payables.ts`, `nl-recovery-ledger*.ts`;
`src/components/nl-loss-cases.tsx`, `nl-recovery-ledger.tsx`;
`src/app/api/ops-pulse/losses/recovery`, `.../lifecycle`, `.../ledger/write-off`;
`src/lib/workforce-loss-recovery.ts` (Workforce payouts); DropX One
`apps/connect/.../loss-recoveries` + `connect-loss-recoveries.tsx`;
HRMS `src/lib/payroll-ops-loss-recovery.ts`.

**Full live lifecycle (states, access, digests, rollout):** see
[`docs/nl-slp-live-loss-lifecycle.md`](./nl-slp-live-loss-lifecycle.md).

```text
imported → station_dispute_or_clarification_window → cluster_validation_pending
  → slp_final_confirmation_pending → recovery_approved_scheduled → recovery_in_progress → recovered
Exceptions: returned_to_station | rejected | not_recoverable | on_hold | needs_review | exit_balance | written_off
```

Cases come from Amazon (NL, SLP Final) or from approved station claims (`report = 'station'`), all in
`nl_loss_month_cases`. A plan in `nl_loss_recoveries` assigns the full case amount to up to 50 people
(employees `employee:<id>` → HRMS payroll; Workforce `workforce:<id>` → Workforce payout).
**Allocating plans are `proposed` until SLP final approval** (`nl_loss_recovery_approve`); only
`approval_status = approved` lines are returned by `nl_loss_recovery_due`. Legacy in-flight plans were
backfilled to `approved`. Station users dispute/clarify only (Cloak NL disputes + `nl_loss_clarifications`);
Cluster Managers propose; they cannot approve their own proposal.

**Recovery mode** (`nl_loss_recoveries.recovery_mode`):

- `full`: one deduction per person. Key `month|case|ref`, unchanged from before, so old payroll history
  still matches.
- `installments`: each person's share becomes a schedule stored on the allocation (`installments`:
  `[{n, amount}]`, plus `monthly_amount`). Basis is `months` (2 to `max_installments`, default 24; remainder
  paise go on the first instalments) or `amount` (fixed monthly amount; the last instalment is smaller).
  Key for instalment n: `month|case|ref|n`.

**What is due** (`nl_loss_recovery_due(company, salary_month, target, run)`):

- Never before `recovery_policy.payroll_start_month` (currently 2026-09 after bank reconciliation).
- One instalment per person per plan per payroll: instalment n is due only when n-1 is already in an
  earlier salary month. A missed month shifts the remaining instalments; it never doubles up.
- **Due-month window (Nov 2026):** a line scheduled for month M stays with M while that person's
  payroll for M (and any intervening months) is still open. Later live earnings / payout estimates
  do not show the same unpaid loss again until those earlier open months have closed. Final
  settlement still dumps remaining instalments into the exit month.
- **Exit:** if the person's `last_working_date` is on or before the end of the salary month, every
  remaining instalment is due in that final settlement, marked `final_settlement` and `cap_exempt`.
- A plan whose source amount or status changed waits for review in Losses and is not deducted.
- Written-off lines (`nl_recovery_waivers`) are never due again.

**Debit directory scope:** Current station staff, Workforce and the mapped Cluster Manager /
AOM are eligible; the reporting walk stops at AOM. Higher management stays excluded.
People salary amounts never leave the server in the recovery picker. Assignment does not
require a calculated People run; payroll applies available-pay limits when calculating.

**Bank deposit** (outcome code `already_recovered`): `mayMarkAlreadyRecovered` — Cluster Manager /
City Manager / AOM and above (or SLP / NH / Finance / MP redispute roles). Station and under-managers
with Losses edit do **not** see or set it. Submitters enter the full deposited amount, bank
transaction number, received date and a required screenshot; the plan stays `proposed` until an
independent SLP/Finance/NH/MP verifier approves it. Approval marks the case `recovered` with no
payroll deduction. Partial deposits remain outstanding. Migration:
`20261126180000_loss_bank_deposit_proof.sql`.

**Forward payroll month:** October losses default to November current payroll. Deduct next month in
Exceptions pins the next payroll month (December in that example). The Recovery payroll month picker
shows that month only while the grant is enabled and source-bound.

**Salary cap:** `recovery_policy.salary_cap_percent` (50) of take-home, applied twice:

1. When saving, against last month's payable, on the **monthly** amount. The payable comes from
   `nl_recovery_payables`, which also stores `gross`; a monthly amount above gross is refused.
2. In payroll (`fitOpsLossRecoveries` in HRMS, `applyWorkforceLossRecoveries` here), on the real
   take-home.

A plan with `cap_override` (reason required, Loss Recovery Master edit permission only) and exit lines may
use the whole take-home. Lines are never part-deducted; a line that does not fit stays due.

**Locks:** once a reviewed HRMS run or a published payout carries any line of a plan, that person's
amount, the schedule and the timing cannot change, and the plan cannot be removed
(`nl_recovery_locked_lines`).

**Ledger and write-off:** `nl_recovery_ledger` returns one row per person per plan: total, deducted
(reviewed or published payroll only), in a draft payroll, written off, outstanding and status
(`scheduled | in_progress | recovered | needs_review | exit_balance | written_off`). The Recovery Ledger
tab shows it. `waive_nl_recovery_balance` writes off only an exited person's outstanding balance, never
an amount already in a draft payroll, needs a 10-character reason and Loss Recovery Master edit access,
and is logged in `nl_loss_recovery_events`.

## Station loss claims (Team Ops → Losses → Station Claims)

Files: `supabase/migrations/20261016181000_station_loss_claims.sql`;
`src/lib/ops-pulse/station-claims*.ts`; `src/app/api/ops-pulse/losses/claims/route.ts`;
`src/components/station-claims-desk.tsx`. The old `/attendance/workforce-losses` page shows the same desk.

```
station raises → submitted → (cluster manager) approve → approved → loss case → recovery plan → payroll
                    │  ├─ return → returned → (raiser) resubmit → submitted
                    │  └─ reject → rejected
                    └─ (raiser) withdraw → withdrawn
```

- Tables: `ops_station_loss_claims` (unique `reference` per company, version column),
  `ops_station_loss_claim_events` (immutable). Functions: `station_claim_submit`, `station_claim_transition`.
- The approver is the cluster manager of the claim's station from the People hierarchy, or the Area
  Operations Manager when no cluster manager is mapped (`holdApprovers` in `salary-hold-policy.ts`). The
  raiser can never decide their own claim.
- Approval creates the case `station:<REFERENCE>` in `nl_loss_month_cases` with `report = 'station'`,
  `source_status = 'Approved'`. `nl_case_recoverable` treats it as recoverable, and the NL/SLP import jobs
  only touch their own report, so a station case is never overwritten by an Amazon import.
- The legacy `workforce_station_loss_claims` / `workforce_adjustments` flow was not read by the current
  Workforce payout loader, so it was replaced. It held 0 claims when replaced and still holds 0 rows.
  The portal and request-tracker catalog now use `ops_station_loss_claims` only. Do **not** drop
  `workforce_station_loss_claims` without a separately approved archival migration; keep it read-only.

## People salary hold (Team Ops → Salary Hold; HRMS payroll)

Files: HRMS `supabase/migrations/20261016170000_salary_hold_approvals.sql`,
`src/lib/payroll-standing-holds.ts`, `src/lib/payroll-data.ts`, `src/app/(hrms)/payroll/actions.ts`;
dashboard `src/lib/ops-pulse/salary-hold-*.ts`, `src/app/ops-pulse/attendance/salary-hold/actions.ts`,
`src/components/ops-salary-hold.tsx`.

```
raise → awaiting_approval → approve → pending → (payroll) applied → request_release → release_requested → approve_release → released
            ├─ reject → rejected          └─ request_cancel → cancel_requested → approve_cancel → cancelled
            └─ withdraw → cancelled                                         └─ reject_cancel → pending
```

- Raised by Senior Store Manager and above for a current direct report. It is decided by the station's
  cluster manager (AOM fallback), never by the person who made the request. HR can still decide
  cancellations in HRMS through the same function.
- Functions: `ops_salary_hold_raise`, `ops_salary_hold_transition`, `ops_salary_hold_record_payroll`.
  History: `ops_salary_hold_events` (immutable).
- Payroll (`planStandingHolds`):
  - `pending` holds are withheld.
  - A hold already applied to this run is withheld again on every recalculation. Before this fix,
    recalculating dropped it.
  - `released` while its own run is still draft or calculated drops out of that run.
  - `released` after its run was submitted is paid back once as an earning (`SALARY_HOLD_RELEASE`) in the
    next later run, then `release_run_id` is set.
- Payroll only ever reads `pending`, holds applied to the current run, and `released` holds. It never
  reads `awaiting_approval`, so nothing is withheld before approval.

## Offboarding money check (HRMS → Exits)

Files: HRMS `src/lib/exit-financial-clearance.ts`, `src/app/(hrms)/exits/[id]/page.tsx`,
`src/app/(hrms)/exits/actions.ts`.

The case page shows **Money owed and held**: outstanding Ops loss lines (from `nl_recovery_ledger`) and
open salary holds. Closing, or submitting with pending clearance, while either is open needs a written
note (`financial_ack`, 10–500 characters). The note and the open items are saved as the case event
`FINANCIAL_CLEARANCE_ACKNOWLEDGED`. If the shared database lacks these features, the panel stays empty and
never blocks an exit.

## Payout disputes (Payments → Payout Disputes)

Files: `supabase/migrations/20261016190000_payout_dispute_approval.sql`,
`20261020100000_payout_dispute_processing_workflow.sql`,
`20261020110000_payout_dispute_legacy_adapter_cleanup.sql`, `src/lib/payout-review-actions.ts`,
`src/components/payout-review-desk.tsx`, `src/app/settings/payout-disputes`.

```
open → (initial approver) propose exact correction/rejection → pending_final_approval
  ├─ (final approver) reject → rejected
  ├─ (final approver) send back → open
  └─ (final approver) approve correction → approved_for_processing
       → (processor) claim → processing → apply correction and publish revised payout
                                   → verify publication/net change → resolved
                                └─ block with reason → processing_blocked → claim again
```

- Configure ordered primary/fallback roles at **Settings → Payout Dispute Workflow**. A company default
  is required and individual stations may override it. Initial approver, final approver and processor
  are independent roles and three different people are enforced. No SLA is configured.
- Function `workforce_dispute_transition_v2` enforces ordered role readiness, location scope, distinct
  actors, optimistic versioning and the state machine. Every transition is an immutable,
  version-numbered `workforce_payout_dispute_events` row.
- A correction proposal records the exact field/current/corrected value and expected net-pay delta.
  The initial review renders one locked field/current-value row for each item selected in DropX One,
  including Customer Return. The current values come from the disputed publication, never editable
  form values or a newer calculation. Approvers enter corrected values per item. Expected net change
  is read-only and recomputed on the server: quantity difference × the publication's unit rate;
  rupee amounts use the direct difference, with deductions reversing the sign. Each item is rounded
  to paise before summing. Missing/mixed unit rates and monthly/hourly Work Days cannot be guessed;
  unchanged values still contribute zero. Overlapping Work Days/Attendance Pay or total-net/item
  changes are rejected to prevent double counting. `correction_plan.items` preserves rates and item
  deltas with the individual rows through final review and the
  associate's approved-correction view; summary keys retain the v2 RPC contract. Missing publication
  evidence blocks correction proposals rather than inventing zero. Older single-field plans still display.
  Final approval never marks that correction resolved. The processor must change the authoritative
  payout input and publish a newer revision for the same person, station and period. The processor
  attests that the approved field change was applied; completion independently verifies the newer
  publication, its before/after net values and the exact approved net delta.
- Open disputes are excluded per station row from new Workforce bank instructions. Existing paid or
  partially paid history is never rewritten, and a payout already in bank processing must be finalized
  or cancelled before a processor can claim its correction.
- DropX One shows the associate the current stage, processor-applied correction and system-verified
  publication/net result. Older already-closed records are labelled as legacy/unverified because no
  revised publication was linked.
- The portal calls `workforce_dispute_transition_v2` only (`src/lib/payout-review-actions.ts`).
- `20261020100000` and `20261020110000` are applied remotely: execute is revoked on both
  `workforce_decide_payout_dispute` and the rolling adapter `workforce_dispute_step`.
- `workforce_decide_payout_dispute` may still exist as a definition with no grants. Drop it only with
  the separately named approval-gated migration `20261021140000_drop_workforce_decide_payout_dispute.sql`
  after confirming no runtime callers remain in Dashboard, HRMS, or Ops.
- The desk loads only the publications referenced by the disputes shown. Do not go back to loading the
  whole publication history.

Deployment status (2026-10-21): processing workflow + adapter-grant cleanup are already on the shared
project. Portal release uses v2. Remaining optional step: apply `20261021140000` only after explicit
approval to drop the unused one-step function.

## Workforce payout cross-checks (Payments → Workforce payouts)

Monthly Workforce uses the advisory Payment readiness panel in
`src/components/workforce-payment-readiness.tsx` and `src/lib/workforce-payment-readiness.ts`.
Helpers retain the original monthly checks. Worked ID Review, publication, calculations and bank
approval operate independently of the advisory panel.

- Payouts follow all worksheet filters before pagination. A row with several reasons contributes its
  net once. Flagged net includes negative balances and is neither exposure nor an amount to recover.
- Verified production days use payable quantity × rate from daily lines, excluding distance, and
  require a full gross and base match. Exclusions count only for manually restored lines.
  Other pay uses attendance. The ₹2,500 check uses the average over the applicable days.
- Compare published and live net in paise. Display payment restrictions, processing and settlements
  from the existing bank preview. Missing evidence or failed previews leave checks incomplete.
- Source checks cover all permitted active, visible stations through yesterday in India, including
  stations with no worksheet rows. The server calls `workforce_payout_readiness_sources` once per
  monthly load. Apply migration `20261221093000_workforce_readiness_sources.sql` before release.
  Its result is an independent snapshot. Refresh after imports or corrections.
- Reconcile daily delivered TIDs without an Amazon feed, prior-month feeds missing this month,
  and excluded quantities net of worked shares. These signals can overlap. Confirm station changes,
  separate payments and documented exclusions before assigning units. A present feed can still
  be partial. A bank file still requires the existing live revalidation.

## COD cash position (COD → COD Reports)

File: `src/components/cod-cash-position.tsx`, used in `src/app/ops-pulse/cod/reports/page.tsx`.

The strip shows collected (final Executive Reconciliation) → awaiting deposit → deposited → verified →
issues, all as amounts, plus the collected-versus-deposited gap. It uses data the page already loads.

## Delivery scorecard (Delivery Performance → Scorecard)

Files: `supabase/migrations/20261016200000_delivery_scorecard.sql` (`ops_delivery_scorecard`),
`src/app/ops-pulse/edd/scorecard/*`.

- One read-only database call aggregates `cps_shipment_daily` for the period and the previous equal
  period, at most 92 days, using the station/date index (about 0.5 s for 30 days).
- Station rows show deliveries, change, DAs, per-DA-per-day, return rate and trend. Each station expands
  to a DA leaderboard; DAs under 60% of the station average are highlighted.
- Delivery success % is returned only when `assigned_count > 0` for the rollup; otherwise the UI shows
  “Not available from source data”. Flipkart cycle imports supply assigned; live Amazon shipment files
  do not include an assigned column, so Amazon rows stay at 0 unless a future Amazon export adds one.
  Reimports must not overwrite a positive assigned value with a missing/default zero.

## Training written answers (DropX One + HRMS → Training)

Files: HRMS `supabase/migrations/20261016210000_training_written_answers.sql`,
`src/components/training-written-marking.tsx`, `src/app/(hrms)/training/*`; dashboard
`apps/connect/app/api/connect/training/route.ts`, `apps/connect/src/components/connect-training.tsx`.

- Tests that contain text questions can now be taken in DropX One. `hr_training_submit_written` scores the
  choice questions, stores the written answers in `hr_training_written_submissions` (one pending per
  test) and sets the milestone `in_progress`.
- The trainer gives marks per written answer in HRMS (`hr_training_mark_written`). The total goes through
  `hr_training_record_assessment`, so pass %, attempt limits and enrolment status work as for any test.
  A person cannot mark their own test.
- Training is set up but barely used (one programme, no enrolments as of 2026-10-16). Adoption needs
  programmes, milestones and questions created in Training Master.

## Workforce payment holds (Team Ops → Workforce holds)

Files: `supabase/migrations/20261017100000_workforce_hold_requests.sql`, `src/lib/ops-pulse/workforce-hold-data.ts`,
`src/app/api/ops-pulse/workforce-holds/route.ts`, `src/components/workforce-holds-desk.tsx`.

```
raise → awaiting_approval → (cluster manager) approve → active → (raiser) request_release → release_requested → approve_release → released
            ├─ reject → rejected                                                      └─ reject_release → active
            └─ withdraw → cancelled
```

- **How a hold takes effect:** approving calls `workforce_set_payout_payment_hold` for that calendar month,
  in the same transaction. That is the real hold the Workforce payout worksheet and the bank file honour.
  Approving the release lifts it.
- **Old table:** the previous page wrote to `workforce_payment_holds`, which payouts never read. That table
  is no longer written.
- **Bank processing:** a hold cannot change while that month's payment is `processing` in
  `workforce_payout_payment_items`, which is the same rule the Payments page applies.
- **"On hold now":** the desk shows the latest hold events in `workforce_payout_payment_hold_events` for
  people at the viewer's stations, including holds placed from Payments.
- **Picking people:** associates load per station on demand; the page never reads the whole workforce.

## Approver rule shared by holds and claims

`holdApprovers` (`salary-hold-policy.ts`) returns the station's cluster managers, falling back to the Area
Operations Managers when no cluster manager is mapped. The person who made the request is always excluded,
so a cluster manager's own request goes to the AOM.

**Acting / unavailable cover:** when a CM or AOM stops reporting, People sets an acting cover in HRMS
Approval Workflow Master (`hr_approval_delegations`). Ops Pulse loaders (`loadActiveApprovalCovers`) remap
that person to their acting cover for holds and station claims, and SSA routing does the same. Pending
DropX One / People steps are shifted when the cover is saved; closing the cover restores only steps that
still record the original person.

People salary holds can be raised for a direct report, or for any active employee or contractor at a
station in the viewer's Ops scope (`holdTargetAllowed`). Station people load on demand.

## Offboarding checklist scope (Team Ops → Offboarding)

The page shows every open exit for people at the viewer's stations, plus the viewer's direct reports, with
steps waiting for the viewer first. The approve action (`actions.ts`) re-checks the reporting-chain level
for every gate, so a wider list never gives anyone extra approval rights.

## Load and caching notes

- **COD Reports:** always uses a bounded range (default the last 14 closed days, at most 92) and lean
  columns (`lean: true` in `loadCodSubmissions`), with 50 rows per page.
- **Delivery scorecard:** the database aggregate is cached for 10 minutes per company, station set and
  range (`unstable_cache`). Errors are not cached.
- **DropX One training:** `GET /api/connect/training?summary=1` returns only a count of open enrolments. It
  drives the home card and the Training tab badge.

## Tests

- Dashboard: `pnpm run test:loss-recovery-payroll` and `pnpm run test:salary-hold`. Both run in
  `prebuild`, and they cover the PGlite migration tests for losses, station claims and disputes.
- HRMS: `payroll-ops-loss-recovery`, `payroll-standing-holds`, `salary-hold-approvals-sql`,
  `exit-financial-clearance` and `training-written-answers-sql` (vitest).
- Locally on Windows, `scripts/test-station-audit-progress.mjs` fails because it writes to `C:\tmp`. That
  is unrelated to this work and passes on Vercel.

## Pending work

- **NL/SLP lifecycle — production walkthrough completed 2026-10-22.** Digest dry-run verified, live NL
  + SLP Final propose→approve→due completed, Initial-only refused, cap override / two-month / pre-publish
  lock spot-checked, then `delivery_ready` + digest enabled. Record:
  [`docs/nl-slp-ops-enablement.md`](./nl-slp-ops-enablement.md) §4.
- **Automatic ID mapping by email** (workforce register and LSC ↔ DropX IDs). This is blocked: LSC
  provider IDs (`2000…`, from `cps_shipment_daily`) have no email anywhere in the database, and the Amazon
  transporter IDs linked by email in `workforce_amazon_portal_links` are a different ID system. It needs a
  source with LSC ID and email (for example an LSC site export), or an agreed name-plus-station suggestion
  rule.
- **Reports** (on-screen numbers and layout) and **network planning** (LSC site). Waiting for the business
  to describe the pain points.
- **Mileage claims.** There are no station policies yet, and the Ops page has no review step (no `review`
  action is passed to the mileage desk). Approved claims go to `workforce_adjustments`, which Workforce
  payouts do not read, so they would not be paid today. Wiring them into the payout needs a decision.
- **Training adoption (business).** HRMS Training Master now has a readiness checklist and an optional
  **draft-only** starter programme shell. Business owners still need to supply real programme content,
  audience, materials, question banks and the publish decision. Nothing auto-publishes or auto-enrols.
- **Clean-up (technical, approval-gated).**
  - `workforce_decide_payout_dispute`: grants already revoked; drop via `20261021140000` only after approval.
  - `workforce_station_loss_claims`: 0 rows, no portal writes; catalog points at `ops_station_loss_claims`.
    Do not drop the legacy table without a separate archival decision.
- **Data quality.** Amazon assigned counts remain unavailable from source files. Flipkart assigned counts
  are imported. Scorecard shows delivery success % only when assigned > 0.

## Workforce station Finance handoff — 11 November 2026

Ops confirms stations on Workforce Payouts, then sends them to Finance. Finance
approves or returns each station, then downloads the bank file and uploads the
enquiry. Ops no longer issues Workforce/Helper bank files. Loss clearance remains
a separate gate. Enquiry imports process in ≤20-row batches and can resume.

Migration (apply alone after app tests):
`supabase/migrations/20261111180000_workforce_payout_station_finance_handoff.sql`

```text
supabase db query --linked -f supabase/migrations/20261111180000_workforce_payout_station_finance_handoff.sql
supabase migration repair --status applied 20261111180000 --linked
```

## Migration runbook (shared Supabase — never blanket push)

Apply one file at a time after tests pass:

1. `supabase/migrations/20261022120000_nl_slp_loss_lifecycle.sql` — case lifecycle + propose/approve gate.
2. `supabase/migrations/20261022121000_loss_recovery_action_digest.sql` — daily digest control (disabled).
3. `supabase/migrations/20261021120000_delivery_scorecard_assigned_success.sql` — scorecard success % (if not yet applied).
4. `supabase/migrations/20261021141000_station_claim_request_tracker_catalog.sql` — catalog pointer update (if not yet applied).
5. **Only with explicit approval:** `supabase/migrations/20261021140000_drop_workforce_decide_payout_dispute.sql`.

For each file:

```text
supabase db query --linked -f <file>
supabase migration repair --status applied <version> --linked
```

Already applied (do not re-apply): `20261019101000`, `20261020100000`, `20261020110000`,
`20261016200000`, `20261016190000`.

## Current loss mail preview and manual send (2026-10-24)

Notification Settings → Loss recovery → Preview current report / send to me uses
`loss-daily-data.ts`, `loss-daily-snapshot.ts` and `loss-daily-mail.ts`. It reads every
recorded loss period in the signed-in user's permitted station scope, using current People
CM owners (AOM fallback), stage-aware NL replies, SLP Initial / Final separation,
station claims and the payroll ledger. Internal response/plan deadlines remain explicitly
unconfigured; only published Amazon stage deadlines produce overdue flags.

The Excel has Station Summary, Case Actions and Person Recoveries. Only approved plans
enter recovery balances. Draft payroll is separate from recovered amounts, and current
payroll eligibility is before salary caps. Source failures stop the send; stale source
checks appear in the report. No recovery or payroll records are modified.

The preview endpoint's POST sends only to the signed-in account (Notification Settings
edit + Losses access, no impersonation), with an Excel attachment and an SMTP receipt.
A unique `loss_recovery_manual_<user ID>` event/day prevents duplicate sends, including
uncertain deliveries. Accepted messages reply within that user's monthly thread.
It never enables a schedule or accepts arbitrary recipients. Manual receipts appear in
the loss delivery history.

The existing scheduled loss digest was disabled on 24 October at the user's request.
Recipients and timing are awaiting their decision. Its legacy recipient builder is
separate from this manual report and must be reviewed before enabling broad delivery.


### Recovery deductions in DropX One (2026-10-25)

- Approved plans already enter `nl_loss_recovery_due` and reduce net pay in People payroll calculation and full-month Workforce payout calculation. Saving a proposal does not bypass SLP approval. Closed payroll stays unchanged; unapplied keys remain due for a later eligible calculation, subject to existing caps and instalment rules.
- DropX One keeps completed recovery history, including deductions on plans later paused for review. Each salary/published payout loss line opens an own-account detail dialog with tracking ID, case amount, allocated share, this payroll's amount, confirmed deducted total, provisional draft amount and outstanding balance.
- Workforce published deduction presentation groups losses by recovery key rather than merging all losses under one code. New raw snapshot lines retain the key too; old worksheet snapshots already contain it. Keys are never derived from an unverified name.
- `scheduledFromMonth` is the eligibility start, not a promise of the next payroll month. Unpaid/outstanding includes provisional draft deductions until payroll confirmation.
- OpsPulse Payroll deductions uses one combined ledger for People payroll and Workforce payouts. It labels approved due lines as `Scheduled`, open People payroll items as `Draft`, and only finalized People or published Workforce artifacts as `Deducted`; scheduled values are never overstated as collected.
- “Current payroll” follows the latest outstanding People run or committed Workforce payout period rather than the calendar month. This keeps an unpaid October payroll current after the date moves into November. “Earlier salary recovery” only contains target payroll/payout periods before that outstanding period; an older source balance feeding the current payroll does not move the recovery into the earlier tab.
- Regression: `node scripts/test-connect-loss-recoveries.cjs`, the loss payroll suite, and Connect's `published-payout-breakdown.test.mjs` / `interim-salary.test.mjs`.

## Exception-only approvals — 27 October 2026 (supersedes universal approval)

Full allocation in the Master outcome's `current_month` timing, full debit mode, and no cap override becomes payroll-eligible automatically after the existing source, station directory, current payable, full-allocation and payroll-lock validations. This is eligibility for the next applicable payroll calculation, not an immediate salary transfer. The normal payroll cutoff still determines the deduction month.

Departed/inactive people, next-month timing, instalments, cap overrides and receipt verification require independent approval. Source changes and returned corrections also require approval; repeated saves cannot bypass that review. SLP Manager, National Head, Finance Manager or Managing Partner can approve within their page permissions and location scope. Proposers cannot approve their own exceptions.

`20261027183000_loss_exception_approval.sql` patches the atomic writer. Automatic decisions have a null human approver and an explicit system label. Existing decisions are preserved; saving a routine proposal with refreshed eligibility applies the new rule. Production preflight found two approved plans and no pending proposals. No payroll history, published payout or recovery key is rewritten.

The Recovery review groups scoped allocations by station, person or saved designation. Assigned, actually deducted, draft-payroll and outstanding amounts remain separate; pending review is a subset of outstanding, not an additional charge. Redisputes and Station claims remain under More. Actions and timing remain configured in Loss Recovery Master.


## Directory, payroll month and redispute release — live 27 October 2026

**Release status: live.** Both migrations below were applied individually and verified in production.
OpsPulse and One production builds were promoted; the companion HRMS contractor payroll change
(PR45, main commit `70fa29cc`) is production READY. OpsPulse/One changes are merged in PR398
(main commit `76806fc9`). No production financial test records were created.

- `20261027203000_loss_people_payroll_month.sql`: canonical station People + Workforce directory,
  contractors, current CM/AOM reporting chain, configurable ceiling/exclusions in Loss Recovery Master;
  actual payroll-month debit report; current payroll with a fifth-day inclusive cutoff. Loss month and
  payroll month remain separate. Explicit later payroll requires exception review.
- `20261027210000_loss_redispute_review.sql`: Shipment ID activation, evidence, independent review,
  post-dispute ticket and final outcome. Single and bulk activation require **SLP Manager, National Head,
  Finance Manager or Managing Partner**, plus Losses edit permission and station scope. Master ownership,
  GM, CM, AOM and station roles alone cannot activate. Managing Partner is the role used for Jamsheer;
  no email/name-based bypass is introduced.
- Bulk activation: Excel template, up to 100 shipments, preview and per-shipment outcome. Each row checks
  scope and optimistic version again on the server. Duplicate/malformed batches are rejected before writes;
  a valid mixed-scope batch returns failures for inaccessible rows without activating them.
- Activation needs no station justification. Ground submission requires remarks, reason, ticket reference
  and an HTTPS footage/evidence link. A different authorised reviewer approves/returns it. Final outcome
  and post-dispute TT remain in the same append-only history.
- Active redispute pauses future payroll. Won stops the remaining collectible balance without pretending
  it was deducted or refunding historical payroll. Lost resumes in the selected open payroll month
  (default next month), retaining original recovery keys. Ordinary plan edits cannot bypass these gates.
- Recovery presents confirmed debits by station/person/actual payroll month, separate draft amounts,
  nested Shipment IDs, monthly history and Excel export. Final NL/SLP totals distinguish updates from
  pending updates; dispute savings are not recovery-plan updates.
- One exposes only the signed-in person's assignment, proposal status, share and actual payroll history.
  Employees, contractors and Workforce remain typed identities. Earlier deductions remain visible during
  a later review or redispute; outstanding is not a new additional charge.

Validation: full `test:loss-recovery-payroll` suite, including both migrations applied twice in PGlite,
API role/bulk/scope tests, lifecycle and payroll gate tests, own-account One tests and reporting tests.
Targeted OpsPulse and One TypeScript checks and production builds pass. Live verification confirmed
KLZA has 58 eligible names including People roles and its cluster manager, September losses select
October payroll, NL Final totals and the month/person Recovery report render correctly, and Redisputes
exposes single activation and the bulk template. The fifth/sixth-day IST boundary, migration source hashes
and old/new RPC grants were verified. The HRMS companion uses existing fitting/cap rules for contractors;
its 11 payroll tests, TypeScript and release-integrity checks passed.

Release order: inspect live schema and migration history; prepare successful builds for OpsPulse, One
and HRMS; apply each migration individually with the existing runbook; promote the coordinated builds;
verify read-only station directories and role visibility. Do not create financial test records in production.
The redispute migration revokes the old mutation RPCs, so avoid leaving the old app serving writes after
that migration. Do not use a blanket database push.

### Stage reminders and recurring amount rules (28 October 2026)

- Loss reminders run at 11:00 / 16:00 IST through the existing five-minute notification cron.
  Recovery-update reminders run 20th–next 5th; initial NL dispute reminders 7th–11th;
  station responses to Amazon 11th–20th. Source stage determines the actual action; calendar
  windows do not change Amazon deadlines. Submitted current-stage responses are excluded.
- Each recipient gets only their active Ops membership scope. Station, Cluster/AOM, SLP,
  National Head, Finance and Control Tower roles plus configured Jamsheer receive the stage
  summary if they have pending shipments. Access is rechecked before delivery. Excel has the
  same scope. Completed recovery plans awaiting approval are not missing updates.
- Each stage has one thread; recovery uses the cycle beginning on the 20th, including replies
  on the following 1st–5th. Each edition keeps an independent reservation and message ID.
- Settings → Notifications controls both editions for each stage. New controls are seeded
  disabled; enable only after deployment and production preview verification. Old daily digest
  remains disabled for the main company to prevent redundant mail.
- Recovery Master now configures exclusive per-person thresholds: >₹7,000 for 2 months,
  >₹10,000 for 3 months, +₹5,000 for each additional month. Both months and monthly-amount
  plans obey the resulting schedule length. A database trigger validates new/changed
  schedules. Existing schedules, approval transitions, recovery keys and payroll obligations
  remain unchanged. Recurring plans still require exception approval.
- Migrations: `20261028190000_loss_installment_amount_rules.sql` and
  `20261028191000_loss_stage_reminders.sql`. Apply individually and record versions.
- Validation: `pnpm run test:loss-stage-reminders`; boundary cases also live in
  `src/lib/ops-pulse/nl-loss-installments.test.mjs`.

### Proactive TID exceptions (28 October 2026)

- Exceptions replaces the separate approvals and redispute navigation. Only SLP Manager,
  Finance Manager, Managing Partner and National Head can see/manage it, with existing
  station scope and read-only checks. Master ownership alone does not confer access.
- Single or bulk TIDs can enable Redispute, Deduct next month and Recurring debit, with a
  required reason. Redispute uses the existing versioned response state machine; the other
  options use `nl_loss_exception_set` and append-only `nl_loss_exception_events`.
- Next-month grants pin the next applicable payroll month. Both types bind to source amount
  and status. Changed sources require re-enablement. The canonical recovery writer enforces
  grants atomically under its existing company lock. An enabled option does not itself debit pay.
- Enabled, otherwise eligible plans go directly to payroll. Departures, cap overrides, returned
  cases and changed sources retain independent review. Existing approved schedules remain
  valid after disabling an option; new/changed schedules require the option again.
- Recurring choices derive from each person's share and configured thresholds. The form
  explains equal monthly splits versus a fixed per-person amount, shows each deduction,
  the total and final deduction. Redispute review contains only station-submitted evidence.
- Apply `20261028220000_loss_exception_options.sql` individually with the coordinated app
  release and record the version. The HRMS due-line contract and recovery keys are unchanged.
- Validate with `pnpm run test:loss-recovery-payroll`; the lifecycle database fixture applies
  the migration twice and checks denied saves, enable/revoke, preserved payroll and audit history.

## Available-pay recovery — 28 October 2026 (supersedes percentage caps)

Recovery uses available pay after other allocated recoveries. The 50% salary cap,
override checkbox/reason, Master percentage setting and percentage-based approval
condition no longer apply to new saves. Server and database checks always verify
payable salary. Workforce and HRMS payroll fit whole due lines within remaining
take-home; a line that does not fit stays due for a later eligible payroll. No partial
line deduction, recovery-key change or rewrite of completed payroll is introduced.
Legacy override fields remain as audit metadata. Existing decisions remain recorded;
the migration does not automatically approve old pending plans.

Apply `20261028233017_loss_available_pay.sql` individually after
`20261028220000_loss_exception_options.sql` and the PID history migration. Record the
version, never run a blanket push. It is safe to apply twice and normalizes future
policy writes to available-pay validation. Due RPCs retain their shape and return 100
percent for compatibility. Release the Dashboard and companion HRMS payroll changes
together. Tests cover >50% saves, available-pay reservations, legacy client fields,
carry-forward, paid-history preservation and the existing redispute gates.

### Loss clarification retired — 29 October 2026
DropX One loss recovery is read-only for all recipient profiles. The clarification
button, question history and Ops reply inbox are removed. Legacy POST requests and
the Ops clarification endpoints return 410; lifecycle `clarify` is denied. These
routes no longer call the clarification RPCs or create payroll holds. Historical
database records remain for audit only. Existing held plans are not automatically
approved: authorised reviewers can use the normal recovery correction/approval
flow without the retired question-resolution prerequisite. Restricted shipment
redisputes and payroll deduction history remain unchanged.


### Former staff and unpaid payroll (29 October 2026)

- NL / SLP Final recipients include ended People engagements at their posting during an unpaid payroll month, plus Workforce profiles with an open payable period. EDSP/XPT scope and the AOM ceiling still apply.
- A former worker may use an unpaid earlier month while that payroll is draft/calculated (People) or unclosed (Workforce). This is independent of the loss month and the normal fifth-day default. The chosen month is explicit; multi-person allocations cannot combine different months silently.
- Paid amounts and issued/processing bank instructions are excluded. The picker reveals only the maximum recovery capacity for former People, not gross salary or salary components. Saving rechecks payroll state and balance under bank/payroll locks. Former-worker or older-month plans still require independent approval.
- An explicitly validated allocation receives `unpaid_open_payroll`, but the configured `payroll_start_month` is now a hard lower boundary (September 2026 after the reconciliation above). Earlier unpaid months are excluded from directory eligibility, new saves and due payroll lines. October and later open unpaid months remain available after the normal fifth-day default moves forward. Existing recovery keys, locked deductions, source and redispute gates remain unchanged. Migration `20261029190100_loss_payroll_start_boundary.sql` supersedes the earlier rollout-month exception.
- People refresh may append new whole loss lines to a partly-paid open snapshot only within its unpaid balance. It preserves all previous items/earnings, never edits issued bank files, and verifies run/bank/due hashes atomically. Workforce calculation also respects paid and processing bank amounts.

### Exception selection and save feedback — 30 October 2026

Manage exceptions is navigation, not a save CTA. Search by Shipment ID/station/month,
select up to 100 cases, then Enable or Disable the selected exception. Manager notes
are optional; the API supplies an explicit audit reason when omitted. Station evidence,
independent review, role checks, source eligibility and payroll gates are unchanged.
Excel uses the same workflow with Enable/Disable, preview and optional notes. Successful
rows update from the saved RPC state without a page refresh. Failed rows stay available
for retry; version conflicts return fresh scoped state and require an explicit retry.
Active exceptions remain revocable after the source changes. No production shipment or
payroll amount is changed by this UI release.

### Redispute tracking and bulk disable — 30 October 2026

Exceptions → Redispute tracking now includes enabled shipments before station submission.
Queues separate Awaiting station (including returned corrections), Awaiting review,
Ticket follow-up and Closed / disabled. Station users open an enabled shipment in
NL / SLP Final and select Recovery action → Redispute · evidence & status. Reviewers see the
reason, supporting remarks, station ticket and CCTV link; the existing case response
screen enforces independent approval before post-dispute ticket / outcome updates.
Tickets are filed in the vendor portal separately; OpsPulse retains their reference.
Select enabled rows and confirm Disable selected to revoke in place using the same
versioned, role-checked exceptions API. Successful rows update locally; failures retain
selection and receive fresh server versions for explicit retry. History is retained.
No payroll rules, role grants or database migrations change in this release.

The Losses header search now queries exact Shipment IDs against scoped loss records
across months, independently of SCC delivery tracking. It returns the existing recovery
plan and redispute status; clicking the Shipment ID separately opens SCC with the station
hint. Final recoverable results reuse RecoveryForm. Enabled redisputes appear in its
Recovery action dropdown and open the existing evidence/review component in place;
its server-side scope, version, evidence and independent-review checks remain authoritative.
### Recent departed people and residual write-off — 30 October 2026

Person left uses verified recorded exits from the two completed IST calendar months
before the update (October means August and September). The server uses historical
People assignments, station responsibilities and reporting relationships up to AOM,
within the existing EDSP/XPT station scope. Rehires, higher roles, sibling XPTs and
cross-company people remain excluded. Departures without payroll remain selectable.

The assigned loss stays whole. A canonical allocation may carry a separate
`payroll_amount`, capped by available unpaid salary after paid money and reservations.
The existing recovery key emits only that funded amount; the ledger retains the
full assigned amount and the residual as outstanding. Zero-funded departure lines
own the outstanding balance but never emit a payroll debit. All departed plans
require independent approval. Existing payroll start boundaries and bank/closure
checks remain in force. Formal applied salary holds are shown separately and are
not counted twice as available pay; release remains in Salary holds.

Write-off is disabled by default. An authorised exception manager must enable
`write_off` for the shipment. The existing independent write-off decision still
requires a clear reason, an approved exit plan and completed funded salary recovery.
Enabling the option alone never changes a balance. Disable or source changes block
the write-off; the residual remains outstanding until an authorised decision.

### Separate search, station evidence and management — 30 October 2026

Supersedes the editable search behavior above. Universal Losses search is read-only
for every role: loss/recovery status, saved allocations with salary months, history
and SCC tracking. It never renders recovery, redispute or management forms.
NL/SLP Final's enabled Redispute editor is station-evidence-only, including when a
manager opens it. It has no next-action selector or activation/removal/review options.
Exceptions keeps Enable/Disable separate from Redispute tracking's review and vendor
outcome form. Managers cannot enter station evidence from that management form;
they inspect the submitted evidence there. Server scope and role checks are unchanged.

### Mandatory station redispute evidence — 30 October 2026

Station responses require a redispute reason, Cloak ticket ID, detailed description,
supporting photos/files HTTPS link and CCTV HTTPS link. File or folder links are
accepted; a compact hint explains Google Drive's Anyone with the link / Viewer
setting. An explicit `cctv_not_required: true` checkbox waives only CCTV, never the
supporting files, ticket or description. UI and authenticated API share validation.
The existing service-role-only transition stores `cctv_url` and the waiver in
`response_details` and immutable event `tracking.details`; no schema change is needed.
Reviewers see both links or the waiver, including in submission history. Returned
submissions restore their original evidence for correction. Existing submissions
remain readable; the stricter requirements apply on the next station submission.

Submit stays disabled until the station evidence passes validation, and becomes
disabled again if any required field is cleared. Awaiting-review rows offer a direct
Return for correction action for authorised reviewers. The correction note is mandatory
(10–4000 characters) in the form and API, and appears above the station's prefilled
resubmission form with reviewer and time. Resubmission preserves the previous event
history and follows the existing independent-review state machine. Management controls
remain separate from station evidence; returning does not revoke redispute or release
the payroll hold.

### Independent loss summary periods — 30 October 2026

Summary has an NL loss-month selector and a separate SLP file-period selector.
Each defaults to its newest final source period (SLP ordering uses the underlying
month, not the label). All periods is explicit per source. Shared station, current
People ownership, region and status filters still apply to both tables. Drill-down
links retain the source period, including an explicit all-period selection.

Amounts retain paise. Needs update and Updated are distinct shipment-count/value
columns; neither is a confirmed collection. Draft payroll is shown separately within
the update column and remains outstanding until confirmed. If the ledger cannot load,
recovered/outstanding values are unavailable rather than zero. These changes do not
alter loss, payroll, approval or collection records.

### November 2026 payout dispute activation

- Company default: Cluster Manager, then AOM, then National Head; Finance Manager then Owner for final approval; Operations Accounts processes. Fallbacks require an active user with station scope and page edit access. Each stage requires a different person.
- Settings → Payout Dispute Workflow → company default configures `review_window_days` (1–30, default 2). Publishing freezes the deadline on each publication. Changed settings affect future publications; existing tickets remain reviewable after submission closes.
- `workforce_upsert_dispute_workflow_v2` atomically saves routing and the company deadline with version checking. Station overrides change routing only.
- Intake rejects duplicate category tickets through all active workflow stages and fails closed without a valid publication deadline.
- One-time November 1 closure covers exactly 45 September disputes raised before October 16, confirmed previously settled by Managing Partner. Original rows are retained in immutable closure events; `legacy_resolution_unverified` is true. No payroll or payment amount is modified.
- Both One and Ops show the same short ticket reference. Ops closed history includes earlier closures and rejected tickets. Complete history remains accessible; verified corrections still require a newer publication and the approved net delta.

### Publish-time dispute hours — 5 November 2026

Update, 7 December: Workforce Payouts also provides **Extend dispute window** for
selected published worksheet rows. Publishing permission and station scope are
required. The confirmed operation adds 1–720 hours to each current deadline, or
starts from now for an expired deadline. Only the latest revision is editable;
mixed periods and unavailable rows reject the entire batch. Operation IDs make
retries idempotent. A service-only immutable audit records actor, reason, original
and new deadlines. The publication guard permits only this audited deadline
extension in the same transaction; amount/snapshot fields remain immutable.
No messages are sent by this action. Existing Connect intake uses the updated
`review_until`. Migration: `20261207113507_extend_workforce_dispute_window.sql`;
checks: `scripts/test-extend-payout-dispute-window.mjs` and extension API tests.

- Publish Payment offers 12/24/48-hour presets (48 selected on each opening) and custom whole hours from 1 to 720. The explicit choice applies to every new Workforce or Helper publication in the selected batch, independently of WhatsApp opt-in.
- The server validates `disputeWindowHours` before publication and passes the resulting timestamp through the existing atomic publication RPC and notification snapshot. One and dispute intake use that same saved `review_until`. Requests from older clients that omit hours retain the company default in days.
- The initial publish-time controls do not edit existing publication deadlines; use the explicit extension action above. Notification retries and automatic input refresh retain the saved deadline; the separate explicit mapping-unlock/relock correction workflow keeps its existing review policy. The original publish-time controls required no database migration and did not change payout amounts, mapping locks, dispute processing, or payment eligibility.
- Regression coverage: `payout-dispute-window.test.mjs`, `send-review/route.test.mjs`, and the existing publication, refresh, WhatsApp and dispute-intake suites. Do not publish real payouts merely to test the dialog.

### Adhoc Driver replacement attendance — 4 November 2026

- Ops Masters → Payment Heads → Adhoc Driver reasons controls labels, ordering and enabled status. The three fixed rule types are DCD/ODCD on leave, Driver on leave and Vehicle service.
- Requests select the deployment date and an eligible station-mapped workforce member, or a Fleet vehicle under service/breakdown. The request and approval review show the selected person/vehicle. Approved legacy requests retain their original details.
- Submitting a leave replacement records an active absence, marks attendance Absent, invalidates payout calculations and queues publication refresh. Fixed/MG, package work and day-linked incentives are excluded for that day across the person's mappings. Vehicle service creates no absence.
- Recorded work or finalized/bank-issued payroll blocks replacement activation. Returned requests keep the absence; rejection/cancellation releases it and restores prior attendance only when the replacement marker still owns that row. New punches remain visible as a conflict for review. Finalized pay blocks automatic release.
- Migration `20261104080244_adhoc_driver_reasons_and_absence.sql` is applied in production. The three tables are server-only with RLS and no client grants/policies by design. No production absence/request records were created for testing.
- Validation: TypeScript, 62 request/payroll regression tests, and the PGlite lifecycle suite (including repeat migration, cancellation, returned edits, paid-payroll guards and restricted attendance access).

- Follow-up migration `20261104081848_adhoc_driver_payout_dependency.sql` versions absence-ledger changes for advance-recovery snapshots using statement-level company locks. Insert, update, delete and truncate are covered; the 311-test payout suite and repeated-migration PGlite dependency test pass.

### Final loss-period submission (2026-11-05)

The active NL route (`NlLiveReport` / `loadNlLive`) and SLP Final route (`NlLossReport`) both load period closures and show the close control immediately below the filters. NL cases in closed station/periods display read-only status and disable editing; database guards remain authoritative.

NL Final and SLP Final expose **Final submit / Close period** to SLP Manager, Finance Manager, National Head and Managing Partner with loss edit access. Select exactly one loss period and the stations; confirmation lists the full station scope and explicitly includes cases hidden by reason/status filters. Closing records the actor, time, source count/value, case identities and recovery-plan snapshot in `nl_loss_period_closures`. Closure is final; the app has no reopen/delete action. It does not itself approve pending recovery exceptions or mark payroll paid.

`nl_loss_close_period` and all ten manual loss mutation RPCs use the existing company recovery advisory lock, preventing save/close races. Closed periods block manual recovery, dispute, exception, approval and write-off changes, including workbooks and legacy RPCs. NL months and SLP source periods are independent; station and company scopes are preserved. New source cases in a closed period are also locked, and captured identities remain locked if source metadata changes. Source refresh and automatic payroll settlement remain permitted. No existing period is closed by the migration.

Validation: `pnpm test:loss-period-close`; full recovery regression suite.


### Guided payout disputes (7 November 2026)

- Schema-3 requests identify the actual published payment/deduction and affected dates. Deductions retain the exact loss recovery key. Optional private attachments never replace system evidence.
- OpsPulse defaults to Pending with me. Open a ticket to load current payout, dated ID mappings, imported delivery activity, linked parent/XPT punches, route evidence and selected deduction sources. No missing import is presented as proof of absence.
- Initial and final decisions require fresh evidence. A changed evidence digest forces a refresh/review. Monthly attendance corrections include the configured earned paid offs and percentage deductions. Ambiguous policies/rates or unsupported threshold/hourly calculations fail closed for source review.
- The v3 transition wraps the existing independently assigned, versioned three-person v2 workflow. Closure checks each selected date/item in the original and revised publications, as well as the existing net-delta, station, period, publication-age and bank-instruction safeguards. Older monetary proposals must return to guided review before completion; migration does not change their decisions.
- Clarification keeps the request open (and bank blocking). Associates reply on the same ticket even after the new-request deadline. One Payments > Disputes reads ticket history independently of current mapping/publication visibility.
- Migration: supabase/migrations/20261107120000_guided_payout_disputes.sql. Verification: src/lib/payout-dispute-guide.test.mjs and scripts/test-payout-dispute-processing-migration.mjs. Do not submit production financial changes merely to test the UI.

- The dispute desk separates Needs my action from My team / allocation. Team view includes every dispute in existing location access and supports all-status history. Active AOM, operations heads, Managing Partner and Finance Manager roles with existing dispute edit permission can validate or finalize within their scope even outside the selected route; the database verifies actual actor membership and station access. Independent final approval and assigned payout processing remain mandatory. Migration: 20261107133000_dispute_management_review.sql.

### Finance-approved source application and original-month loss balances (7 November 2026)

- After independent final approval, schema-3 attendance, production count/rate and keyed loss reductions enter a durable application queue. Current evidence is rechecked before writing. Dated attendance corrections use audited payroll inputs and preserve biometric records. The existing publication refresh cron retries queued work; completion requires every approved source item and the exact net change in a newer publication.
- Finance explicitly chooses Keep outstanding or Write off for a reduced loss, with a reason. An append-only adjustment retains the original NL/SLP month, case, recovery key, before/after deduction, approver and dispute. Original loss allocations and closed-period snapshots are not rewritten or reopened. The remaining allocation cannot automatically be deducted again. Separate Unrecovered and Write-off columns reconcile with confirmed recovery; clicking Write-off opens the decision and dispute history.
- Final approval may batch up to ten requests, each with its own fresh evidence confirmation and loss-balance decision. Version and scope checks still run separately; partial failures remain visible.
- Paid/in-flight bank instructions, a competing correction on the same original payout, changed evidence and unsupported sources remain for independent processing. No bank history is changed and no case closes on approval alone. Manual processing remains the fallback; source-applied cases cannot return to initial review and reapply.
- Migration: `20261107150000_dispute_source_application.sql`. Synthetic regression: `scripts/test-payout-dispute-processing-migration.mjs` invokes `test-dispute-source-application.mjs` for both balance decisions, source rollback, repeat application, exact publication verification, bank guards and access controls. Do not approve production disputes for testing.

### BUG-021 legacy-returned disputes with bank already issued — 11 November 2026

- On 9 Nov a guided-recalculation repair returned non-schema-3 proposals from final/processing stages back to `open`, including tickets Finance had already approved while October bank instructions were `processing`/`paid`.
- OpsPulse therefore still listed them under Initial review / pending (Akshay’s KTUO/KOZA/QLDA cohort).
- Idempotent closure `20261111124500_close_legacy_returned_bank_issued_disputes.sql` resolves exactly those returned-open tickets that already have a matching bank line. History is retained; no payout amount or UTR is changed. Safe to re-run after the ten closure events exist.
- Ops copy: `scripts/operations/20261111-close-legacy-returned-bank-issued-disputes.sql`.

### Payment-specific associate disputes — 10 November 2026

- One preserves the published per-date payment codes and counts in its dispute API response. Previously the response discarded those inputs, so the form showed `Not in payout` despite available Delivery, C-return and MFN records. The projection includes only codes/counts, not provider identities or internal calculation metadata.
- Work-day disputes are offered only for publications containing daily, monthly or hourly payments. Pure per-packet publications reject attendance claims in server validation too. Mixed periods accept attendance disputes only on dates with attendance-based payment lines. Half-day complaints appear only when an eligible published half-day exists; production rate date pickers show delivery evidence instead of attendance labels.
- Single in-punch daily/MG eligibility remains supported; hourly pay still requires actual hours. No historical publication, rate, attendance record, dispute deadline or payroll amount is rewritten by this release.
- Validation: rendered questionnaire tests, the actual associate loader with mocked database boundaries, guided intake/reviewer regressions, and read-only checks of 19 October publications spanning 8 payment combinations (168 daily count comparisons). Missing source counts remain unknown rather than being invented as zero.


### Approved redisputes and shared LSC tickets — 13 November 2026

Approval needs no LSC ticket. Approved cases immediately leave Redispute review and
appear in LSC follow-up as “Approved · ticket to file”, including existing approved
cases. Station evidence and independent reviewer checks are unchanged.

LSC follow-up uses scoped, cascading station/status filters and exports every matching
TID with its evidence and loss details to Excel. Managers can record one shared LSC
ticket for up to 100 selected shipments, or update one shipment. Ticket entry uses
the existing `tracking` transition; each row rechecks role, station access, open period
and version, and writes its own audit event. Partial failures remain selected and
are reported explicitly. No external LSC ticket is created by OpsPulse. Ticket-only
updates do not run payroll resettlement; the existing redispute payroll hold remains.

No migration or production data rewrite is required. Regression: `pnpm run test:lsc-followup`.


### Unified redispute final outcomes (December 2026)

Exceptions → Redispute contains review, optional shared ticket recording, and final outcomes in one queue. Legacy `view=lsc` links open this same view. Approved evidence may receive a final Recoverable or Non-recoverable decision without an LSC ticket; the response date, reason, actor and version remain required/audited. Individual updates, selected rows and the five-column Excel/CSV template share the same API and atomic transition. Legacy seven-column files remain readable.

A rejected redispute resolves the latest common eligible open payroll for its unpaid allocations, including an open prior calendar month. It does not edit the original loss month, allocation or recovery keys, and never repeats an applied deduction. With no eligible payroll or approved allocation, the final outcome is saved and remains pending; the recovery queue resolves eligibility again on subsequent reads. An accepted redispute stops further recovery and preserves historical deductions.

Migration: `20261201094744_unified_redispute_outcomes.sql`; run individually after committing/pushing. It adds service-role-only eligibility helpers and patches the existing recovery-due function without replacing unrelated payroll logic. Regression: `node scripts/test-unified-redispute.mjs` (also included in `test:lsc-followup`).

A final decision can include one shared reviewer response and/or one screenshot/PDF for the selected TIDs. The file is uploaded once to private storage; each successful transition records its attachment ID and verified filename in its own audit event. Station users open it from normal shipment history, with company/station and per-case event-link checks on every file read. Unsubmitted uploads are visible only to their uploader. Screenshot-only decisions receive a neutral recorded note; the actual file remains the evidence.


### Multi-month final recovery and final-outcome reference columns — 3 December 2026

NL Final and SLP Final retain searchable multiple loss-month/source-period selections (including all) across station drill-down, case lists and exports. Default remains the latest available source period. Options derive from scoped metadata under the other filters; zero-match selections remain selected. Rejected redisputes are displayed once in their assigned NL recovery cycle while keeping original month + case identity for evidence and mutations. Final period closure still requires exactly one period; historical closure and payroll safeguards are unchanged.

The Redispute final-outcome download orders Station, Loss month, Shipment ID, Current status, Shipment value (₹), Loss reason, then the three editable outcome fields. There is no duplicate Loss period. Value and reason are reference-only source fields; uploads cannot change them. Prior five/seven-column and appended-metadata downloads remain accepted. Tests: `test-redispute-template.cjs`, `test-loss-recovery-views.cjs`, `test-loss-period-close-view.cjs`.

In multiple/all-period selections, final NL/SLP tracking-ID rows use a compact original-month tag (e.g. Sep ’26); earlier months have a muted amber treatment. The full month and SLP source period are available on hover/accessibility text. This does not relabel an old loss with its later recovery cycle.

Single-period views omit month tags, except rejected redisputes carried forward from an earlier original month; those keep their original-month tag and rejection highlight.


Worked ID review now separates Pending review, Final updates and All. A final update applies to its selected work-date month in live payout facts; published payout freshness is shown separately. All save/reopen/share paths enforce the existing mapping publication lock and explicit month unlock, as well as finalized/paid/bank-processing guards. Migration: `20261203074304_worked_id_mapping_lock_visibility.sql`.

The Deliveries · no punch switch is visibility-only for mapped fixed salary/MG days with positive delivery counts and zero biometric punches. Any biometric punch for the same canonical associate/date, including parent/XPT attendance, excludes the gap. Filters persist across the two views. Missing source data fails visibly; it is not treated as no attendance. Network/invalid-response errors preserve edit drafts, and uncertain save responses instruct users to verify Final updates before retrying; writes are never retried automatically. Run `test:worked-id-review` for the workflow, month locks, presence, publication status and request error regressions.

Provider ID links in review open an in-screen month table of imported delivery/C-return/MFN counts, date-effective mapped DropX IDs and configured payment rates. This read-only endpoint requires the same company/station permission as the review, fetches one ID/month on demand, preserves missing reports as unavailable, and flags overlapping owners. It does not run payroll or change review drafts.

Explicit Worked ID absence excludes the original mapped ID rows from payroll shipment facts, including later report imports. Raw CPS reports remain intact and available for assignment; reassigned shares are included exactly once for the actual worker. Reopening a recipient does not pay an owner with a separate absence decision. Only reopening that absence restores original eligibility. Migration: `20261203081409_worked_id_absent_delivery_exclusion.sql`. Existing paid/month locks and imported-attendance conflict checks remain in force.

Final updates retain saved work dates in the selected month even if original punches are removed, a designation changes or the payment setup changes. History-only rows do not invent a punch or bypass save validation. They receive the same mapping locks and can be reopened while the period permits it. Explicit absence also excludes uploaded production from payroll through the private `workforce_payout_production_facts` view; raw inputs remain unchanged (`20261203081951_worked_id_absent_production_projection.sql`).

## Vehicle-service replacement requests — 3 December 2026

Adhoc Driver → Vehicle service accepts today and yesterday only, using IST calendar
boundaries. Eligibility comes from recorded Fleet status intervals overlapping the
selected day, not the current status or an expected return date. Consecutive
Breakdown / Under service entries (including comment and reason edits) form one
service episode. An operational interval or a gap starts another episode.

One request reserves each episode, including drafts, rejected and cancelled
requests. Correct/resubmit the original request instead of creating a duplicate.
Reservations are permanent and unique in `payment_vehicle_service_claims`; existing
legacy requests are checked without rewriting them. Stale drafts and resubmissions
must pass the date window again. Later approval/payment of unchanged submissions
remains possible. Driver/DCD leave and payroll absence policies are unchanged.

The request saves a server-derived Fleet evidence snapshot. The authorized approval
view also loads the current episode, showing start/end, reason, comments, expected
return and recorded-by/timestamps; saved evidence remains available separately.
Dates and timestamps are displayed in IST. No synthetic claims are created live.

Apply only `20261203101214_adhoc_vehicle_service_episode.sql` with the matching app
release. `pnpm run test:vehicle-service` covers repeatable migrations, dates, status
intervals, one-request enforcement, correction lifecycle, legacy claims, access,
UI/date boundaries and evidence rendering. It runs in `test:payment-oversight`.

## Van delivery selection and attendance review — 3 December 2026

Van requests require an explicit delivery performer; no option is selected by
default. Honor the saved station choice: `van_driver` excludes the normal DA day,
`bike_da` (separate DA delivered) preserves normal DA pay, and `existing_odcd`
excludes only rent/base. Existing requests and bank amounts are unchanged.

Confirmed delivery-linked vehicle expenses with `adhoc_payout_effect = 'none'`
do not lock Worked ID attendance review or conflict with reviewed work when the
vehicle expense is paid. Full-day/base-only exclusions, legacy ad hoc payments,
bank transfers and finalized payroll retain their existing protections. Unknown
effects fail closed. Migrations: `20261203155632_vehicle_only_expenses_preserve_da_review.sql`
and `20261203155939_vehicle_only_split_review_guard.sql` (the additional source-ID
check inside the split-work save).
`verify:adhoc-da` checks both operation orders, retry, unchanged historical rows,
restricted function access and the existing payout calculations.


Deduction breakup disclosures group the current saved inputs by head, including
Other Deduction, with each input amount, effective dates and its saved import
remark. Missing remarks remain explicitly unavailable. Historical replacements
are not counted as extra deductions. Presentation details are excluded from the
financial publication snapshot/hash; existing money, recovery keys and export
columns are unchanged.

Helpers use the same Replace / Addition / Reduction actions in bulk upload and
manual editing. Relative inputs use the live calculated Helper value (zero for
an absent field), preview before/change/after, and save through the existing
Helper importer with a version check under company/import/Helper locks. Retry
does not apply a delta twice. Original location, date, overlap, attendance-basis
and payment-processing guards remain. The private action audit stores the
requested change and before/after values; current deduction remarks are read
from their linked immutable import row. No historical input is counted again.
Apply `20261205064653_helper_relative_input_actions.sql` individually before the
app release. Regression: `node scripts/test-helper-relative-input-actions.mjs`
and the Helper input/publication suites. No existing payout values are rewritten.

Bank payment history uses inclusive date overlap and displays each instruction's
actual period, retaining company/location and effective paid-credit ownership
scope. A processing instruction for a different overlapping range blocks the
worksheet's bank eligibility on initial and incremental reads, without treating
its amount as paid against the selected range. Exact-period action selection and
bank-creation database checks are unchanged. Resolve a broader instruction from
its history entry; refreshing the worksheet does not change its saved period.
Regression: `payout-overlapping-processing.test.mjs` and the payment-history/bank
flow tests. This is a read/display change; no existing bank instruction is edited.

Manual-editor and bulk-upload attendance corrections are permitted during bank
processing for all months. The shared source guard retains its worker/company
locks, and still blocks other input types, mapping and publication changes. An
existing bank instruction remains frozen; attendance corrections only change
live inputs and their audited versions/dependency freshness.

The November exclusion permits new attendance import batches from the recorded
`new_edits_from` cutoff. Reviewed attendance views and Worked ID validation use
the saved input's source batch provenance, so untouched old uploads stay ignored.
Reapplying the migration preserves the cutoff. Other months remain enabled;
other exclusions are not silently removed. Apply
`20261205083242_attendance_edits_during_processing.sql` individually. Regression:
`verify-workforce-payout-bulk-import.mjs` runs the real importer before/after the
processing exception and verifies exclusion provenance, retries and other guards.

New Workforce and Helper worksheet date selections must stay within one calendar
month and year, including daily and half-month cycles. The To picker is bounded
by From and that month's final day. Invalid/tampered page ranges stop before
loading payout data; publishing, new bank-file creation and manual/bulk import
requests enforce the same server check. Existing multi-month bank evidence,
history, re-download and finalization retain their original period validator so
already-created instructions can still be resolved. No bank records are changed.

Published Workforce/Helper payouts expose a scoped, cascading WhatsApp Status
facet: Sent (provider accepted) and Skipped (WhatsApp was disabled/skipped).
Queued, failed and uncertain attempts are not labelled Sent or Skipped. A
multi-location publication cohort has one recipient-level outcome within the
visible locations. Selecting this filter excludes unpublished rows; export uses
the same selection. Existing selected zero-match filter values remain removable.

Resend WhatsApp requires the same publishing permission and explicit confirmation.
It queues one audited request per selected person/period, using only selected
published snapshots and the current approved company template/registered mobile.
It does not create a payout revision, App notification, bank instruction or new
review deadline. Previously sent recipients intentionally receive another message
only after confirmation. The original publication and financial evidence remain
immutable. Confirmation operation IDs replay safely; pending/sending/uncertain
original or resend jobs block another attempt, including at another location.
Provider ambiguity is retained as uncertain, never automatically resent. The
authenticated API starts bounded delivery and the Ops notification cron drains
remaining pending work. Only metadata is loaded for the filter.

Apply `20261205110023_payout_whatsapp_resends.sql` before the app release.
Regression: `test-payout-whatsapp-resends.mjs` applies it twice and verifies scope,
stale publications, idempotent queue/claim and unchanged publication evidence;
the status/worker/API tests mock every external message request.
## Upload history and revoke — 6 December 2026

Workforce Payouts → Upload history is a lazy-loaded, permission-scoped window with
month, search and status filters. It shows uploaded values, associates, locations,
dates, operator and revoke reason/time. Historical values are not a claim that the
input remains effective; excluded November attendance is identified explicitly.

The November policy uses batch provenance: uploads before 5 December 2026,
08:38:39 UTC remain excluded; later uploads count. Revoke never changes that cutoff.
Migration `20261206125227_payout_upload_history_revoke.sql` captures before/after
source rows for new Workforce imports, including manual and relative inputs.
Revoke restores their prior source/provenance atomically, rejects later changes,
preserves saved Worked ID decisions, and retains bank/payroll guards. It queues
publication refresh and invalidates the live worksheet through existing source
triggers. A refresh delay is reported separately from a committed revoke.

Older imports have no pre-images: revoke removes only surviving inputs owned by
that batch, preserving later replacements. Old CLEAR actions require a correction
upload. All original import rows remain; a private revoke event records actor,
reason, mode and affected count. Revoke requires edit permission and every location
in the batch. Revoked workbooks may be uploaded again with a new, deterministic
fingerprint; active retries remain idempotent. Helper uploads are unchanged.
An entirely excluded attendance workbook can also be submitted anew; a mixed
workbook cannot bypass duplicate checks. The compact replay lookup is added by
`20261206125803_excluded_attendance_reupload.sql`. Its original excluded rows stay
unchanged, and the replacement batch is accepted only once.

Validation: `scripts/verify-workforce-payout-bulk-import.mjs` runs real import and
revoke SQL in PGlite, applies the migration twice, and covers source restoration,
exclusion provenance, CLEAR, superseding uploads, atomic rollback, processing
locks, scope, tenant isolation, immutable history and queued refresh.

## Ad hoc delivery selection audit — 7 December 2026

OpsPulse Reports → Ad hoc payout reconciliation compares the saved performer,
paid-only exclusion, independent absence sources and latest published daily
breakup. Region/cluster/station/date and treatment filters apply to the full
scoped export. Publication amounts are evidence, never additive request totals.
The van performer starts blank; station/date/type changes clear it and its
confirmation. Compact payout badges expand for detail. Native select submission
and legacy hidden/display disagreement checks prevent a split form value.

Confirmed separate-DA corrections use `correct_separate_da_payouts` (up to 100,
atomic) with Workforce Payouts edit permission, Reports access and all affected
station scopes. The service-only function checks saved versions, company and
processing/finalized payroll locks. It changes only van_driver/full_day to
bike_da/none, retains immutable before-selection history, leaves all bank fields
untouched and queues normal payout refresh. Unknown historical performers must
be confirmed first; payment-head wording is only a warning, never proof.
Migration: `20261207082334_adhoc_separate_da_payout_correction.sql`.
Tests: `verify:adhoc-da` includes report, actual payout, API access and idempotent
correction migration coverage.

Legacy paid-work-day cases can use the separate service-only
`retain_confirmed_legacy_adhoc_pay` function after explicit confirmation.
`retain_pay` is audit-only: new requests cannot choose it. It stops both the
work-day exclusion and any cash recovery, keeps paid bank/identity fields frozen,
and uses the same immutable correction ledger and processing/finalized guards.
Migration: `20261207083035_retain_confirmed_legacy_adhoc_da_pay.sql`.

### Finance ad hoc payout validation and tracking — 7 December 2026

OpsPulse Reports is read-only. Finance > Ad hoc payout review has dependent station/region/cluster,
reason, performer, payment and review filters. Pending review excludes completed Finance reviews and
previous audited corrections; Reviewed/All retain them. Download includes all matching rows, a blank
DA payout decision dropdown and README. Upload ignores blank decisions, validates immutable IDs and
versions, previews up to 100 explicit decisions and confirms atomically. Reference columns never write
payment data. Original performer and bank-payment facts remain unchanged.

Only active Finance Accounts (`FINANCE_ACCOUNTS`/`FINANCE_ACE`), Finance Manager (`FINANCE_FINMGR`)
memberships and the explicitly authorized Jamsheer account may edit; preview/read-only sessions cannot.
Both Finance membership scope and current portal scope must cover every affected linked station.
Payment tracking shows this request's DA effect separately from its bank status, published evidence,
other exclusion sources, and an authorized Revoke action. The same API handles tracking and Finance.

`20261207084255_finance_adhoc_payout_review.sql` adds a guarded nullable Finance effect and immutable
review history. The service-only RPC checks company, exact request version, mapped DA/date, supported
workday policy, mapping-month locks, processing allocations and finalized payroll under the allocation
company lock. Preview is read-only. Apply queues normal payout refresh only when treatment changes.
Paid-only application remains centralized in `paidAdhocEffect`, including mapped and direct payouts.
Independent absence/Worked ID decisions, vendor rent and cash-recovery adjustments are NOT revoked by
this DA-request review. Legacy cash recovery and missing identities require their existing workflows.
The old Ops correction API returns 410 rather than permitting general Ops edit roles to change pay.

Tests: `verify:adhoc-da`, including actual PGlite migrations twice, preview/no-write and all-or-nothing
locks, Finance access/API restrictions, Excel dropdown/leading-zero IDs, stale and duplicate rows.

## Contained-period bank settlement credits — 8 December 2026

Workforce bank balances deduct settled payments for the same worker and station
whose entire paid period is inside the selected payout period. For example,
1–30 November net of Rs 30,000 less Rs 27,000 settled for 1–27 November creates
only a Rs 3,000 instruction. Subsequent expanded-period top-ups are incremental
settlements and accumulate once. Both row and legacy profile bank APIs use the
effective allocation ledger, retaining transferred ownership, reversals, partial
settlements and paise allocation. New instructions retain the selected period
and immutable target/paid-before amounts; existing bank rows are never rewritten.

Publication and review checks remain exact-period. Processing overlaps still
block creation. A paid period extending outside the selected interval remains
blocked because aggregate settlements cannot safely be prorated by date. Helpers
retain their existing overlap rule. Migration:
`20261208052842_contained_period_payment_credits.sql`; isolated real-function
regressions: `scripts/test-contained-period-bank-credits.mjs` (in the bank suite).
## Dispute filters and short reviewer remarks — 8 December 2026

The dispute desk supports multiple stages, stations, categories and payout
months, using OR within a filter and AND across filters. Facets use complete
permission-scoped compact metadata after all other filters and search, preserve
selected zero-match values, and retain selections in pagination. Needs-my-action
options also honor independent reviewer and processor routing. Completed
rejections stay outside active queues and remain available in explicit history;
proposed rejections are labelled as awaiting final approval.

Reviewer remarks accept any nonblank length up to 1,000 characters, including
rejection, clarification and loss balance treatment. Database and form validation
agree; approval stages, evidence, audit and separate-reviewer checks remain.
Migration: `20261208073442_payout_dispute_short_remarks.sql`.
Tests: dispute filter/balance unit tests and the processing/source application
SQL integration suite, including short rejection-to-final-approval and closure.
## Immediate dispute rejection and inline queue updates — 8 December 2026

The assigned initial reviewer can now Reject a dispute directly, with a required
nonblank reason. It becomes rejected immediately and leaves the current list;
no rejection proposal/final approval is needed. Final-stage rejection remains
restricted to an independent configured reviewer. Company/location scope,
optimistic version, applied-source protection and immutable decision events
remain. Corrections still require independent approval and processing. Older
proposal clients retain compatibility; no historical disputes are auto-rejected.
Migration: `20261208084035_payout_dispute_immediate_rejection.sql` also aligns the
audit-message constraint with the previously requested short-remark policy.

Search is debounced and dropdown choices filter through client navigation with
scroll retained. There is no Apply step for filters. Single and bulk saves update
only affected tickets using authenticated server actions, fresh row versions and
server-rendered ticket fragments; counts update without redirect/revalidation of
the full queue. Failed/uncertain saves keep drafts, and an uncertain result must
be checked through a read-only ticket refresh before resubmission.

Tests: dispute processing/source SQL suite (repeatable migration, immediate and
final-stage rejection, scope/role/version, terminal retry and applied-source
guards), `dispute-live-state.test.mjs`, scoped TypeScript and production build.

### Worked ID cross-station review · 16 December 2026

Use Provider ID Mapping → Review → Cross-station review. The unit of review is
one DA and work date. A punch outside the dated fixed-pay station, an unlocated
punch or a delivery report elsewhere for a mapped ID is evidence for review.
Neither the punch location nor the number of provider IDs creates another day.
The review list groups dates by DA. Choose one pay station and verify the
selected dates before saving. Review ID loans, split work, Nill Maps, existing
allocations and manual attendance separately. A one-day loan does not change
the permanent mapping. Processed ad hoc days stay accessible under All.

The station check RPC and save RPC are service-only. The save rechecks dates
under the payroll lock. A pending day marks the fixed-pay calculation incomplete.
No migration step rewrites raw punches, published payslips, paid requests or
past allocations. Verify old overlaps with Ops and Finance before corrections.
Run the worked-id-review test suite before release. Apply only the reviewed
worked_id_source_integrity migration before deploying the dependent code.

### Physical punch site and permanent station corrections

For a dated fixed or minimum-guarantee delivery plan, check the captured
biometric location first. Device and company must match. The registered code
is fallback evidence. Preserve raw history and explicit payroll decisions.
The review can show multiple eligible stations for one DA/date. Only one
can receive attendance. A configured rate is distinct from daily earnings.
Per-packet-only plans do not qualify for this queue.

Use Change permanent station only for a current-month correction to one open
provider mapping. The reviewer needs both Workforce and mapping edit access.
The server rechecks the pending case, dates, profile, provider, locations,
pay locks and Nill Maps before moving the existing terms. Conflicts and
earlier periods need separate mapping review. An updated profile alone does
not authorize changing prior pay. Refresh on return when no review is open.
A saved mapping change queues publication refresh. Check any pending refresh
before release. No data backfill is part of the migration.
