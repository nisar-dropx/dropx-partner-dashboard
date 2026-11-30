# Physical Shipment Audit

Operations > Physical Shipment Audit (/physical-audit), using existing station-audit access and location scope.

Start captures all supported Amazon custody statuses without EDD, ageing or dwell limits, then verifies every candidate against current package summaries. Incomplete, missing, stale or truncated responses cannot create an audit. Current station and source timestamps are verified. Customer returns not collected and departures to FC are excluded; unclosed customer routes and unclassified source states block start and closure.

Pause physical movements and close route returns before counting. The source is a multi-request capture, not an atomic Amazon snapshot. The final recheck adds new arrivals but never removes original expected shipments. Changes to out-on-road cannot shrink missing counts. Source errors never become zero shipments.

USB/Bluetooth keyboard-wedge scanners require an Enter suffix. Trusted-event and timing guards reject ordinary typing and paste; they are not hardware attestation and cannot prevent scripted keyboard emulation. Validate the actual scanner timing on-site. Scan events record the authenticated auditor, server time and device identifier. Offline retries retain event UUIDs and cannot double-count. Only the creating auditor can write; others with station access can inspect.

Unreadable-label photos are private JPEG/PNG evidence, capped at 3 MB each. They never clear an unidentified shipment. All closure discrepancies remain recorded. CSV exports support reconciliation; source-provided customer/content/history is fetched only when a shipment is expanded. Missing monetary values stay unknown.

Database: additive ops_physical_audits + ops_physical_audit_events, RLS, server-only grants, append-only event RPC with row locking, creator fencing and versioned closure. No payroll, payouts, losses, Amazon shipment statuses or messages are mutated.

Validation: focused policy/source regressions; production database transactional rollback checks for idempotency, duplicate scans, owner rejection, stale closure and closed-session writes; private storage/grants; local UI filters/details/photo form; live read-only Amazon census at TLPB and QLDA. Physical scanner hardware and a real counted station audit require on-site use.
