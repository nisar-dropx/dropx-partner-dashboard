# Delivery and attendance review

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
