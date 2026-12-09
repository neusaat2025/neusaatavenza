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
- **Mobile debug builds on a real device** need `--dart-define=API_BASE=http://localhost:4300/api/v1 --dart-define=WEB_APP_URL=http://localhost:3300` with `adb reverse`; the local `.env` points at the emulator address 10.0.2.2.
