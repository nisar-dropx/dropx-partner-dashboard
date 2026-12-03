# Vendor service payments

Vendors → Van vendors reads VNV vehicles from Fleet automatically. Owned vans and ODCD vehicles are excluded. Complete the Fleet vendor contact details, select **Set up contract**, and choose a verified beneficiary, payment head, rate and attendance method. Fleet remains the source for the vehicle, station and vendor link. The existing vendor register supports additional agency vendors.

Each service agreement supports fixed-period, daily, hourly or per-visit billing. A security agency agreement can include a separately priced housekeeping hourly line on the same invoice. Manual service entries support a date range, units per day and an evidence note. Biometric records are station-matched; missing records need a reviewed correction, including explicit zero-service days. Fixed monthly vans do not lose rent merely because punches are missing. Partial final periods are prorated.

## Review and Finance handoff

1. Generate the closed service statement.
2. Review automatically matched ad hoc deployments by van, station and date. **Confirm absence deduction**, **Exclude from deduction**, or **Flag source mismatch**, with a reason. Only matched `vendor_absent` requests qualify for automatic day deductions. Multiple replacements on one day count once. Extra-capacity and breakdown requests require classification; they do not automatically deduct leave rent.
3. Record service units or corrections and **Refresh calculation**. Confirm every unresolved source check, then **Confirm service & deductions**.
4. Upload the invoice, enter its total, tax and withholding, and **Match invoice & submit to Finance**. Invoice total must equal the reviewed service amount plus declared tax. Tax/withholding are supplied from the reviewed invoice; no statutory rates are inferred.
5. Finance follows the configured payment-head approval and bank processing workflow. Every bank-file export rechecks the source fingerprint and verified beneficiary through the shared database guard.

If a submitted request must change, Finance first cancels, rejects or returns it. **Reopen for correction** is available only before any bank processing or payment exposure. The old request/document remains in history, while the statement is reviewed and submitted again. Once a bank file has been started, Finance must reconcile the exposure; the system cannot silently replace it.

## Financial controls

- Tenant and station authorization is checked on every vendor mutation, including profile linking, service corrections and ad hoc decisions.
- Overlapping active vehicle/service contracts are rejected. Billed contract terms cannot be rewritten.
- Statement creation and next-period advancement are atomic; stale browser versions cannot overwrite a calculation.
- Changed attendance, service units, rates or replacement evidence invalidates clearance.
- Duplicate invoice numbers per vendor/financial year and identical invoice documents per vendor are rejected in the database.
- Invoice insertion, cycle linkage and supporting document registration commit with the payment request.
- Direct amount edits on vendor payment requests are blocked; corrections go through the statement.
- Outstanding and bank-processing balances remain distinct from confirmed paid amounts.
- Approved service costs are allocated to actual service dates, including separate combined-invoice lines. Matching Fleet rent is excluded to prevent double counting. Tax and withholding do not distort the service expense.
- Audit records retain service corrections, validation reasons and statement snapshots. Public/anonymous clients cannot invoke the vendor RPCs or read the new tables.

Invoice intake in this release is manual upload. No email mailbox, vendor bank transfer, production contract or invoice is created by deployment. A verified bank beneficiary and Finance approval routing must be configured before a contract can submit a payment.

Migration: `20261203094415_vendor_fleet_statement_review.sql`, applied individually to the shared Supabase project. The local CLI-created migration was renamed to the applied server version to keep history aligned. No blanket migration push.

Validation: `node scripts/test-vendor-statements.cjs`; `node scripts/test-vendor-statement-migration.mjs`; existing vendor billing tests; TypeScript checks; production read-only report parity and Fleet source queries.
