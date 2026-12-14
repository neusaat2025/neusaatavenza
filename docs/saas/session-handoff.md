# Session handoff — where the build stands (2026-12-05)

Read this first when picking the work up in a new session. It summarises state and open threads; details live in the linked docs.

## State

- **Built and tested locally:** launch-plan Steps 0–5, plus the Step 6 pilot preparation:
  - the platform console, plans and features;
  - Core and Pro field force, with incentives;
  - Workforce and Enterprise HRMS: leave, attendance, shifts and overtime, biometric devices, field attendance, payroll, PF/ESI/PT/TDS, appraisals, recruitment, onboarding and exits, licences;
  - the mobile app (rebranded, with HR self-service);
  - the production deploy set;
  - hardening: isolation sweep, company delete and export, downgrade warnings, rate limits, load check;
  - the pilot rehearsal.

  The full record is in [launch-plan.md](launch-plan.md), "Progress".
- **Not committed.** The repository has no commits and no GitHub remote; all work is staged (`git add`). The first commit and push wait for the user to give a repository address, or to approve creating one with `gh`.
- **Not deployed.** The production server does not exist yet. Deploy steps: `DEPLOY.md`. Pilot checklist: [pilot-plan.md](pilot-plan.md), section 1.

## Waiting on the user

1. A GitHub repository for this code; then commit and push.
2. The server, two domain names, SMTP, an off-server backup bucket, Sentry and the Firebase project `com.neusaat.avenza`.
3. ~~The Neusaat Avenza logo.~~ Done 2026-12-05: see "Logo" below. The old MG `logo.jpeg` was deleted.
4. A lawyer's review of `docs/legal/*` and the bracketed facts filled in.
5. Answers to the open payroll questions for the CA (launch-plan.md, Steps 2.4 and 2.5).
6. Whether to add the web-only self-service screens to the mobile app. Suggested order: My Profile and My Documents, then My Appraisal and My Tax. Mobile already has leave (balances, apply, holidays, team away), attendance calendar, overtime, payslips, incentives and manager approvals.
7. The pilot company.

## People: users and employee records (2026-12-05)

Sign-in and the employee record are kept in step; see launch-plan.md, "People: users and employee records kept in step". The demo API runs without watch: restart it (port 4300, `start-api.cmd` in the demo folder) after API changes. The IFSC lookup needs outbound HTTPS on the production server.

## Web testing by hand (UAT)

Guide: [uat-guide.md](uat-guide.md). Tracker with cases, logins and results: `C:\Users\Admin\Applications\neusaatavenza-demo\uat\Avenza-UAT-Tracker.xlsx` (outside the repo: it holds passwords). Four Rehearsal companies (one per plan, slug ending `-gzern`) were added to the demo on 2026-12-05 for it; remove them afterwards with `pilot-rehearsal.ts teardown`.

Android was tested on 2026-12-06 (guide section 9, tracker sheet "8 Android").

## Decisions of 2026-12-06

- **AI is off for everyone.** `AI_FEATURES_AVAILABLE = false` in `apps/api/src/services/ai-policy.service.ts` overrides each company's AI setting, and switching AI on in company settings is refused. With it off: web Insights, Predictions and "AI availability" are out of the menu and redirect to the dashboard (`isAiPage` in `lib/nav.ts`); the Predictions API refuses; the Access Control rows for My Agent and Insights are hidden (values kept); mobile hides My Agent, Insights and Predictions (`PermissionState.canModule`), the receipt reader and category suggestions on expenses, and the daily brief switch. The "Insights" menu group is now "Reports". Rule-based helpers (carry suggestions, suggested route order, overtime days from attendance, the analytics executive summary) stay. To offer AI again, set the constant to true; each company's setting then applies.
- **Professional Tax in full.** See launch-plan.md, "Approved 2026-12-06".
- **Leave and overtime approvals on mobile.** They already existed in My Leave and My Overtime. Now the notifications (`/people/leave`, `/people/overtime`, `/people/payslips`) open those screens, and the manager home "Waiting on you" shows Leave and Overtime counts (`features/hr_self/hr_approval_counts.dart`).
- The feature description of `sfa.analytics` changed in the catalogue; production picks it up when the entitlement seed runs (the demo row was updated by hand).

## Logo

The source files are `public/avenza_logo.png` (transparent, high resolution) and `public/avenza_logo_gif.gif` (8-frame glow sweep, white background) in the repository root. Everything else is built from them:
- **Web:** `apps/web/public/brand/` (`avenza-mark.png`, `apple-touch-icon.png`, `avenza-logo-animated.gif`) and `apps/web/app/favicon.ico`. `PACKAGED_BRANDING.iconUrl` points at the mark; `components/brand/AvenzaLogo.tsx` draws it on a white plate. The animated version is on the sign-in page, the platform console sign-in and the page-loading screen; the still mark is in the header chip, the platform console sidebar and the favicon. A company's uploaded logo still replaces the mark in the header and on sign-in.
- **Mobile:** `dart run tool/build_app_icon.dart && dart run flutter_launcher_icons` (the tool now reads `public/avenza_logo.png`). After running it, revert `ios/Runner.xcodeproj/project.pbxproj`: flutter_launcher_icons wrongly rewrites `ASSETCATALOG_COMPILER_GENERATE_SWIFT_ASSET_SYMBOL_EXTENSIONS`. The splash plays `assets/branding/logo_animated.gif` and falls back to the still mark.
- The GIF copies were cropped to a square and their background made pure white (scratch script, not kept). Redo that if the GIF changes.

## Local demo

Start scripts, test logins and notes are in `C:\Users\Admin\Applications\neusaatavenza-demo\README.txt`. They are kept outside the repository because they hold the demo's database password and keys.
- Web app on port 3300, API on 4300, database `avenza_demo`.
- Ports 3100, 4000 and 4100 belong to other local apps; leave them alone.
- The demo database was built with `db push`: update it with `prisma db push`, not `migrate deploy`.

## Working rules agreed with the user

- **HRMS behaviour:** copy it from HRMS (`_reference/hrms`) and adjust; do not reinvent it. Change behaviour only to fix real bugs, and document each one.
- **Pay:** show the user anything that changes pay *before* changing it.
- **Git:** commit or push only when asked. Never commit `.env`, `secrets/`, keys, keystores, `key.properties` or Firebase files.
- **Databases:** never use the existing local databases (`hrms`, `pharma_erp*`, `pharmarep*`). Tests use scratch databases, which are dropped afterwards.
- **Wording:** the app's text never says "fraud" or "cheat".
- **Tests first.** Known failures on untouched code are not regressions:
  - API: 34 (the same 10 files);
  - web: 2 (`travelSummary`, `searchInputUsage`);
  - mobile: 65.
  
  Under full-suite load, a 5-second timeout in `sales-target-detail.test.ts` can fail; it passes on its own.
- **Prisma:** never run `prisma format`. Write migrations by hand, then check drift with `prisma migrate diff`.

## Useful commands

```
# API
cd apps/api; npx tsc --noEmit; npx vitest run
SAAS_INTEGRATION_DATABASE_URL=postgresql://.../scratch npx vitest run src/integration
SAAS_ISOLATION_DATABASE_URL=... npx vitest run src/integration/company-isolation
LOAD_CHECK_DATABASE_URL=.../scratch npx tsx scripts/load-check.ts

# Web
cd apps/web; npx tsc --noEmit; npx vitest run
PILOT_ACCOUNTS=... PLAYWRIGHT_BASE_URL=http://localhost:3300 PLAYWRIGHT_NO_SERVER=1 npx playwright test e2e/pilot-walkthrough.spec.ts --workers=1
# In Git Bash set MSYS_NO_PATHCONV=1 when passing /paths in env vars.

# Mobile
cd apps/mobile; flutter analyze; flutter test
```

## Production server (first deploy 2026-12-06)

- https://avenza.neusaat.com (web) and https://api.avenza.neusaat.com (API), on the user's Debian 13 server 159.195.67.30 (4 CPU, 8 GB). Cloudflare records are DNS only (the free certificate does not cover api.avenza.*).
- App in `/opt/apps/avenza` as user `avenza` (SSH key `~/.ssh/avenza_deploy` on the user's PC; GitHub read-only deploy key on the server). Deploy: `scripts/ops/deploy.sh main` there.
- The server already runs a shared Caddy container (`/opt/infrastructure/caddy`, network `app_net`), so `.env` sets `PROXY_NETWORK=app_net` and the bundled Caddy is not started; the Avenza blocks were appended to that Caddyfile (backup of the original in `~/Caddyfile.before-avenza`).
- `.env` and `secrets/` exist only on the server (made by make-secrets.sh). `SECRETS_GID` lets the containers read the keys; `BACKUP_DIR=/home/avenza/backups`. SMTP is Zoho (2026-12-07): `smtp.zoho.com:465` as admin@neusaat.com with an app password, sending as avenza@neusaat.com (Zoho refuses `smtppro.zoho.com` for this account with "554 Access Restricted"). Off-server backups (`BACKUP_REMOTE`) and Firebase are not set up either.
- Fixed during the first deploy: build heap (4 GB) and one build at a time, the plan seed now runs from `dist/cli`, key permissions for a non-root deploy user, Redis connected before the rate-limit ping, backup scripts read `.env` as KEY=value lines.

## Demo company and Neusaat Support access (2026-12-07)

Owner's decisions: a shared demo company rebuilt nightly; platform admins open any company with full owner access as "Neusaat Support", invisible to the company, recorded only in the platform audit log. How to use both: operator-runbook.md. Code:
- Demo: `apps/api/src/services/demo/` (SFA data from the old `prisma/seed-demo.ts`, now a wrapper; HR, field days and payroll ported from the local demo scripts with dates relative to today), `src/cli/demo-company.ts`, `src/workers/demo-reset.worker.ts`, console card `components/platform/DemoCompanyCard.tsx`. Mail to reserved domains is dropped in `src/lib/mail-transport.ts`.
- Support: `services/platform/support-session.service.ts` (hidden user with `accountStatus = "SUPPORT"`, one-hour token with a `support` claim, no refresh token). `src/db.ts` wraps Prisma with a query extension that hides SUPPORT users from every multi-row user query (`lib/support-user.ts`) and drops their company audit rows. Web: `lib/supportSession.ts` (sessionStorage, that tab only), `/support-session`, `/support-ended`, `SupportBanner`, `OpenAsSupportButton`.
- Found on the way: a plain (non-async) onResponse hook in `index.ts` stalled every response hook after it. Fixed; `src/response-hooks.test.ts` keeps all of them async. The hook after it, the response-body mobile sync ledger, had therefore never run; it would send other people's request bodies to every user with module read access, so it stays off behind `MOBILE_SYNC_RESPONSE_LEDGER=1` until each module is reviewed.

## Company admin settings tightened (2026-12-07)

Every change is per company; nothing in one company affects another.
- **Integrations (external HRMS):** a per-company add-on, `integration.external_hrms` (module `hrms_bridge`, group "Add-on", in no plan). Set-up, test, sync, org and access-exception calls answer 403 without it; the roster list stays open for the mobile Team screen. The automation worker and federated login skip companies without it. Every HRMS call goes through `services/hrms-bridge.ts`: public address only (`lib/public-url.ts`, DNS checked, private ranges refused), no redirects.
- **Webhooks:** https public addresses only, checked on save and before each delivery; redirects are not followed.
- **Access Control:** only the owner (`super_admin`) can save the matrix; unknown modules are refused; the page is read-only for others and asks for confirmation before granting sensitive modules (`apps/web/lib/rbacWarnings.ts`).
- **Branding:** a company sets only its display name and logo (PNG, JPG or WebP, at most 2 MB, re-encoded to a 256 px PNG). The app name, subtitle and browser title are always "Neusaat Avenza" (`lib/company-branding.ts`), on web and mobile (`tenant_branding.dart` ignores any stored product name). The name and logo show in the menu header on web and mobile and on order documents.


## Plan-by-plan test: features outside the plan hidden everywhere (2026-12-09)

Tracker: `neusaatavenza-demo\uat\Avenza-Plan-Test-Tracker.xlsx` (outside the repo; built by `uat\scripts\build_plan_tracker.py`, results by `fill_plan_results.py`, screenshots in `uat\plan-test`). Menus and typed addresses were already right on every plan; the leaks were sections inside other screens.
- **One rule per client:** mobile `PermissionState.can(module)`, web `usePermStore(s => s.can)`. Mobile visit steps come from `features/visits/visit_steps.dart` (E-detailing ← `detailing`, Samples ← `samples` write, RCPA and Prescription ← `rcpa` write); hidden steps send nothing.
- **Guarded inner sections:** listed in `apps/mobile/test/plan_inner_sections_test.dart` and `apps/web/lib/planInnerSections.test.ts`. A new Pro section inside another screen belongs in those lists.
- **Server:** tour-plan save, added days and resubmit refuse sample or e-detailing plans without the module (`services/tour-plan-features.ts`). Prescription intent checks that the product belongs to the company.
- **Web tour plan can now plan samples** per doctor (`components/tour-plan/PlanSamplesPanel.tsx`, same `/samples/availability` shelf as mobile; batches picked at save).
- **Demo sample stock (BUG-16, fixed the same day):** the demo builder makes the first 6 products samples, adds two free-sample batches each and transfers 80 units of each to every Headquarter through `transferToTerritory`, so the ledger matches the shelves. Its cleanup deletes sample plans, stock, ledger and batch movements before batches.
- **Workforce and Enterprise on the tablet (same day):** rep, manager and office staff checked on both plans. Pro sections and self-service follow the plan (Workforce: My Leave, My Attendance; Enterprise adds My Overtime, My Payslips, Travel & Attendance, My Payroll Payments). **BUG-17:** after signing out and in as a manager of another company, the manager dashboard still showed the previous company's team and unread count. Ten providers read `apiClientProvider` instead of watching it, so the sign-out invalidation never reached them. They now watch it; `test/user_switch_memory_test.dart` fails if a new provider reads it. Release bundle 1.0.1+2 rebuilt with the fix.
- **Group 1 end-to-end on the tablet (same day, Demo Pharma on a scratch copy):** tour plan with samples and e-Detailing → manager review → visit pre-filled; start day; DCR and expense claim, then approval; chemist visit with order; offline visit synced on reconnect. All pass after BUG-18 to BUG-28 (on the tracker):
  - The demo builder now:
    - gives each rep a whole-month plan inside their own Headquarters, with the first rep's approved, so Start day works;
    - sets strip/tablet units on products;
    - routes pending claims to the manager;
    - books orders only with chemists in the rep's city.

    `demo-company.integration.test.ts` checks all of this.
  - On mobile:
    - My Day and route recording no longer carry over to the next person who signs in (the tracking provider listens to the user id);
    - the manager's plan review names the doctor on each planned item;
    - a visit opened from My Day starts on the right step and applies the plan;
    - the Expenses tile reads "To review".
  - **Open question for the owner:** should "Place Order" book straight away? Today it saves a draft, and the DCR skips drafts.
- **Push notifications (BUG-28):**
  - The app's own notifications used `@mipmap/ic_launcher`, an opaque square that shows as a white block in the status bar. Background pushes and the tracking notice used the half-empty monochrome layer.
  - Now every path uses `@drawable/ic_stat_avenza` with brand teal:
    - the manifest FCM default icon and `default_notification_color`;
    - `notifications_service.dart`;
    - `NativeFieldTrackingService`.
  - The icon is generated by `tool/build_app_icon.dart`, and `test/notification_icon_test.dart` guards it.
  - Checked on production with a release build: the push arrived with the app open and in the background, showing the Avenza mark in the status bar and the logo in the shade.
- **Mobile debug builds on a real device** need `--dart-define=API_BASE=http://localhost:4300/api/v1 --dart-define=WEB_APP_URL=http://localhost:3300` with `adb reverse`; the local `.env` points at the emulator address 10.0.2.2.

## Payroll emails and payslips carry the company's identity (2026-12-11)

- **Company name.** `companyInfo()` (`services/hr/payroll/payslips.service.ts`) is the one source for payslip PDFs and every payroll email. It uses the "Company name" from Settings → Branding (order-document header), as order PDFs do. If that is empty, it falls back to the display name, then the registered name.
- **Branded emails.** Payroll, wage-register and tax emails go through `sendCompanyEmail` (`services/hr/payroll/company-email.ts`):
  - the subject is "<company>: …";
  - the email opens with the company's logo (inline `cid:` image, only a real PNG or JPEG) and name;
  - it is sent as "<company> via Neusaat Avenza" from the usual `SMTP_FROM` address (`companySender` in `email.service.ts`). `EmailService.send` now takes `fromName` and `attachments`.
- **Locked PDF, each company's choice.** `HrPayrollSettings.emailPayslipPdf` (migration `20261211120000_payroll_email_payslip_pdf`) is off by default and set on the web Payroll → Settings tab ("Payslip email"), admins only.
  - When it is on, the employee's "paid" email attaches the PDF, AES-256 locked with the employee ID + date of birth as DDMMYYYY (`payslipPassword`). The email states the rule, never the password.
  - People with no date of birth get no PDF; the settings response (`withoutBirthDate`) lists them, and the tab shows them.
  - Screen downloads stay unlocked.
- **When employees are emailed** (owner confirmed): only when a payslip is marked Paid. Never on generated or approved.
- **Tests:**
  - `hr-payslips.integration.test.ts`: name, logo, the PDF on/off, no date of birth, company isolation;
  - `payslip-document.test.ts`: the lock and the password rule;
  - web `components/people/payroll-settings.test.ts`.
  - `hr-payroll.integration.test.ts` expected the old reduced professional tax (180). It now expects 200, matching the 2026-12-06 approved change; the calculation itself did not change.
- **Checked on a scratch DB:** a real .eml was built, and the PDF opens with the right password and not with a wrong one. Screenshot: `neusaatavenza-demo\uat\evidence\payslip-email-preview.png`.

## Company admins are told when the paid-until date changes (2026-12-11)

`tellRenewalChanged` (`services/platform/renewal-changed.ts`) emails and notifies in the app (type `plan_renewed`) every active admin and owner of the company when the platform owner changes its last paid day. That covers both the console's Extend action (`setTenantStatus`) and editing the company (`updateTenant`). It runs after the save and is never awaited by the request.
- **Wording:** "renewed until <day>" for a later date (and "can sign in again" if it had lapsed); "end date changed to <day> (was <day>)" for an earlier one; "no longer has an end date" when it is removed.
- **No message:** when the date did not change, for anyone else in the company, or for a suspended company.
- **Tests:** in `platform-renewals.integration.test.ts`.

## HR module test by plan, web and API (2026-12-11 to 12)

Tracker: `neusaatavenza-demo\uat\Avenza-HR-Test-Tracker.xlsx` (built by `uat\scripts\build_hr_tracker.py` from `uat\hr-test\*.json`; screenshots in `uat\hr-test\ui`). Journeys ran on the production demo; plan checks on the local rehearsal companies. Plan gating was right everywhere: 128 server checks and 8 on-screen checks (Core and Pro no HR, Workforce its 6 features, Enterprise all). Mobile checks not run (tablet not connected).
- **BUG-HR-03:** appraisal steps now notify HR (admins, owner, HR roles with appraisal write) after the self review and after the manager review (`tellHr` in `appraisals.service.ts`).
- **BUG-HR-04:** the import preview counts new users only from rows that will be saved (`employee-import.service.ts`).
- **BUG-HR-06:** payroll settings return `taxSetUp`; the payroll page warns about missing tax slabs only when it is false.
- **Demo data (owner's decisions 2026-12-12):** every employee has a date of birth and bank details (BUG-HR-01); wage-worker limit 5 (BUG-HR-02); salaries carry PF, employer PF, gratuity and, under the ESI limit, ESI and employer ESI, worked out by the company's rules (payroll ignores these lines, so no pay change); Meena earns 18,000 so the ESI register has an entry; field attendance is on from the first of the current month with a "Field day" shift (the product allows at most 31 days back, so last month's paid payroll is unchanged), with one counted day, one waiting and one for HR review this month (BUG-HR-05).
- **Kept as HRMS (owner 2026-12-12):** overtime stays out of ESI and professional tax. Since 21 Nov 2025 ESI uses the Code on Social Security wage definition, which commentary says excludes overtime (subject to the 50% rule); the owner will confirm with a CA. Not yet checked: whether payroll applies the 50% add-back rule to PF and ESI wages.
- **Tests:** `demo-company`, `hr-appraisals`, `hr-part4` and `hr-payroll` integration suites; web `components/people/payroll-tax-banner.test.ts`.

## PF on wages under the Code, each company's choice (2026-12-12)

Payroll never applied the Code on Social Security's 50% rule: PF was 12% of basic up to the ceiling (HRMS). Owner's decision: build it as a per-company choice, default unchanged, ESI unchanged, and confirm the law with a CA.
- **Setting:** `HrPayrollSettings.pfWageBasis` (`basic` default | `code`), migration `20261212120000_pf_code_wages`; saved with the PF rates (`pf.wageBasis`); saving rates without it keeps it.
- **Wages under the Code** (`salary-structure.ts`: `countsAsCodeWages`, `codeWages`): every earning except HRA, conveyance/transport, bonus, overtime and commission; Basic always. HR can mark any earning (`HrCtcComponent.codeWages`, null = by code) on the Salary components page. If the excluded parts are over half of the pay, the excess counts as wages. Capped by the company's PF limit (`pfCeilingBasic`; reported as 25,000 from September 2026, not changed by us).
- **Payroll:** `calculatePayroll` uses it for PF and employer PF only (APPROVED CHANGE 2026-12-12); the 3,000 HRMS cases still pass with the default. The salary editor's PF prefill follows the same rule (web copy kept identical).
- **Before switching:** `GET /hr-payroll/settings/pf-preview` gives each employee's full-month PF on both bases through the real calculation, plus salaries payroll would refuse; the Settings tab shows it whenever the chosen basis differs from the saved one.
- **Tests:** `approved-changes.test.ts`, `hr-payroll` and `hr-salary` integration suites, web `components/people/pf-wage-basis.test.ts`.
- **Waiting on the CA:** whether the EPF Scheme 2026 (reported 29 June 2026) applies, whether the 25,000 ceiling is mandatory, and how ESI is worked out under the Code.
- **Follow-up the same day:** each payslip keeps the PF and ESI settings it was made with (`source.statutory`); reviewing or approving it after they changed gives `409 SETTINGS_CHANGED` (generate again). Payslips made earlier have none and are not checked. Each payslip saves `pfWages` (migration `20261212130000_payroll_pf_wages`), and the PF register's first column is now "PF wages" (older payslips show basic up to the company's PF limit, which was then the PF wage). The HRMS cases leave out only this new field.
- **Known limits, for the CA:** the employer PF is not split into pension (EPS) and PF, so there is still no ECR file; the 50% test looks at the month's fixed pay and leaves out overtime and one-off payments.

## Travel, daily allowance and expenses paid through the built-in payroll (2026-12-12)

The owner asked how approved travel, km and expenses reach payroll. On built-in payroll (Enterprise, `hrms.payroll`) they never did. Plan approved the same day, with HRMS's Avenza integration as the model.
- **Settings:** People → Travel & Expense Pay (`/people/expense-payroll`).
  - Payout is "In the payslip" or "Separately". The default is Separately, so nothing changes until HR picks.
  - Inclusion offset in days.
  - Km rate and daily allowance by grade, with effective dates. History is never edited (`409 RATE_HISTORY`).
  - One mapping per source (km, daily allowance, each expense category) to a component marked "Paid from claims" (`HrCtcComponent.variable`), with income tax/PF/ESI/PT ticks and "treatment confirmed".
  - "Set up defaults" adds MILEAGE, DA and EXP_REIMB, all ticks off and unconfirmed.
- **Ledger:** `HrPayLine` (migration `20261212150000_expense_payroll`).
  - Final approval of an expense or a built-in travel claim writes lines in the same transaction.
  - Unmapped or unconfirmed sources are held with a reason, and released when HR fixes the mapping.
  - The month follows the HRMS rule (`pay-lines.ts` `choosePayMonth`).
  - Corrections after a locked payslip go to the next open month as signed lines.
- **Payroll:**
  - Generate takes the month's lines as one-off payments (PF, ESI, PT and tax by each line's ticks) and keeps a fingerprint. Review or approval after lines changed gives `409 PAY_LINES_CHANGED`.
  - Reopening a payslip that holds lines gives `409 HAS_CLAIM_PAYMENTS`.
  - Paid payslips mark their lines paid and tell the person.
  - "Separately" mode has a payouts list, mark paid and a bank sheet.
- **Built-in travel claims** (migration `20261212160000_builtin_travel_claims`, `TravelClaim.connectionId` nullable):
  - Periods come from our own pay cycle.
  - Priced locally: verified field-day km plus extra km at the grade rate on the day, DA per recorded day, and expenses (`travel-claim-builtin.ts`).
  - They don't need `TRAVEL_CLAIMS_ENABLED`; the company setting plus built-in pay gate them.
  - Companies with a live external HRMS keep the HRMS path, and the built-in link is off for them.
- **Rate card for companies without HR payroll:**
  - The lookup uses the person's designation, then role.
  - Only admins with expenses full access edit it, at Expenses → Travel settings → Allowance rates.
  - In payslip mode the old typed-km allowance is refused (`use_travel_claim`).
- **Web and mobile** show each approved expense or claim's payment ("Paid in the December 2026 payslip", "Waiting for HR to set up payment"…). Mobile 1.0.3+4; release AAB built 2026-12-12.
- **Demo** (`demo-expense-pay.ts`):
  - grades Field staff (₹3.5/km, DA ₹250) and Managers (₹4.5/km, DA ₹350);
  - mappings confirmed except Entertainment, which is held;
  - payout in the payslip;
  - Ravi's travel claim for last month and two expenses waiting for this month's payslip.
- **Tests:** `pay-lines.test.ts`, `travel-claim-builtin.test.ts`, the `hr-expense-payroll` (11) and `demo-company` (11) integration suites, and mobile `claim_payment_status_test.dart`.
- **For the CA:** launch-plan questions 26 to 28 (DA tax and ESI treatment, corrections as minus lines).
- **Not done:** a payslip drill-down to each claim; HQ, ex-HQ and outstation day types for DA.
- **Known test failure, not from this work:** the `hr-licences` integration test still calls `PUT /rbac/matrix` as a company admin, which became owner-only on 2026-12-07.
- **Live field test on the production demo (2026-12-13):**
  - Priya: tablet check-in, 4.6 km, DCR approved. The day counted at once (present, 6 h on the FIELD shift).
  - Her December claim (₹549.71: km and DA for 11 and 13 Dec) was approved and added exactly that to gross and net on the payslip, with no PF/ESI/PT/TDS.
  - Two fixes came out of it:
    - built-in payroll claim messages no longer say "HRMS";
    - approving a tour plan now re-checks the days already worked that month (`refreshAttendanceForPlan` in `attendance-sweep.ts`, called from the three approval paths in `tour-plan.ts`). Before, they waited for the nightly run.

## Client location rules, per company (2026-12-14)

A client company asked for two things: reps place a client's pin but cannot choose its radius, and a check-in outside the radius is refused rather than accepted for review. Both are per-company settings and are off by default.
- **Where:** Settings › Security › "Client location rules" (`GET/PUT /admin/client-location`, admin or owner).
  - Saving needs a reason and is audited.
  - Stored in `Tenant.settings.clientLocation`, read through `services/client-location-policy.ts`.
- **Who sets the radius** (`radiusEditBy`: `everyone` / `managers`):
  - Under `managers`, a rep's new client gets the company default for its type, applied in `prepare` (client-changes.service.ts).
  - A rep's change to an existing radius gives 403. Moving the pin still goes for approval.
  - Approvers can set the radius while approving (`geofenceRadiusMeters` on `/client-change-requests/:id/approve`).
  - A rep request sent before the switch has its radius dropped on approval rather than failing.
  - "Reset these to the default" (`POST /admin/client-location/reset-radius`) brings wider radiuses back for that company only.
- **Check-in outside the radius** (`outsideRadius`: `warn` / `block`):
  - Under `block`, `POST /visits` refuses with 422 `outside_client_radius`, or with `location_not_accurate` when GPS is worse than `blockMaxAccuracy` (default ±50 m).
  - The check runs after the device check and before anything is written.
  - Distance is measured minus accuracy, using the same helper as the visit scoring.
  - Missed and planned visits are unaffected.
  - The approved tour-plan snapshot radius still wins for that day.
- **Radius floor** is now 25 m for every company (migration `20261214090000_client_geofence_radius_25`). It was 50 m.
- **Web:** the map picker hides the slider when the person can't set the radius (`clientKind` prop, `lib/clientLocation.ts`). The approval drawer has an optional radius field.
- **Mobile 1.0.3+4:**
  - `GET /field-days/config` now carries `clientLocation`, which the app caches offline.
  - The picker shows a fixed radius.
  - Under `block`, the check-in sheet offers "Refresh location" and "Correct the pin".
  - A server refusal is shown and never queued offline.
- **Tests:**
  - `client-location-policy.test.ts`;
  - the `client-location` integration test (11 tests, two companies);
  - mobile `client_location_rules_test.dart` and the picker test.
- **Done:** on for EESHCO PHARMACEUTICAL PVT LMT (managers set radius, block outside; defaults doctor 100, chemist 100, stockist 200, farm 100; accuracy 50 m), deployed in 0d90d4b.

## Incentives and commission through payroll (2026-12-14, phase 1)

A client asked how HR and payroll work for people paid on incentive or commission. Plan approved by the owner; phase 1 built, phase 2 (commission agents with TDS under s.194H) waits.
- **Pay basis on the employee record:** `EmployeeProfile.payBasis` (`salaried` default, `commission`, `agent`) and `minimumMonthlyWage` (migration `20261214120000_pay_basis`).
  - Commission needs a minimum (`MINIMUM_WAGE_REQUIRED`); wage workers have none. Only salaried and commission can be chosen; agent is for phase 2.
  - The audit log keeps the new pay basis and minimum.
  - Web employee page: "Pay basis" and "Minimum monthly wage".
- **Payouts go to the pay ledger:** approving a payout (`decidePayouts`) calls `allocateIncentive`.
  - Mapping `incentive:monthly` or `incentive:periodic` (quarterly and yearly) to the variable component `INCENTIVE` "Sales incentive", set up by "Set up defaults".
  - Suggested treatment, unconfirmed until HR confirms: monthly with income tax, ESI and PT; periodic the same without ESI. PF off for both.
  - Payslip mode: Incentives "Mark paid" gives 409 `PAID_THROUGH_PAYROLL`. When the payslip is paid, the payout becomes paid with "Paid in the <month> payslip" (`syncIncentivesPaid`).
  - Separate mode: Mark paid in Incentives also marks the ledger line paid.
  - External HRMS companies: no ledger lines; Mark paid by hand as before.
  - Payouts can't be adjusted or rejected after approval, so no correction lines are needed.
- **Payroll (APPROVED CHANGE 2026-12-14 in `payroll-calculation.ts`; owner approved the top-up and the 50% rule the same day):**
  - Commission-based: "Minimum wage top-up" = minimum × paid-days ratio − fixed pay − the month's incentive lines, if positive. Counts for PF (both bases), ESI, PT and income tax (taken once).
  - Code basis: incentive not ticked for PF (`VariablePayments.remuneration`) joins total pay in the 50% rule.
  - Agents: payroll refuses (`COMMISSION_AGENT`) and runs skip them. Commission without a minimum: `MINIMUM_WAGE_MISSING`.
  - Salaried people with no incentive lines are unchanged (golden cases pass).
- **Screens:** the page is now "Claims & Incentive Pay"; the Incentives payout table shows the payroll status. Mobile: My incentives shows "To be paid in the … payslip" or where it was paid.
- **Tests:** `approved-changes.test.ts` (top-up, pro-rating, PF-ticked commission, 50% rule), `pay-lines.test.ts`, integration `hr-incentive-payroll` (11 tests: pay basis, defaults, held then allocated, Mark paid refused, top-up payslip, paid sync, quarterly paid separately, agent refused, other company, external HRMS), mobile `incentive_payment_status_test.dart`.
- **Not done yet:** tax on one-off pay setting (spread vs take at once), nothing (the setting, import column, demo data and the repeated top-up warning are done). CA questions 29 to 32 in launch-plan.md.
- Shipped in 5d7ff48 (deployed 2026-12-14).

## Commission agents, paid outside payroll with TDS (2026-12-14, phase 2)

- **Becoming an agent:** pay basis `agent` on the employee page, with a reason (`payBasisReason`, kept in the audit log).
  - Needs the built-in payroll (`AGENT_NEEDS_PAYROLL`), nothing waiting in payroll (`PAY_WAITING`) and no unpaid payslip (`PAYSLIP_OPEN`).
  - The current salary ends today (history kept). No salary can be set (`AGENT_NO_SALARY`), payroll refuses (`COMMISSION_AGENT`), and no leave (`AGENT_NO_LEAVE`).
  - Back to an employee: refused while agent payouts wait (`AGENT_PAYOUTS_WAITING`).
- **Agent payouts** (`HrAgentPayout`, migration `20261214150000_agent_payouts`; `agent-payouts.service.ts`, `agent-tds.ts`):
  - Approving an agent's incentive credits it (one row per incentive payout), never a pay line.
  - TDS: once the financial year's total passes the threshold, the payout takes TDS on the whole year less what was already taken (catch-up). Rounded to the rupee, never more than the payout, never a refund.
  - Rates are a company setting in `Tenant.settings.agentTds` (2% with PAN, 20% without, ₹20,000, section "194H"). Admins change them with a reason; they apply to later approvals only.
- **Routes** (`/hr-payroll/agent-payouts`, full payroll access): list with totals, Mark paid (date, reference), bank sheet (net amounts), quarterly TDS report (Excel with full PAN, audited), settings.
  - Incentives' Mark paid refuses agent payouts (`AGENT_PAYOUT`). Paying here marks the incentive paid with "Paid ₹X after TDS ₹Y (ref)".
- **Screens:** People › Agent Payouts (web). The employee page asks for the reason and hides the salary panel for agents. Mobile 1.0.3+4 shows the TDS line and the paid sentence.
- **Tests:** `agent-tds.test.ts` (9), integration `hr-agent-payouts` (9), web `lib/agent-pay.test.ts`, mobile `incentive_payment_status_test.dart`.
- **Mobile version:** numbered from what is on Play (build 2/1.0.2 then), so this build is 1.0.3+4.
- **Demo data** (`services/demo/demo-incentive-pay.ts`, nightly rebuild):
  - Amit Singh is commission-based, with a ₹9,000 salary and a ₹12,000 minimum, so last month's payslip has a top-up.
  - Farhan Qureshi (farhan@demo.avenza.test) is a commission agent with a PAN and bank, on Amit's Headquarters, and has no tour plans.
  - Incentive treatment is confirmed. "Monthly sales commission" (last month): Ravi ₹4,500 and Amit ₹6,000 wait for this month's payslip, Priya ₹3,800 waits for approval, Farhan ₹12,000 waits with TDS ₹540.
  - "Quarterly growth bonus" (last quarter): Ravi ₹8,000 without ESI; Farhan ₹15,000 paid, no TDS.

## Tax on one-off pay, and agents' claims (2026-12-14)

- **Setting:** `HrPayrollSettings.oneOffTax` (`at_once` default | `spread`), migration `20261214180000_one_off_tax`, on the Payroll › Settings tab.
  - `at_once` is the old calculation, unchanged: the month with the one-off takes all its extra tax.
  - `spread` (APPROVED CHANGE in `payroll-calculation.ts`): the year's extra tax on one-off pay (incentives, taxable claims, top-ups), less what earlier payslips took, is divided by the months left to March. Later months keep taking it.
  - Every payslip now records `source.oneOffTax {taxable, taken}`. When an earlier payslip of the year has none, the tax on earlier one-offs counts as already taken.
  - Spread is part of the payslip's settings key, so generated payslips need generating again after a switch (`SETTINGS_CHANGED`).
- **Agents' claims:** an agent's approved travel claims and expenses are always paid separately (`targetFor`), even in payslip mode. They wait in Claims & Incentive Pay › Payments (bank sheet and Mark paid), with no TDS. Commission TDS is only on incentive payouts.

## Pay basis in the employee import (2026-12-14)

- The employee template is now `NEUSAAT_AVENZA_EMPLOYEES_V2`, with two new columns at the end: **Pay basis** (salaried, commission or agent; blank means salaried) and **Minimum monthly wage**. Old V1 files are still read (`TEMPLATE_HEADERS`).
- The import refuses a row when the pay basis is unknown, when an agent is imported into a company without built-in payroll, when a minimum wage is given for someone not commission-based, or when a commission-based person has no minimum wage.
- `CreateEmployee` takes `payBasis` and `minimumMonthlyWage`. Creating one by API gives the same checks (`MINIMUM_WAGE_REQUIRED` 400, `AGENT_NEEDS_PAYROLL` 409).

## Warning for repeated minimum wage top-ups (2026-12-14)

- The payroll month summary (`GET /hr-payroll/summary`) returns `repeatedTopUps`: people whose payslip this month has a "Minimum wage top-up" and whose payslips for at least the two months before had one too (`TOP_UP_WARN_MONTHS = 3`, looking back up to 12 months). It also gives how many months in a row and the total topped up.
- Cancelled payslips don't count, so they break a run. The warning appears on the Payroll page under the month's totals. It only informs HR: it changes no pay.
- It is on the Payroll page, not the Wage Register page, because that page is for daily-wage workers and commission-based people are paid through payroll.
