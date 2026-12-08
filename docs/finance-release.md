# Finance deployment

## Partial People salary bank files — 7 December 2026

Person-level bank/name errors and overlapping payroll instructions exclude only
that person. Eligible people at the same location can be approved and downloaded.
The issuer uses the same per-person preview and verifies its final count/amount;
combined downloads bind an eligibility fingerprint as well as salary hash and
version. Existing company/location permissions, independent Finance approval,
loss clearance, processing locks and operation replay remain enforced.

The list separates ready, correction, processing, paid in full, held and no-balance
counts. Review people exposes masked bank details, paid/unpaid amounts and next
steps with search and dependent status options. Processing/held/correction locations
stay visible. Fixing bank details still requires People resubmission and Finance
review; the next file contains only newly eligible unpaid people.

Apply only `20261207122516_people_payroll_partial_bank_files.sql` before this
Finance app release. Old clients must refresh: combined downloads now require
`eligibilityHash`. The migration replaces four service-only functions, retains
their ACLs and does not rewrite approvals, salary amounts or bank history.
Tests: `scripts/test-people-payroll-bulk.mjs` (real SQL, applied twice, actual XLSX,
correction cycle, unchanged prior instructions and replay), `scripts/test-people-payroll-api.mjs`,
`src/lib/people-payroll-finance.test.mjs`, and Finance portal checks.

## Full-product release — 30 October 2026

The Finance release branch is `fix/fin-full-dashboard-20261030`. It combines
the verified full Finance product at `964241ae` with the bank reconciliation,
payment status and durable refresh changes from `9d6e65f9`. The latter release
was based on Dashboard/main and omitted Finance's P&L, books and treasury modules.
Do not deploy a main-only checkout to Finance.

Use `pnpm run build:finance`. The Finance Vercel project's build command must
start with `node scripts/verify-finance-release.mjs`; missing product routes,
navigation or bank handlers block the build. Stage production with domains
unassigned, check the Finance route manifest and exact GitHub SHA, then promote.
Keep the project linked to `prj_jGPCmnK52mKT2ejawPeKmwxgf1tL` only.

Finance retains its audited cost-accrual engine, including seller payouts,
recorded working minutes, production estimates and source evidence. Shared
payment/payroll eligibility and bank finalization keep the current production
implementation. This branch is a Finance release, not an OpsPulse/Dashboard
release. No database migration or replay of bank payments is required.

The Finance cost loader, engine, evidence and types are now in
`src/lib/finance/cost-*.ts`. OpsPulse keeps its current CPS implementation;
Finance must not import its shipment-only CPS engine as a full P&L cost source.

Release checks cover the complete Finance product, asset editing, accounting,
treasury, provisional and final P&L, bank batches, replay safety and payment
authorization. Confirm the deployed navigation, source-backed reports and bank
upload dialog in the authenticated browser after promotion.

## Rental agreement documents

Rent Master has Upload agreement / View agreement for each rent row. The same-page
viewer supports PDF/JPG/PNG (up to 4 MB), download, replacement and the most recent
50 immutable document versions. Save a new rent record before attaching a document.
Existing rent edits retain attachments. File replacements never change rent amounts.

Apply `supabase/migrations/20260911060916_finance_rental_documents.sql` before the
matching app deployment. The private bucket has no browser policies. Finance host,
page access, company and current allocation scope are checked on every file request;
uploads require Finance rent edit permission and deny read-only previews. MIME,
extension, magic bytes and size are validated. Download/preview uses a two-minute
signed URL after authorization; no public file URL is persisted. Replacements use
new object keys and an atomic, stale-write-protected RPC, retaining old files and
the existing rent audit. Uncertain commits never delete possibly linked objects.

Checks: `node --test src/lib/finance/rental-document.test.mjs` plus the existing
Finance portal/business tests. `scripts/finance/verify-rental-documents.sql` runs
database assertions inside a transaction and rolls back every test record.

Finance runs at `https://fin.dropxlogistics.com` in its own Vercel project:

- Project: `dropx-finance`
- Project ID: `prj_jGPCmnK52mKT2ejawPeKmwxgf1tL`
- Team: `team_ZUaGKibleXjm8sndcWNy8BM1`
- Source branch: `fix/finance-portal-20260909`

The source branch is intentionally separate from `main`. Do not merge or deploy
this Finance release to the main Dashboard, OpsPulse, People, Recruit or Connect
projects. The existing Dashboard restore is intentional and must be preserved.

Commit and push Finance changes first. Verify the exact pushed commit, run the
repository checks and `node --test src/lib/finance/portal.test.mjs`, and deploy
only the clean checkout linked to `dropx-finance`. Inspect the deployment's
project ID and Finance routes before assigning the Finance domain.

The Finance project has no inherited operations/HR background schedules. It
uses the existing Supabase database and existing company, role and location
permissions. Environment variables required for this restoration:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` (server only)
- `NEXT_PUBLIC_APP_URL=https://fin.dropxlogistics.com`

After release, verify both domains: Finance must serve the new Finance
deployment; `dashboard.dropxlogistics.com` must keep its prior deployment.

## Pricing and Business Performance

Finance navigation now exposes Master → Pricing Master and Business Performance
→ Revenue & Billing / Profit & Loss. The two report tabs preserve all filters.
These routes are Finance-host only. New permission codes are finance_pricing,
finance_revenue and finance_pnl; add/edit rights and read-only previews are checked
again in the server action. Every query is company scoped and restricted users
can access only their assigned station codes. Downloads use the same loader.

Apply `scripts/finance/pricing_business_v1.sql` once to create the append-only
pricing table, atomic revision writer and monthly aggregate reader. The new
objects deny anon/authenticated access; only the authorized server can call them.
The migration adds Finance page permissions to existing Finance memberships only.
Existing operational tables are read, never changed.

The original Amazon MG CSV is for August 2026 (user confirmed). Preserve its exact
decimals, unspecified fields, source filename and SHA-256. Generate a validated
SQL import with `scripts/finance/prepare-mg-import.mjs`; do not commit private source
files or database credentials. Re-importing an existing month/station is rejected.
Use Edit for corrections and Copy to month for a new effective month. Prior
revisions remain available, and stale concurrent edits fail atomically.

Amazon rate cards remain effective from their effective month until a later card
replaces them. Amazon MTD revenue is the sum of daily MG plus the configured
monthly fee accrual, daily positive excess delivery and C-return volume ×
variable_slab, and MFN count × mfn_rate. MG payout, monthly fee and MG volume use
the actual calendar month (including leap years). Excess is computed independently
per day, with no shortfall carry-forward, and fractional thresholds are preserved.
Component totals use cumulative paise rounding, so displayed daily revenue sums
exactly to MTD. Missing shipment days still accrue MG but variable earnings remain
pending; a missing report never proves zero shipments.

Amazon MG/variable delivery quantity uses cps_shipment_daily.amazon_delivery;
SWA has separate pricing and is excluded. The total-delivery count remains visible
alongside Amazon and SWA quantities. SMD already sits inside the Amazon count and
is not charged a second time. The IHS 15% denominator/boundary
and separate SMD settlement rule were requested from the user and remain pending.
Daily reports expose their actual quantities and pricing for review, but do not guess
additional earnings. Shortfall recovery, fees and tax are not included. Flipkart
retains configured cumulative monthly slabs; daily amounts are changes in that total.

Apply scripts/finance/business_daily_v2.sql, business_daily_v3.sql,
business_daily_v4.sql and the latest Supabase Finance migration for the
service-only daily reader, batched audit lookup, separate Amazon/SWA quantities
and C-return billing volume.
Raw IHS/SMD audit data matches the current CPS source batch, station, date and
associate. Shipment-type duplicates use the first row, matching the existing capacity
reader; superseded imports are not added again. The monthly overview is the default.
Click its MTD total or an allocation revenue to open daily detail and a scoped CSV.

Amazon XPTs use their own monthly fixed payout, prorated by calendar days, plus
every Amazon delivery at their parent's latest Variable_Slab rate for that month.
They do not have an MG volume threshold. Apply scripts/finance/xpt_pricing_v1.sql
to seed blank August fixed payouts using existing active XPT-parent relationships.
KGQC inherits KGQA. A blank fixed payout is pending, never assumed zero; known
variable earnings remain visible. Pricing edits validate the canonical parent
again on the server. No operational station relationships are modified.

Selecting a parent includes its authorized XPT allocations by default; allocation
scope can limit it to the station only. Parent/XPT subtotals, daily detail and CSV
use the same leaf records; MTD does not count the subtotal again. Each XPT keeps its
own recorded expenses and P&L. An XPT-only user can load the linked parent's unit
rate for calculation, but not the parent's shipments, costs or business rows.

The invoice-coverage panel lists outstanding settlement inputs: SWA payment-type
counts and confirmed rates, rejects, surcharges, OBD/buyback incentives, deductions,
IHS/SMD rules and tax. Standard SWA and SWA consumables are different raw fields;
consumables must not be mistaken for COD. Inferred rates from invoice totals are
not activated as contract pricing. Missing DA expenses are flagged when recorded
deliveries are positive and DA cost is zero.

Reports aggregate existing cps_shipment_daily and cps_station_daily in SQL,
without row-limit truncation. The default is current month through today in
Kolkata; future reports are excluded. Costs use the existing source total once.
A station shared by multiple clients has no attributable client P&L until an
allocation basis is supplied. Missing pricing, quantities, costs and partial day
coverage are visible. Comparable P&L covers only allocations with both revenue
and cost. It excludes unrecorded expenses, overhead and taxes. Reports refresh
every 60 seconds while visible and offer filtered CSV downloads.

Validation: finance portal and business tests cover precision, date limits, slab
boundaries, nulls, coverage, shared costs, company/location access, write rights,
preview denial, atomic-batch inputs, export filters and navigation isolation.
XPT tests cover blank/fixed payouts, parent-rate inheritance and revisions,
separate SWA quantities, combined totals, scoped daily detail and forged parents.

## Ad hoc payout review — 7 December 2026

Release branch: `fix/finance-adhoc-review-20261207`, based on the live Finance release `1793b492f06aaa43e1b09269db293e97a20b6f8b`. Deploy this Finance checkout, not main.

Finance has a filtered ad hoc payout review register, blank-decision Excel upload/download, and payment tracking with current DA treatment. Only active Finance Accounts/Finance Manager memberships and the company owner allowlisted in the access helper may change treatment. Other viewers are read-only. Decisions are previewed, explicitly confirmed and audited; payment-processing, mapping locks and settled payroll block changes. The shared database migration `20261207084255_finance_adhoc_payout_review.sql` was applied from main. The existing expense/bank record and original delivery choice are preserved.

The Finance payout reader respects the finance override, full-day versus base-only treatment, linked station snapshots, and independent replacement-driver/Worked ID absences. Existing Finance P&L, treasury and payroll screens are retained. `test:adhoc-finance-review` verifies these semantics and is part of the release gate.

## Driver absence exceptions

The dashboard's Exceptions view (`/payments/absence-exceptions`) reads current
replacement-driver absences, dated mappings, actual attendance and provider activity.
Open cases default to all months; region, cluster, station, work month, DA and reason
filters share the complete scoped dataset. Text mismatches and provider activity are
review signals, never proof of who worked. No automated absence correction occurs.

Apply `20261208080723_adhoc_driver_nil_station_absence.sql` and
`20261208082418_finance_driver_absence_exceptions.sql` before deploying the viewer.
They are already installed on the shared database. The service-only writer uses the
existing absence ledger, preserves the paid replacement request, checks changed
evidence and payment locks, and queues normal unpaid-payout refresh after a confirmed
removal. Retain/remove requires a named station confirmation and a reason; previews
write nothing. Finance Accounts, Finance Manager and the explicit owner must have
access to every affected station. An unresolved identity needs station confirmation,
not a guessed replacement person. Reviewed cases reopen when relevant evidence changes.

Tests: `pnpm run test:finance-driver-exceptions` (real PGlite transitions, repeat
migration, scoped APIs, stale previews, locks, punches and dependent filters).
