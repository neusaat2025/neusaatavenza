# Avenza–HRMS payroll integration — implementation status

For administrator setup, troubleshooting, shadow testing and controlled production activation, use the [Avenza-HRMS production runbook](./avenza-hrms-production-runbook.md).

Status: **financial allocation, corrections, settlement reconciliation and employee notifications implemented; controlled-pilot activation still required**.
The approved plan covers three contributions: attendance, verified mileage and
approved additional expenses. This document tracks the work honestly; a source
receipt is not attendance approval, payroll allocation or payment.

## Financial completion stage (16 September 2026)

- HRMS migration `054_avenza_payments.sql` adds source identities, signed variable
  payments, allocation/audit history and acknowledged settlement events. Avenza
  migration `20260916150000_payroll_settlement` adds financial projections and
  durable inbound-event history. Apply these alongside the earlier migrations.
- Verified mileage uses effective-dated grade rates and PostgreSQL decimal
  arithmetic. Additional expenses use their individually approved amounts and
  do not require attendance eligibility. Components must be active, non-recurring
  variable earnings; Basic/HRA and recurring employee CTC are rejected.
- HR must explicitly configure income-tax, PF, ESI and professional-tax treatment
  for each mapping. There is no assumed tax exemption. Variable earnings are
  added after fixed-salary proration, without changing fixed CTC or annualizing
  a one-time reimbursement twelve times. Existing statutory calculators remain
  authoritative; payroll administrators must verify their configured rules.
- Payroll generation, regeneration and single/bulk status changes share employee
  locks and source fingerprints. Each source is allocated once. Changed sources,
  components or cycle boundaries invalidate stale open payroll. Approved/paid
  payroll stays unchanged; explicit finance decisions create signed adjustments
  in a later open cycle, with reasons and no self-resolution.
- Finance can release held contributions, reassign open allocations, reverse
  contributions and record an exact, referenced outside-payroll expense payment.
  External settlement is blocked after payroll payment approval. Corrections
  cannot silently change the original component/statutory treatment; those cases
  stay held for finance to reconcile the mapping first.
- Employees can submit an **amount correction** from web/mobile payment history.
  It creates a pending expense revision routed to the reporting manager. Original
  approved snapshots/payment history survive; reapproval is mandatory, followed
  by HRMS finance review. Calculated combined travel allowances and unresolved
  legacy settlements cannot be overridden through this action.
- HRMS exposes connection-scoped `GET .../events` and `POST .../events/ack` under
  `avenza:reconciliation`. Avenza commits history, projections and notifications
  before acknowledging. Older/out-of-order events cannot regress the current
  source state. Lost acknowledgements and earlier failures retry on later ticks.
- Included, paid, externally settled, correction-held and moved/cancelled
  allocation events target the employee through web alerts, the mobile inbox and
  retryable FCM. One stable event ID deduplicates retries. Routine submission and
  receipt acceptance do not send an employee payment notification.
- HRMS: **Attendance Integration → Avenza → Mileage and expense payment ledger**
  (Full Payroll access), plus payslip source drill-down. Avenza: **Field → My
  Payroll Payments**, also linked from Expenses/Travel & Attendance in Flutter.
  Employee APIs are tenant/employee/module scoped; notification links open the
  exact authorized record.

### Activation (not performed by this implementation)

Keep both posting flags off until the pilot is reconciled. For an approved live
pilot, set HRMS `AVENZA_PAYROLL_POSTING_ENABLED=true` and Avenza API/worker
`HRMS_PAYROLL_SYNC_ENABLED=true`; configure the HRMS connection as live and import
that configuration into Avenza. A selected attendance shift, enrollment, effective
grade/rates, category/component mappings and explicit statutory treatment are
required. Missing policy/data produces holds, never zero or automatic payment.
The optional `HRMS_PAYROLL_SHADOW_SYNC_ENABLED=true` sends shadow evidence only.
No bank-transfer execution is introduced: HRMS **Mark Paid** is the settlement
signal. Neither application's `.env` nor configured database was changed here.

The sections below retain the earlier implementation-stage history; financial
capabilities above supersede those stages' original financial limitations.

### Financial-stage verification

- 202 focused Avenza API tests passed, covering approval permissions, correction
  submission, source scoping, retry/recovery, settlement deduplication and delivery.
- The complete HRMS Jest run passed 118 tests across eight suites in
  `Asia/Kolkata`, including real PostgreSQL allocation, regeneration, concurrent
  payment, signed adjustment, external settlement and source-coverage scenarios.
- Avenza's isolated PostgreSQL harness passed six scenarios using actual additive
  DDL, concurrent approval/correction, preserved paid revisions, concurrent
  settlement delivery, out-of-order recovery and durable notification creation.
- Flutter payment/history, correction, permission, failure/retry, deep-link and
  Travel & Attendance tests passed (43 distinct tests across the focused runs).
  Small-screen/dark/enlarged-text payment rendering is covered by widget tests.
- API/web and HRMS backend/frontend TypeScript checks passed. No production clone,
  real-device GPS/FCM delivery, browser visual acceptance or bank settlement was
  exercised. Those remain rollout checks, not claims inferred from unit tests.

## Implemented in this stage

- Additive Avenza migration for HRMS grade identity, expense approval revisions,
  verified-workday revisions, enrollment/connection records and a durable outbox.
  Historical expenses are not assigned approval evidence or a paid/unpaid state.
- Pure server travel verification with policy version, unrounded metres and
  exclusions. Defaults: accuracy 50 m, connected gap 180 s, automatic speed
  200 km/h, late evidence 72 h. Mocked/invalid evidence and checkout boundaries
  are not bridged. Stationary drift is suppressed.
- New `POST /field-days/:id/evidence` protocol binds each capture to its original
  segment (including offline start-mutation references), accepts captures inside
  closed check-ins and acknowledges individual sequences. Conflicting retries
  are rejected; raw evidence is never reconstructed from a simplified route.
  Legacy heartbeat endpoint remains available to older apps.
- Flutter stores segment identity inside each durable point payload, retains
  unacknowledged points on checkout, and retries previous sessions during sync.
  SQLite v13 records rejected evidence separately. Pending/failed evidence is
  included in sync counts and unresolved evidence is shown in Sync issues.
- Single and bulk expense approvals/rejections use a shared locked transaction.
  Approval history, immutable approved expense snapshot and enrolled outbox entry
  are atomic. Pending edits/escalations use state/version checks. Approval cannot
  overwrite a concurrent edit, and administrators cannot self-approve.
- Expense snapshots do not query tour-plan approval or attendance eligibility.
  Unknown categories, overlapping enrollment and travel/combined allowance claims
  are held; they are never silently default-mapped or double-reimbursed.
- Durable sender with per-source leases, hash-checked receipts, non-expiring
  retry eligibility, capped backoff, explicit transport holds, and daily scans
  of older approved revisions. Web administration alerts are idempotently keyed
  for delivery failures and recovery.
- Avenza worker tick every five minutes; daily reconciliation starts at/after
  03:00 in each configured connection timezone and catches up after a restart.
  It creates shadow travel calculations and retries older failed expenses.
- Raw evidence retention: enrolled workdays at least 90 days; calculated workdays
  with unresolved ledger holds are excluded from compaction.
- Web and Flutter **Field → Travel & Attendance** reports with month/date-range
  selection, verified distance and actual segment hours. They explicitly show
  pilot/review status. Tenant and self/team scope apply to API reads.
- HRMS additive migration `051_avenza_contributions.sql` and a scoped, API-key-bound
  receipt module. Expense and catalogue endpoints validate per row, serialize
  logical source identity, reject altered retries, enforce employee enrollment,
  check component eligibility and hold corrections. No existing attendance,
  employee CTC or payroll amounts are modified.

## Tour-plan revision stage

- Additive migration `20260915150000_approved_tour_plan_revisions` adds
  Meeting/Training/Travel and immutable approval snapshots. Leave/Holiday enum
  values remain for history. Existing approved plans are not silently converted
  into payroll-qualified evidence.
- New approvals atomically record the approved days, approver, revision, content
  hash and approval-step history. Snapshots survive deleting a revised draft.
  Operational visiting order and estimated kilometres are not financial evidence.
- Status changes use row locks and version checks. Saves cannot reopen a plan
  awaiting revision permission; deletion cannot release samples after a concurrent
  approval. Review actions recheck the active account and recorded holder, with
  admin resolution and no manual self-review. The existing top-of-hierarchy
  auto-approval-on-submission behavior is retained and revalidated.
- Web and Flutter offer Field, Office, Meeting, Training and Travel. Historical
  Leave/Holiday days remain visible/read-only; unchanged older-client round trips
  work, while new/edited leave entries receive an explicit HRMS guidance error.
  New dates are validated for the actual calendar date, month and uniqueness.
- Shadow workday calculations reference the exact approved snapshot and include
  current plan status/version in calculation identity. A plan change is detected
  on recalculation even without new GPS evidence. Drafts, submissions, revision
  requests/revising plans and legacy approvals without snapshots remain held.
  This is a plan-evidence gate, **not attendance approval or payable mileage**.

This stage does not yet send workday corrections/reversals to HRMS, import its
read-only leave/holiday calendar, or provide a dedicated approved-revision history
viewer. Approval history and snapshots are stored durably for those next steps.

## Non-field activity evidence stage

- Added owned, enrolled `POST /payroll-integration/workdays/:sessionId/confirm-activity`
  and web/Flutter completion dialogs in Travel & Attendance. Confirmation requires
  connectivity, a brief statement and an explicit acknowledgement; it is not an
  approval, HRMS Present attendance or a payment instruction.
- The statement is an immutable field-day event, tied to the exact approved
  revision and checked-in segment fingerprint. Identical retries return the same
  receipt. Altered retry content cannot overwrite the statement. A new plan
  revision or changed/resumed segment makes the old confirmation inapplicable.
- Check-in verification reads server-created start/resume proof with selfie and
  ownership references, coordinates, capture time and upload age. It does not
  trust the client-provided `verificationState` label. Valid delayed event evidence
  can qualify within 72 hours; the existing offline-start/selfie acceptance path
  still needs end-to-end auditing before enrollment is released.
- In this pilot, completion is offered after verified checkout of all segments.
  Open, auto-closed or inconsistent sessions remain reviewable, not automatically
  credited. The API revalidates even when a cached screen offers the action.
- Approved Office/Meeting/Training/Travel work can become **evidence eligible**
  after confirmation without visits or a kilometre minimum. Actual time remains
  actual time (e.g. two recorded hours are never rewritten as eight). HRMS shift
  credit and attendance conflict handling were added in the attendance stage below;
  financial allocation and settlement are still unimplemented.
- The subsequent field-evidence stage below replaces the temporary
  `visit_verification_pending` gate with qualified completed-visit evidence.

## Field evidence, receiver and recovery stage

- Qualified field visits use their original capture time inside an owned check-in,
  not the offline replay/receipt timestamp. Doctor, chemist, stockist and farm
  visits qualify without requiring a planned route stop. Missing integrity,
  invalid coordinates, mocked/stale/imprecise fixes, late evidence and unresolved
  flagged visits stay in review. A clearance cannot invent missing GPS evidence.
- Visit integrity now commits atomically with the completed visit. The existing
  best-effort notification path preserves that evidence and any later clearance.
  Check-in/checkout replay keys and replayed stop reads are ownership-scoped.
- Field calculations can become evidence-eligible with approved-plan proof,
  verified check-in, a qualified visit and at least 1,000 unrounded verified
  metres, with no blocking evidence issue. This is not HRMS Present attendance.
- Approved workday revisions enqueue a privacy-limited payload atomically. Its
  identity is HRMS employee ID plus date; raw GPS, client details and unrestricted
  receipt links are not exported. Unapproved/revising plans create no new payload.
- HRMS exposes the scoped `POST /api/integrations/avenza/workdays/batch` endpoint.
  It independently checks field/non-field evidence gates, enrollment, identity,
  revision and payload hash. Per-row failures do not abort unrelated records.
  Workday and expense receipts remain held in pilot mode; corrections retain
  history. Attendance credit, payroll allocation and settlement are still absent.
- Source preparation failures now have durable incidents even when the outbox
  could not be written. The worker isolates workdays/expense revisions, pages
  workdays by cursor and continues valid delivery after a preparation failure.
  An incomplete daily scan remains due on later ticks; older failures are never
  discarded. Configuration authentication/identity/URL holds also retry after
  settings are corrected. Source validation is never waived by a transport retry.
- Preparation alerts/recovery alerts deduplicate each incident generation.
  Expected pilot/business-review receipts do not masquerade as technical outages.
  These remain web alerts; durable mobile inbox/FCM delivery is still a release gate.
- Web and Flutter Travel & Attendance have an explicit **Refresh evidence** action,
  including today's enrolled work, with scope checks, bounds and failure summary.
  Previous snapshots remain labelled when recalculation fails. Automatic refresh
  after all relevant events and background mobile synchronization is still pending.
- **Settings → Integrations → Payroll delivery & reconciliation** exposes paged
  source incidents, delivery/receipt states, and audited transport retry with a
  mandatory reason. Administrator role and Full integration permission are required.

New Avenza migration: `20260915170000_payroll_preparation_incidents`. Apply all
three additive migrations before running this code. No production changes were made.

## Configuration and durable notification stage (16 September)

- HRMS Attendance Integration now has an **Avenza** tab and JWT/Full-access
  administration endpoints. Administrators can bind an explicitly scoped API key,
  select a timezone/credit shift, enroll salaried employees for explicit periods,
  record grade history and decimal kilometre rates, and map mileage/categories
  to eligible components with documented payroll-treatment confirmation.
- Every configuration mutation records actor, reason and before/after values.
  Connection saves use version checks. Connection/employee locks reject overlapping
  enrollment (including different connections), grade periods and rates. Rates and
  history use explicit end dates and cannot be silently edited or backfilled.
  Grade-history maintenance is currently an explicit administration action, not
  automatically tied to future employee-profile grade changes.
- The API Keys UI offers an Avenza-purpose key with four explicit scopes. Existing
  biometric-key defaults remain unchanged. No existing key is widened automatically.
- Avenza Settings → Integrations → Payroll integration can import the HRMS-owned
  configuration using the selected connection identity. Employee matching uses
  stable HRMS IDs. Missing mappings, overlaps, altered historical enrollment and
  incompatible settings reject the entire import. This is an explicit admin pull;
  automatic settings refresh and effective-period corrections remain future work.
- Expense approval/rejection now atomically records the submitter's durable mobile
  inbox event and web alert. Approval messaging explicitly says it is not payment.
  Technical failure/recovery alerts target eligible integration administrators only.
  A shared event ID reaches FCM via the existing notification worker, with retry,
  preference handling, recipient reauthorization and partial-device-failure recovery.
- Web alerts route to Expenses or integration reconciliation. Mobile technical
  alerts open a permission-checked, paginated read-only reconciliation screen.
  Expense links currently open the Expenses list, not a dedicated claim detail.
  Delivery recovery is recorded even when a valid receipt still has a pilot/review
  hold; a notified recovery no longer starves later rows in the scan.
- New migrations: Avenza `20260916110000_payroll_configuration_mirror` and
  `20260916120000_payroll_notification_events`; HRMS `052_avenza_configuration.sql`.
  Neither payroll amounts nor canonical attendance are changed by this stage.

## Attendance reconciliation and payroll safeguards (16 September)

- HRMS migration `053_avenza_attendance_reconciliation.sql` adds separate daily
  outcomes, immutable review snapshots, decision audit records, and the attendance
  snapshot used by payroll generation. It does not backfill old records.
- All existing manual, Excel and biometric attendance repository writes pass a
  shared employee-locked boundary. For live-enrolled dates (or dates previously
  reconciled), incoming records enter review rather than replacing canonical
  attendance. Conflicts commit their review case before returning an error.
  An identical, explicitly resolved source can be retried without another decision.
- Qualified workday processing can credit the configured shift's minimum hours,
  separately preserving actual tracked minutes. It does not fabricate punches,
  overtime or comp-off. Field qualification uses unrounded metres; non-field work
  requires explicit completion. New revisions and conflicting calendar sources
  require review. Ordinary shadow/non-enrolled workflows remain unchanged.
- **Attendance Integration → Avenza → Attendance reconciliation** now provides
  received workdays, pending reviews, resolved/superseded history and original versus
  proposed evidence. Keeping the current source, accepting an external source, or
  applying qualified Avenza credit requires a reason. Self-decisions and stale
  snapshots are rejected. A separate refresh action replaces a stale snapshot;
  it never silently approves it.
- Approved leave and holidays are checked at processing, review and payroll time.
  Short shared calendar locks protect final checks from concurrent calendar writes.
  Indian `DATE` values retain their calendar date rather than shifting via UTC.
- Live-enrolled payroll no longer uses the full-month no-attendance fallback.
  Missing coverage, open review cases and calendar conflicts block generation.
  Generation captures a fingerprint; persistence and both single/bulk review and
  approval verify it under the employee lock. Changed evidence requires regeneration.
  Concurrent payroll decisions recheck their transitions inside the transaction.
  Enrolled payroll counts a date once when leave and holidays overlap, rather
  than adding both outcomes or counting duplicate holiday records.
  Approved/paid integrated payroll cannot be reopened; later source issues require
  the still-pending adjustment workflow, without preventing settlement of an
  already-approved amount.
- This does **not** implement mileage/expense allocation or paid-state export.
  Financial receipts remain held and `postingEnabled` remains false. Live mode is
  not offered by configuration. The internal attendance test path additionally
  requires `AVENZA_PAYROLL_POSTING_ENABLED=true`; leave that flag **unset/false**
  outside isolated testing until all release gates below are complete.

## Broader integration release gates (outside this financial completion)

1. HRMS read-only leave/holiday calendar; revision-history viewer and durable workday
   correction/reversal delivery after plan changes.
2. Manager mileage/attendance exception workflow, Avenza-side attendance-outcome
   reconciliation, and full evidence-path/device acceptance. HRMS source protection,
   shift credit, conflict review and payroll coverage guards are now implemented;
   they do not complete the cross-app financial workflow.
3. Configuration-period corrections/end-dating, automatic employee-grade history
   changes and automatic settings refresh. Effective-dated calculation and explicit
   structured statutory treatment are implemented in the financial stage.
4. Structured journey overlap resolution and separate daily allowance handling.
   Ambiguous combined claims remain held rather than risking duplicate payment.
5. Report exports, remaining large-tenant pagination tuning,
   production-clone migration/end-to-end concurrency tests, device/offline acceptance tests and a
   full payroll-cycle pilot. Existing legacy capture paths must also be included
   in final evidence auditing before enrollment is enabled.

## Deployment boundary

Do not activate this as a live payroll feature. No production migration, data
backfill, connection enrollment or remote payroll call was performed by this
implementation session.

The existing API/worker requires all six Avenza migrations before running the new
expense/cleanup/notification code. HRMS requires migrations 051, 052, 053 and 054 before
running the changed attendance/payroll code, including ordinary attendance writes.
Review and back up both databases before migrations.

The worker flag `HRMS_PAYROLL_SHADOW_SYNC_ENABLED` is **off by default**. Keep it
unset/false until pilot setup is approved. It is only for a configured staging pilot after both projects'
schemas are installed; it does not enable live payroll posting. The existing
HRMS integration key/base URL is reused by the shadow sender. It must be bound
to the corresponding HRMS connection and carry the new explicit scopes:
`avenza:configuration`, `avenza:catalogue`, `avenza:contributions`, and
`avenza:reconciliation`.

Release the API evidence endpoint before the new Flutter build. Older servers
will not acknowledge the new endpoint; captures remain queued rather than being
treated as successfully uploaded. Do not clear app data with pending evidence.
Deploy the new WorkType migration and API before releasing the new web/Flutter
tour-plan choices; an older API does not accept Meeting/Training/Travel.

## Verification

Foundation checks: 125 focused Avenza tests and 12 HRMS tests passed; API, web and
HRMS TypeScript checks passed; Flutter analysis of changed files passed with no
issues. The tour-plan stage additionally passed a 159-test focused run (including
the foundation payroll suites, plan lifecycle/input tests and existing route,
sample-release and notification regressions). API/web TypeScript and targeted
Flutter checks passed, plus 50 Flutter tour-plan model/widget regressions.
The non-field stage passed an expanded 181-test API run and a subsequent 28-test
activity-evidence run with one additional ledger test. These counts overlap and
must not be added together. Three additional Flutter completion-widget tests
passed (53 Flutter tests across these two stages), covering explicit submission,
failed-delivery retries and server-controlled action visibility.
Final focused API recheck passed 33 tests, including legacy rejected-plan resave
compatibility. Targeted Dart analysis passed after fixing one test style lint.
The existing field-day test imports attempted Redis connections and
logged connection-refused warnings; those tests still passed, but this does not
verify delivery against a running worker/Redis service.

- Focused Vitest suites cover verification, attendance rules, atomic expense
  decisions, retry recovery, receipt matching, source validation and evidence
  acknowledgement, plus existing expense authorization and HRMS-sync regressions.
- HRMS Jest suite covers same-revision conflicts, identical replay, enrollment
  isolation, explicit correction holds and contract validation.
- Run API/web/HRMS TypeScript checks and Flutter analysis after subsequent stages.
- Mock-based tests do not prove database locking under real concurrency or device
  GPS behavior. Those release gates remain open.

Latest stage: 197 focused API tests passed, plus 42 existing field-day regressions;
31 HRMS unit tests and five Flutter Travel & Attendance widget tests passed.
API/web/HRMS TypeScript checks and focused Dart analysis passed. Test counts from
different stages overlap and must not be added together.

An isolated PostgreSQL 18 cluster was created on loopback port 55437, using only
synthetic fixtures in `payroll_validation`; neither configured application database
was used. `apps/api/scripts/verify-payroll-isolated.ts` passed four scenarios:
actual additive migration DDL against minimal prerequisites (historical rows stay
unapproved), six concurrent expense decisions yielding one snapshot/outbox/history
entry, six concurrent workday calculations yielding one revision/outbox entry,
and concurrent incident persistence followed by recovery. HRMS's opt-in PostgreSQL
suite also passed four scenarios against its actual additive receipt migration:
concurrent expense/workday receipt deduplication, changed-payload rejection and
correction-history preservation. The disposable server was stopped after testing
and only its generated database/fixtures were removed; they can be recreated by
the isolated test harness. No application records or user files were removed.
This is not a migrated
production clone or a complete attendance/payroll-cycle test.

The opt-in database tests require `PAYROLL_TEST_DATABASE_URL` and refuse any host,
port, username or database other than the disposable loopback target. The Flutter
tests exercise refresh success/failure, explicit confirmation, idempotent retry,
and permission-controlled actions; no physical-device GPS acceptance was performed.

Configuration/notification checks: 191 API tests passed. The expanded run includes
configuration import, expense self-review/bulk scope, durable events and inbox
tenant/recipient restrictions. HRMS passed 57 unit tests and six isolated
PostgreSQL scenarios, including six concurrent rate inserts and cross-connection
enrollment conflicts. Avenza's four isolated PostgreSQL scenarios now also verify
both additional migrations and a single durable notification after simultaneous
expense approvals. Flutter passed 39 widget/deep-link regressions. Test counts
overlap earlier runs. Production-clone, browser visual, physical FCM delivery and
full payroll settlement acceptance are still outstanding.

Attendance-stage verification: the complete HRMS Jest run passed **101 tests**
across seven suites in `Asia/Kolkata`. This includes **24 real isolated PostgreSQL
scenarios** (six earlier receipt/configuration scenarios and eighteen new attendance
and payroll scenarios), using actual migrations 051–053 and only synthetic records.
Coverage includes concurrent receipt/decision deduplication, explicit HR resolutions,
stale-case refresh, retained manual/biometric decisions across retries, protected
leave/holidays, non-field credit versus actual hours, missing coverage, all payroll
status paths, paid-record protection, enrollment changes and holiday/leave overlap.
HRMS backend/frontend TypeScript checks and both repositories' `git diff --check`
passed. No browser visual review, production-clone migration, device acceptance or
end-to-end financial allocation/settlement was performed in this stage.
