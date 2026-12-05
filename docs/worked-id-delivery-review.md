# Delivery and attendance review

## Missing-report visibility — 5 December 2026

Worked ID review and Daily ID usage open on the current month in India time.
An explicitly selected month in the URL still takes precedence.

All three review queues start with **Data → Include missing station reports**
unchecked. Missing-report dates are omitted before deriving filter options,
associate/day counts, reason counts, selections and Excel rows. Confirmed zero
delivery dates stay visible. Checking the option restores the missing-report
dates; Punch review then offers **Report missing** for an isolated check.
The choice carries between review tabs; Clear filters and a fresh page turn it
off. Toggling clears bulk selection and is disabled during an import preview or
save. Daily ID usage, bulk attendance periods, saved decisions and payroll
calculations are unchanged; this is a display filter over existing evidence.

## Punch Excel and pickup evidence — 4 December 2026

Punch · no deliveries now has the same selected-date and filtered Excel download,
upload, editable preview and atomic confirmation as Deliveries · no punch. Its
dated ID dropdown includes DropX ID, name and provider ID. Worked using another ID
allocates all remaining work; partial shares, training and uploaded-total
adjustments stay in individual review. The README explains these choices. Templates
are bound to their month and review section, and stale versions/source allocations,
invalid metadata, locks and duplicate dates fail with an actionable reason.

Delivery, C-return and MFN counts are separate in the list, date evidence, picker
and workbook. Pickup-only work is visible on punch-gap days. The below-15 threshold
remains delivery-only; pickup counts never automatically change attendance. Whole-day
totals are deduplicated when a transferred associate appears under two stations.
The additive import function dispatches punch updates through the existing payroll
validator, preserving saved history, raw evidence and all payment locks.

## Clearance and preservation — 4 December 2026

Recommended order: punch without deliveries → deliveries without punches → remaining low-delivery days → Workforce Payouts for the same month. The compact numbered navigation permits any order. Each associate/date has one saved decision across the three checks; transfers cannot create a second pending decision. Final updates is the shared month-filtered history, including days whose punches, delivery imports or pay setup changed later. Amend at the original review station and retain existing payment/month locks.

Full reallocation with confirmed owner absence clears related pending rows. Partial source allocations and unfinished training/owner checks remain pending. Allocation reconciliation uses the entire day's evidence across report stations, checking remaining quantity per source. No original evidence or saved review is rewritten by this reconciliation.

All queues load compact publication metadata and use the saved payroll station when it differs from the reporting station. Live calculation, unpublished payout, pending/failed refresh and unavailable status are separate states. A committed save stays successful if publication refresh fails; an uncertain network response is never automatically resubmitted. Missing source or shared-decision reads produce a retryable error, not an empty queue. Outside-location decision summaries exclude notes, reviewer identity and share details.

Production read-only reconciliation on 4 December: 344 November decisions for 39 associates. All 136 confirmed-work days have the expected payroll attendance fact; none of 194 absent days has a present payroll fact. All 14 another-ID allocations, covering 301 deliveries, match recipient payroll facts. These associates have no November worksheet publications, so no stale published snapshot required rebuilding. Existing decisions and their history remain intact; users do not need to enter them again.

Regression coverage includes transactional SQL guards, actual loader tests across all three scopes, 60 fresh-queue combinations, source/read failures, cross-station history, late punches, partial allocations, publication station/freshness, committed-save refresh failures and lost-response handling. Run `test:worked-id-review`, `verify:adhoc-da`, `test:workforce-payout-summary`, `test:workforce-payout-bank` and `test:salary-hold`.

Worked ID review has three queues with the same month, station, People manager and region filters: punch without deliveries, deliveries without punches, and low deliveries (1–14 for the entire associate/date). A single biometric punch at any station excludes a no-punch case. Low volume is evidence for review, never an automatic absence or automatic paid day.

The mapped person is the default. Confirming actual work creates one payroll attendance fact, without creating biometric events or invented punch times. Existing attendance on that date is replaced in the payout projection, not added to it. Raw records remain unchanged. Confirmed attendance uses the person's own dated fixed terms. Ambiguous dated payment stations, mapping locks, payroll approval, bank files and paid periods block changes.

“Confirm / change actual worker” offers people with dated fixed terms in the report station and permitted linked parent/XPT. It shows existing punches and own-ID deliveries. If somebody else worked, the reviewer must also say whether the mapped owner worked. Reallocation consumes only remaining source quantities and retains existing allocations to the recipient. Marking the owner absent requires all their work to be resolved. Shared work preserves the owner's attendance decision; it does not silently grant attendance to that owner.

An ID mapped at X but reported at Y on a particular date is selectable from Y. Identity resolution uses the dated provider ID, provider and a unique owner. The original permanent mapping is retained. Allocated production is projected at the actual worker's payment station. Confirming the original owner from Y can use a unique dated pay station at X; concurrent ambiguous terms require correction first.

Both directions write the same review/share ledger. Fully reassigned work with the owner confirmed absent disappears from the reverse pending queue. Partial allocations remain visible. Final updates retain the decision, updater, time and publication refresh status; reopening remains subject to the selected work month's locks. Bulk save is atomic, and uncertain network responses are never retried automatically.

Buddy training retains registration-month eligibility, the two-day maximum, buddy delivery/punch evidence and separate CM/AOM approval. Up to 14 own-ID deliveries can be reviewed as training; pending requests are not paid. A count of 15 or more routes to actual-work review. Hourly pay still requires real worked-time evidence.

The provider window shows a month trend and daily deliveries across permitted stations, with station breakdowns, dated mappings and payment terms. No report is shown as a dash, not zero. A one-delivery station fragment plus 39 deliveries elsewhere is a 40-delivery day, not an absence candidate.

Validation: PGlite tests cover no-punch confirmation, late attendance deduplication, absence/production exclusion, own plus borrowed deliveries, X-to-Y reporting, parent/XPT assignment, source conservation, concurrent/stale saves, training, paid/month locks and reopening. Production read checks on 3 December 2026 verified KDJE/JGBA reporting mismatch, a KTUO 10-delivery/two-punch day, an NLRE 109-delivery/no-punch day, and existing PEUA/TIRC allocations of 13, 15 and 43 deliveries remaining payable exactly once. No real attendance or pay decision was submitted for testing.

The provider window also shows actual biometric events for the dated mapped worker: count, times and permitted station names. Events outside location access contribute a presence count without exposing their details. Compact multi-select date, station, biometric and delivery-band filters combine locally with search. Missing report, zero deliveries and no punch are separate states.

Both mismatch queues support a common decision across selected dates and individual date decisions. Multi-date actual-worker assignment checks eligibility on every selected day, defaults to the mapped owner, and saves the entire selection in one transaction. Mixed workers or stations can be handled per day. One stale version, lock or failed source check rolls back the whole batch.

Loading reuses selected-station evidence, checks only remaining stations, bounds parallel reads and reads current month allocations once. A failed source query is an error, never an empty successful result. Superseded browser requests are cancelled, and periodic refresh pauses while loading or editing.

Deliveries without punches now supports selection across associates and dates, plus an Excel roundtrip. Download follows current filters or selected rows and includes identities, raw evidence, effective payment terms and saved history. Orange columns have decision, dated worker and owner-worked dropdowns plus the verification note. Blank decisions are skipped. Upload refreshes evidence and rejects stale review versions. Preview uses the real transaction validator with rollback; confirm applies up to 200 day updates atomically. Locks, scope, version checks, source conservation and publication refresh remain enforced. No writes are automatically retried. Mixed partial/shared quantities stay in the individual review.

## Fresh monthly reads and mapped default — 3 December 2026

The review uses service-role-only `worked_id_read_snapshot` and
`worked_id_outside_evidence` to fetch the same raw monthly evidence in two reads,
rather than paging biometric/report rows over hundreds of HTTP requests. Both
functions are read-only, bounded at 100,000 rows per source, and fail visibly on
incomplete evidence. Endpoint location authorization and output redaction remain
unchanged. Cross-station punches use the same identity aliases and biometric-only
rule; no attendance or payout decision is cached. Approval routing is memoized
only within a single request. Test: `node scripts/test-worked-id-snapshot.mjs`.

The common decision panel shows mapped provider IDs/names for confirmed work.
Alternative ID and owner-worked inputs appear only for another-ID decisions;
the alternative selection remains visible after choosing it.


Punch review now offers Other - Mark Present with required remarks. It saves an
audited attendance confirmation with the Other - Mark Present prefix, uses the
associate's dated payment terms and retains the existing monthly attendance
adjustment choice so an already included day is never added twice. It creates
no punches or shipment counts. Alternative worked IDs include reports from all
permitted locations; the report station is shown and forms part of the picker
identity. Saves recheck access to every source location, date, source counts,
dated owner, recipient terms and payment locks. Raw reports stay at their source
station; only allocated production projects to the recipient station.
Migration: 20261204102821_worked_id_cross_location_other_present.sql.
