# Operator runbook: running customers on Neusaat Avenza

For the people who run the platform day to day. Everything here happens in the **platform console** (`https://APP_HOST/platform`) unless it says otherwise. Server work (deploys, backups, logs) is in `DEPLOY.md`.

Every console action is written to the platform audit log (**Audit** in the console) with who did it and the reason given.

---

## 1. Platform admins

- The first admin is created on the server:
  `docker compose -f docker-compose.prod.yml exec api npx tsx scripts/create-platform-admin.ts`
- Further admins: **Admins** in the console.
- Console sign-in allows 5 attempts a minute from one address. Use a password manager; there is no second factor yet.

## 2. Creating a company

1. **Tenants → New organisation.** Enter the name, plan, seat numbers, validity date and the first admin's name and email.
   - **Organisation code** (the slug) is used in sign-in links and file names. It cannot be changed later.
   - **Code prefix** starts every doctor, chemist, stockist and order number (for example `ACDT000001`). It defaults to letters from the name. Agree it with the customer before they add data, because issued codes keep their prefix.
2. The first admin gets an email to choose a password. If it does not arrive, open the company and go to **Actions → Resend invitation**; the link shown there can also be sent by hand (valid 7 days).
3. The customer's admin then adds people, headquarters and masters. Office staff (HR-only) are added under **People** with the *employee* role.

## 3. Plans, seats and features

All under the company's **Plan and seats** and **Features** tabs.

- **Seats.** *Maximum users* stops invites and imports beyond the limit. *Minimum billable users* is the floor for the bill. Warehouse users up to *Free warehouse users* are not billed. Wage workers never sign in and are not billed; *Wage workers allowed* caps them.
- **Changing plan.** Moving up takes effect within a minute. Moving down may leave work behind that nobody can finish, and the console shows it before you save. Examples:
  - open access cases when compliance is removed;
  - office employees when the HR plan is removed;
  - leave or overtime waiting for approval;
  - payslips not yet processed.
  
  Nothing is deleted. Either ask the customer to finish or close that work first, or choose **Change anyway**. Switching the feature back on brings it all back.
- **One feature for one company.** In **Features**, switch a feature on (optionally as a trial with an end date) or off, with a reason. *Follow the plan* removes the exception. Switching off, *Reset to plan* and *Copy from another organisation* show the same warning as a downgrade.
- **Plan contents** (what each plan includes, and its list price) are edited under **Plans** and change every company on that plan.
- **External HRMS (add-on).** The Integrations page, which connects a company's own HRMS, is in no plan. Switch on *External HRMS connection* in that company's **Features** tab only when the customer asks and you have checked their HRMS address. Switching it off stops syncing and HRMS sign-in for that company; its synced people then use *Forgot password*.

## 4. Invoicing (manual)

The app does not send invoices or take payments.

1. At the start of each month, open each company's **Plan and seats** tab. *Monthly estimate* shows active users, billable users (never below the minimum), the rate, 18% GST and the total.
2. Raise the invoice in the accounting system with that figure. Put the invoice number in *Note for the history* and save: it is kept with the subscription history.
3. When a payment period is agreed, set **Valid until** to its last day. Access stops the day after unless it is extended.

## 5. Suspending, extending and reactivating

Under **Actions**.

- **Suspend** (needs a reason): everyone in the company is signed out at once and cannot sign in. Data is kept. Use it for non-payment or at the customer's request.
- **Extend validity:** a new end date. An expired company becomes active again.
- **Reactivate:** lifts a suspension.

## 6. A customer leaves

1. **Export their data first.** Go to **Actions → Export all data** and enter a reason (for example *Customer request, ticket 123*). The download is a ZIP with one CSV per table, a `manifest.json` with row counts, and a README.
   - It includes Aadhaar, PAN and bank account numbers in full. Send it only to the customer's authorised contact, by a secure route (an encrypted link, not plain email), and delete your copy afterwards.
   - Uploaded files (receipts, HR documents, logos) are not in it. If the customer asks for them, copy them from storage under `<kind>/<companyId>/` (see `company-delete.service.ts` for the list of kinds).
2. **Suspend** the company.
3. After the agreed notice period, **Actions → Delete organisation**: type the organisation code and a reason. This removes every row the company owns, its stored files and its folders on the API server. It cannot be undone.
   - If the result says some files could not be removed, run on the server:
     `docker compose -f docker-compose.prod.yml exec api npx tsx scripts/purge-company-files.ts <companyId> <userId…>`
     The company and user ids are in the audit log entry `tenant.delete`.
   - The data stays in backups until they age out: 14 days on the server, and whatever lifecycle rule the off-server bucket has (`DEPLOY.md`, section 7). Tell the customer that date.

## 7. Common requests

| Request | What to do |
|---|---|
| The company admin is locked out or forgot the password | They use *Forgot password* on the sign-in page. If the email is lost, **Actions → Resend invitation** gives a new link. |
| A rep was locked by the strike rules and the company has no compliance feature | The console warned when compliance was removed. Switch **Compliance and integrity review** back on for the company (Features), let their admin decide the case under Access Reviews, then switch it off again. |
| The customer wants a feature before upgrading | **Features**: switch it on with an end date (a trial). It switches off by itself after that date. |
| The customer asks what we hold about a person (DPDP request) | The customer is responsible for answering its own staff. Give their admin the export, or look the person up in `User.csv` and `EmployeeProfile.csv` from an export. |
| Restore after a mistake | The whole database is restored from the nightly backup (`DEPLOY.md`, section 7). This rolls back every company, so it is for disasters only. One company's data cannot be restored on its own. |

## 8. After every deploy

Run `scripts/ops/smoke.sh` on the server. It checks the live site from outside and changes nothing. Any failure says where to look.

## 9. Before a large customer goes live

Run the load check on a scratch database, never on production:

```
LOAD_CHECK_DATABASE_URL=postgresql://…/avenza_load_scratch npx tsx scripts/load-check.ts 1250
```

It builds a company of that many reps (plus managers and office staff) and times the leave screens and reports. Results from 2026-12-05 are in `launch-plan.md`, Step 5.

## Demo company for prospects

One shared company, "Demo Pharma" (code `demo`, Enterprise plan), on the same production server, API, web app and mobile app as everyone else. The worker deletes and rebuilds it every night at 02:30 India time, with dates around today, so whatever visitors change is gone the next morning.

- Switch it on: in the server `.env`, `DEMO_COMPANY=1` and `DEMO_PASSWORD=<the password to share>`, then deploy. The first worker start builds it if it is missing.
- The logins to share are on the platform console's Organisations page (owner, HR, manager, two reps, office staff, all `@demo.avenza.test`). The password is `DEMO_PASSWORD`; it is not shown in the console.
- Rebuild now: **Reset now** on that card, or `docker compose -f docker-compose.prod.yml --env-file .env run --rm --no-deps api node dist/cli/demo-company.js reset`.
- Only a company marked as the demo (`settings.demo`) is ever deleted; a real company with the code `demo` is refused. Email is never sent to the demo addresses (reserved `.test` domain).

## Opening a company as Neusaat Support

On a company's page in the platform console, **Open as Neusaat Support** opens that company in a new tab as its owner, for one hour, with a banner showing the company and when the session ends.

- Changes made there show "Neusaat Support" as the actor. The support account never appears in the company's users, counts, seats, pickers or notifications, and cannot sign in with a password.
- The company's own audit log records nothing. The platform audit log records the visit (`Opened as Neusaat Support`) and every change (`Change as Neusaat Support`, with method, path and result), per platform admin.
- It also works for suspended or expired companies, so you can help them renew or export. The session cannot be extended; open the company again after an hour.
