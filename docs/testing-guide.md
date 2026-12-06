# PharmaRep OS — End-to-End Testing & Client Onboarding Guide

**Version:** 2026-06  
**Applies to:** Web dashboard (admin/manager) + Mobile app (MR / manager)  
**Default test credentials:**

| Role | Email | Password |
|---|---|---|
| Super-admin / Admin | admin@neusaat.com | MGSalesRepAdmin@2026 |
| Manager | manager@neusaat.com | (set during user creation) |
| Medical Rep (MR) | mr@neusaat.com | (set during user creation) |

> **Before you start:** Confirm that `prisma migrate deploy` has run on the server so all schema changes are live. The API, web dashboard, and mobile app must all be reachable.

---

## Contents

1. [System overview](#1-system-overview)
2. [First-time setup checklist (Admin)](#2-first-time-setup-checklist-admin)
3. [Admin perspective — full walkthrough](#3-admin-perspective)
4. [Manager perspective — full walkthrough](#4-manager-perspective)
5. [MR (Medical Rep) perspective — mobile app](#5-mr-perspective-mobile-app)
6. [Cross-role workflows](#6-cross-role-workflows)
7. [Anti-fraud & compliance](#7-anti-fraud--compliance)
8. [AI features](#8-ai-features)
9. [What to check after each action (tester checklist)](#9-tester-checklist)
10. [Known deployment gates](#10-known-deployment-gates)

---

## 1. System overview

PharmaRep OS is a multi-tenant SFA (Sales Force Automation) platform for pharmaceutical companies.

| Layer | URL / access |
|---|---|
| Web dashboard | `https://your-domain.com` (admin + manager) |
| Mobile app | Android APK / iOS TestFlight installed on MR's phone |
| API | `https://your-domain.com/api/v1` (internal) |

**Role hierarchy:**

```
Super-admin  ─── full access across all tenants
   └── Admin     ─── full access within one company
         └── Manager ─── own team's data
               └── MR ─── own data only (mobile-first)
```

---

## 2. First-time setup checklist (Admin)

Complete these steps in order before handing the system to the team.

### 2.1 Log in to the web dashboard

1. Go to `https://your-domain.com`.
2. Enter admin email + password → click **Sign in**.
3. You land on the **Dashboard**.

### 2.2 Create the org structure

**Settings → Org Chart** (`/org`)
- Click **Add unit** → create at least one *Zone*, then *Region*, then *Area* / *HQ*.
- This unlocks territory and team assignment.

**Org → Territories** (`/territories`)
- Click **New territory** → draw or enter a city/area name.
- Assign a *manager* to the territory.

### 2.3 Create users

**Org → Users** (`/users`)
- Click **Invite user**.
- Fill name, email, role (Manager or MR), territory, manager (for MRs).
- The invited user receives login credentials.

**Verify:** the user appears in the list with status *Active*.

### 2.4 Add principals and products

**Field → Samples** → sub-tab **Principals** (or via `/principals` if direct link available)
- Add each pharma manufacturer whose products the MR carries.

**Products** (via Admin → Products or `/products`)
- Add products under each principal, set MRP, pack size, HSN code.

### 2.5 Add doctors

**Field → Doctors** (`/doctors`)
- Click **Add a doctor**.
- Fill name, specialty, hospital, city, pin location on map.
- **Optional but recommended:** Enter *Birthday* and *Anniversary* dates so the team gets celebration reminders.
- Assign tier: A (key account), B (growth), C (coverage).

### 2.6 Plan territories / coverage targets

**Field → Coverage** (`/coverage`)
- Set monthly doctor-visit targets per territory.

**Insights → Targets** (`/targets`)
- Set quarterly revenue/visit targets per MR.

### 2.7 Post a welcome notice

**Overview → Notices** (`/notices`)
- Click **Post notice** → write a welcome message → set Audience to *All* → click **Post**.
- All roles will see it on the Notices page.

### 2.8 Configure settings

**Settings → Security** (`/settings/security`)
- Enable *Require selfie at visit check-in* if anti-fraud selfie gate is needed.
- Set *Session timeout* (minutes of inactivity before web logout).

**Settings → Branding** (`/settings/branding`)
- Upload company logo and set brand colours.

**Settings → Integrations** (`/settings/integrations`)
- If HRMS is in use: enter the HRMS base URL + API key → **Save**. The Team page will pull attendance status automatically.

**Settings → Webhooks** (`/settings/webhooks`)
- Add a webhook URL for any third-party system (e.g. CRM, ERP) that should receive visit/DCR events.

---

## 3. Admin perspective

### 3.1 Dashboard (`/dashboard`)

- **KPI cards** — Today's visits, Visits this month, Active reps, Pending DCRs. Each card has a sparkline.
- **Doctor celebrations panel** — upcoming birthdays/anniversaries in the next 7 days. Click a name to open the doctor record.
- **AI Insights** and **Active Alerts** panels.
- **Upcoming visits** and **Recent activity** feeds.

**What to verify:** All four KPI cards render a number. The celebrations panel shows "No birthdays…" or actual upcoming events. No error toasts.

### 3.2 Live Tracking (`/live`)

- See every MR's current GPS pin on the map in real time.
- Click a pin → see rep name, last check-in time, battery/signal indicators.
- Filter by territory using the top dropdown.

**What to verify:** At least one MR pin appears after that MR checks in on the mobile app.

### 3.3 Notices (`/notices`)

- **Read** all posted notices (admins see drafts too).
- **Post notice**: Click **Post notice** → fill title + body → set Audience (All / Managers only / MRs only) → optionally pin it → click **Post**.
- **Edit**: click the pencil icon on any notice row.
- **Pin/unpin**: toggle the pin icon — pinned notices always float to the top.
- **Delete**: click the trash icon → confirm.

**What to verify:**
- A pinned notice appears above unpinned ones.
- An "MRs only" notice is *not* visible to a manager (log in as manager to check).
- A draft notice (Published toggle off) is *not* visible to MRs.

### 3.4 Doctors (`/doctors`)

- Search/filter by tier, city, specialty.
- Click **Add a doctor** → complete the form including map location.
- Click any doctor row → detail page shows visit history.
- **Edit doctor**: update birthday/anniversary → **Save** → the dashboard celebrations panel will update within an hour.

### 3.5 Visits (`/visits`)

- Filter by date range, MR, doctor.
- Click any visit row → detail page:
  - Visit summary (rep, scheduled time, feedback score, GPS coordinates).
  - **Joint working** badge appears if a manager accompanied the visit.
  - Samples issued, expenses linked, DCR status.
  - Click **Review DCR** to open the DCR drawer.

### 3.6 DCR (`/dcr`)

- Lists all submitted DCRs.
- Click a DCR → open drawer → **Approve** or **Reject** (add a comment).
- Approved DCRs trigger an email notification to the MR.

### 3.7 Expenses (`/expenses`)

- Filter by rep, status, date range.
- Approve or reject individual expense lines.
- Receipt image (if uploaded) shows as a thumbnail — click to expand.

### 3.8 Tour Plan (`/tour-plan`)

- View all submitted tour plans by MR.
- Approve or reject a plan (with a comment).
- Approved plan populates the MR's calendar.

### 3.9 Team (`/team`)

- See online / offline / stale status per rep (HRMS-integrated or last-activity based).
- Click a rep name → view their recent visits, DCRs, location trail.

### 3.10 Users (`/users`)

- Add, edit, deactivate users.
- Reset password link.
- View account status (Active / Locked).

### 3.11 Compliance (`/compliance`)

- Lists all integrity events — GPS anomalies, high fraud scores, mocked locations detected.
- Filter by rep, severity.

### 3.12 Access Reviews (`/access-reviews`)

- Lists all account-unlock requests raised by MRs.
- Click a case → review timeline, evidence, unlock or escalate to HR.

### 3.13 Analytics (`/analytics`)

- Visit coverage heatmap, rep performance charts, doctor tier distribution.
- Date-range picker at the top.

### 3.14 Reports (`/reports`)

- Generate PDF/Excel report for visits, expenses, or RCPA by date range and territory.
- Download button → report generated async → download link appears.

### 3.15 Leaderboard (`/leaderboard`)

- Monthly ranking by visit count, sample efficiency, DCR timeliness.

### 3.16 Incentives (`/incentives`)

- View payout calculations per MR for the current incentive scheme.

### 3.17 Insights & Predictions (`/insights`, `/predictions`)

- AI-generated insights per rep/doctor: churn risk, prescribing intent, visit recommendations.
- Predictions panel shows next-best-action per (rep, doctor) pair.

### 3.18 Settings

| Page | What to set |
|---|---|
| Branding | Logo, company name, brand colour |
| Integrations | HRMS URL + key, SMTP (email) |
| Webhooks | Add endpoint URLs, choose event triggers |
| Security | Selfie gate, session timeout |
| Access Control / RBAC | Fine-grained module permissions per role |

---

## 4. Manager perspective

Managers see **their own team's data only** — they cannot see other managers' reps or cross-territory data.

### 4.1 Web dashboard

Same as Admin but scoped to the manager's territory/team.

### 4.2 Managing tour plans

- **Tour Plan** → review submitted plans from each MR on the team.
- Approve (green tick) or reject (with reason) each day's plan before the working week starts.
- Once approved the MR sees it on their mobile calendar.

### 4.3 DCR approvals

**DCR** (`/dcr`) → filter by *Submitted* status → click each DCR → **Approve** or **Reject**.

**What to verify:** After approval, the MR sees a status change on their mobile app (DCR screen → status column changes to "Approved").

### 4.4 Joint working / co-visit

When accompanying an MR on a call, the MR logs the visit on the mobile and selects the manager as "accompanied by". The visit detail page on the web then shows "Joint working — With [Manager name]".

**What to verify (web):** Open the visit detail → "Joint working" row is visible under Visit summary.

### 4.5 Team map (`/live`)

- See own team's GPS positions.
- Click "Location Review" (also on mobile at `/manager/location-review`) to review trail accuracy.

### 4.6 Unlock requests

**Compliance → Access Reviews** → cases assigned to this manager → **Approve unlock** or **Escalate to HR**.

---

## 5. MR perspective — mobile app

### 5.1 First launch — onboarding

1. Open the app → a 4-page onboarding flow appears.
2. **Page 1** — Welcome screen. Tap **Get started**.
3. **Page 2** — Location permission. Tap **Allow location**. System dialog appears → allow *while using app* (or *always*).
4. **Page 3** — Notifications. Tap **Enable notifications**. System dialog → allow.
5. **Page 4** — Done. Tap **Let's go** → lands on Login.

**What to verify:** After completing onboarding, the flow does not appear again on re-launch. Permissions show as granted in phone Settings.

### 5.2 Login

1. Enter email + password provided by admin.
2. Tap **Sign in**.
3. If account is active → lands on **Dashboard**.
4. If account is locked → an account-lock banner appears explaining the situation and offering an **Appeal** button (see §5.16).

### 5.3 Dashboard

- Today's visit count, pending DCRs, sample balance, earnings summary.
- Quick-action buttons: Log a visit, Add expense, View route.
- AI Insights chip (if AI model is downloaded).

### 5.4 Daily tour plan (`/tour-plan`)

- Open **Tour Plan**.
- Tap **+ Add day** → pick date → search and add doctors for that day → set planned visit times.
- Tap **Submit for approval**.
- Manager approves on the web dashboard → status changes to "Approved" → the day appears on the MR's in-app calendar.

### 5.5 Route planner (`/planner` — Day Planner)

- Shows approved tour plan for today as an ordered waypoint list.
- Tap any waypoint to open the doctor detail.

### 5.6 Logging a visit

1. Tap **Log a visit** (dashboard quick action or **Visits → +**).
2. **Select doctor** — search by name or specialty.
3. **Selfie** (if admin has enabled the selfie gate): face camera → capture → system checks liveness.
4. GPS is captured automatically.
   - If a mock/fake-GPS app is active → "We couldn't confirm your location" dialog appears with step-by-step fix guide. Follow the steps and try again.
5. **Select principal** (optional) — which pharma company's products were detailed.
6. **Add samples** — pick product → enter quantity.
7. **Feedback score** (1–5 stars).
8. **Notes** — type or use AI voice note (see §8.3).
9. **Accompanied by** (optional) — if the manager joined this call, select their name from the dropdown.
10. Tap **Submit**.

**What to verify:**
- Visit appears in the Visits list with status "Completed".
- DCR is auto-created with status "Submitted".
- If selfie was taken, the selfie verification record is created.

### 5.7 Missed visit

1. Log visit → set status to **Missed** → pick a reason (Doctor unavailable / Clinic closed / Rescheduled / Other).
2. Tap **Submit**.

**What to verify:** Visit appears with status "Missed". No selfie or GPS gate is triggered.

### 5.8 DCR (Detail Call Report)

- **DCR** screen lists all reports.
- Status column: Submitted / Approved / Rejected.
- Tap any DCR → view the linked visit, samples, notes.
- If rejected → a comment from the manager is shown. The MR can edit the notes and resubmit.

### 5.9 Expenses

1. **Expenses → + Add expense**.
2. Tap **Attach receipt** → camera opens → photograph the bill.
   - AI OCR reads the receipt → amount and category auto-fill. A blue *"AI suggestion"* banner appears.
   - Verify the amount is correct → adjust if needed.
3. Fill category (Travel / Meals / Lodging / Samples / Misc), date, notes.
4. Tap **Submit expense**.

**What to verify:** Expense appears in the list with status "Submitted". Receipt thumbnail is visible.

### 5.10 Samples

- **Samples** screen shows current sample inventory balance per product.
- After a visit that included samples, the quantity is deducted automatically.
- **Sample budget** screen (`/sample-budget`) shows the monthly allocation vs consumed.

### 5.11 RCPA (competitor prescription analysis)

- **RCPA** → tap **+ Add entry** → select doctor → enter competitor product name + prescription count.
- Data feeds into the Analytics dashboard for the admin.

### 5.12 Doctor detail (mobile)

- **Doctors** → search → tap a doctor.
- See recent visit history, relationship score, sample balance for that doctor.
- RCPA entries for that doctor.
- Call the doctor directly from the phone icon.

### 5.13 Doctor Relationship Score (`/dr-score`)

- Shows a circular gauge (0–100) per doctor.
- Band labels: Excellent / Good / Average / Needs Attention.
- Breakdown chips show visit frequency, sample score, prescription intent, notes quality.
- **If no scores yet:** A helpful placeholder shows a sample gauge (72 — labelled "Typical score example") and explains the four things that build a score (Visit regularly / Share samples / Track prescriptions / Keep good notes).

### 5.14 Prescription Intent (`/prescription`)

- Log a doctor's likely prescription intent for a specific product after a detail call.
- Select product → set intent level (High / Medium / Low) → save.
- Visible to the manager in Analytics.

### 5.15 Earnings (`/earnings`)

- Shows incentive payouts earned so far this quarter.
- Breakdown: base visits vs stretch targets, scheme bonuses.

### 5.16 Account lock & appeal

If the fraud-detection system issues 3 strikes:
1. A red lock banner appears at the top of the app — "Your account is under review."
2. Tap **Appeal** → a form appears → fill in your explanation and attach evidence (photo/document).
3. Submit → a case ID is generated (e.g. `PR-2025-000001`).
4. The manager reviews on the web dashboard (**Compliance → Access Reviews**).
5. Once the manager unlocks the account → the banner disappears and the MR can log in normally.

### 5.17 AI Hub (`/ai-hub`)

- Download an on-device AI model (one-time, WiFi recommended for large files).
- Model setup screen shows device specs and recommends the best model.
- **During download:**
  - Progress bar + estimated time remaining.
  - **Pause** button — pauses the download (safe to close app and resume later).
  - **Resume** button — continues from where it stopped.
  - **Cancel** button — cancels and removes the partial download.
  - A persistent notification in the phone's notification bar shows progress even when the app is in the background.
- Once downloaded, tap **Use this model** → model loads → AI features activate.

### 5.18 AI voice notes (`/ai/voice-note`)

- Tap the microphone button during a visit note → speak naturally.
- AI transcribes and structures the note into a DCR summary.

### 5.19 Meeting recorder (`/ai/meetings`)

- Record doctor meetings for later review.
- AI generates a structured meeting summary.

### 5.20 e-Detailing (`/detailing`)

- Show digital product detail slides to doctors directly from the app.
- Each session is logged with duration and doctor name.

### 5.21 Events / CME (`/events`)

- View upcoming medical conferences and CME events.
- Register attendance (admin sets up events on the web).

### 5.22 Notifications

- Tap the bell icon (top right).
- See DCR approval/rejection alerts, tour plan decisions, system notices.
- **Test notification**: Settings → Notifications → *Send a test notification* → a test alert appears immediately to confirm notifications are working.

### 5.23 Settings

| Setting | What it does |
|---|---|
| Profile | Edit name, profile photo |
| Notifications → Send a test notification | Verify alerts work on this phone |
| Help & support | Opens support contact |
| Demo mode toggle | For trainers — shows realistic fake data |
| Logout | Signs out, clears session |

### 5.24 Offline mode

- The app works fully offline (visits, expenses, RCPA entries are queued).
- A sync bar at the top shows "Offline — X changes pending" when there's no network.
- When connectivity returns, queued records sync automatically.
- If a conflict is detected (same record edited in two places): **Sync → Review changes** screen → pick "Keep mine" or "Use latest saved version" for each conflict.

---

## 6. Cross-role workflows

### 6.1 Full visit → DCR → approval cycle

| Step | Who | Where |
|---|---|---|
| 1. MR logs a visit with selfie + samples | MR | Mobile — Log visit |
| 2. DCR auto-created (status: Submitted) | System | — |
| 3. Manager reviews DCR | Manager | Web → DCR |
| 4. Manager approves → MR notified | Manager | Web → DCR → Approve |
| 5. MR sees "Approved" in the DCR list | MR | Mobile → DCR |

### 6.2 Tour plan cycle

| Step | Who | Where |
|---|---|---|
| 1. MR creates and submits a tour plan | MR | Mobile → Tour Plan → Submit |
| 2. Manager reviews | Manager | Web → Tour Plan |
| 3. Manager approves/rejects | Manager | Web → Tour Plan → Approve |
| 4. MR's calendar updates | MR | Mobile → Tour Plan (status changes) |

### 6.3 Expense approval cycle

| Step | Who | Where |
|---|---|---|
| 1. MR photographs receipt, submits expense | MR | Mobile → Expenses → Add |
| 2. Admin/manager reviews receipt + amount | Admin | Web → Expenses |
| 3. Approve or reject | Admin | Web → Expenses → Approve/Reject |
| 4. MR sees updated status | MR | Mobile → Expenses |

### 6.4 Joint working

| Step | Who | Where |
|---|---|---|
| 1. Manager physically accompanies MR on a doctor call | Manager + MR | Field |
| 2. MR logs the visit and selects manager in "Accompanied by" | MR | Mobile → Log visit → Accompanied by |
| 3. Visit detail shows "Joint working — With [Manager]" | Admin/Manager | Web → Visits → detail |

### 6.5 Doctor greeting reminder

| Step | Who | Where |
|---|---|---|
| 1. Admin adds doctor's birthday | Admin | Web → Doctors → Add/Edit → Birthday |
| 2. The next day the dashboard shows the doctor in "Relationship moments" | Admin/Manager | Web → Dashboard → Celebrations panel |
| 3. MR visits the doctor and wishes them — logs a visit with a note | MR | Mobile → Log visit |

---

## 7. Anti-fraud & compliance

### 7.1 How strikes work

- Each failed visit integrity check (mocked GPS, very high fraud score, proximity out of range) issues a **Strike** against the MR's account.
- 3 active strikes → account auto-locked.
- Strikes expire automatically after the configured period.

### 7.2 What the MR sees

- A lock banner on every screen: "Your account is temporarily under review."
- **Appeal** button → case form → submit explanation + evidence.
- The case receives a unique ID (e.g. `PR-2025-000001`).

### 7.3 What the manager/admin sees

**Compliance → Access Reviews** → case list → click case → full timeline: strikes, fraud scores, GPS trail, selfie verification result → **Unlock**, **Warn**, **HR escalate**, or **Close**.

### 7.4 Compliance report

**Org → Compliance** (`/compliance`) shows a log of all integrity events with severity (Info / Warning / Critical), entity, and timestamp.

---

## 8. AI features

| Feature | How to access | What it does |
|---|---|---|
| Visit prep card | Mobile → Doctor detail | Generates a pre-call briefing (last visit summary, competitor activity, recommended approach) |
| Expense OCR | Mobile → Add expense → Attach receipt | Reads bill, auto-fills amount and category |
| Voice note | Mobile → Log visit → Mic icon | Transcribes spoken note into structured DCR text |
| Meeting recorder | Mobile → AI → Meeting recorder | Records and summarises doctor meetings |
| On-device model | Mobile → AI Hub → Download | Runs all inference offline; supports pause/resume download |
| AI insights panel | Web → Dashboard | AI-generated risk/opportunity alerts per rep |
| Predictions | Web → Predictions | Next-best-visit recommendations per (rep, doctor) |
| Churn prediction | Web → Predictions | Doctors at risk of dropping prescriptions |

---

## 9. Tester checklist

Work through each item and mark ✅ pass / ❌ fail.

### Web (admin login)

- [ ] Login and land on dashboard without errors
- [ ] All 4 KPI cards show a number
- [ ] Celebrations panel renders (or shows "no upcoming" message)
- [ ] Post a notice → it appears in the list → visible to MR (log in as MR on another browser)
- [ ] Add a doctor with birthday → save → dashboard celebrations panel updates
- [ ] Add a user (manager role) → user appears in Users list
- [ ] Approve a DCR → MR receives push notification
- [ ] Approve an expense → expense status changes
- [ ] Approve/reject a tour plan
- [ ] Download a report (PDF) → file downloads
- [ ] RBAC: log in as manager → cannot see Users or Settings menu
- [ ] RBAC: log in as manager → can see own team only in Team page
- [ ] Live tracking: one MR pin visible after MR check-in

### Mobile (MR login)

- [ ] Fresh install → onboarding flow completes → permissions granted
- [ ] Login → dashboard renders
- [ ] Log a visit → doctor selected → GPS captured → submit → visit in list
- [ ] Log a visit with selfie gate enabled → selfie captured → visit submits
- [ ] Attach receipt to an expense → AI reads amount → amount auto-fills
- [ ] Log a missed visit (select reason) → status "Missed" in list
- [ ] Submit tour plan → status "Submitted"
- [ ] Settings → Send a test notification → notification appears
- [ ] Go offline → log a visit → reconnect → visit syncs
- [ ] Doctor Relationship Score screen: if no scores, placeholder shows example gauge + guidance tips
- [ ] Download AI model → pause → resume → completes → model activates

### Mobile (manager login)

- [ ] Manager dashboard visible (team summary)
- [ ] DCR approval screen shows team's submitted DCRs
- [ ] Approve a DCR on mobile
- [ ] Location review map shows team pins

---

## 10. Known deployment gates

Before the app is fully functional after a fresh deployment, complete these steps on the server:

```bash
# 1 — Generate the updated Prisma client (covers D2 Announcements + D3 celebrations + D4 joint-work)
pnpm --filter api prisma generate

# 2 — Run pending migrations
pnpm --filter api exec prisma migrate deploy

# 3 — Restart services
systemctl restart pharmarep-api
systemctl restart pharmarep-web
```

| Feature | Requires migration | Migration file |
|---|---|---|
| Notice Board | Yes | `20260620060000_add_announcements` |
| Doctor birthday / anniversary + celebrations | Yes | `20260620120000_doctor_celebrations_joint_work` |
| Joint working / co-visit on Visit | Yes | `20260620120000_doctor_celebrations_joint_work` |
| All other features | No | Already applied |

---

*This document covers the platform as of 2026-06. For API endpoint reference, see `DEPLOY.md`. For UI component conventions, see `docs/ui-conventions.md`.*
