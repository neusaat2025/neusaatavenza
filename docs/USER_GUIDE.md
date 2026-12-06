# PharmaRep OS — Product Guide (End Users & Testers)

A complete functional walkthrough of the PharmaRep OS web dashboard: what the
product does, who uses it, every module, the role-based permission model, and a
structured test plan for QA.

> **Audience:** end users (admins, managers, field reps) and testers/QA.
> For installation and server setup, see [DEPLOYMENT.md](DEPLOYMENT.md).

---

## 1. What is PharmaRep OS?

PharmaRep OS is a **multi-tenant B2B SaaS platform for Indian pharmaceutical
companies** to run and supervise their field sales force. It digitises the entire
medical-representative (MR) workflow — doctor visits, daily call reports, tour
plans, samples, expenses, primary/secondary sales orders, inventory, incentives —
and layers analytics, compliance, and AI-assisted insights on top.

Each customer company is an isolated **tenant**: all data is scoped to the tenant,
so one company can never see another's records.

### Core value

| Capability | What it gives the company |
|---|---|
| Field execution | Tour plans, doctor coverage, GPS-verified visits, DCR |
| Sales operations | Stockists, chemists, primary & secondary orders, schemes |
| Inventory | Product stock, batch/expiry tracking, sample budgets |
| Workforce | Org chart, territories, teams, users, RBAC |
| Performance | Leaderboard, incentives, targets, analytics |
| Intelligence | AI insights, churn/visit predictions, doctor scoring |
| Compliance | Location integrity, access reviews, audit trail |

---

## 2. Roles & access model

There are **four roles**. Access is enforced both in the UI (menus hide) and on
the API (requests are rejected), so testers should verify both layers.

| Role | Scope of data | Typical user |
|---|---|---|
| `super_admin` | Everything in the tenant + platform/RBAC settings | Company owner / IT admin |
| `admin` | Everything in the tenant | HO administrator |
| `manager` | Own team — the MRs who report to them | Area/Regional manager |
| `mr` | Only their own records | Field medical representative |

### How scoping works

- **Admins / super-admins** see all reps' data across the tenant.
- **Managers** see only the MRs assigned to them (`managerId`). They cannot view
  another manager's team.
- **MRs** see only their own visits, DCRs, expenses, orders, etc.

### Module permissions (RBAC)

Beyond role scoping, access is gated **per module** (Dashboard, Doctors, Visits,
Orders, Reports, etc.) at a permission level (`read` / `write`). A page a user is
not permitted to open shows a **"No access"** screen instead of data. Module
permissions are managed under **Settings → Access Control** (super-admin only).

> **Tester note:** the expected behaviour for an unauthorised page is a clean
> "No access" empty-state — **not** a blank screen, spinner-forever, or error
> toast spam. Reaching a page by typing the URL directly must also be blocked.

---

## 3. Getting started

### 3.1 Logging in

1. Open the dashboard URL (e.g. `https://sales.<yourcompany>.com`).
2. Enter email + password. On success you land on the **Dashboard**.
3. The login page shows your company's **branding** (logo/colours) when a primary
   tenant is configured, or when the URL carries a `?tenant=<slug>` parameter.

**Default seeded accounts** (fresh install — change these immediately):

| Email | Role | Password |
|---|---|---|
| `admin@pharmarep.local` | super_admin | `Admin@1234` |
| `mgr@pharmarep.local` | manager | `Admin@1234` |
| `mr@pharmarep.local` | mr | `Admin@1234` |

> Seed emails/passwords can be overridden at install time via environment
> variables (see deployment guide). **Always rotate the default password.**

### 3.2 Navigation layout

The left sidebar groups modules into sections: **Overview, Field, Sales,
Inventory, Org, Insights, Settings**. The top bar holds the notification bell,
profile menu, and theme (light/dark) + density toggles. On smaller screens a
bottom tab bar exposes the most-used pages.

---

## 4. Module reference

Each module below lists its purpose and the primary actions. Visibility depends on
your role and module permissions.

### Overview

| Module | Purpose |
|---|---|
| **Dashboard** | KPI summary — visits, DCRs, expenses, active reps, alerts. Entry screen. |
| **Live Tracking** | Real-time map of reps in the field (admin/manager). |
| **Notices** | Company announcements / news feed. |

### Field

| Module | Purpose |
|---|---|
| **Tour Plan** | Plan and submit monthly/weekly field tour; managers approve/reject. |
| **Coverage** | Doctor/chemist coverage targets vs. actuals. |
| **Route Planner** | Sequence doctor waypoints for a day's route. |
| **Doctors** | Doctor master — profile, specialty, tier, hospital, history. |
| **Visits** | Schedule and record doctor visits (GPS + selfie verified on mobile). |
| **DCR** | Daily Call Report — submit the day's activity; managers review. |
| **e-Detailing** | Present digital product detailing decks to doctors. |
| **RCPA** | Regular Competitive Prescription Audit — competitor Rx tracking. |
| **Samples** | Sample distribution to doctors; stock-aware. |
| **Expenses** | Submit/track travel & daily allowance claims; approval workflow. |
| **Events / CME** | Plan and record CME events and engagements. |

### Sales

| Module | Purpose |
|---|---|
| **Stockists** | Distributor master — credit limit, outstanding balance, utilisation. |
| **Primary Orders** | Company → stockist orders, with credit-limit checks. |
| **Chemists** | Retail chemist master. |
| **Secondary Orders** | Stockist → chemist sales, GST-aware line items. |
| **Schemes** | Trade schemes / discounts applied to orders. |

### Inventory

| Module | Purpose |
|---|---|
| **Inventory Hub** | Product stock levels, reorder thresholds, GRN, adjustments. |
| **Batch Tracking** | Batch-wise quantity and expiry monitoring. |

### Org

| Module | Purpose |
|---|---|
| **Org Chart** | Reporting hierarchy / organisational units. |
| **Territories** | Geographic territory definitions and assignment. |
| **Team** | Manager's view of their reporting MRs. |
| **Users** | Create/deactivate users, assign roles (admin). |
| **Compliance** | Location-integrity review of flagged visits. |
| **Access Reviews** | Periodic review/escalation of access grants. |

### Insights

| Module | Purpose |
|---|---|
| **Leaderboard** | Rep ranking by performance. |
| **Incentives** | Incentive calculation and payout tracking. |
| **Analytics** | Charts — visit trends, tier mix, competitive analysis. |
| **Insights** | AI-generated narrative insights. |
| **Predictions** | Churn and next-visit predictions (AI). |
| **Reports** | Generate and download date-ranged report exports. |

### Settings

| Module | Purpose |
|---|---|
| **Branding** | Company logo and theme colours (shown on login). |
| **Integrations** | Third-party connections (e.g. HRMS, WhatsApp). |
| **Webhooks** | Outbound webhook configuration and delivery log. |
| **Security** | Security-related tenant settings. |
| **Access Control** | RBAC — module permissions per role (super-admin). |

---

## 5. Key end-to-end workflows

### 5.1 Field rep's day (MR)
1. **Tour Plan** → confirm today's planned doctors.
2. **Route Planner** → optimise the visit sequence.
3. **Visits** → check in at each doctor (GPS + selfie on mobile), record outcome.
4. **Samples / e-Detailing / RCPA** → log what was done in the call.
5. **DCR** → submit the daily call report at end of day.
6. **Expenses** → file travel/DA claim.

### 5.2 Manager review
1. **Dashboard / Live Tracking** → monitor team activity.
2. **DCR** → review and approve team reports.
3. **Tour Plan** → approve/reject submitted plans.
4. **Expenses** → approve claims.
5. **Compliance / Access Reviews** → handle flagged visits and access escalations.

### 5.3 Sales order flow
1. **Stockists** → confirm distributor and available credit.
2. **Primary Orders** → raise order (credit-limit warning if exceeded).
3. **Secondary Orders** → record stockist-to-chemist movement.
4. **Inventory / Batch Tracking** → stock decremented; watch expiry.

### 5.4 Admin setup
1. **Users** → create reps/managers, assign roles and managers.
2. **Territories / Org Chart** → structure the workforce.
3. **Branding** → upload logo, set colours.
4. **Access Control** → tune module permissions.

---

## 6. Notifications

The **bell** in the top bar polls for alerts (~every 60s) and lists items such as:
pending DCRs, idle reps, low product stock, submitted/decided tour plans, location
reviews, escalated access reviews, and background-job failures. Clicking an alert
routes to the relevant page. "Mark all read" clears the unread count.

---

## 7. Tester / QA plan

Use these as structured test cases. Validate **per role** unless noted.

### 7.1 Authentication
- [ ] Valid login → lands on Dashboard.
- [ ] Invalid password → clear error, no token issued.
- [ ] Session persists on refresh; logout clears it.
- [ ] Login page shows correct tenant branding (and via `?tenant=<slug>`).
- [ ] Password reset flow sends a link and allows reset.

### 7.2 RBAC (run as `mr`, then `manager`, then `admin`)
- [ ] Sidebar shows only permitted modules.
- [ ] Typing the URL of a forbidden page shows **"No access"**, not data.
- [ ] `mr` sees only own records across Visits/DCR/Expenses/Orders.
- [ ] `manager` sees only their team; cannot see another manager's reps.
- [ ] `admin`/`super_admin` see all tenant data.
- [ ] Access Control (RBAC) page is reachable only by `super_admin`.

### 7.3 Field workflow
- [ ] Create a doctor; appears in Doctors and is selectable in Visits.
- [ ] Schedule a visit; record outcome; it shows in DCR.
- [ ] Submit a DCR; manager can review/approve it.
- [ ] Submit a tour plan; manager approval/rejection updates status + sends alert.
- [ ] File an expense; manager approval updates status.

### 7.4 Sales & inventory
- [ ] Create a stockist with a credit limit.
- [ ] Raise a primary order exceeding the limit → credit warning appears.
- [ ] Record a secondary order with GST line items → totals correct.
- [ ] Inventory stock decrements; low-stock badge appears below reorder threshold.
- [ ] Batch nearing expiry shows the correct "near expiry"/"expired" badge.

### 7.5 Insights & reports
- [ ] Analytics charts render with data (and empty-state when no data).
- [ ] Generate a report for a **date-only** range → succeeds (no 400).
- [ ] Download the generated report file.
- [ ] On report error → empty-state with Retry, error toast (no silent failure).

### 7.6 Cross-cutting UI
- [ ] Light/dark theme toggle — colours stay correct on every page (no invisible
      or wrong-colour text/badges).
- [ ] Density toggle (comfortable/compact) applies to data tables.
- [ ] Notification bell count updates; alerts route to the right page.
- [ ] Empty states (no data) render properly across list pages.
- [ ] Multi-tenant isolation: a user from tenant A can never see tenant B's data.

### 7.7 Negative / boundary
- [ ] Expired/invalid token → redirected to login.
- [ ] Forbidden API call (wrong role) → 403 handled gracefully in UI.
- [ ] Large lists paginate; sorting works.
- [ ] Required-field validation blocks submission with a clear message.

---

## 8. Known conventions & terminology

| Term | Meaning |
|---|---|
| **MR** | Medical Representative — field sales rep visiting doctors. |
| **DCR** | Daily Call Report — end-of-day summary of doctor calls. |
| **RCPA** | Regular Competitive Prescription Audit. |
| **Tour Plan** | Pre-approved field schedule for a period. |
| **Primary order** | Company → stockist/distributor sale. |
| **Secondary order** | Stockist → retail chemist sale. |
| **Stockist** | Distributor holding company stock. |
| **Tenant** | One isolated customer company on the platform. |
| **GRN** | Goods Receipt Note — stock-in entry. |

> **Copy convention:** user-facing text never uses the words "fraud" or "cheat";
> integrity/compliance language is used instead.

---

## 9. Support & escalation

- Operational issues: contact your company administrator (Users/Access Control).
- Platform/deployment issues: see [DEPLOYMENT.md](DEPLOYMENT.md) and the operator.
