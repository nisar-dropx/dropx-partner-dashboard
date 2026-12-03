# Challan payment and recovery

Fleet records payment of the fine, including payment date, payer and receipt reference. It reads staff recovery totals from the same challan ledger as OpsPulse. A fine paid by the company does not close staff recovery, and staff recovery does not mark the fine paid.

OpsPulse lists approved recovery cases and new challans awaiting Fleet approval. Each available document opens through a private, station-scoped proxy in a dialog or a new tab. Associate selection searches names, IDs, designations and stations. The picker includes the recovery locations set in Fleet and their existing base/XPT station families.

Incident station is resolved from dated vehicle placement, mapping history, or a confirmed day assignment using an exclusive end date. Missing history is labelled unavailable rather than inferred from the current vehicle master. Incident-date DA assignments/default mappings are informational only and never populate the responsible-person selection.

Fleet editors may change/add recovery locations with a reason. This changes case visibility and the eligible directory, retaining the incident context, existing deductions and audit history. Payment recording and location changes use optimistic concurrency checks. Repeating recovery approval cannot rewrite an existing case's month or amount.

Recovery totals distinguish assigned amounts, draft payroll and applied deductions, using the existing payroll recovery-key functions. Bank-deposit verification remains separate. Both payroll assignment and replacing an assignment with a bank deposit respect per-person/month processing locks and preserve posted lines.

Validation: isolated PostgreSQL fixture applies the migration twice and exercises transfer boundaries, missing history, company isolation, payment/recovery independence, partial recovery, scope changes, audits, repeat approval and processing/posted-payroll guards. Existing bank-deposit and filter tests remain applicable. Targeted TypeScript checks cover both products.

The shared migration is owned by the OpsPulse release. Fleet's specialised Git branch must be deployed to the Fleet project only. OpsPulse delegates each authorised document request to Fleet using a server-only, one-minute signature bound to the company and challan. Fleet retains its private Google OAuth reader. No Drive sharing permissions are changed.

Original PDF correction: camera evidence is not a challan print. All 31 existing attachments were JPEGs, with no original PDF stored. Official PDFs now have separate private Drive references, populated only when Fleet explicitly attaches the unchanged government-issued PDF and confirms its challan number. File type/signature and size are checked, attachment changes are audited with optimistic version protection, and evidence/payment/recovery data are preserved. OpsPulse shows the original PDF only when this reference exists; it never falls back to the camera photo. Parivahan's separate Download Challan Print flow requires human confirmation for CAPTCHA; no automated CAPTCHA or OTP bypass is added.
