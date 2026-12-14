# Launch plan: what remains before production

## Context

Phases 1–4 of the SaaS build are done in `c:\Users\Admin\Applications\neusaatavenza` (platform console, plans and features, Core/Pro checks, and the whole Workforce HRMS: records, leave, attendance, HR roles, documents, import, reactivation, reporting lines, HR dashboard and reports). Nothing is committed yet.

Decisions taken (2026-12-01):
- **Hosting:** a new, separate server with its own PostgreSQL and Redis. The current deploy files still point at the live Medigrand install and must not be reused as they are.
- **Launch scope:** all four plans together, so Enterprise (Phase 5) is built before launch.
- **Incentives:** build them before launch (Pro promises "Sales Targets & Incentives").
- **Mobile:** one shared "Neusaat Avenza" app with the Neusaat Avenza logo (logo to be supplied). After sign-in, each user lands in their own company's space.

Goal: a sellable, safely hosted multi-company product with all four plans working on web and mobile.

## Order of work

### Step 0 — Secure what exists (first, ~1 day)
- Commit the neusaatavenza work on a branch in its own new GitHub repo (no `.env`, keystores or Firebase files). Commit or discard the original repo's Redis/audit fix separately.
- Fix the migration history: one baseline migration generated from `apps/api/prisma/schema.prisma`, with the old ones archived, so `prisma migrate deploy` builds an empty database (today it stops at `20260815200000_detailing_all_entities`, because `Farm` is never created). Test on PostgreSQL 16 and 18.
- Add the switch for managers seeing their team's headquarters (`features.managerEffectiveHeadquarterScope`, read in `apps/api/src/lib/access-control.ts:45`), on by default for new companies, in company settings.

### Step 1 — Incentives (Pro) (~1–2 weeks)
- Tables already exist (`IncentiveScheme`, `IncentivePayout`); build the API, web and mobile view.
- Schemes on sales targets (`targets` module, `routes/sales-targets*`), slab or percentage payouts, monthly calculation, manager and admin approval, payout register report.
- Plan feature: put `sfa.targets` back to "Sales targets and incentives" in `services/entitlements/catalogue.ts`.

### Step 2 — Enterprise HRMS, Phase 5 (~8–10 weeks)
In dependency order, following `docs/saas/hrms-port-map.md` and the same pattern as Phase 4: Prisma models with `tenantId`, Fastify routes plus Zod, `actsForCompany` access, HRMS specs as golden tests, and HRMS bugs fixed and documented.
1. **Shifts and overtime** (`hrms.attendance.advanced`): shift master, shift detection, late and less-hours flags, OT requests, comp-off from OT.
2. **Biometric devices:** per-company API keys and the eSSL sync (`scripts/essl-sync-agent/README.md`).
3. **Field attendance from the app** (`hrms.attendance.field`): read `FieldDaySession` directly into attendance, replacing the old HRMS sync layer.
4. **Payroll** (`hrms.payroll`): CTC components, salary structures per grade, monthly runs with LOP from attendance and leave, payslips, wage register, approval, payroll lock (this also closes the leave revocation and attendance payroll-lock gaps).
5. **Statutory** (`hrms.payroll.statutory`): PF, ESI, PT, TDS old and new regime, declarations and proofs, using HRMS payroll specs as golden tests.
6. **Appraisals**, then **recruitment, offers, onboarding, offboarding and the careers page** (`hrms.lifecycle`), then **licences and statutory reports** (`hrms.compliance`).

### Step 3 — Mobile app, Phase 6 (~1–2 weeks, can overlap Step 2)
- Rebrand to Neusaat Avenza: app name, package id, icons (logo pending from you), new Firebase project and `google-services.json`. Remove the old Medigrand identifiers.
- After sign-in, apply the company's name and logo (served by `/users/branding`) and the plan-aware module list (`/rbac/effective` already drives `core/rbac/permissions.dart`).
- Handle `FEATURE_NOT_ENABLED`, `TENANT_INACTIVE` and `EMPLOYEE_SELF_SERVICE_ONLY` cleanly, including the offline queue. Office staff get a clear "use the web app" screen or basic self-service.
- Field attendance hooks for Step 2.3. Play Store listing, privacy policy link, release build pipeline (`.github/workflows/mobile-build.yml`).

### Step 4 — Production setup on the new server (~1 week)
- New deploy set: copy `docker-compose.prod.yml`, `DEPLOY.md`, `infra/caddy` and `.github/workflows/deploy-*.yml`, replacing the Medigrand domains, `/srv/pharmarep`, the `pharmarep` network and the shared postgres/redis with the new server's own.
- Domains: the web app, the API and the platform console (for example `app.` and `api.` on the Neusaat domain). TLS via Caddy.
- Secrets: JWT keys (`docs/production/jwt-keys.md`), `PLATFORM_JWT_SECRET`, `HR_DATA_ENCRYPTION_KEY` (backed up separately), MinIO/S3 credentials, SMTP, Sentry DSN, Redis URL. Never `STORAGE_DRIVER=local`.
- Email: SMTP with SPF and DKIM for invites, password reset and leave emails. Add reactivation and document emails, which are in-app only today.
- Backups: nightly `pg_dump` plus MinIO bucket copies off the server, with a restore test. Monitoring: Sentry for API, web and mobile, `/readyz`, `scripts/ops/*` health checks.
- Production web build check (`next build`) and a CSP review for the final domains.

### Step 5 — Hardening before the first customer (~1–2 weeks)
- **Company isolation test suite:** two companies, every route family (field and HR), no cross reads or writes. Extends `apps/api/src/integration/*`.
- Load check (hundreds of users per company, many companies), including the leave approver lookup and report queries.
- Security review of the new HR routes, uploads, imports and the platform console. Rate limits on login and uploads.
- Fix the known gaps in `docs/saas/phase-*-status.md`: open lock cases after a downgrade, a console warning when downgrading Workforce to Pro, and read-only impersonation if wanted.
- Clean up remaining old branding (`mg-avenza-mark.svg`, `mgavenza-reference` sheet passwords, the default client code `MG`).
- **Company deletion is blocked by 40 inherited RESTRICT foreign keys** (found 2026-12-02): order lines, samples, stock, visits, DCRs, expenses, targets, strikes and others. Deleting a company with real data fails. Change them to NO ACTION (same protection day to day, but a company delete can cascade), and add a test that deletes a fully populated company.
- Legal and data: terms of service, privacy policy (DPDP Act: Aadhaar, PAN and bank numbers are stored encrypted), and company data export and deletion on cancellation.
- Operator runbook: creating a company, invoicing (manual), suspending, restoring from backup.

### Step 6 — Pilot and launch
- One pilot company on the new server for 2–4 weeks across all four plans; fix what it finds; then open sales.

## Rough timeline
About **13–17 weeks** in total. Steps 0–1 take about 2 weeks, Step 2 about 8–10 weeks (with Step 3 overlapping), and Steps 4–5 about 2–3 weeks, followed by the pilot.

## Verification (each step)
- API: `npx tsc --noEmit`; full Vitest run with no new failures beyond the known 34; integration suites via `SAAS_INTEGRATION_DATABASE_URL` on a scratch database (PostgreSQL 16 and 18).
- Web: type check, Vitest, `next build`, Playwright walk-throughs per role on the local demo (`avenza_demo`, API 4300, web 3300).
- Payroll: HRMS payroll specs reproduced as golden tests, with the same inputs giving the same outputs.
- Mobile: `flutter analyze`, `flutter test`, a device check per role and plan.
- Before launch: a fresh-server install from `migrate deploy`, a restore-from-backup drill, the isolation suite passing, and the pilot sign-off.

## Progress

### Step 0 (2026-12-01)

- **Migrations build an empty database.** The inherited history had parts that were only ever applied with `prisma db push`. Three repair migrations (`20260815190000_farm_clients`, `20260817080000_elearning_courses`, `20260824080000_doctor_territory_text`) put back what later migrations needed, and `20261201160000_catch_up_pushed_schema` adds the rest. All 119 migrations apply with `prisma migrate deploy`, the result matches `schema.prisma` exactly, and the hand-written rules are kept (16 triggers, 17 check constraints, 7 partial indexes). A schema-only baseline was rejected because it would have dropped those rules.
- **schema.prisma now says what the migrations built:** time-zone timestamps on the field-day tables, `DECIMAL(12,2)`/`(14,2)` on sample values, and six approver and sharing indexes.
- **A database built with `db push`** (local and demo copies) already has everything; mark the catch-up applied there with `prisma migrate resolve --applied 20261201160000_catch_up_pushed_schema`. Such copies lack the triggers and check constraints, so rebuild them from migrations when that matters.
- **Managers and their team's headquarters:** a switch in Settings > Security (admins and the owner), `GET/PUT /admin/team-scope`. On for every company created from the platform console. Changing it refreshes open sessions.
- **Verified:** all 120 database tests pass on a database built only from migrations; full API run shows only the 34 old failures; web type check and tests unchanged; the switch checked in the browser.
- **Not done:** the commit (blocked by a permission check in this session; to be done by the user), the new GitHub repository, and a run on PostgreSQL 16 (not installed on this machine).

### Step 1, incentives (2026-12-02)

Built for Pro, with Sales Targets (feature `sfa.targets`, now "Sales targets and incentives"). **Insights > Incentives** on the web; API `/incentives`.

- **Schemes** follow sales-target periods (month, quarter or year). Ways to earn, any mix: target-achievement slabs (a fixed amount or a percentage of sales, highest slab reached), commission on sales (optionally from a minimum achievement), and an amount per unit of a product (optionally from a minimum). Qualifiers pay nothing below a minimum achievement or number of completed visits. Optional cap per rep, and every rep or chosen reps.
- **Measured** with the Sales Targets board's own figures: secondary sales in counted statuses, credited to the rep who booked them, against the rep's sales target; completed visits in the period. Rules are in `services/incentive-rules.ts`, pure and unit-tested.
- **Flow**: draft, active, work out payouts (any time; estimates while the period is open), adjust with a note, approve or reject in batches once the period is over, mark paid with a reference. Recomputing never touches decided payouts. Rules are fixed after the first approval. Reps are told in-app when a payout is approved, rejected or paid.
- **Who sees what**: Sales Targets "full" (admins) build and decide; managers see their reporting line's payouts; reps see their own payouts and a live estimate for open schemes. Nobody adjusts or decides their own payout.
- **Reports**: Excel per scheme, and "Incentive Payout Register" in the Reports catalogue (scoped like other rep reports).
- **Fixed while building**: achievement was briefly rounded before comparing, so 79.999% reached an 80% slab (caught by a unit test); the register compared UTC report days with India-midnight periods, so a month caught the next month's scheme (caught on the demo, now covered by a test that fails without the fix); duplicate React keys in the shared table component.
- **Verified**: 9 rule unit tests; 9 database tests (on a database built from migrations) covering permissions, plan gate, period checks, calculation against real orders and visits, scope, adjustment, batch decisions, the open-period block, locking, payment, estimates, Excel and the register; browser walk-through on the demo (owner adjusts, approves and pays; rep sees estimate and paid history; manager sees their line only). Full API run: only the 34 old failures.
- **Not done**: the mobile app screen (with Step 3), and incentive emails (in-app only).

### Step 2.1, shifts and overtime (2026-12-01)

Enterprise feature `hrms.attendance.advanced`. **People > Shifts & Overtime** (`/hr-shifts`, module `hr_shifts`) is for admins and HR roles. **People > My Overtime** (`/hr-my-overtime`, module `hr_my_overtime`) is for everyone, including office and warehouse staff. Migration `20261202100000_hr_shifts_overtime`.

- **Shifts**: whenever a day is saved with both times (marked, edited or uploaded), it gets the shift that overlaps the worked time most. It then shows late minutes, short hours and time beyond the shift. Changing a shift affects only days saved later, and re-uploading an unchanged row does not recheck its shift. A shift in use can be made inactive but not deleted. Plans without shifts are unaffected. Rules: `services/hr/shift-rules.ts`.
- **Overtime** is the time worked past the length of the day's shift (the user's decision, 2026-12-01). Days without a shift, including days with typed hours, use the company's daily limit (default 8 hours). HRMS used the daily limit for every day, so part of a normal 9-hour shift counted as overtime. Hours come from attendance. If attendance has none for that day, the employee enters them and the approver is told. The approver also sees a change to attendance made after the claim. Each claim keeps its own limit, rate and approvers.
- **Suggestions** are days that ran past the shift, so days with no matching shift are never suggested. They can still be claimed by hand.
- **Approval**: strictly level by level, the reporting manager first, then the chosen people. Company-wide HR can decide the current level, including when its approver is unavailable. Each decision names its level, so a double click cannot approve two. Nobody decides their own claim.
- **Overtime or comp-off**: a day can be claimed as one or the other. Both kinds of claim use the same per-person lock.
- **Notifications and reports**: the next approver and the employee are told in the app and by email. There is a new Overtime register, and the Attendance register has shift columns.

**HRMS bugs fixed**

| Area | HRMS |
|---|---|
| Shift detection | Used the server's clock; gave a shift even when nothing overlapped; missed a midnight shift when somebody checked in before midnight; never used the grace period, so nobody was ever late; kept a night-shift flag that could contradict the times |
| Overtime hours | Came from the browser; a day could be claimed twice, or as both overtime and comp-off; a suggested day could pay nothing |
| Approval | A later approver could decide first and finish the claim; the reporting manager could decide any level; approvers could decide their own claims |
| Pay (not changed) | Averages the rates across claims. Payroll pays only approved claims, **each at its own rate** (owner's decision, Step 2.4) |

- **Found while building**: suggesting every day above the limit listed every ordinary 9-hour day (35 for one demo rep, now 2), and a test covers it. The shared People table's hidden "Actions" heading made pages scroll sideways on phones, on Attendance too.
- **Verified**: 11 rule tests. All 144 database tests pass on a database built from migrations, with no drift; 15 are new and cover plans, roles, company separation, simultaneous claims and decisions, each approval case and the reports. Browser walk-through on the demo as HR, rep, manager and office staff, with five People pages checked at phone width. The full API and web runs, made before the suggestion and phone fixes, had only the known failures (34 and 2); after those fixes, the database tests and type checks passed.
- **Not tested**: PostgreSQL 16, real email, and a production web build.
- **Still to do**: overtime pay and the payroll lock (2.4), and the mobile screens (Step 3).
- **For payroll**: each claim keeps its own starting point (`thresholdHours`: the shift's length or the daily limit), `overtimeHours` and `rate`. Use those hours, and do not work them out again. Each claim is paid at its own rate.

### Step 2.2, biometric devices (2026-12-01)

Enterprise feature `hrms.attendance.advanced`. **People > Biometric Devices** (`/hr-biometric`, module `hr_biometric`) is for admins and HR roles. The Windows agent in `scripts/essl-sync-agent` reads the eSSL database (SQL Server) and sends punches to `/biometric-sync`. Migration `20261202110000_hr_biometric`.

- **Setup**, in the same order as HRMS: add a connection, add its device codes, switch it on, then make a key. Device codes have start and end dates, and can be imported from CSV (every row or none). Codes are text, so `0007` and `7` are different.
- **Keys** belong to one connection and are shown once. Only a hash is stored. Only company admins can make or revoke them. Every request checks the key, subscription, plan and connection, because there is no signed-in user. Revoking a connection is final and also revokes its keys.
- **Saving**: each batch is saved completely or not at all, and can be sent again after a failure. One lock per company covers batches, device-code changes and choosing device times. Punches corrected in eSSL update the days involved, and earlier versions are kept. A bad punch is refused on its own, with a reason.
- **Attendance**: first check-in to last check-out. If the last punch is an entry, there is no check-out. Punches within 5 minutes of the check-in count as one tap. With in/out directions, work past midnight stays on the day it started, including breaks. Shifts, lateness and overtime are worked out as for other days. As in HRMS, less than half of the shift's minimum hours is a half day. Rules: `services/hr/punch-rules.ts`.
- **Days HR entered are never changed**, unless HR chooses **Use device times**. Nobody can do that for their own attendance, or set their own device code, except the company owner.
- **Unclear days go to HR** (Days to check): a missing check-in, more than 16 hours, 14 hours or more without directions, a possible night shift without directions, or a date when the person was not employed. A device record already saved for that day is removed. Entering the day settles it.
- **Device-code changes** also correct past attendance from punches already received, for both the old and the new person, except days HR entered.
- **Agent 3.0**: reads eSSL one day at a time and keeps no punches in files. It re-reads the last 6 hours every run and the last 7 days once a day, so punches from a device that was offline are not missed.

**HRMS bugs fixed**

| Area | HRMS |
|---|---|
| Lost or stuck syncs | A failed batch was refused for ever, and the agent sent nothing else until it was accepted. Only the oldest 5,000 rows were read each run, so a large site could stop moving forward. Punches added late by an offline device were never read |
| Attendance | A sync replaced days HR had entered by hand, except for staff enrolled in Avenza. A second tap became a check-out, so a day could be a few minutes long. A break split a night shift over two days. Punches without directions were guessed. Indian time was always used |
| Device codes | Punches from before a code was known never became attendance. Fixing a wrong code did not correct the attendance. A code could not go to somebody else on the day it ended. CSV import could save only part of a file |
| Corrections | Sending an older version again could undo a correction. A day left with no punches kept its old times |
| Security | A revoked connection could be switched on again, and its keys worked again. Each connection code could be used only once across all companies |
| Agent | Finding the database needed SQL Server 2017 or later. Text was not sent as UTF-8, so non-English text could be garbled. Optional column names went into the SQL query unchecked |

- **Found while building**: the first test of two uploads at the same moment passed even with the lock removed, because they never overlapped. It now makes them overlap, and fails without the lock (the 09:00 check-in is lost). Removing the protection for HR's days also makes its test fail.
- **Verified**: 14 punch-rule tests, 26 agent tests (Pester) and 3 CSV and status tests. All 170 database tests pass on a database built from migrations, with no drift. 25 are for biometric, including a save that fails part-way. On the demo, the agent's own functions sent 13 punches to the API. Only the database read was replaced and the HTTPS check removed, so a real eSSL database, HTTPS and the installed scheduled task were not part of that test. The browser walk-through covered HR and a rep, with all four tabs checked at phone width. Full runs had only the known failures (34 API, 2 web).
- **Not tested**: a real eSSL database or device, the installer, scheduled task and signed scripts, PostgreSQL 16, large numbers of punches, and a production web build.
- **Limits**: SQL Server only. Without in/out directions, night shifts need HR. Punches more than 90 days old are refused. Punches deleted in eSSL stay in Avenza. A correction in eSSL is picked up only if the punch's time is in the part being re-read. Punches are kept until the company is deleted, so a retention period needs to be decided (Step 5, privacy).
- **Still to do**: sign the agent scripts with a code-signing certificate, then test with a real eSSL installation before the pilot. Lock paid days against device changes (payroll, 2.4).

### Step 2.3, field attendance (2026-12-01)

Enterprise feature `hrms.attendance.field`, which now also needs `hrms.attendance.advanced` for the shift. **People > Field Attendance** (`/hr-field-attendance`, module `hr_field_attendance`) is for admins and HR roles. Reps and managers still use Travel & Attendance. Migration `20261202120000_hr_field_attendance`. It replaces the HRMS connection: nothing is sent, received or acknowledged.

- **When a day passes** (`approvedAttendance`, HRMS's newer rule, unchanged): field work needs an approved tour plan, a DCR approved by somebody else, at least 1 completed visit and 1 km of verified travel. Office, meeting, training and travel days need an approved plan and the employee's confirmation. Every day needs a recorded session and no blocking compliance case. GPS problems alone never need approval, but the 1 km must still be verified.
- **What a counted day gets**, as in HRMS: present, with the chosen shift and its minimum hours. It has no check-in, check-out or overtime. Recorded time is shown separately and is never paid hours. It is also not suggested as comp-off hours.
- **Results** (`HrFieldDay`, rules in `services/hr/field-rules.ts`): counted, waiting, HR to check, or other record kept. It stores no locations. HR checks: not employed or not full-time, leave (other than working from home), a holiday, device punches on the same day, an unusable shift, a different earlier HR entry, or a counted day that no longer passes.
- **A counted day is never removed automatically.** Revising a tour plan fails the plan check for the whole month, so removing days could take away a month of attendance. Days stay counted while a plan or DCR only needs approving again, or data is late. Lasting problems, such as a rejected DCR or a blocking case, go to HR.
- **HR decides** with a reason of at least 10 characters (as in HRMS): count it (only for a holiday, device punches or a different entry), keep attendance as it is, or enter the day by hand. Nobody decides their own day, not even the owner. A decision answers only the question on screen. If the cause changes, HR is asked again.
- **HR's entries**: one that says present, or was saved after the work passed, is kept. A different, earlier entry goes to HR. A counted day can be changed but not deleted, because it would be counted again.
- **Device punches**: the question is the same whichever record came first. Choosing device times on the Biometric Devices page also answers it.
- **When days are checked**: straight away after a DCR is approved or an activity is confirmed. Every 5 minutes: finished days that are new or have changed, and days affected by device punches or HR edits. From 03:00 each night: the last 7 days, and days up to 90 days old that are waiting or need HR. Other days from the last 45 days are checked for leave, holidays and device punches, without reading GPS. A day that fails is recorded and tried again without stopping the others. The worker must be running, but needs no HRMS settings. **Check again** covers up to 100 days at a time.
- **Settings**: the first day can be up to 31 days ago, and cannot change while it is on (as in HRMS). Turning it off keeps counted days. Open questions must then be entered by hand.
- **Companies linked to a separate HRMS**: a person's linked days go only there, never to both. That code is unchanged, apart from skipping companies that use this. Existing tests pass with only an empty settings table added to three fake databases.
- **GPS**: points are kept for at least 90 days, as for people linked to HRMS. As before, the points of any calculated day are kept until a retention rule is set (Step 5, privacy). Days whose points were already simplified use their last calculation.

**HRMS and older problems fixed**

| Area | Before |
|---|---|
| Load | The worker recalculated every GPS day since setup, every 5 minutes |
| Conflicts | A device record and a field day were handled differently depending on which was saved first |
| HR edits | Editing or deleting a counted day was blocked and opened another case, even for HR's own decision |
| Holidays | Work on a holiday could not be counted without removing the holiday. HR can now count it, with a reason |
| Leave | Approved work from home stopped a field day from counting |
| Lasting problems | A day already counted stayed counted if its DCR was later rejected or a blocking case opened, and HR was not asked |
| Comp-off (from Phase 4, not HRMS) | A suggestion could fill in hours such as 10.67, which the API refused. It now rounds down to a quarter hour. If the hours are not known, the field is empty instead of 8 |

- **Found while building**: comparing dates in raw SQL used the database's own time zone. With Indian time, the first day was skipped and late evidence could be missed. Travel & Attendance showed days HR was checking in green, as if they were counted.
- **Verified**: 15 rule tests and 5 web tests. All 194 database tests pass on a database built from migrations, with no drift. 24 are for field attendance, and use real GPS points, plans, DCRs and visits in the real calculation, with database sessions set to Indian time. Removing each of these makes a test fail: the date conversion, the timestamp conversion, the row lock that catches changes during a check, and the recheck after device punches. On the demo, all 6 seeded days got the right result. Approving a DCR through the real API counted its day without another check. The browser walk-through covered HR and a rep, with all three tabs checked at phone width. Full runs had only the known failures (34 API, 2 web).
- **Not tested**: real phones and GPS, the worker process itself (the tests call what it runs), large numbers of reps, PostgreSQL 16 and a production web build.
- **Limits**: leave and holiday changes are normally picked up overnight, for up to 45 days back (90 if the day is waiting or needs HR). Use **Check again** for older days. A later DCR rejection or compliance case is normally picked up within 7 days of the work. Payroll must check its whole period again before it runs (2.4). The mobile app shows the new status, but some of its help text still mentions HRMS (Step 3).
- **Still to do**: lock paid days (2.4).

### Step 2.4, payroll (started 2026-12-01)

**Approach (owner's decision):** move the HRMS code, do not rewrite it. Change only what keeps companies apart, keeps data secure, or connects payroll to Avenza. **Show the owner anything that would change somebody's pay before changing it.** Use the same approach for PF, ESI, PT and TDS, appraisals and recruitment.

**Part 1: formulas and salaries (API only, no screens yet)**

- **Formulas**: `services/hr/payroll/payroll-calculation.ts` (payslips) and `salary-structure.ts` (the annual CTC form), moved with the same order and rounding. They match the real HRMS code on every field of 3,000 payslip cases (2,685 calculated, 315 refused) and 600 salary structures. How it works: `golden/README.md`.
- **One intentional difference**: HRMS never stops counting if the working week has no days. Avenza refuses to run the payroll.
- **Salary components**: `/hr-ctc-components`, module `hr_ctc_components`. `POST /standard` adds any of HRMS's 16 standard components that are missing, and never changes existing ones. A component that any salary has ever used cannot be deleted, only made inactive.
- **Salaries**: `/hr-compensation`, module `hr_compensation`. Saving uses the same three steps as HRMS. Older salaries are kept. Only the company owner can change their own salary.
- **Access**: company admins and HR roles only, even if the role grid gives a manager access. The two modules are granted separately, as in HRMS. Migration `20261202130000_hr_salary`.
- **Added for safety, with no effect on amounts**:
  - Codes and names are unique within each company, not across all of them.
  - The same component cannot appear twice in one salary.
  - Saves for the same person happen one at a time.
  - Another company's components and people are refused.
  - Amounts are never put in the audit log, and salary responses are not cached.
- **Payroll reads the current salary only through `salaryForPayroll`, and must take `lockSalary` first.**

**Pay questions for the owner.** All are HRMS behaviour, checked in its code. **1 to 3 are decided and built, see part 2.** The others are unchanged until the owner decides.

| # | What HRMS does | Effect |
|---|---|---|
| 1 | Payroll counts only days marked in attendance, not approved leave requests. If somebody has any attendance that month, unmarked working days are unpaid | Approved paid leave loses pay unless HR also marks the day. Avenza works leave out from requests, so we must also decide how unpaid leave, half days and leave on holidays or weekly offs count |
| 2 | Of the salary's deductions, payroll uses only PTAX. It works out PF, ESI and TDS itself | Loan Recovery, Insurance Premium and custom deductions are never taken |
| 3 | Adds up overtime hours and uses the average rate of the claims | 1 h at 2× and 9 h at 1× is paid as 15 h. Each claim at its own rate gives 11 h |
| 4 | Picks overtime by calendar month worked, even with a custom pay cycle | If it is approved after that month's payroll is approved, later months never pick it up |
| 5 | Works out the overtime hourly rate from an 8-hour day | On a 9-hour shift, the hourly rate is 12.5% higher than it would be for 9 hours |
| 6 | Counts every weekly off and holiday in the period, without checking the joining date. With no attendance, pays the full month | People who join mid-month can be paid for days before they joined |
| 7 | Refuses inactive employees | Final pay must be run before somebody is made inactive |
| 8 | Always uses the salary with no end date | A future salary counts straight away. Rerunning an old month uses today's salary. Saving an earlier start date can end the old salary before it began |
| 9 | Works out tax on this month's pay × 12, including overtime and unpaid days, without adjusting for tax already deducted | Tax changes from month to month, and one busy or short month is treated as the whole year |
| 10 | Takes declarations from the payroll month's tax year, but slabs from the active one | Old months can use the wrong slabs after the year changes |
| 11 | Treats a cess of 0% as 4%, and has no marginal relief | Tax can jump when income just passes the rebate or a surcharge limit |
| 12 | Uses Maharashtra professional tax everywhere, with no February amount. Reduces a set PTAX amount for unpaid days | Wrong in other states |
| 13 | Checks the ESI limit against pay after unpaid days, without overtime | Somebody can move in and out of ESI from month to month. The legal rule needs a payroll expert's check |

- **Fix without asking**: the bulk run reads only the first 1,000 employees. This is a limit, not a pay rule.
- **Verified**: 14 new database tests. All 208 pass on a database built from migrations, with no drift. Removing each of 14 protections makes a test fail. Three first survived, so their tests were made stronger: both lock tests (the requests never overlapped) and the HR-role check on salaries.
- **Not tested**: PostgreSQL 16. There are no screens yet.
- **Next**: payroll settings, the data loader and pay runs. Build the screens after comparing results with HRMS. Both were done in part 2.

**Part 2: pay runs (API only, no screens yet)**

**Owner's decisions (2026-12-01)**

1. Approved paid leave counts without HR marking the day. Half days count as half, and LWP is unpaid.
2. Loan Recovery, Insurance Premium and custom deductions are taken in full, whatever the unpaid days.
3. Reps cannot claim overtime on counted field days. This was already so.
4. Each overtime claim uses its own rate.

**What they change**, run through the real HRMS code and Avenza: June 2026, basic 20,000 and HRA 10,000, Monday to Friday.

| Example | HRMS net | Avenza net | Difference |
|---|---|---|---|
| Present all month | 28,000 | 28,000 | 0 |
| 2 days approved CL, not marked | 26,000 | 28,000 | +2,000 |
| Half-day SL, and the rest marked as a half day | 27,500 | 28,000 | +500 |
| 1 day LWP, not marked | 27,000 | 27,000 | 0 |
| 1 day LWP, but HR marked On leave | 28,000 | 27,000 | -1,000 |
| No attendance kept, 1 day CL | 28,000 | 28,000 | 0 |
| No attendance kept, 2 days LWP | 28,000 | 26,000 | -2,000 |
| Loan 2,000 and insurance 500 | 28,000 | 25,500 | -2,500 |
| Overtime: 1 h at 2x and 9 h at 1x | 30,556.82 | 29,875.00 | -681.82 |
| Overtime: 9 h at 2x and 1 h at 1x | 30,556.82 | 31,238.64 | +681.82 |
| Overtime: 10 h, all at 1.5x | 30,556.82 | 30,556.82 | 0 |

**Details of the decisions**

- **Leave never counts as attendance.** HRMS pays the full month to people with no attendance. If one day of leave counted, they would be paid for that day and the weekly offs only. LWP is still taken off.
- A day is never paid more than once. Leave on a weekly off or holiday adds nothing. If HR marked the day absent but paid leave is approved, the leave is paid. Work from home counts as paid.
- Deductions with the codes PF, ESI, PTAX and TDS are not taken again, because payroll works them out. **A custom deduction for one of these under another code, such as EPF, would be taken as well.** The salary screen must warn about this.
- If the deductions are more than the pay, the payslip is refused with a message. It is never saved below zero. A payroll expert should check the legal limit on deductions.

**What was built**

- **Payroll** is `/hr-payroll`, module `hr_payroll`, for company admins and HR roles. Migration `20261202140000_hr_payroll`.
- **Settings**: HRMS's pay cycle, PF and ESI rules, with its limits, and the approver. Admins only. New rates also update the PF and ESI components, as in HRMS, and saved salaries stay as they are.
- **Steps**, as in HRMS: generated, reviewed, processed (approved), paid, with the same steps back. Only the owner or the approver can approve.
- **Field staff**: full-time reps, and anybody with field days in the period, are paid only for recorded days, as in HRMS. Their field days are checked again before each payslip. Days that HR must settle stop only that person's payslip. `GET /check` lists them first, with unpaid days that nobody has marked.
- **A month at a time**: `POST /generate-all` covers everybody active, and one person's problem never stops the rest. It stops after about 20 seconds and returns where to continue, so nobody is left out. HRMS left out anybody past the first 1,000. Status changes are up to 200 at a time, all or none.
- **Paid days cannot change.** Once a payslip is approved, its days are locked for HR marks, uploads, devices, field days and leave (approving, reopening or taking back). Late punches and field days are kept, and HR is told. The approver must reopen the payslip first. This closes the gaps left in Phase 4 and Steps 2.2 and 2.3.
- **Checks before review and approval**: if attendance, leave, holidays or overtime changed after the payslip was generated, it must be generated again. Salary is not checked, because a later rise must not stop this month. HRMS checked attendance for field staff only.

**Stricter than HRMS, with no effect on amounts**

| Area | HRMS | Avenza |
|---|---|---|
| Undoing an approval | Anybody with payroll access | Only the owner or the approver, because it unlocks paid days |
| Own payslip | Could be approved by its owner | Only the company owner can. A bulk approval leaves out the approver's own |
| Choosing the approver | Anybody active | Must already be able to change payroll, and only an admin can choose |
| Deleting a person | | Refused when they have payslips |
| Monthly totals | Included cancelled payslips | Do not |
| Trend | Lost last year's months early in the year | Right across years |

**More pay questions, found while building.** These are also HRMS behaviour and have not been changed.

| # | What HRMS does | Effect |
|---|---|---|
| 14 | For people who are not field staff, a holiday worked counts as a present day and a holiday | It can hide one absence that month. It never hides approved LWP |
| 15 | For the same people, counts two holidays on one date, such as a company and a location holiday, twice | It can hide one absence |
| 16 | Does not check that two months' periods overlap | Changing the pay cycle part-way through can pay some days twice or not at all. The settings screen must warn about this |

**Approved 2026-12-06: Professional Tax in full.** HRMS reduced the PT amount on a salary by the paid-days ratio (₹200 became ₹183.33 with 2.5 unpaid days). PT is the state's monthly slab amount, so it is now taken in full in any month with pay, and ₹0 when nothing is paid. Salaries without a PT amount still use the slab. Tested in approved-changes.test.ts (section 5); the HRMS golden cases apply the same rule.

**Tests**

- 13 tests cover the approved changes, with one more for the field-day rule. They were written before the payroll code. The 3,000 HRMS cases still match, apart from the approved loan deductions.
- 20 new database tests. All 228 pass on a database built from migrations, with no drift. They include a change made during approval and one made just before it, with both requests made to overlap.
- Removing each of 43 protections makes a test that covers it fail. **The first run of this check was wrong**: one test failed on any reused database, so it seemed to catch everything. The stale field-day check was not tested at all. Now it has its own test, and the check stops unless unchanged code passes twice. This also found a test that failed at random because it relied on the order of log entries.
- **Not tested**: real phones and devices, thousands of employees, and PostgreSQL 16.

**Limits**

- **Income tax uses HRMS's built-in slabs (new regime, 2025-26)** until Step 2.5 adds declarations and tax settings. Do not use it for real pay before then.
- Mileage and expenses are still paid through expenses, not payslips.
- Holidays can still change after approval. The approved payslip does not.
- Changes to company holidays, leave and overtime in a month with no approved payslip are picked up when it is generated or checked.

**Next (part 3)**: payslip PDF and email, notifications to the approver and reviewer, the bank transfer sheet, employees' own payslips, the wage register, then the screens.

**Part 3: payslips, messages and the bank sheet (2026-12-01, API only)**

- **Payslip PDF**: same sections and order as HRMS. The screen and the PDF use the same figures (`payslipView`). The address, CIN and logo are the ones saved for order documents. Changes from HRMS, none of which changes pay:
  - other deductions, such as loans, are listed. Without them the lines would not add up to the total;
  - Total Earnings includes the overtime listed above it;
  - the amount in words includes paise, and says "Only" once. Apart from "Only" and zero, it matched the real HRMS code for 20,000 whole-rupee amounts;
  - "CTC" is now "gross salary", because that amount leaves out what the employer adds;
  - long names wrap, and long payslips continue on another page.
- **Own payslips**: `/hr-my-payslips`, module `hr_my_payslips`, open to everybody with an account, including office, store and field staff. Only their own, and only once paid. In HRMS, somebody could open their own payslip by its id at any stage.
- **Messages**, as in HRMS: the approver when payslips are reviewed, the reviewers when they are approved, and each employee when theirs is paid. With no approver chosen, the owners are told (HRMS told nobody). In-app messages never hold amounts. The employee's email has their gross pay, overtime, deductions and net pay, as in HRMS. Email jobs hold only ids. The worker checks before sending, so a payslip taken back from paid is not emailed.
- **Large months**: the approver and reviewers are told once, after the last part, including reviewers of earlier parts.
- **Bank transfer sheet**: Excel or PDF, with the HRMS columns. Needs full payroll access, as in HRMS, and every download is recorded. Account numbers are saved as text, so leading zeros and all digits stay. `GET /bank-sheet/check` lists people with no account number or IFSC.

**Two differences in the bank sheet, for safety**

| HRMS | Avenza |
|---|---|
| Always lists both approved and already paid people, so a second sheet can pay somebody twice | Approved only, unless paid or all is chosen |
| Can email everybody's account numbers to any address typed in | Download only. This is a missing HRMS feature, for the owner to confirm |

If a saved account number cannot be read, the sheet is refused and names the people. A number saved for somebody else is never printed.

**Tests**: 6 payslip tests, one of which checks that the lines and totals add up on more than 2,500 payslips. 8 new database tests, and all 236 pass with no drift. Removing each of 27 protections makes a test that covers it fail, and unchanged code passed twice first. Sample PDFs, normal and very long, were checked by eye.

**Found while building**: without Redis, adding an email to the queue waits for ever, so only the first person was told. Reviewers of the earlier parts of a large month were not told. Both are fixed and tested.

**Not tested**: real email, the worker process itself (the tests call what it runs), the download limit of 5 a minute, and PostgreSQL 16.

**Limits**: PDFs cannot print Indian scripts, because the built-in font does not have them. Messages link to the payroll screens, which are not built yet. The payslip shows the person's current name, designation, department, PF number and ESI number, as in HRMS.

**Wage register: decided by the owner (2026-12-02), built in part 5 below**

In HRMS, wage workers are paid their daily rate times days worked. They have no email or sign-in, and no PF, ESI, tax or salary structure. In Avenza every employee is a user, and **every active user counts towards the paid seat limit**. **Decided (option A)**: wage workers have no sign-in and do not count as paid seats. Each company gets its own limit on wage workers, set on the platform console, so the seat limit cannot be avoided by adding people as wage workers. A wage worker given a sign-in later counts as a paid seat.

HRMS wage behaviour to ask about before moving it. None of it has been built:

| # | What HRMS does | Effect |
|---|---|---|
| 17 | Pays only days marked present or half day, on any day of the week | No pay for holidays, weekly offs or leave. Ask about paid weekly offs and holidays |
| 18 | Has no overtime | A worker's extra hours are not paid by the wage register |
| 19 | With approval switched on, people with edit access can still mark a generated row approved or paid directly | The approval step can be skipped. **Owner decided: fix it.** Approval cannot be skipped |
| 20 | Lets an approved row's days and rate be edited without approving it again. With `overwrite`, an approved or paid row is recalculated but never saved, and no message says so | The amount paid may not be the amount approved. **Owner decided: fix it.** Any change needs approval again, and a row that is not recalculated says so |

Questions 17 and 18 stay with the owner's CA.

**Bank sheet**: the owner accepted both differences (2026-12-02): approved people only by default, and download only.

**Part 4: the payroll screens (2026-12-02)**

The HRMS screens, with the same steps and fields, in Avenza's design:

| Screen | Module | From HRMS |
|---|---|---|
| People → Salary Components (`/people/salary-components`) | `hr_ctc_components` | CTC Components: earnings, deductions and employer contributions; add, edit, delete or make inactive; "Add the standard ones" |
| People → Compensation (`/people/compensation`), and the salary on each employee page | `hr_compensation` | Compensation Overview, and "Salary & CTC Structure" with the "Define Annual CTC Structure" form |
| People → Payroll (`/people/payroll`), tab Pay runs | `hr_payroll` | Payroll Management: the check before generating, generate everybody or one person, review, approve, mark paid, the bank sheet, view and download payslips |
| People → Payroll, tab Settings | `hr_payroll` (saving: admins with full access) | Settings → Payroll Cycle, Statutory Rules and Payroll Approval |
| People → My Payslips (`/people/payslips`) | `hr_my_payslips` | Salary & Payslips, for everybody with an account, including office and store staff |

- **The salary form is the moved HRMS code.** `apps/web/lib/salaryStructure.ts` is a copy of the API's `salary-structure.ts`. A test checks that the two are the same, and that the form still gives all 600 HRMS answers.
- **The salary read now also returns** the active components and the PF and ESI rules (`GET /hr-compensation/:id`), so salary access is enough to use the form. HRMS fell back to built-in PF and ESI rates when it could not read the settings.
- Payroll messages now open the month they are about (`/people/payroll?month=…&year=…`).

**Display changes from HRMS, none of which changes pay**

- The components page lists employer contributions too. HRMS listed only earnings and deductions.
- "Percentage of" offers only BASIC and GROSS, the only two that are worked out. HRMS also offered other codes, which always came to 0.
- A deduction whose code looks like PF, ESI, professional tax or TDS, such as `EPF`, is warned about on the components page and in the salary form, because it is taken as well as the one payroll works out. This is the warning promised in part 2.
- The salary form warns when a saved component is no longer active. Saving removes it, as in HRMS, which did so without saying.
- "Yearly CTC" on Compensation includes employer contributions. HRMS showed gross pay a year under that name.
- "Take-home before tax" replaces HRMS's "Net Take Home: after PF, ESI, PT & TDS", because the figure is earnings less the salary's own deductions. Payroll works out PF, ESI and TDS by its rules.
- Settings warns when the pay cycle is changed, the warning promised in part 2.
- The bank sheet shows who has no account number or IFSC before downloading, and warns when already paid people are included.
- HRMS's "Re-generate" only reset the status. Here, "Send back" resets a reviewed payslip and "Generate again" recalculates. An approved one is reopened by the approver first, as the API requires.
- A banner on Pay runs says TDS uses the built-in 2025-26 slabs until Step 2.5.

**Tests**: 7 new web tests (the salary form against the API copy and the 600 HRMS answers, the lookalike-code warning, rupee display, the default month) and 1 more database test (what the salary read returns). Two browser walk-throughs on the demo, at desktop and phone width:
- components and salaries;
- November 2026 for everybody: generate, review, the owner approves, bank sheet, mark paid, payslip PDF, own payslips;
- one person in October 2026: a change after generating is refused and names the person, generate again, approve, reopen;
- a component in use, a wrong approver, own salary view only, and a manager refused all three company screens.

No errors on any screen, and no sideways scrolling at 390 pixels.

**Not tested**: a production web build (`next build`), and thousands of payslips on one screen (the list shows 50 at a time; "all" actions go 200 at a time).

**Next**: the wage register (part 5).

**Part 5: wage workers and the wage register (2026-12-02)**

Moved from HRMS `wage-register` and its wage employees, with the owner's decisions.

**Wage workers**
- Added under People → Employees → "Add wage worker" (`POST /hr-employees/wage-workers`), with the HRMS fields: name, phone, joining date, daily rate, category, code, designation, department, location, manager, contract end, bank and identity. HRMS's estimate of a month's wages is shown while typing.
- Each is an employee with an account, so attendance, devices and HR screens work as for everybody. The account can never sign in:
  - its status is `NO_SIGN_IN`, which is not ACTIVE, so it is **never a paid seat** and never gets messages;
  - its email is a placeholder on `no-sign-in.invalid`, a domain that can never receive mail, and it is never shown (HR screens show "None");
  - its password is unmatchable, and sign-in and token refresh refuse it by status **and** by employment type, so even an account made ACTIVE by hand cannot sign in;
  - it is not listed on the admin Users page, and its role cannot be changed there.
- **Their own limit per company**: `Tenant.maxWageWorkers` (default 0), set on the platform console (Plan and seats), and shown on the console overview. Counts wage workers working now (active or on long leave). Leaving frees a place. Coming back checks the limit again, never a seat.
- Wage workers come with the wage register (Enterprise). A plan without it cannot add them.
- Their daily rate is changed on their record. Their employment type cannot be changed, and only they have a daily rate.
- Payroll and salaries leave them out, as in HRMS: generating payroll for one is refused, "generate everybody" skips them, Compensation does not list them, and a salary cannot be saved for one.

**The wage register** (People → Wage Register, `/hr-wage-register`, module `hr_wage_register`)
- **Counting is the moved HRMS code** (`wage-days.ts`): present 1, half day 0.5, on any day, within the payroll cycle's period; or, with "count by hours", full or half from hours worked (8 h and 4 h by default), with short days counted as nothing or half. Days rounded to 1 decimal, wages to paise. Holidays, weekly offs and leave are not paid, and there is no overtime (questions 17 and 18, for the CA).
- **Steps**, as in HRMS: generate, (send for approval), approve, mark paid, export the Excel register with the HRMS columns. Cancel and reopen as in HRMS. Paid entries cannot go back.

**Changed from HRMS, as the owner decided**

| HRMS | Avenza |
|---|---|
| With approval on, anybody who could edit could still mark entries approved or paid (question 19) | With approval on, only the wage approver or the company owner approves, sends back or reopens. HR sends entries for approval |
| An approved entry's days and rate could be edited without approving again (question 20) | Entries cannot be edited. A change means correcting attendance or the rate and generating again, which needs approval again. An approved entry must be reopened first |
| Generating left approved and paid entries alone without saying, and silently left out ones waiting for approval | They are left alone and listed as not changed |
| — | Sending for approval and approving are refused if attendance, the hours rule or the rate changed since generating, naming the people |
| Attendance could change after wages were approved or paid | Approved and paid wage periods lock attendance and leave, as approved payslips do |
| The register export, with everybody's account numbers, needed only view access | Full access, and every download is recorded |
| Totals included cancelled entries | They are only counted |

- Messages, as in HRMS: the approver when entries are sent, whoever sent them when approved or sent back (with the comments). In-app messages hold no amounts; the email has the number of entries and the total, as in HRMS.
- Settings (Wage Register → Settings, admins with full access): approval on or off and the approver (needs an HR role that can change the wage register), and counting by hours.

**Tests**: 9 tests of the moved counting and period; 11 database tests (adding wage workers, never a seat, the limit, never signing in even when made ACTIVE, leaving and coming back, out of payroll and salaries, Enterprise only, counting, approval off and on, a change needs approval again, the lock, company separation, the export); 3 web tests. A browser walk-through on the demo: a wage worker added through the screen, three workers with November attendance, generate, approval switched on, sent for approval, approved by the owner, exported, marked paid, generated again (paid entries listed as not changed), the phone width, a manager refused, and the platform console limit.

**Not tested**: real email, the worker process itself, wage workers on biometric devices (they are mapped to device codes like everybody, under Biometric Devices), and very large numbers of wage workers on one screen.

**Next**: Step 2.5, PF, ESI, PT and TDS (below).

### Step 2.5: PF, ESI, professional tax and TDS (2026-12-02)

Moved from HRMS `tax` (financial years, the tax configurator, Tax Declarations and its approval setting), and connected to payroll. PF, ESI and professional tax were already moved in Step 2.4: PF and ESI follow Payroll → Settings, and professional tax comes from the salary's PTAX component or HRMS's built-in amounts (question 12).

**What is the same as HRMS**
- Each company has financial years, April to March. The current one is created when first needed, and becomes active. Its settings are copied from the previous year, or, for a new company, are HRMS's own settings for FY 2025-26 (its migration 011), with a note to check them.
- Each year has an old and a new regime: basic exemption, standard deduction, 87A rebate, cess, slabs, surcharge and the deductions people can declare. One is the default.
- Employees declare their deductions for a year, attach proofs, and submit. With an approver chosen, only they or the company owner verify; without one, anybody who can review tax. Nobody verifies their own.
- Payroll uses the **active** year's regimes, and the person's **verified** declaration for the payslip month's year; with none, the default regime. Declared deductions lower tax in the old regime only. This is the moved `calculateDynamicTDS`.
- Messages, as in HRMS: the approver (or, with none, the admins) when a declaration is submitted, the employee when it is decided. In-app messages hold no amounts; the email has the year, regime and total, as in HRMS.

**Screens**: People → Tax (`hr_tax`: Declarations, Tax settings, Approver) and People → My Tax (`hr_my_tax`, everybody with an account).

**Changed from HRMS, to keep data and pay safe**

| HRMS | Avenza |
|---|---|
| An employee could edit a verified declaration, or set its status to verified themselves, through the update request | Only drafts can be changed or deleted. The status changes only by submitting and verifying |
| The most each section allows (80C ₹1.5 lakh and so on) was checked only in the form | Checked by the server too |
| A proof could be added to anybody's declaration, with any link | Only to one's own declaration, with one of one's own documents; nobody reviews their own proof |
| Two declarations for one year could be made at once | The database allows one open declaration a person and year |
| The year activated by hand switched back to the current year when the server restarted | A year activated by hand stays active; a new year becomes active when it is created on 1 April |
| One set of years and settings for the whole system | Each company has its own |

**What changes in pay**: until now, Avenza had no tax settings, so payroll used HRMS's built-in 2025-26 new-regime fallback. It now uses the company's settings, starting from HRMS's own. Compared with the real code (`compare-tds.mts`), with no declaration:
- up to ₹50 lakh a year, TDS changes by at most 9 paise a month, because HRMS's slabs start at ₹4,00,001 rather than ₹4,00,000;
- above ₹50 lakh a year, TDS rises, because HRMS's settings add surcharge (10% to 25% in the new regime), which the fallback never had. For example ₹4.5 lakh a month: ₹1,02,050 → ₹1,12,254.90; ₹10 lakh a month: ₹2,73,650 → ₹3,14,697.40;
- the old regime and declarations now work: ₹1 lakh a month in the old regime with ₹2 lakh declared pays ₹8,883.31 a month, against ₹13,649.95 with nothing declared.

**Questions for the owner's CA** (nothing changed for them)

| # | What HRMS does | Effect |
|---|---|---|
| 21 | Uses the active year's slabs for every payslip, even one for March generated after 1 April | A late March payslip can use the new year's slabs |
| 22 | Divides a year's tax by 12 every month, whatever was taken before | Tax taken does not catch up after a raise or a mid-year declaration |
| 23 | Takes the whole declared total off in the old regime, including HRA, LTA and other deductions, with no check of rent paid or the 80C + 80CCD limit together | Tax may be too low if declarations are generous. Proofs are reviewed by HR, not checked by the system |
| 24 | Applies surcharge without marginal relief (question 9 is the same for cess) | Just above ₹50 lakh, tax can be more than the income above the threshold |
| 25 | Has no Form 16, Form 24Q or challan | Year-end tax certificates and returns are made outside the system |
| 26 | (2026-12-12) Travel by km, daily allowance and expenses paid through payroll default to no income tax, PF, ESI or PT; HR ticks each and confirms it per component | A fixed daily allowance is usually taxable salary while a reimbursement of actual costs is not; the default may under-deduct for DA |
| 27 | (2026-12-12) Whether a daily allowance counts as wages for ESI and under the Code | If it does, DA should have the ESI (and possibly PF) tick on |
| 28 | (2026-12-12) A correction after a payslip was paid goes to the next open month as a plus or minus line; payroll is never reopened | A large minus line can make that month's net pay low |
| 29 | (2026-12-14) A monthly incentive or commission is suggested with income tax, ESI and PT ticked and PF not; a quarterly or yearly one without ESI. HR confirms each | ESI counts incentive paid at intervals of two months or less as wages; the default follows that |
| 30 | (2026-12-14) Under the Code basis, incentive and commission not ticked for PF are excluded pay, so the part over half of total pay is added back to PF wages | A mostly-commission employee pays PF on a large share. Whether the add-back also applies to gratuity and bonus is not built |
| 31 | (2026-12-14) A commission-based employee is topped up to the minimum monthly wage HR enters, pro-rated by paid days; the top-up counts for PF, ESI, PT and income tax | The minimum is entered per person; Avenza holds no state rate tables |
| 32 | (2026-12-14) Commission agents (not employees): TDS on commission at 2% with PAN, 20% without, once the financial year's total passes ₹20,000, then on the whole year (catch-up). Section printed "194H", a company setting because it is renumbered under the new Income-tax Act from FY 2026-27 | Confirm the rates, threshold, the section to quote, and that the credit date is the approval date |
| 34 | (2026-12-14) Tax on one-off pay is each company's choice: all in the month paid (default) or spread over the months left to March | Confirm both are acceptable under s.192 (TDS on the estimated year's salary) |
| 35 | (2026-12-14) A commission agent's travel claims and expenses are reimbursed separately with no TDS; TDS on commission is only on the commission | Confirm reimbursement of actual expenses to an agent, billed separately, needs no TDS |
| 33 | (2026-12-14) The quarterly report lists each agent's PAN, amount, TDS and dates for Form 26Q; deposit challans and the return itself are made outside the system | No challan or 26Q file is generated |

**Tests**: 14 database tests (HRMS's settings once per company, also when many ask at once, copying the previous year, Enterprise only, settings changes recorded and one default, a year set by hand kept, declarations within limits, drafts only, nobody verifies their own, the approver, payroll using the verified declaration and the company's settings, proofs, company separation), 2 web tests. Removing each of 37 protections makes a test fail; 8 needed new tests first (payroll using only the person's own declaration, a decided declaration not decided again, viewers not reviewing proofs, another company's regime left unchanged, setup when many ask at once, a year set by hand kept, HRMS's wording for a second declaration, and somebody else's draft refused by the service itself). A browser walk-through on the demo: Priya declares under the old regime (80C kept at ₹1.5 lakh when more is typed), adds a proof with a file, submits; HR accepts the proof and verifies; the tax settings and approver screens; phone width; a manager refused the HR screen and allowed My Tax.

**Not tested**: real email, PostgreSQL 16.

**Next**: Step 2.6, appraisals (below).

### Step 2.6, part 1: appraisals (2026-12-02)

Moved from HRMS `appraisals`, with the fields and steps of its screen: cycles (name, description, dates, self, manager and HR review deadlines), each person's review with goals (title, description, weightage, target, achievement, self and manager rating), and the steps draft → self review → manager review → HR review → completed → acknowledged.

**Screens**: People → Appraisals (`hr_appraisals`: Reviews and Cycles) and People → My Appraisal (`hr_my_appraisal`, everybody with an account: their own review, and a "To review" tab for reviewers).

**Who does each step** (HRMS's screen showed it; its server did not hold to it)

| Step | Who |
|---|---|
| Cycles, starting reviews (one, or "everybody" with their reporting manager as reviewer), choosing the reviewer | HR |
| Goals, achievements, self ratings, self review | The employee, on their own review. Goals while a draft or submitted; achievements and self ratings only while a draft, as in HRMS's screen |
| Send to the manager | HR |
| Goal ratings and the manager review | The reviewer. HR with full access when the reviewer cannot, and it is recorded |
| Final rating, promotion, salary increase, training needs, completing | HR |
| Acknowledging | The employee |

Nobody does the manager or HR step on their own review, and nobody is their own reviewer. Wage workers are left out, because they cannot sign in.

**HRMS faults fixed**

| HRMS | Avenza |
|---|---|
| An ordinary employee could not add goals or submit a self review: the server needed HR edit access | The employee does both on their own review |
| Anybody with edit access could set any status or change anybody's comments and ratings | Each step moves only from the step before, by the people above |
| "Salary increase" and a cycle's description were never saved: the columns did not exist | Both are saved |
| The manager's overall rating was taken from the final rating box | It has its own |
| Goals belonged to a cycle and person, and could be added for anybody | They belong to the review, and only its employee adds them |
| One person could have two reviews in a cycle | One a cycle |

Added: in-app messages (HRMS had none) when a review starts, when it is sent to the reviewer, and when it is completed. Ratings are 0 to 5 in halves.

**Tests**: 10 database tests, 3 web tests. Removing protections: 31 removed one at a time. Each real one makes a test fail, after one test was added (nobody else edits an employee's goals). Three are also held by the database query itself (one review a cycle; a goal changes only at its step), so removing the first check alone changes nothing. A fourth removes a company filter from a person's own list, where the person's id is already enough. A browser walk-through on the demo: HR creates a cycle and starts reviews for everybody; Priya adds two goals, rates herself and submits; HR sends it to her manager Suresh; Suresh rates the goals and submits; HR gives the final rating with a salary increase and completes it; Priya acknowledges it on a phone; a manager is refused the HR screen.

**Next**: Step 2.6, part 2: recruitment and the careers page (below), then offers, onboarding and offboarding.

### Step 2.6, part 2a: recruitment and the careers page (2026-12-02)

Moved from HRMS `recruitment` and `careers`, with its fields and statuses: jobs (HRMS job requisitions: title, department, location, grade, type, experience and salary ranges, description, requirements, responsibilities, skills, openings, closing day, hiring manager), applications, interview rounds and the dashboard. Jobs are numbered JOB-0001 per company, as HRMS did.

**Screens**: People → Recruitment (`hr_recruitment`: Overview, Jobs, Applications), and each company's public careers page at `/careers/<company address>`, linked from the Recruitment screen.

**Who does what**

| | Who |
|---|---|
| Look | HR with read access |
| Open, edit, publish, hold and close jobs; add applications from elsewhere (referral, job board, walk-in); move applications, rate them, schedule interviews and record outcomes | HR with change access |
| Cancel a job | HR with full access |
| Apply | Anybody, on the careers page, without signing in |

**The careers page**: only open jobs whose closing day has not passed, and only for a company that is active and has recruitment in its plan. Anything else (a wrong address, a suspended company, a plan without recruitment) is the same "not found", so the page never shows which companies use the product. It shows the department, place, experience, salary when given, and the job's text; never staff names. Applying needs the applicant's agreement to the company keeping their details (stored with the time). The resume is a link, as in HRMS, not an upload: a public upload would need virus scanning first. Limits: 60 reads and 10 applications a minute from one address (HRMS's limit). A second application from the same email to the same job, or one filling a field hidden from people (a robot trap), gets the same thank-you and is not saved, so the form cannot be used to learn who applied. The job's hiring manager gets an in-app message for each new application.

**HRMS faults fixed**

| HRMS | Avenza |
|---|---|
| The careers page read jobs through a signed-in route, so it never showed any | `/careers/<company>` is public, one company per address |
| The careers form sent `noticePeriod` (dropped) and skills and education as JSON text (refused) | The form sends what the server reads |
| A job's status could be set to anything at any time | Draft → open → on hold / closed; cancelled from any of the first three; closed and cancelled jobs are no longer edited |
| Interviews could be scheduled for rejected or hired applicants, with anybody (even outside the company) as interviewer | Only for applications in progress, with the company's own active people; a result and rating only once the interview is completed |
| The same person could apply to a job any number of times | Once a job for each email |
| "Filled" was never counted | Counted from hired applications |

**Tests**: 10 database tests, 4 web tests. Removing protections one at a time: 35 of 36 caught; the one left (a closed job cannot be edited) is held twice, so removing either check alone changes nothing. A browser walk-through on the demo: HR opens and publishes a job; a stranger on a phone opens the careers page, cannot send without agreeing, and applies; HR shortlists and rates the application, schedules Suresh for a round and records a pass; a manager without the HR role is refused the screen.

**Next**: Step 2.6, part 2b: offers, onboarding and offboarding.

### Step 2.6, part 2b: offers, onboarding and exits (2026-12-02)

Moved from HRMS `offers`, `onboarding` and `offboarding`, with their fields, statuses and stages, each its own module as in HRMS. Migration `20261202190000_hr_lifecycle`.

**Screens**: People → Offer Letters (`hr_offers`), Onboarding (`hr_onboarding`) and Exits (`hr_offboarding`), plus "Make an offer" on an application in Recruitment, which fills the offer from the application (name, email, job, the job's department, expected CTC).

- **Offers**: candidate, position, department, yearly CTC with an optional breakdown (one component a line, with its total shown), joining day, accept-by day, terms. Draft → sent → accepted, declined or expired; a draft or sent offer can be revoked. Only a draft is edited. Sending moves the application to "offered"; a refusal moves it to "withdrawn"; one live offer an application. HR sends the letter themselves and then marks it sent: there is no letter template or email yet (HRMS had none either).
- **Onboarding**: HRMS's stages, offer sent → offer accepted → documents → verification → orientation → complete, one at a time. An accepted offer starts a record at "offer accepted"; HR can also add a joiner by hand. Joining days, a buddy (told in-app), a checklist of items ticked off, notes. Completing needs the joiner's employee record linked (added in Employees first) and the day they joined; the application they came from is then marked hired.
- **Exits**: exit type (resignation, termination, retirement, contract end, mutual), resignation and last working days, notice, the five clearances (HR, IT, finance, admin, manager), assets returned, the full and final settlement (pending, processing, paid, and an amount), experience and relieving letters, and an exit interview (interviewer, day, rating, reason, would rejoin, feedback, suggestions). The person's manager is told when an exit starts.

**Completing an exit ends the employment**, through the same step as Employees → status: sign-in stops, the person's team moves to the next active manager up, and the last working day is kept as the exit day. A termination ends as "terminated", every other type as "inactive". It needs all five clearances and the last working day, and cannot be done before that day. **For the owner**: this affects payroll exactly as changing the status in Employees does today. The settlement amount is recorded, not worked out: nothing computes it.

**Who does what**

| | Who |
|---|---|
| Look | HR with read access to that module |
| Draft, edit and mark offers sent, record the answer or expiry; add joiners, move stages, link the employee, buddy and checklist; start exits, record clearances, assets, settlement and the exit interview | HR with change access |
| Revoke an offer, cancel onboarding, complete or cancel an exit | HR with full access |

Each module serves its own list of departments and people for its forms, so an HR role with only that module is enough. Nobody starts their own exit, nobody interviews themselves, and only a super admin starts a super admin's exit. Managers without an HR role are refused all three screens.

**HRMS faults fixed**

| HRMS | Avenza |
|---|---|
| An offer could be edited after it was sent, and set to any status at any time | Only drafts are edited; the steps above only |
| Onboarding took any stage at any time; its checklist was never shown | One stage forward at a time; finished records no longer change; the checklist is on the screen |
| An exit could be completed with no clearances and no last working day, and nothing changed for the employee | All five clearances and the last working day needed; completing ends the employment |
| One person could have several exits open | One open exit a person (held by the database too) |
| The exit interview was on the server but had no screen | On the exit screen |

HRMS's offer-letter CTC structures page is not copied: Avenza's Compensation already holds salary structures.

**Tests**: 9 database tests, 2 web tests. Removing protections one at a time: 34 of 39 caught; the 5 left (only drafts edited, twice; finished onboarding and exits not changed; one onboarding record an employee) are each held twice, by the check and by the update's own condition or a unique index, and the tests do check the refusal. A browser walk-through on the demo: HR makes Anjali an offer from her application (a bad breakdown line stops the save), marks it sent and accepted, moves her onboarding to orientation, is told to link the employee before completing, adds Suresh as buddy and a checklist; starts Amit's resignation, records all clearances, two assets, a settlement in progress and the exit interview, and is told the exit can be completed from the last working day; a manager is refused all three screens.

**Next**: Step 2.6, part 3: licences and statutory reports (`hrms.compliance`).

### Step 2.6, part 3: licences, certifications and statutory registers (2026-12-03)

Feature `hrms.compliance` (Enterprise) now opens two modules. Migration `20261202200000_hr_licences`.

**Licences and certifications** (People → Licences, module `hr_licences`), moved from HRMS `licenses` with its fields:

- Licences: employee, licence name, number, issuing authority, issue and expiry days, how many days before expiry to warn (HRMS default 30), and a "still needed" switch (switched-off licences are kept on record). Each is valid, expiring soon (inside its own warning days), expired, or switched off.
- Certifications: employee, name, issuing body, credential ID, issue day, and an optional expiry day.
- A "To renew" list at the top of the screen (expired and expiring licences, soonest first), counts by state, filters and search. The HR dashboard shows "Licences to renew" to those who can open Licences, as HRMS's dashboard did.
- Only people still employed can be given a new licence or certification. Days are the company's own, not the server's.

| | Who |
|---|---|
| Look | HR with read access |
| Add, edit, renew, switch off | HR with change access |
| Delete a record added by mistake | HR with full access |

**HRMS faults fixed**

| HRMS | Avenza |
|---|---|
| The add-licence form sent `licenseType` where the server needed `licenseName`, so no licence could be added from the screen | The form sends what the server reads |
| The certification form sent `issuingOrganization` where the server read `certificationBody`, so it was lost | Kept |
| Both lists were open to anybody signed in | Company admins and HR roles only |
| Nothing could be edited from the screen | Edit, renew, switch off, delete |
| The expiry warning left out licences already expired, and used a fixed 90 days instead of each licence's own warning days | Expired ones first, then each licence's own warning days |

HRMS's licence "notifications" were sample data only; no reminder is sent here either. HRMS kept a document path on each record that its screen never used; documents stay in Employees → Documents.

**Monthly statutory registers** (People → Statutory Registers, module `hr_statutory`). HRMS had none; the owner chose monthly registers from saved amounts (2026-12-03).

- PF (UAN, basic, gross, days worked, unpaid days, employee and employer PF), ESI (ESI number, gross, overtime, days worked, employee and employer ESI), professional tax (gross, state from the address, PT) and TDS (PAN, gross, overtime, TDS), one row a person, with totals.
- Only approved or paid payslips (chosen as on the bank sheet), and only people with that deduction. **Nothing is worked out again**: every amount is the one saved on the payslip, so the registers always agree with payroll. The employer's PF is not split into pension and PF; that split, needed for the EPFO ECR file, is for the company's CA to confirm before it is built.
- A warning names anyone with a deduction but no UAN, ESI number or PAN on their record.
- On screen PAN shows only its last four characters. The Excel or CSV download has it in full, so it needs full access, is limited to 5 a minute and is recorded, as the bank sheet. A PAN that cannot be read stops the download rather than leaving the cell empty.

**Also fixed in parts 2a and 2b**: offers, exits and the careers page compared days with the server's UTC date instead of the company's. In India, until 05:30 an exit could not be completed on the last working day, an offer could be sent on the day after its accept-by day, and a job disappeared from the careers page five and a half hours before its closing day ended. All use the company's date now.

**Tests**: 6 database tests for licences, 4 for registers, 4 web tests. Removing protections one at a time: licences 28 of 29 caught (the one left, a company filter on the state filter, is held again by the list's own company filter); registers 17 of 17. A browser walk-through on the demo: HR adds Priya's drug licence expiring in 12 days and Amit's driving licence that expired 3 days ago; both show under "To renew", the expired one first; renewing it from that list leaves only Priya's; a certification with no expiry is added; the HR dashboard shows 1 licence to renew; the November PF register lists the 6 paid payslips with totals and warns that none of them has a UAN, and its CSV matches the screen; ESI and TDS are empty because no demo payslip has them; a manager is refused both screens.

**Next**: Step 3, the mobile app.

## Step 3 — Mobile app, part 1: identity, plan and account answers (2026-12-03)

**New identity.** The app was a copy of the Medigrand app. It is now **Neusaat Avenza**, package `com.neusaat.avenza` on Android and iOS (it was `com.medigrand.mgavenza` and `com.neusaat.pharmarep.pharmarepMobile`). The Kotlin sources of the app and of its diagnostics plugin moved to `com/neusaat/avenza`, and the native channel names, notification channel name, map user agent, app-lock and permission texts, onboarding and update screens all say Neusaat Avenza. A company with no branding of its own shows "Neusaat Avenza" with the initials NA.

- **Server address by build type** (updated 2026-12-07, `lib/core/config/app_endpoints.dart`): debug builds use the local demo API (`http://localhost:4300/api/v1`, through `adb reverse`), release builds use production (`https://api.avenza.neusaat.com/api/v1`). `--dart-define=API_BASE` / `WEB_APP_URL` still override; `.env` is read in debug builds only.
- **Firebase.** The Android build uses `google-services.json` only if it is for `com.neusaat.avenza`. Any other file (the Medigrand one is still in the local folder, git-ignored) is skipped with a warning, so push can never go through another company's Firebase project. The workflow writes the file from the `GOOGLE_SERVICES_JSON_B64` secret.
- **Still needed from the owner:** the logo (the launcher icon is still made from the old mark by `tool/build_app_icon.dart`), the new Firebase project and its `google-services.json`, the Play Store listing and its privacy policy link, the upload keystore, and the `MOBILE_API_BASE` and `WEB_APP_URL` settings once the server exists (Step 4). The Dart package is still called `pharmarep_mobile` internally; nobody sees that name.

**The three answers about the company and the account.** All three arrive as a 403 and used to read "You no longer have permission":

| Answer | Before | Now |
|---|---|---|
| `FEATURE_NOT_ENABLED` (not in the plan) | "No longer have permission", which sends people to their manager | "Not part of your company's plan. Ask your company admin." The module list already hides what the plan leaves out |
| `TENANT_INACTIVE` (subscription suspended or expired) | Empty screens, one refusal at a time; queued work retried on a timer for ever | One "Your company's account is paused" screen (or "has ended"), with Check again and Sign out. Queued work is held, and sent once the company is active again |
| `EMPLOYEE_SELF_SERVICE_ONLY` (office staff) | A grid of field screens that all refused | One screen: "This app is for field teams", with a button to the web app |

- The screens are chosen from `/rbac/effective`, which already sends the role and the subscription status. A refusal in the middle of a session refreshes it, so the screen follows within a moment.
- **Offline queue.** A paused company or an office-staff account holds the queue instead of retrying it, like the existing HR-inactive hold, and a permission refresh rechecks it.
- **Server fault fixed.** When a queued change was replayed and refused for the plan or the account, the server stored the refusal as final, so sending it again after the plan was restored replayed the same refusal for ever. Those three answers are now "blocked": kept on the phone, with no stored result, so they can be sent again.

**Found and fixed locally, needs a decision before release.** The app uses a patched copy of the `llama_flutter_android` package (on-device AI, with grammar support) that lived only in the old repo's git-ignored `third_party/` folder. Without it the app does not compile, and neither would a fresh clone or the release workflow. It is copied locally (git-ignored) for now; it has to be committed to this repo (it is MIT-licensed, 28 MB without build output) or published before the first release build.

**Tests.** 16 new mobile tests for the answers, the screens and the queue, 6 for the new identity (including one that fails if any Medigrand identifier comes back), and 6 new API tests for the replay. Mobile: 2,852 pass; the same 65 tests failed before this work and still do. API: the same 34 known failures. Removing the new protections one at a time: mobile 12 of 12 caught, server 6 of 6. `flutter analyze` reports no errors or warnings.

## Step 3 — Mobile app, part 2: self-service on the phone (2026-12-05)

Copied from the HRMS mobile specification (`_reference/hrms/FLUTTER_MOBILE_SPEC.md`, 6.7–6.16). The screens call the same API as the web People pages, with the same wording. No API route changed.

| Screen | Module (plan) | What it does |
|---|---|---|
| My Leave | `hr_my_leave` (Workforce) | Balance by year, apply (the server counts the days and the form shows its count), cancel a waiting request, ask to take back approved leave, comp-off claims from days worked off, holidays, the team's leave for the next 30 days, and for managers the requests waiting for them (approve, or reject with a reason). |
| My Attendance | `hr_my_attendance` (Workforce) | Month totals and each day: times, hours, source (device, field day), shift, late and short hours, and what the calendar expected on unmarked days. Read only, as on the web. |
| My Overtime | `hr_my_overtime` (Enterprise) | Claims, days past the shift to claim, claims waiting for the person's decision. A decision sends the level on screen, so a second tap cannot decide the next level. |
| My Payslips | `hr_my_payslips` (Enterprise) | Paid payslips only, the latest first, the full payslip, and the PDF through the share sheet. |
| My Incentives | `targets` (Pro) | The estimate for each running scheme, why it does not qualify, and approved and paid payouts. |

- **Who sees them.** Each screen is shown and reachable only when the plan and the person's role include its module, as on the web. The screens sit in the menu's Personal group, and storekeepers keep them in the warehouse workspace.
- **Office staff** now get their own leave, attendance, overtime and payslips on the phone from their home screen. Their menu holds only those screens, and anything else still sends them back to that home screen. Before this, they had only a link to the web app.
- **What the phone sends.** Never the number of leave days, overtime hours, threshold or rate; the server works those out. Hours are sent only for an overtime day with no attendance hours.
- **Plan page.** HRMS leave, attendance, overtime and payroll are now marked as also on the phone (`mobile: true`). The company plan page says "Each person's own part is also in the phone app." The company-wide HR screens stay web only. The demo's catalogue was refreshed.
- **Wording.** The field attendance screen said "Awaiting HRMS" and "HRMS makes the final payroll decision"; it now says HR, and that accepted evidence counts toward the day in attendance (left over from 2.3). The old travel claims, payroll status and appeal screens still mention HRMS. They belong to the old external HRMS link and are to be reviewed with Step 5's branding clean-up.
- **Checked against the demo API.** Every self-service read answered 200 for a rep, a manager, a rep with a payslip and office staff (office staff get 403 on incentives, as intended), and the field names match what the phone reads, including the payslip detail and its PDF.

**Not done:** applying leave for someone else (the web has it for managers), comp-off claims for any day not suggested, tax declarations (`hr_my_tax`) and appraisals (`hr_my_appraisal`). These stay on the web. Nothing here works offline. Each screen loads from the server, and an offline send fails with a clear message instead of being queued, because the server must check balances and rules at the time of the request.

**Tests.** 21 new mobile tests (what is sent, what is read, each screen, menu and plan gating, and office staff routing in the full app) and the API catalogue test updated. Removing each of 13 safeguards makes a test fail. Mobile: 2,874 pass; the same 65 failed before this work. API: the same 34 known failures (one sales-target test failed once under load and passes alone). `flutter analyze`: no errors or warnings. Web type check passes.

**Next:** Step 4, the production server. Owner items for the app are unchanged: logo, Firebase file for `com.neusaat.avenza`, Play listing and privacy policy, upload keystore, `MOBILE_API_BASE` and `WEB_APP_URL`, and the decision on the llama fork.

## Step 4 — Production server set-up (2026-12-05)

A new, self-contained deploy set for one dedicated server. Nothing in it points at the old Medigrand install. How to use it: `DEPLOY.md`.

| Part | What it is |
|---|---|
| `docker-compose.prod.yml` | Its own PostgreSQL 16, Redis 7 (password, append-only, no eviction), MinIO with a private bucket and a read-write user only for the API (`minio-init`), API, worker, web and Caddy. One private network; only Caddy publishes ports. Health checks on every service. The old hardening is kept for the app containers (read-only filesystem, noexec `/tmp`, no capabilities, `no-new-privileges`). The database, Redis and storage addresses are built from `.env`, so each password is written once. |
| `infra/caddy/Caddyfile` | HTTPS for `APP_HOST` and `API_HOST` from `.env`; HSTS; `/internal/metrics` blocked; uploads capped at 210 MB (the API allows 200 MB). |
| `.env.production.example` | Placeholders only. The previous file had real-looking database and Redis passwords; it was replaced before any commit. `.env.prod.example` and `pharmarep.Caddyfile` were removed. |
| `scripts/ops/make-secrets.sh` | Writes `.env` with every password and key generated (hex), and the RS256 key pair in `secrets/`. Refuses to overwrite. |
| `scripts/ops/backup.sh`, `restore.sh` | Nightly `pg_dump` (checked with `pg_restore --list`, with company, user and migration counts and checksums), a MinIO mirror, and an rclone copy off the server. `restore.sh check` restores into a scratch database and compares the counts; `database` and `files` restore for real only with `--replace-live`. systemd timers in `infra/systemd` (backup nightly 02:30 IST, restore drill on Sundays). |
| `scripts/ops/deploy.sh` and the **Deploy Production** workflow | Builds on the server (no registry), backs up, migrates, refreshes the plan catalogue, restarts and waits for the API to be healthy. Runs only on a published release or by hand. `deploy-staging.yml`, which deployed on every push to `main`, was removed. |
| `scripts/ops/*` | Container names and paths updated; readiness is asked from inside the API container, since it has no host port. |

**API changes**
- **Start-up check** (`lib/production-config.ts`, API and workers). In production they refuse to start without: `JWT_SECRET` of 32+ characters; RS256 key paths when RS256 is on; `HR_DATA_ENCRYPTION_KEY` and `SELFIE_ENCRYPTION_KEY` as two different 64-hex keys; an https `WEB_URL`; https `CORS_ORIGINS`; and `SMTP_FROM` whenever SMTP is set. Missing SMTP or Sentry is a warning.
  - Two of these close real gaps. Selfies were silently encrypted with a key derived from `JWT_SECRET` when their own key was missing. Password-reset links were signed with the fixed text `dev-secret` when `JWT_SECRET` was missing, which is possible with RS256.
- **`/readyz`** no longer returns the database driver's error text in production; it is logged instead.
- **Reactivation emails**, copied from HRMS (`employees.service.ts`, `approvals.service.ts`):
  - When someone asks to reactivate an employee, the approver gets an email as well as the in-app notice.
  - When the request is decided, the person who asked gets an email, and the employee and their manager get in-app notices. The manager is skipped when they are the person who asked.
  - Emails go through the worker (`reactivation_email`); the queued job holds only ids. Nothing is sent for a request that is decided or withdrawn before the job runs, or to an account that is no longer active.
- **Document emails:** none. HRMS sends no email for documents, so they stay in-app as in HRMS. Comp-off and overtime emails already matched HRMS.
- **Branding:** the API docs title, report and PDF author, password-reset subject, integrity escalation subject, deactivation reasons, geocoder user agent and the default sender now say Neusaat Avenza. The HR report sender falls back to `SMTP_FROM`.

**Web.** The Content-Security-Policy is built in `lib/csp.ts`. A production build allows connections only to its own API and to `nominatim.openstreetmap.org` (address search), where it used to allow any https or wss address. It adds `upgrade-insecure-requests` when the API is on https.

**Verified on this machine** (no Docker here, so the compose stack itself was not run):
- A fresh scratch database built with `prisma migrate deploy` (130 migrations), then `seed-entitlements` and `create-platform-admin`.
- The backup and restore drill on scratch databases, using the same scripts with local PostgreSQL tools (`PG_LOCAL=1`):
  - `check` passes on a good backup;
  - it fails on a count mismatch and on a corrupted dump;
  - `database --replace-live` replaces the target and refuses without the flag.
  - All scratch databases were dropped afterwards.
- `make-secrets.sh` output passes the new start-up check (only the Sentry warning remains).
- A production `next build` with the CSP checked in the build output.
- The compose file parses.

**Tests.**
- New: 6 for reactivation emails, 6 for the start-up check and 3 for the CSP.
- The deploy-file test was rewritten to guard the new set: worker and secrets, ports only on Caddy, hardening, no local storage, migrate before restart, no deploy on push. Removing three of these safeguards makes it fail.
- Full API run: the same 34 known failures. API and web type checks pass.
- Web tests: 241 pass. The 2 failures are in code this step did not touch: travel-summary wording (`lib/travelSummary.test.ts`) and a search-icon check on `OrgRoutePlanner.tsx`.

**Not done:**
- The first real start on a server, which needs the owner items below.
- The login page shows the oldest company's name and logo when no company is named in the address (`/auth/branding` without `?tenant=`). With many companies, that shows one customer's branding to everyone. This goes to Step 5 with the isolation work.
- Metric names still start with `mgsales_`; nothing reads them yet.
- `docs/DEPLOYMENT.md` and other older documents describe the old install and are marked out of date.

**Needed from the owner before the first start:**
- the server;
- the two DNS names;
- an SMTP provider, with SPF, DKIM and DMARC on the sending domain;
- an off-server backup bucket and its rclone remote;
- a Sentry project;
- the Firebase service account for push;
- a GitHub repository with the `production` environment secrets (see `DEPLOY.md`).

## Step 5 — Hardening before the first customer (2026-12-05)

**Company isolation.** `src/integration/company-isolation.integration.test.ts` drives the real app, in-process, through every registered route.
- **Reads:** a second company B is created with an owner, a manager, a rep and an office employee. Every GET is called as each of them, with path parameters aimed at other companies' records. Each response is scanned for any id belonging to another company.
- **Writes:** every POST/PUT/PATCH/DELETE is called as the owner, both empty and with a body full of other companies' ids. Other companies' rows are fingerprinted before and after.
- **Result on the last run:** 4,208 reads and 2,238 writes; no foreign id answered and no other company's row changed.
- **Leak found and fixed:** `GET /fraud/rep/:mrId/stats` answered an admin with zeros for a person from another company. It now answers 404.
- **Proof the sweep works:** it catches a planted read leak and a planted write leak.
- **To run it:** use a scratch database prepared by the other integration suites, with `SAAS_ISOLATION_DATABASE_URL`.

**Login page.** `/auth/branding` used to fall back to the oldest company's name and logo when no company was named, so the first customer's branding showed on everyone's login page. It now falls back to `PRIMARY_TENANT_SLUG` or the product's own branding.

**Deleting a company** (console, *Actions*, only when suspended or expired; type the code and a reason).
- 42 foreign keys between company tables were `RESTRICT`, so no company with orders could be deleted. They are now `NO ACTION DEFERRABLE` and the delete defers them to commit (migration `20261205120000_company_delete_no_restrict`). Deleting one product, stockist or person that has records is still refused day to day.
- Four tables had no key to the company at all and would have kept rows for ever: doctor portal tokens, mobile receipts, the mobile change feed and coaching cards. They now cascade (`20261205130000_company_tables_cascade`, which first removes orphans).
- The delete also removes the company's stored files (`<kind>/<companyId>/` and avatars) and its folders on the API server. Anything that cannot be removed is reported, and `scripts/purge-company-files.ts` retries it.
- The platform audit log keeps a record of each deletion.
- **Tested:** every company in a fully used database is deleted inside a transaction and rolled back (0 rows left, the other company unchanged). Deleting through the console route is tested end to end.

**Company data export** (console, *Actions*, with a reason; `POST /platform/tenants/:id/export`).
- A ZIP is streamed from the database: one CSV per table, a manifest with row counts, and a README.
- **Left out:** sign-in secrets (password and token hashes, webhook secrets, push and portal tokens, one-time codes) and replay bookkeeping.
- **Decrypted for the company:** Aadhaar, PAN and bank numbers.
- Text that a spreadsheet would run as a formula gets a leading `'`.
- The export is recorded in the audit log before any data leaves, and limited to 5 a minute.
- **Not included:** uploaded files (the runbook says how to provide them).
- **Tested:** against a real company, each table's count equals the database, no other company's id appears anywhere, the identity number appears in full, and Python's `zipfile` opens the archive. The ZIP writer is `lib/zip-writer.ts`; Node has none built in, and it streams, so a large company is never held in memory.

**Downgrade warnings** (known gaps in phase 3 and phase 4).
- A plan change or a feature switch-off that would leave open work behind is refused with `409 DOWNGRADE_IMPACT` until the operator confirms (`acknowledge`). Open work means:
  - open access cases or locked people, when compliance is removed;
  - active office employees, when HR is removed;
  - pending leave or overtime;
  - payslips not yet processed or paid.
- The console shows the list while the operator chooses (`GET /platform/tenants/:id/downgrade-impact`) and asks again on save.
- Nothing is closed or deleted by the downgrade.
- *Reset to plan* and *Copy from another organisation* do not warn yet.

**Load check** (`scripts/load-check.ts`, scratch databases only).
- **Synthetic company:** 1,532 people (5 management levels, 1,250 reps, 125 office staff), 20,000 doctors, 100,000 visits in the month and 18,372 leave requests. Results, best of 3:

| Check | Time |
|---|---|
| Leave approver lookup, whole company | 10 ms |
| My approvals (area manager, MD) | 18–22 ms |
| All leave requests, page 1 | 14–15 ms |
| Team calendar, whole tree, one year (16,860 rows) | 322 ms |
| Coverage analysis, admin (1,250 reps) | **12.0 s → 2.8 s** (fixed: territories fetched once per rep, called customers in one query per kind, reps in parallel batches of 8) |
| Representative performance, admin | 1.9 s |
| Visit register, admin (all 100,000 visits) | 5.4 s; a full month of every visit, so this is expected |
| HR reports (12) | under 60 ms each |

- **Bug found:** the *Representative Performance* report failed for every manager. The field-day query used `repId`, a column field days do not have. It is fixed, with a test.
- **Note for the product:** report scope for a manager is their direct reports plus the territories they head. A manager of managers whose territories are not set up sees only their direct reports in reports, although other screens show the whole team.

**Security review.**
- **Rate limits were not working.** The per-route limits (login 5 a minute, refresh, location ingest and so on) were registered after the rate-limit plugin, which reads them when each route is added. So all of them were silently ignored, and sign-in allowed 100 attempts a minute. They now come first. New: uploads are limited to 20 a minute per caller on every route that accepts a file. `plugins/upload-rate-limit.test.ts` checks login and console login are refused on the 6th try, uploads on the 21st, and that each upload pattern still matches a real route.
- **Stored files served by the API** (logos, avatars, product images, HR documents) now carry `Content-Security-Policy: default-src 'none' … sandbox`. Avatars and logos accepted any `image/*`, including SVG. An SVG with a script, opened directly, would have run on the API's own origin.
- **HR routes and imports:** covered by the isolation sweep above. Uploads already have type and size checks, except the detailing upload, which trusts the browser's file type. Those files are served only behind sign-in. Tighten it when detailing gets its next change.
- **Platform console:** separate login and secret, now with a working sign-in limit. There is no second factor yet; recommended before more operators are added.

**Old branding.**
- **Web icon:** the Medigrand "MG" mark is gone. Since 2026-12-05 the web uses the real Neusaat Avenza logo (`public/brand/`, built from the repo-root `public/avenza_logo.png` and `public/avenza_logo_gif.gif`).
- **Mobile:** the fallback initials are "NA". The mobile logo image itself (`assets/branding/logo_mark.png`) is still the old mark and waits for the Neusaat Avenza logo.
- **Sheet passwords and file names:** template sheet protection now uses `avenza-reference`, and downloaded template file names start with `avenza-`. The hidden template signatures (`MGAVENZA_*`) are unchanged, so templates already downloaded still upload.
- **Default code prefix:** now `AV`. Migration `20261205140000_pin_old_code_prefix` pins `MG` on any existing company without a prefix of its own, so its codes stay in one series. New companies always get their own; the create form can now set it (and the organisation code).

**Documents.**
- `docs/saas/operator-runbook.md`: creating a company, plans and features, invoicing, suspending, exports, deleting, common requests.
- Drafts for legal review: `docs/legal/terms-of-service.md` and `docs/legal/privacy-policy.md` (DPDP Act roles, rights, retention, sub-processors). Every point that needs a decision or a fact is bracketed.

**Not done in Step 5.**
- Read-only impersonation was not built. Support works from what the customer shows us, or from an export.
- ~~Reset to plan and copy features do not warn about open work.~~ Done in Step 6.
- The mobile logo.

## Step 6 — Pilot preparation (2026-12-05)

The pilot itself needs the production server and a pilot company. This step prepared everything that can be done before both exist. What happens next, and in what order: `docs/saas/pilot-plan.md`.

**Rehearsal of the whole customer lifecycle**, on the local demo (API 4300, web 3300).
- `scripts/pilot-rehearsal.ts setup` creates one company per plan through the console API. Each first admin accepts the invitation link and chooses a password, and a manager, a rep and an office employee are added.
- **Browser walk-through** (`apps/web/e2e/pilot-walkthrough.spec.ts`): every page in the menu, 85 of them, opened by:
  - the admin on all four plans;
  - every role on Core and on Enterprise.
  
  That is about 850 page loads. Nothing crashed, no API call answered 5xx, and nobody was sent back to sign in.
  - The 14 failures in the first run were all the development server compiling pages under load: a 2-minute first compile, then a half-written script on the next page. Each of those pages was rechecked once compiled, for the same roles, and all passed.
  - Pages outside the role behave calmly. Office staff are sent to the HR dashboard. Managers and reps see a few refused background calls on pages such as Orders or Plan, and the pages still render.
- `scripts/pilot-rehearsal.ts teardown`, for each company:
  - suspends it, and checks its admin is then refused at sign-in;
  - exports it, and checks the ZIP holds its 4 people;
  - deletes it.
  
  All four passed. The rehearsal operator account on the demo was deactivated afterwards.

**Post-deploy smoke check** (`scripts/ops/smoke.sh`). It checks the live site from outside, without signing anyone in or changing anything:
- readiness;
- the sign-in and console pages;
- the web CSP names its own API and nothing wider;
- HSTS, the http to https redirect, and that each certificate has at least 14 days left;
- metrics blocked;
- both APIs need a sign-in;
- CORS refuses other sites;
- no old branding;
- the sign-in limit is 5 a minute.

Run against the demo, everything passes except the two CSP checks. That is correct: the demo is a development build, whose CSP allows any address for hot reload. On the server they must pass.

**Step 5 leftovers closed**
- *Reset to plan* and *Copy from another organisation* now give the same open-work warning as a plan change. Integration test added; all 25 platform tests pass on a fresh database.
- The detailing upload now accepts only the types the web and mobile forms offer (PDF, PowerPoint, PNG/JPG/WEBP, MP4/MOV/WEBM). The stored type comes from the extension, never from the browser. Tests added.

**Still needed before the pilot**, from you; in order in `pilot-plan.md`, section 1:
- the server and domains;
- SMTP with SPF and DKIM, the backup bucket, Sentry and Firebase;
- the Neusaat Avenza logo;
- legal review of the terms and the privacy policy;
- a Play Store internal-testing release;
- the pilot company itself.

## People: users and employee records kept in step (2026-12-05)

Found in a UI walk-through: a person's sign-in and their employee record could disagree. The demo had a rep who could not sign in while People > Employees showed him Active, with no way back from either screen.

- **Sign-in state everywhere.** `signInOf` (employees.service.ts): `on`, `off`, `review` (a compliance case, decided only in Access Reviews) or `none` (wage worker). People > Employees has a Sign-in column (role, and any exception). The record shows role and state, with a banner for a compliance case. Org > Users and the Admin Console show the same state plus the employee code and record status.
- **Admin Console deactivate** of someone with an active (or on long leave) record now asks for a reason and goes through `changeEmployeeStatus` → record Inactive, team handed over, tokens revoked, the same as HR's status change. People without a record are locked as before.
- **Admin Console invite**, where the company has `hr_employees`, needs a joining date and creates the employee record in the same step (`createEmployee`; the invite email is the set-password link, not a temporary password). Admins can still be invited.
- **Restore sign-in** (`POST /hr-employees/:id/restore-sign-in`, Employees full, reason required): only for an active record whose sign-in is off (older data). Takes a seat, and follows reactivation approval: with it on, only the approver or the owner may. Inactive records come back through Change status; compliance locks through Access Reviews.
- **Reactivate on Org > Users and the Admin Console** (`PATCH /admin/users/:id/reactivate`): direct only for users without a record; people with one are sent to their record. Seat-checked. Deactivation replaced their password, so they use Forgot password.
- **Org > Users**: new wording, clicking a person with a record opens it.
- **Admin Console fix**: office employees were shown as "mr" in the role dropdown (that role was not an option, so saving could have made them an MR). They now show a label.
- **From HRMS**: IFSC fills the bank and branch (`GET /hr-employees/ifsc/:code`, Employees write). As in HRMS, it asks `ifsc.razorpay.com`; only the IFSC is sent, answers are kept in memory, and failures say to type the bank yourself. **The production server needs outbound HTTPS for this.** Passport photo: a new document type `photo` (migration `20261205150000_hr_document_photo`); the newest one shows on the record. No welcome letter (user decision). Delete is still not offered (not approved).
- **Verified**: 9 new database tests (`people-sync.integration.test.ts`), 4 web tests, and a browser walk-through on the demo (list, compliance banner, Restore sign-in, IFSC with the live service, Users and Admin Console actions, the deactivate dialog, photo upload).

## Plan renewals and expiry (2026-12-05)

Checked how a company's paid period ends, then added reminders. Pay is not involved.

- **Fixed: the last paid day counts in full.** `Tenant.validUntil` is a calendar date saved as midnight UTC, and was compared as an instant, so "valid until 31 Dec" blocked an Indian company at 05:30 on 31 Dec. Now it is the last paid day in the company's time zone (`services/platform/renewal.ts`, used by `effectiveStatus` and the console). Extending to today is allowed.
- **Fixed: the console's status filter.** It used the stored status, so a company whose date had passed was listed as active. It now filters by effective status (days counted in India for the filter). New filter **Renewal due (30 days)**, soonest first, and two counts at the top of Organisations (due in 30 days; ended, not renewed) that filter the list. Rows and the company page show days left; the company page lists the reminders sent.
- **Reminders** (`services/platform/renewal-reminders.ts`, worker `renewal.worker.ts`, daily at 09:00 India time and once at start). Stages 30, 14, 7, 3, 1 and 0 days before, the day after, and a week after. Each stage is sent once per paid period (table `TenantRenewalNotice`, written before sending; migration `20261205160000_tenant_renewal_notice`); a renewal starts a new set; a missed day sends only the current stage. Company admins: email and in-app at every stage before the end, email only after. Everybody else: one in-app notice at 3 days and on the last day. Suspended companies and those ended over 60 days ago get nothing. The platform owners get one email a day listing what went out. `BILLING_CONTACT_EMAIL` names who to contact.
- **In the app**: a banner for admins from 30 days before (link to My plan) and for everybody else for the last 7 days, hidden for a day when closed. My plan shows "Paid until", days left and the contact. The sign-in message after expiry says the plan has ended or is paused and the data is kept.
- **Admin Console**: the Billing tab was a placeholder ("Free trial", "Stripe deferred"); removed. `?tab=billing` opens Settings > My plan.
- **Not built**: a grace period after the last paid day (the company is blocked the next day, as before); renewal banner in the mobile app (phone users still get the in-app notices).
- **Verified**: 12 rule tests, 6 database tests (`platform-renewals.integration.test.ts`), 4 web tests, and on the demo: extended Demo Pharma to 17 Dec 2026 from the console, then checked the console list and company page, the owner's banner and My plan, and ran the reminder job once (stage 14, two admins notified in the app; email failed as the demo has no mail server).

## Found while preparing the UAT tracker (2026-12-05)

- **Pages outside the plan.** The menu hid them, but 53 pages have no guard of their own, so typing an address (for example `/rcpa` on Core) opened an empty screen; the API already refused the data. `/rbac/effective` now returns `notInPlan` (the plan's blocked modules), and the app layout shows "Not in your plan" for any page whose menu item's module is in it (`planBlockFor` in `apps/web/lib/nav.ts`). Only the plan is checked, never the role, so pages that office staff or warehouse staff reach through their own allow-lists are unaffected. Role-based "No access" stays with `ModuleGuard` and the API.
- **Office employee without HR.** On Core and Pro an `employee` login (for example someone who stopped being warehouse staff) was sent to the HR dashboard, which the plan does not include. It now lands on Company Updates.
- Verified: web tests for the page lookup, the database test for `notInPlan`, and on the demo: Core `/rcpa` and `/people/employees`, Workforce `/people/payroll` show "Not in your plan"; Workforce `/people/employees` and Core `/doctors` still open; the Core office employee lands on Company Updates.

## UAT run (2026-12-05)

The tracker in `docs/saas/uat-guide.md` was run in full in a browser against the demo (one company per plan plus Demo Pharma): 251 passed, 0 failed, 28 blocked (left for hand testing, reasons in the tracker). Fixed during the run:

- **Suspended company, page reload** (`apps/api/src/routes/auth.ts`, `apps/web/lib/apiClient.ts`): `/auth/refresh` now answers 403 `TENANT_INACTIVE` for a suspended or expired company (before replay detection, since suspension revoked the tokens), and the web keeps that reason through its sign-out redirect, so the sign-in page explains it. Test in `saas-platform.integration.test.ts`.
- **Uploaded logos locally** (`apps/api/src/lib/storage.ts` `requestOrigin` uses `req.host`, which keeps the port; `apps/web/lib/csp.ts` adds the API origin to `img-src`). Production (https, no port) was not affected. Tests in `storage-public-url.test.ts` and `csp.test.ts`.
- Unit suites unchanged apart from the known failures (API 34, web 2).
