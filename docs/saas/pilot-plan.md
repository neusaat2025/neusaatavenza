# Pilot plan: first customer on the new server

The aim: one real company uses Neusaat Avenza on the production server for 2 to 4 weeks. We fix what it finds, then open sales. Day-to-day console work is in `operator-runbook.md`; server work is in `DEPLOY.md`.

## 1. Before the pilot company is invited

All of these are done on the real server, in this order. Tick each one.

**Server and data**
- [ ] Server prepared, `.env` and `secrets/` made with `scripts/ops/make-secrets.sh`. `HR_DATA_ENCRYPTION_KEY`, `SELFIE_ENCRYPTION_KEY` and the JWT keys are copied into the password manager (DEPLOY.md, sections 2–3).
- [ ] First deploy with `scripts/ops/deploy.sh` (migrations, plan catalogue). `scripts/ops/status.sh` shows every container healthy.
- [ ] `scripts/ops/smoke.sh` passes: HTTPS, certificates, security headers, metrics blocked, CORS, the sign-in limit, and no old branding.
- [ ] Email: SPF, DKIM and DMARC set. A password-reset email to an outside Gmail address arrives in the inbox, not spam (DEPLOY.md, section 6).
- [ ] Backups: the nightly timer has run once, the off-server copy exists, and the restore drill passes: `scripts/ops/restore.sh check` (DEPLOY.md, section 7).
- [ ] Monitoring: Sentry receives a test error from the API and the web; an outside uptime monitor watches `/readyz` and `/login`.

**Rehearsal on the server**
- [ ] One console admin is created for each person who runs the console (`create-platform-admin.ts`); nobody shares one.
- [ ] Rehearsal on the server: `API_URL=https://API_HOST PLATFORM_EMAIL=… PLATFORM_PASSWORD=… npx tsx scripts/pilot-rehearsal.ts setup accounts.json`. It creates one company per plan, and each admin accepts its invitation.
  - Run the web walk-through against it (`apps/web/e2e/pilot-walkthrough.spec.ts`).
  - Install the release mobile app and sign in as each rehearsal admin.
  - Then `… pilot-rehearsal.ts teardown accounts.json` suspends, exports and deletes the companies. Delete `accounts.json` afterwards.

**Mobile and documents**
- [ ] Mobile release build made with the production API address (`--dart-define=API_BASE=https://API_HOST`) and the Neusaat Avenza Firebase project, and installed from the Play Console's internal testing track.
- [ ] The Neusaat Avenza logo is in place in the web app and the mobile app.
- [ ] The terms of service and privacy policy have been reviewed by a lawyer and published. The privacy policy URL is in the Play Store listing.

## 2. Choosing and setting up the pilot company

- **Plan.** Put the pilot company on the plan it will buy. To try the other plans with real data, use a second, internal company on the same server: copy their masters into it and switch features on as trials. That keeps the pilot's own plan honest.
- **Size.** Ideally 10–50 people: some reps, at least two managers on two levels, someone from HR and someone from accounts, so that every approval chain is used.
- **Agree in writing before starting:**
  - the dates;
  - who their contact is;
  - how they report problems (one WhatsApp group or one email address, not individual messages);
  - that pilot pricing is [free or discounted];
  - that their data is theirs and will be exported for them if they leave.
- **Setup session (about 2 hours with their admin):**
  1. Create the company from the console (runbook section 2). Agree the organisation code and code prefix first; they cannot be changed later.
  2. Their admin signs in. Together, set up headquarters and territories, upload users with the bulk import, and set the reporting lines. Then load products, doctors, chemists and stockists from their sheets.
  3. On Workforce and Enterprise: departments, leave policies and holidays. On Enterprise also: shifts, salary components and statutory settings. For any pay settings, the company's accountant sits in.
  4. Each rep installs the app, signs in and starts a day, so location and selfie permissions are granted while someone can help.

## 3. During the pilot

**Daily (5 minutes)**
- Check Sentry for new errors, and `scripts/ops/slow-requests.sh` for slow requests.
- Check `scripts/ops/queue-health.sh` for stuck jobs (reports, emails, notifications).
- Read the pilot's problem channel and reply the same day, even if only to say it was seen.

**Weekly (30 minutes with their contact)**
- Go through the problem log together. Agree which fixes are needed before launch and which can wait.
- Check that their numbers look right to them:
  - visits and call averages against what managers expect;
  - attendance against the register;
  - leave balances.
- After their first payroll run: compare every payslip with what their accountant computes, before anything is paid. Any difference is stopped and explained before money moves.

**Problem log.** Keep one list, for example a sheet with these columns:
- date;
- who reported it;
- what they did;
- what they expected;
- what happened, with a screenshot;
- severity: blocks work / wrong number / annoying / wish;
- status.

"Wrong number" items (pay, attendance, coverage, stock) are fixed before anything else.

**Releasing fixes during the pilot:** at most one release a week, outside their working hours. Use `scripts/ops/deploy.sh <tag>`, then `smoke.sh`. Tell their contact what changed.

## 4. Before opening sales

The pilot is finished when all of these hold:

- [ ] At least 2 weeks of daily use by most of their people (the console's Overview shows active users and visits in the last 30 days; their admin can see field days).
- [ ] No open problem marked *blocks work* or *wrong number*.
- [ ] One full month of attendance and leave closed without corrections we had to make in the database. On Enterprise, one payroll run that their accountant signed off.
- [ ] Their admin managed the company without our help for the last week. The runbook covered every request we got; anything it did not cover has been added.
- [ ] A restore drill on the server passed during the pilot, and backups ran every night.
- [ ] Their written OK (an email is enough) to be named as a reference, or to say why not.

Then: set the pilot company's real plan and price, and raise their first invoice (runbook section 4).

## 5. If something goes badly wrong

| Situation | What to do |
|---|---|
| The site is down | `scripts/ops/status.sh`, then `service-logs.sh api 1h errors`. If a release caused it, deploy the previous tag. Tell their contact within 30 minutes. |
| Wrong pay or attendance numbers | Stop: ask them not to pay or file until it is understood. Find the cause before changing any data. Any correction is made through the app's own screens, so it leaves a record. |
| A person sees another person's data they should not | Treat it as a security incident. Note the time, the screen and the two accounts. Check the isolation suite and the access rules. If personal data was exposed, the company must be told (privacy policy, section 7). |
| Data lost or damaged | Restore is for the whole server only (runbook section 7). Talk to them before restoring, because it rolls back everyone's work since the backup. |
