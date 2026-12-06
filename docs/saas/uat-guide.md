# Web testing by hand (UAT): platform console and company users, per plan

For whoever tests the web app as an end user before the pilot. The test cases, the logins and the results live in one Excel file outside the repository, because it holds passwords:

`C:\Users\Admin\Applications\neusaatavenza-demo\uat\Avenza-UAT-Tracker.xlsx`

## 1. Start the demo

1. In `C:\Users\Admin\Applications\neusaatavenza-demo`, run `start-api.cmd`, then `start-web.cmd` (see its `README.txt`).
2. Open http://localhost:3300/login (the app) and http://localhost:3300/platform/login (the platform console).
3. The first visit to each page in the demo is slow (it is built on first use). Wait before calling it a bug.

## 2. The companies

| Company | Plan | Use it for |
|---|---|---|
| Demo Pharma | Enterprise | Screens that need data: reports, payroll, field attendance, compliance cases. Paid until 17 Dec 2026, so renewal banners show. |
| Rehearsal core / pro / workforce / enterprise (code ending `-gzern`) | One each | Setting things up from scratch and checking what each plan and role can see. Each has a Super Admin, a Manager, an MR (reporting to the manager) and an office employee. They have no data and no end date. |

All logins are on the tracker's **Logins** sheet. Sign-in allows 5 attempts a minute; after "too many requests", wait a minute.

## 3. Order of testing

1. **7 Roles by plan**: sign in once with each Rehearsal login and compare the menu with the sheet. This finds plan or permission mistakes quickly.
2. **1 Platform console**: the owner's work: companies, plans, features, suspend, renew, export, delete.
3. **2 All plans common**: the same checks once per plan, with a result column for each plan.
4. **3 Core**, **4 Pro**, **5 Workforce**, **6 Enterprise**: what each plan adds, by role.

Each case says who to sign in as and what must be true first. Several cases change data on purpose: use the Rehearsal companies for those. Leave Demo Pharma's people and payroll alone unless a case says otherwise.

## 4. Recording results

- Choose **Pass**, **Fail**, **Blocked** (could not be tested) or **Not run** in the yellow Result cell. The **Summary** sheet counts them.
- For a Fail, add a row on the **Bugs** sheet (the green row shows the format), write its Bug ID next to the case, and save a screenshot with the same name in the `uat` folder.
- Cases whose expected result starts with **CHECK** (red) are things already seen that may be bugs. Confirm what you see.

## 5. Known limits of the demo

- No email is sent (no mail server). Invitations, password resets and payslip emails cannot arrive; the logins are already set.
- The background worker is not running, so scheduled jobs (renewal reminders, the field-attendance sweep, report files) do not run by themselves. Ask a developer to run one when a case needs it.
- Visits, check-ins and selfies come from the mobile app; the web only shows and approves them. Mobile is tested separately.
- Biometric devices can be set up but not synced (no device).
- The IFSC lookup needs internet.

## 6. Fixed while preparing (5 Dec 2026)

- A page outside the plan opened by its address (for example `/rcpa` on Core) showed an empty screen. It now shows "Not in your plan" (case AP-06).
- On Core and Pro, the office-employee login landed on an HR page it could not use. It now lands on Company Updates (cases CO-25, PR-26).

## 7. Afterwards

When testing is finished, a developer removes the Rehearsal companies:

```
cd apps/api
API_URL=http://localhost:4300 PLATFORM_EMAIL=... PLATFORM_PASSWORD=... npx tsx scripts/pilot-rehearsal.ts teardown C:/Users/Admin/Applications/neusaatavenza-demo/uat/accounts.json
```

It suspends, exports and deletes them. Then delete `accounts.json` and the tracker's Logins sheet.

## 8. First full run (5 Dec 2026, by Claude in a browser)

Every case on every sheet was run in a real browser against the demo and written into the tracker, with a screenshot per case in `uat\evidence` (named after the case ID). Result: **251 passed, 0 failed, 28 blocked**. Blocked means not tested automatically, with the reason in Notes; these are the ones to do by hand:

- needs the mobile app or a device: DCRs and expense claims created on the phone, counting a field day, biometric sync;
- needs several connected records or a real file: orders and fulfilment, stock requests, sample allocation, sales targets, e-Detailing upload, doctor / employee Excel imports, chemist and stockist add forms;
- longer multi-person flows: appraisal self and manager reviews, applying on the careers page and moving the candidate, quiz taking in e-learning, tax declarations with proof, work from home;
- left alone on purpose: changing a shared plan's price or features, adding console admins, the permission grid, deciding the demo's example cases.

Bugs found and fixed during the run (Bugs sheet): **BUG-001** a suspended company's users saw a plain sign-in page with no reason after a reload; **BUG-002** an uploaded company logo showed as a broken image locally (its address lost the API's port, and the page's security policy did not allow images from a plain-http API). Two more found while preparing the tracker were fixed before the run: pages outside the plan opened when typed in (now "Not in your plan"), and office employees on Core and Pro landed on an HR page.

Observations, not bugs: Enter in the headquarter pick list only chooses when one item matches, and arrow keys do not move through it; the web dev server ran out of memory after a few hundred page compiles (development only; restart it with `NODE_OPTIONS=--max-old-space-size=8192`).

The scripts are in `C:\Users\Admin\Applications\neusaatavenza-demo\uat\scripts` (outside the repository). To run them again, copy them into `apps/web/.uat-tmp/` (they need the web app's Playwright) and run, for example, `MSYS_NO_PATHCONV=1 node .uat-tmp/s3-core.mjs` from `apps/web`; `write_results.py` then writes `uat\results\*.json` into the tracker. Do not commit `.uat-tmp`.

## 9. Android run (6 Dec 2026, by Claude on a tablet)

Debug APK on a Galaxy Tab A9+ over wireless adb, against the demo, with `adb reverse tcp:4300 tcp:4300` and `tcp:3300`. Built with `flutter build apk --debug --dart-define=API_BASE=http://localhost:4300/api/v1 --dart-define=WEB_APP_URL=http://localhost:3300`; plain http is allowed in debug builds only (`android/app/src/debug/AndroidManifest.xml`). Results are on the tracker's "8 Android" sheet (27 cases), screenshots `and-*.png` in `uat\evidence`. The screen was driven with `uat\scripts\droid.py` (uiautomator, adb input, screencap).

Covered: sign-in; every rail screen; tour plan submit and manager approval; start day with selfie; arrived and photo check-in at a planned doctor; 7-step visit; geofence warning; expense with receipt; check-out; DCR submit; manager DCR approve and reject (reason required); manager expense approval; leave, overtime, attendance, payslips, incentives; notifications; offline visit (queued and synced) and offline check-in (refused, needs the liveness code); office employee self-service with payslip PDF; Core plan menu; company paused screen and back after reactivation; sign-out.

Fixed during the run (BUG-003 to BUG-009, BUG-013): DCR detail failed to load because money arrives as text; manager home counted expenses not addressed to them; today's approved plan read the previous day (server midnight against the Indian date; also affects a UTC server before 05:30 IST); raw error text on start day; the receipt reader replaced the chosen category and categories showed as codes; offline expense message; raw IDs and codes in expense notifications; account and plan-editor wording.

Fixed the same day after the owner's decisions: **BUG-012** leave and overtime approvals are reached from the notification and from the manager home (they lived in My Leave / My Overtime); **BUG-018** Professional Tax is now taken in full. AI was also switched off product-wide (see session-handoff.md). The smaller ones were fixed too: readable order references on the DCR (BUG-010), the visit confirm step states the geofence result (BUG-011), today's DCR refreshes after check-in and check-out (BUG-014), managers see tour plans to approve first (BUG-015), rail items are labelled for screen readers (BUG-016), no demo login hint (BUG-017), readable dates in HR and DCR notifications (BUG-019). No Android bugs are open.

Demo data changed for the run: six doctors were given the Bangalore West territory and Dr. Aishwarya Hegde was moved to the tablet's location with a 300 m geofence; Ravi Kumar has a December plan, a field day, two visits, a ₹350 claim with a receipt (approved), a leave request (14-15 Dec) and an overtime claim (28 Nov). The 6 seeded pending expenses have no approver (seed data), so they cannot be reviewed on mobile.
