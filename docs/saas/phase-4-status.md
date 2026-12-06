# Phase 4 status: Workforce HRMS

Phase 4 is being built in parts. **All five parts are built** (employee records; leave, holidays and comp-off; basic attendance; HR roles, documents, import, reactivation approval and reporting lines; HR dashboard and reports). The Workforce plan is complete in the web app; see the known gaps below before selling it.

| Part | Contents | Status |
| --- | --- | --- |
| 1 | Employee records, HR lists, ID series, employment status, My HR profile, `employee` role | Built |
| 2 | Leave policies, balances, requests and approvals, revocation, holidays, comp-off, work from home | Built |
| 3 | Basic attendance: daily entry, Excel upload, day and month summaries, comp-off suggestions | Built |
| 4 | HR roles (for example an HR executive who is not a company admin), employee documents, bulk employee import, reactivation approval, reporting lines | Built |
| 5 | HR dashboard and HR reports | Built |

## Fixed before leave: warehouse staff and email sign-in

**Warehouse staff.** Access used to depend on a department in the external HRMS connection, so a new Pro customer could not assign anyone and orders stayed at "Fulfilment unavailable". Admins now choose staff in **Settings > Warehouse staff** (`/admin/warehouse-staff`), or invite someone new.

- `custodyUserWhere` in `inventory-custody.service.ts` is the one rule used for access, stock requests, deliveries and orders: an active user who was chosen, or who is in a selected HRMS department.
- If nobody is set up, nobody has access. If the lookup fails, access is refused (503).
- Adding needs the warehouse or order fulfilment module in the plan. Removing always works, and takes effect even on a token already in use.
- Someone with direct reports must hand over their team first, unless they are an admin. Admins keep their normal workspace.
- An invited warehouse user has the `employee` role and uses a seat. Removing warehouse access does not free the seat.

**Email sign-in.** Capital letters and spaces around an email no longer matter. New emails are saved in lower case. Migration `20261201100000_warehouse_staff_and_email` cleans up old ones, except where two would become the same; those accounts still sign in with their exact spelling. Do not use Prisma `mode: "insensitive"` to find a person: it treats `_` and `%` as wildcards, so `a_b@x.com` also matched `acb@x.com`.

## Redis fix (done before Phase 4)

| Problem | Fix |
| --- | --- |
| If the API started while Redis was down, `enqueueAudit` never returned, so requests hung and nothing was saved | `lib/queue-add.ts` stops waiting after 2 seconds, then the record is written to the database. The queue is skipped for 15 seconds after a failure, so an outage does not slow every request |
| A late queue delivery could have stored the record twice | The id is chosen before either route, and `lib/audit-write.ts` inserts only if that id is new |
| Report jobs, data export, AI briefing and mobile reminders could hang the same way | They return 503 after about 2 seconds. Reports that could not be queued are marked failed. A reminder has a fixed job id, so a retry cannot remind someone twice |
| Automatic strikes and account locks were never saved in the audit log: `userId: "system"` is not a real user, so the database refused the record | Automatic actions now have no user id |

The original repository has the same problems. Nothing there was changed. To copy the fix, take `lib/queue-add.ts`, `lib/audit-write.ts`, and the changes to `queues.ts`, `workers/audit.worker.ts`, `reports/job.ts`, the routes `reports`, `admin`, `ai` and `mobile`, and the services `strike-engine` and `hr-report`. Those files also contain plan-gating changes, so copy only the Redis and audit parts. Deploy the worker before the API, or together with it.

## Part 1: what was built

| Area | Where |
| --- | --- |
| Tables `EmployeeProfile`, `HrDepartment`, `HrDivision`, `HrGrade`, `HrWorkLocation`, `HrEmployeeCategory`, and the `employee` role | Migration `20261201090000_hr_employees` (only adds) |
| API `/hr-employees`, `/hr-setup`, `/hr-self` | `routes/hr.ts`, `services/hr/` |
| Screens Employees, employee record, HR Setup, My HR Profile | `apps/web/app/(app)/people/` |
| Plan features `hrms.employees` and `hrms.selfservice` (Workforce and above) | `catalogue.ts` |

### The `employee` role

Office staff need to sign in but must not see field data. Thirty places in the API limit an MR to their own data and give every other role a wider view, so a new role would have seen the whole company.

`middleware/employee.middleware.ts` refuses every route except a short list: sign-in, own profile and preferences, notifications, company updates and `/hr-self`. New routes are refused unless they are added to that list. It checks the route Fastify matched, not the raw URL. With the guard turned off, its test fails because `/visits` returns data. Warehouse staff with this role get the warehouse workspace instead.

### Rules kept from HRMS

- Employee codes come from the category series (`OFF001`), or `EMP-0001` without a category. Codes already used are skipped.
- The reporting manager must be active, and reporting loops are refused. New here: the manager must also have the manager, admin or super admin role.
- Email and employee code cannot be changed. People can edit only their own contact details.
- Only `active` employees can sign in. Any other status ends access on the next request, releases the user seat, and moves direct reports to the nearest active manager above.
- Items used by employees can be made inactive but not deleted.

### Deliberate differences

| HRMS | Here | Why |
| --- | --- | --- |
| Aadhaar, PAN and bank account numbers stored as plain text | Encrypted (AES-256-GCM) and tied to the company, person and field. Shown masked. Viewing the full number needs an admin with Full access and is recorded | Many companies share one database |
| Temporary password in the welcome email | Link to choose a password, valid for 7 days | No passwords in email |
| A duplicate email gets a number added automatically | Refused with a message | That creates an address nobody owns |
| Employees can be deleted | They cannot, only made inactive or terminated | Visits, orders and approvals refer to them |
| Anyone with edit permission can change records | Changing records also needs a company admin. Managers see only work details of their own team | The permission grid applies to a whole role, not one person |
| | Admins cannot change a super admin's record or status. HR cannot reopen an account locked for a compliance review | Closes ways around access rules |

Existing users, such as MRs, can be given an employee record without changing their sign-in or role.

## Part 2: leave

| Area | Where |
| --- | --- |
| `HrLeave*`, `HrHoliday` and `HrCompOff` tables, `EmployeeProfile.wfhLeaveEligible` | Migration `20261201110000_hr_leave` (only adds) |
| `/hr-my-leave`: own leave, decisions for the current approver, team calendar | Module `hr_my_leave`, open to everyone including `employee` and warehouse users |
| `/hr-leave`: policies, holidays, balances, rules, all requests | Module `hr_leave`, plus company admin, reads included |
| Calculations, with no database or clock | `services/hr/leave-rules.ts` |
| Screens My Leave and Leave Management | `apps/web/app/(app)/people/leave` and `leave-admin` |

Both modules belong to `hrms.leave` (Workforce and above).

### How it works

- **Balances are not stored.** Balance = entitlement + adjustments - days on pending and approved requests. A request cannot hold or return its days twice. Changes that can hold days take a lock for that employee.
- **Approvers are not stored.** The approver is the nearest working manager above the person right now. Waiting requests follow the reporting line when a manager leaves, is locked or is replaced. With no working manager, any other admin can decide. When HR changes a manager's status and the team moves, the new manager is notified if requests are waiting.
- **Privacy.** Only the approver and admins see the kind of leave and the reason, which can be medical. The team calendar shows dates and status only. Neither is written to notifications or the audit log.
- **Changes to a policy, grade, department or joining date recalculate every year**, including past years. Past balances have no effect today. Before carry-forward, encashment or payroll uses them, year-end balances must be saved. Policy and holiday changes never alter the days on existing requests.

### Also matching HRMS

- **Comp-off:** claim a day worked; 8 hours or more earns a day, less earns half; expires after 3 months by default; not during probation unless allowed; optional automatic approval; added to CO (or another chosen type). Decided by the approver or an admin.
- **Work from home (WFH):** only for people HR allows on their employee record, and needs a WFH policy.
- **Applying for someone else:** admins for anyone, managers for their direct reports. The person is told.
- **Holidays:** type (public, company, restricted, optional), notes, editing, and an Excel upload of one year's list for one place, with a preview before saving.
- **Policies:** unique code, carry-forward limit, encashment and "applies from" are saved. As in HRMS, they do not change balances.
- **Notifications:** in-app and email to the approver and employee; optionally admins on every request; admins when a manager approves; chosen people above the employee; the approving manager's manager.

### Rules kept from HRMS

Types CL, SL, EL, ML (maternity), PL (paternity), CO (comp-off), LWP and WFH; Monday to Friday by default; holidays for everyone or one location; half days; minimum, maximum and notice; annual or monthly accrual; a reduced share for people who join during the year (cut-off day 15); only EL during probation by default; no past dates, so **sick leave cannot be entered afterwards**; days held on applying; a reason for rejecting; a decision needed to take back approved leave; reopening by an admin. Monthly accrual matched the HRMS formula in all 720 cases compared. The joining share matched in 2,800 of 2,880; the other 80 are exact ties (for example 0.25), where this rounds up by 0.1 and HRMS rounds down because of a division error.

### Deliberate differences

| HRMS | Here |
| --- | --- |
| Trusts the number of days sent by the browser, so 10 days could be sent as 0.5 | Worked out on the server |
| Reopening could return days twice, or approve leave without using any | Not possible, see above. Reopening rejected leave checks dates and balance again |
| A half day cost 0.5 for any range and skipped working-day checks | One working day only |
| Requests sent together could overspend a balance | Locked for each employee |
| Could use a policy meant for another grade or department, and gave everyone the largest quota of that type | Only a policy that covers the person is used |
| One active policy per type, so separate policies per grade were not possible | Several are allowed if none overlap. Order: grade, department, everyone |
| Changing a quota gave people who joined during the year the full amount | Their share is worked out again |
| Admins could approve their own leave | Nobody can decide their own leave, or adjust their own balance. **A company with one admin and no manager above them needs a second admin** |
| Multi-day leave that included a holiday on a working day was refused | The holiday is not counted |
| Leave across 31 December used only the first year's balance | One request for each year. Dates can be this year or next year |
| "Today" was the UTC date, wrong in India until 05:30 | The company's own date |
| Probation only if the confirmation date is in the future | If there is no confirmation date, the probation end date is used |
| Leave without pay could be blocked by a policy for other people | Always available without a policy, unless probation rules block it |
| | Leave cannot start before the joining date |
| Comp-off credits were added to the balance and removed on expiry, so a day already used was taken again | Each credit is used for leave between the day worked and its expiry. Only unused days lapse. Credits work across a year end |
| Comp-off days, kind of work and expiry came from the browser | Worked out on the server. One claim per date, none for future dates |
| A manager naming someone outside their team applied for themselves instead | Refused |
| Renaming a holiday in the Excel upload left the old one | The upload replaces that year's list for that place |
| Emails included the leave type and reason for everyone notified | Only the employee and the person deciding get those. Others get name and dates. Queue jobs hold ids only |

### Left for later

- **Payroll lock:** taking back leave in a paid period must be refused once payroll exists (Phase 5). The place is marked in `decideRevocation`.
- Carry-forward and encashment calculations. HRMS did not have them either.
- A screen showing past balance adjustments. They are stored with the reason, who made them and when.

## Part 3: basic attendance

Two screens under People, and one table (`HrAttendance`, migration `20261201140000_hr_attendance`, only adds).

| Screen | Who | Module |
| --- | --- | --- |
| **Attendance**: the day register (everyone, marked or not) and the month totals; mark, change or delete a day; Excel upload | Company admins see everyone. Managers see the people below them (read only by default). | `hr_attendance` |
| **My attendance**: your own days, month by month | Everybody with an employee record, office and warehouse staff included | `hr_my_attendance` |

Both belong to the `hrms.attendance.basic` feature (Workforce and Enterprise).

### Rules kept from HRMS

- One status per person per day: present, absent, half day, on leave, holiday. Marking a day that is already marked replaces it.
- No days still to come. A check-in is needed for present or half day when marking one day; an upload may leave times out.
- A check-out earlier than the check-in is the next morning (a night shift). Hours are worked out by the server.
- Nobody marks their own day, except the company owner (HRMS allowed only its system admin). Marking needs write access; changing or deleting a saved day needs full access.
- Excel: one row per person per day for up to 31 days, filled in with what is saved. Rows with no status are skipped. The upload is recorded as the source.
- Days worked on a holiday are highlighted. Holidays and weekly offs worked are offered as comp-off claims on My leave, with the hours from attendance; not during probation unless comp-off is allowed then, and not once the comp-off would have expired.

### Differences from HRMS

| HRMS | Here |
| --- | --- |
| Times were sent as full timestamps from the browser, so a browser outside India could save the wrong time, and the Excel sheet showed saved times in the browser's zone | Times are entered as HH:mm on the company's clock (`settings.timezone`, India by default) and turned into instants on the server. A downloaded sheet uploaded unchanged reads as "already the same" |
| The same check-in and check-out counted as 24 hours | Refused |
| Times on an absent, leave or holiday day were kept (or silently cleared in uploads) | Refused, with the row named |
| An upload saved row by row, so a bad row left half the file saved. The template's checks ran only in the browser | Every row is checked on the server: who may be marked, dates (not before joining, not after leaving, not in the future), times, duplicates. Nothing is saved unless every row is right, and a preview shows what will change first |
| The list showed only marked days, so nobody could see who was missing | The day register lists everybody, with "Not marked", approved leave, holidays and weekly offs. The month view counts working days left unmarked |
| "Today" in the summary used UTC, so it was yesterday until 05:30 | The company's date |
| A "Late" card that was always 0 | Removed |
| Work from home showed as leave | It is work, so the day is expected to be marked |

### Left for later

- Shifts, overtime and late marks (Enterprise, `hrms.attendance.advanced`), biometric devices, and field days from the mobile app (`hrms.attendance.field`).
- Payroll lock for paid periods (Phase 5).
- Approved leave does not write "on leave" days; the register shows it instead. Payroll will read both.

## Part 4: roles, documents, import, reactivation, reporting lines

One migration, `20261201150000_hr_part4` (only adds): `TenantRole`, `TenantRolePermission`, `UserTenantRole`, `HrDocument`, `HrSettings`, `HrReactivationRequest`. New module `hr_roles` (feature `hrms.org`, Workforce).

### HR roles (HRMS roles and additional roles)

A company admin builds roles under **People > HR roles** (for example "HR executive") and gives them to people on their employee page. A role gives **View, Change or Full** on Employees, HR setup, Leave management and Attendance, for the whole company. It only adds access; the highest level wins, as in HRMS.

- This replaces "HR staff must be company admins". Every check that needed a company admin now accepts a company admin **or** somebody whose role gives that screen (`requireCompanyHr` and `actsForCompany` in `services/hr/custom-roles.ts`). The role grid alone still cannot do this, because it is per role and would give every manager the whole company.
- Office staff can hold a role. The office-staff boundary now lets them reach the People screens; each screen still checks its permission, so without a role the answer is 403 as before.
- Limited to People screens. Field screens stay with the role grid: their routes narrow data by role, and opening them to office staff would be unsafe. Managing roles is never part of a role, so a role cannot widen itself. Warehouse staff keep their workspace and roles do not apply to them.
- Switching a role off, narrowing it or taking it away works at the next request. A role somebody holds cannot be deleted (as in HRMS). Dropping `hrms.org` from a plan stops every role at once.

### Employee documents

On each employee page (HR) and on My HR profile (everybody, their own). Types as in HRMS: identity, address, education, experience, salary, tax, offer, contract, policy, other. PDF, JPG, PNG or WebP, up to 10 MB, with an optional expiry date. HR verifies; a verified document is locked for its owner. Employees > "Documents expired or expiring in 30 days" lists what needs renewing. Managers do not see their team's documents.

Fixed from HRMS: anybody could create a document for any employee, and the file address came from the browser. Here the file goes through the API, its type is read from its first bytes (not its name), it is stored under a key nobody chooses (`hr-documents/<company>/<person>/<random>`), and it is served only after the same checks, never from a public link.

For development, `STORAGE_DRIVER=local` with `STORAGE_LOCAL_DIR` keeps files on the machine instead of MinIO. It refuses to start in production.

### Bulk employee import (new; HRMS had none)

**Employees > Import from Excel**: download the sheet, fill it, upload, see every problem, save. Each row goes through the same rules as adding one employee, in one transaction: all rows or none. Lists are matched by name or code; "Reports to" by email or employee code, including managers higher up in the same sheet (saved first; loops are refused). An email that belongs to an existing user without a record adds the record and keeps their login and role. New people get the usual invitation. Seats are checked for the whole file. Up to 1,000 rows. Identity and bank numbers are not imported; they are entered on each record, encrypted.

### Reactivation approval (HRMS "reactivation_approval")

The company owner turns it on in **People > HR setup** and names an approver. Putting somebody back to active from on leave, inactive or terminated then becomes a request; the approver (or the owner) approves on My HR profile or Employees, and approval reopens the account. The owner and the approver themselves act directly. Switching off is never held up.

Fixed from HRMS: only one request can wait per person, whoever raised it (HRMS checked the same requester only); nobody decides a request they raised or one about themselves; an approver who has left blocks new requests with a clear message instead of creating one nobody can answer. Emails are not sent yet (in-app only); HRMS emailed the approver.

### Reporting lines (HRMS org chart)

**People > Reporting lines**, for everybody: a person with their managers above and their team below, search, and a by-department view. Name, designation, department, code and work email only, for people working now (on employment status, so somebody locked out for a review still shows). HRMS's "hierarchy health" repair screen is left out: status changes here already move a leaver's team to the next manager up.

## Part 5: HR dashboard and HR reports

No new tables. New module `hr_reports` (feature `hrms.reports`, Workforce); custom HR roles can grant it.

### HR dashboard (HRMS dashboard)

**People > HR dashboard**, the landing page for office staff. Three parts, each following the access of the screens it comes from:

- **You** (everybody with a record): this month's attendance, leave left and requests waiting, upcoming holidays for their work location, their manager and direct reports, birthdays this month.
- **Your team** (anyone with people below them): today for the team, and leave waiting in the team.
- **Company** (company admins, or an HR role, per screen): people working and their employment types, joined and left this month, today, what is waiting (leave, comp-off, reactivations, documents to check or expiring), present over the last seven days, people by department, the latest leave requests, holidays and birthdays.

Today puts every person in exactly one place: present (half days shown), working from home, on leave, absent, holiday or weekly off, or not marked yet.

Fixed from HRMS: headcount counted full-time staff only, so "absent" (headcount less present less on leave) could go negative; "today" was the database server's date; anybody not marked was counted absent; work from home counted as leave; upcoming holidays ignored the person's location; every employee saw everyone's full date of birth (here: day and month only); the latest leave requests showed the reason (here never, as it can be medical); and results were cached by role, which across companies would show one company's figures to another (here nothing is cached).

### HR reports

**People > HR reports**: see a report on screen (first 500 rows), then download it as Excel or PDF with the same renderers as the field reports (data sheet plus a "Report Info" sheet). Every download is in the audit log.

| Group | Reports |
| --- | --- |
| Employees | Employee master, Joiners and leavers, Headcount by department, Birthdays and work anniversaries, Document expiry |
| Leave | Leave register, Leave balances, Comp-off register |
| Attendance | Attendance summary (per person per month), Attendance register (every marked day) |

Filters as each report needs: a month or dates (up to a year), year, status and department. A report needs `hr_reports` and company-wide access to its own screen (for example Leave management for the leave reports), so an HR role covering leave sees only the leave reports. Never included: identity and bank numbers, and leave reasons.

They are kept apart from the field reports under /reports on purpose: those are gated by field role and sit behind the office-staff boundary, while HR work may be done by an office employee with an HR role.

## Account lock limit

Each company sets how many active strikes lock an account, 1 to 20, in **Settings > Review flow**. Only the company's super admin can change it. Existing companies keep 5. Saving does not lock or unlock anyone; it applies at the next strike. Migration `20261201120000_tenant_strike_limit`.

Found while testing it: case numbers (PR-2026-000001) had to be unique across all companies, but each company counts from 1. **The second company ever to lock an account would have failed.** Numbers are now unique per company (migration `20261201130000_case_number_per_tenant`), and a number already taken (for example by a WhatsApp "UNLOCK" message) is skipped. The original repository has one company per install, so it is not affected.

## Plan features the super admin controls

e-Learning (`sfa.elearning`) and Compliance (`sfa.integrity`) stay in Pro. Like every feature, the super admin can switch them on or off for one company in the platform console (tenant, Features tab), or change what Pro includes under Settings, Plans.

## Configuration

**Set `HR_DATA_ENCRYPTION_KEY` before saving real data:** 64 hex characters, for example from `openssl rand -hex 32`. In production, identity and bank numbers cannot be saved or viewed without it. **If the key is lost, those numbers cannot be recovered**, so back it up separately from the database. Key rotation is not built yet.

Then run the migration, followed by `prisma:seed-entitlements` to update the feature list. Seeding does not change plans that already exist. Deploy the API and the web app together.

## Verified

- **Real PostgreSQL 18: 115 of 115 tests pass** (platform, employee records, warehouse and email, leave, attendance, parts 4 and 5), with Redis off and nothing stubbed.
- The 7 part-5 tests cover: today's count putting each person in one place (present, absent, leave, work from home, location holiday, not marked), headcount of every employment type, no leave reasons or birth years in the dashboard, each person's own part and location holidays, the team part, an HR role seeing only its parts, other companies, the plan gate; and reports listed only to those who may run them, filters, rows on screen, no reasons or identity numbers, joiners and leavers, headcount, attendance and birthdays, and Excel and PDF downloads. Unit tests cover the day count and birthdays.
- The 16 part-4 tests cover: roles built from People screens only, never granting roles or field screens; a role opening the whole company to an office employee while managers and others stay where they were; switching off, narrowing, removal and the plan gate; documents by type sniffing, size, other people and companies, managers, verification locking, expiry and file removal; the import's row errors, all-or-nothing saving, managers from the same sheet, existing users, loops and seats; reactivation requests, one at a time, who may decide, withdrawal, the owner acting directly and an approver who has left; and the reporting lines.
- The 13 attendance tests cover hours and time zones, refused days, the owner-only rule for your own day, manager scope and the default read-only access, full access for changes, other companies' data, the all-or-nothing upload and its preview, the day register with holidays, leave and WFH, month totals including people who joined or left that month, own days, comp-off suggestions, the plan gate, and deleting a company.
- The 29 leave tests also cover comp-off claims sent together, expiry, applying for others, WFH, holiday upload, who is notified, email contents and the strike limit. The leave tests cover requests sent together, repeated decisions and reopening, two decisions at once, taking leave back, deciding your own leave, other companies' data, privacy, warehouse users, managers leaving, reporting loops, time zones, and turning the feature off and on. To check the tests themselves, four protections were removed one at a time: the employee lock, the own-request check, the approver check, and the balance check on reopening. Each removal failed at least two tests.
- The comp-off credit order was checked against an exhaustive search in 2,000 random cases.
- **Browser test** (Chromium, local copy on a scratch database): an office employee signed in with capitals and spaces, applied for leave and claimed comp-off; the manager approved one, rejected the other and applied for a team member; the admin used every Leave Management tab (adjusted a balance, added a policy, edited a holiday, opened the upload, saved rules); the owner set the strike limit to 3 and invited warehouse staff. Every change was checked in the database. No browser errors or failed requests. Fixed along the way: office employees were labelled "Rep" in the header, and two small layout issues.
- **Attendance in the browser** (local demo, Chromium): HR marked a day (8.92 hours worked out), viewed a holiday and the month, downloaded the Excel sheet and uploaded it back (109 rows, all "already the same"); an office employee saw My attendance and a comp-off suggestion for a Saturday worked; a manager saw only their five people and no Mark buttons. No browser errors or failed requests. Fixed along the way: the web app's own page list for office and warehouse staff did not include My attendance, and the day totals counted holidays as leave.
- **Part 4 in the browser** (local demo): the owner built and opened an HR role, added and verified a document on an employee and opened the file, and viewed HR setup and reporting lines; HR imported a sheet (a wrong row was named and nothing saved; after fixing, two people were added, one reporting to a manager from the same sheet), switched one off and asked to reactivate them, which went to the owner, who approved; an office employee with the HR role saw Employees, Leave management and Attendance for the whole company and nothing else; another employee added their own document. Every change was checked in the database. No browser errors or failed requests. Fixed along the way: the reporting lines left out people whose login was locked for a review.
- **Part 5 in the browser** (local demo): HR saw the company dashboard (today, waiting items, the week and departments), viewed the attendance summary and leave register on screen and downloaded the employee master as Excel (data and Report Info sheets) and PDF; a manager saw their team and no company figures; an office employee landed on their own dashboard with no reports; an office employee with an HR role saw every report their role covers. No browser errors or failed requests.
- All six new migrations apply in order to the previous schema and leave no difference from `schema.prisma`.
- API: the same 34 tests fail in the same 10 files as the original code. An older Excel test (`sales-target-detail`) also hit its 5 second limit in the last full run. It passed three times alone, and in other full runs. Web: the same 2 older tests fail. Type checks pass. The production build passed after attendance; it was not rerun after parts 4 and 5, because the demo's development server uses the same build folder.

```bash
SAAS_INTEGRATION_DATABASE_URL=postgresql://user:pass@localhost:5432/scratch \
  pnpm --filter api exec vitest run src/integration --no-file-parallelism
```

### PostgreSQL versions

Production uses PostgreSQL 16, and these tests ran on 18. Version 18 reports a blocked `RESTRICT` delete with a new code (23001) that Prisma does not recognise. The new tables use `NO ACTION`, which still blocks the delete and is reported as 23503 on both versions. Older tables may use `RESTRICT`, so check them before upgrading. **These tests have not been run on PostgreSQL 16.**

## Not tested, and known gaps

1. Fixed on 2026-12-01: a new database is built from the migrations alone (see launch-plan.md, Step 0).
2. The queue path with Redis running was tested with mocks only. The tests without Redis used a real database.
3. When someone leaves, waiting leave moves but other approvals, such as orders and expenses, do not. Reassign those on each screen; the status window says so.
4. Reactivation and document emails are not sent yet; requests and decisions appear in the in-app inbox only.
5. An employee can sign in to the mobile app, but nothing there works for them. Show a clear message in Phase 6.
6. Daily-wage staff without an email are not supported. They belong with the wage register in Phase 5.
7. Work locations do not yet have the map position and geofence fields that HRMS has.
8. If a customer moves from Workforce to Pro, office employees can still sign in and use a seat, but their HR profile is closed. *Since 2026-12-05 the console warns about this, and about pending leave, overtime and unprocessed payslips, before the change is saved.*
9. The warehouse tests check access, and that an order becomes available once staff exist. They do not run a full allocation and dispatch.
10. Leave emails need SMTP and the notifications worker. The mobile app has no leave screens; leave links open the mobile inbox (not tried on a device).
11. The Excel upload was opened in the browser but no file was uploaded there; its parsing is unit-tested and the save is tested against the database.
12. The leave approver list loads every user in the company each time. *Checked 2026-12-05 with 1,532 people: 10 ms, and every leave screen under 0.35 s (launch-plan.md, Step 5).*
