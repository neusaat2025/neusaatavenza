# Sales Targets Excel bulk upload

Open **Insights → Sales Targets → Plan → Bulk upload** with Full access to the
Targets module. Save outstanding grid edits first. Choose the cadence/period on
the page before opening Bulk upload.

1. Download the Excel template from this dialog. It contains the current visible
   active reps, their territory/reporting manager, rep IDs and saved targets.
2. Edit only the blue **Target (INR)** cells. Use numeric values between 0 and
   1,000,000,000, with at most two decimal places. Zero is valid; blank cells,
   formulas, dates and numeric strings are not. Paste **values only** to retain
   validation. Keep all rows in their original order, including unchanged targets.
3. Upload the completed `.xlsx` and choose **Validate & import all rows**.
   Successful rows, failed rows and valid-but-withheld rows are reported separately.
   Each row error identifies its Excel row, rep, column and corrective reason.
   File-level errors appear as `File`. No valid rows are saved if any check fails.

## Template validity

- Templates are specific to Sales Targets, their tenant, downloading account,
  period, schema version and downloaded roster. They expire after seven days.
- Only target values may change. Headers, instructions, roster/order, IDs, sheet
  structure and numeric validation must remain intact. Ordinary formatting changes
  by Excel are not used as proof of tampering. Cell protection is an editing aid,
  not an authorisation boundary.
- Validation is compared by its effective settings, including XLSX defaults.
  Saving a valid workbook with the default `stop` error style or `between`
  operator omitted does not count as tampering. Removed rules, disabled error
  alerts, warning-only rules and changed numeric bounds are still rejected.
- A signed, hidden manifest authenticates the server-issued template, including
  reference fields and baseline target versions. Copying the signature into a
  different workbook cannot authorise different reps, periods or tenants.
- The API rechecks current permissions, account activity, available periods,
  planning settings, reps, reporting/territory mappings and target versions.
  Changed settings/rosters/targets require a fresh download. A successfully
  imported template becomes stale; download again for another import.
- Limits: one file, 5 MB compressed, 16 MB inflated, 2,000 rep rows. Only XLSX;
  CSV, XLS, XLSM, macros, embedded objects and external workbook links are rejected.
  Templates above the row limit are refused, never silently truncated.

## API and deployment

- `GET /api/v1/sales-targets/template?periodType=monthly&periodKey=2026-09`
- `POST /api/v1/sales-targets/bulk-upload?periodType=monthly&periodKey=2026-09`
  with multipart field `file`.
- Validation failure: HTTP 422 with `error` and `summary`; stale data or concurrent
  writes: HTTP 409. Permission failure: HTTP 403. Invalid multipart/size requests
  return an explicit error. Success: HTTP 200 with `summary`.
- Uploads use a PostgreSQL **Serializable** transaction. Validation and every
  upsert share that transaction; conflicting writes roll back the entire import.
  The existing grid's save contract is unchanged.
- Deploy API and web together. No migration or new environment variable is needed.
  The existing API `JWT_SECRET` signs templates with a feature-specific context.
  Missing secrets fail closed. Rotating the secret invalidates older templates.
- If connectivity fails after submission, refresh the board before retrying:
  the server may already have committed. Version checks reject a stale replay.

## Verification

Workbook tests exercise real ExcelJS XLSX generation/readback, validation rules,
tampered cells/metadata, other accounts/periods, invalid amounts and stale options.
Service tests cover authorisation, scoped snapshots, transactional all-or-nothing
control flow and conflicts using a mocked database. Route tests exercise actual
Fastify multipart handling. Playwright covers download, upload summaries, dirty
grid protection and narrow/dark layout with mocked API responses.

Before rollout, smoke-test a download/edit/save/upload using the organisation's
Excel version and a staging PostgreSQL database, including simultaneous edits.
