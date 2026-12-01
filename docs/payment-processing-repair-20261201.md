# Finance and Dashboard payment processing repair — 1 December 2026

The processing queue previously accepted approval labels even when the underlying
request was still pending. Bank export correctly rejected those requests, and the
GET form navigated to raw JSON. Processed rows were also selectable.

Queue readiness now uses the same state predicate as processing authorization.
Only authorized bank transfers with a remaining balance can be selected. Download
runs through POST with an inline error, refresh and a double-submit guard. Selected
rows are fetched in batches of 100; every row must pass before the atomic bank
export transaction runs. Paid balances, beneficiary checks and approvals remain
unchanged. No production payment is processed as a test.

OAuth verifier cookie keys are separated by initiating host without changing the
shared session cookie. Finance uses an explicit response-cookie Google handoff;
foreign Ops cookies cannot switch its storage namespace. The existing Ops-to-
Dashboard exchange retains its legacy verifier fallback. Finance callbacks ignore
Ops return markers and show a useful retry message instead of SDK internals.

Regression coverage: mixed pending/approved selections, partial balance export,
paid rows, scope/role denial, 1,001 selected rows, cross-host OAuth storage, Ops
handoff, Finance portal routing and existing release checks.
