# Neusaat Avenza SaaS — build plan (SFA + HRMS in one multi-tenant product)

## Context

Today there are two products: Avenza/PharmaRep OS (Fastify + Prisma + Next.js + Flutter, already multi-tenant, in `neusaatpharmareps`) and Neusaat HRMS (NestJS + raw SQL + Next.js, single company per database, in `neusaathrms`). They talk to each other over an API-key sync layer. The goal is one product, **Neusaat Avenza**, sold in four plans (from the price screenshot), where a **super admin** (platform owner) creates and manages organisations (tenants) and each **tenant admin** manages their own users and data. HRMS is web only; the Avenza mobile app stays for field work.

Decisions already made with you: one stack (port HRMS into Avenza), manual invoicing for the first release, new customers only (no migration of the MG installs).

New folder: `c:\Users\Admin\Applications\neusaatavenza` (currently empty).

## Plans and what each unlocks

| Plan | Price (excl. 18% GST) | Modules |
| --- | --- | --- |
| **Core** | Rs 199 / user / month | Users and managers, doctor / chemist / stockist masters, tour plan and DCR, GPS tracking, basic expenses, dashboards and reports |
| **Pro** | Rs 349 | Core + RCPA and competitors, e-detailing and CME, samples, orders and inventory, sales targets and incentives, advanced reports and analytics |
| **Workforce** | Rs 449 | Pro + HRMS basics: employee profiles and directory, org and roles, leave and approvals, basic attendance, self-service, HR reports |
| **Enterprise** | Rs 599 | Workforce + shifts and advanced attendance, field attendance (native, no sync), payroll (salary, PF, ESI, TDS), appraisals, joining and exit lifecycle, compliance and statutory reports |

**Seats are set per tenant by the super admin, not fixed.** Each tenant has: `minBillableUsers` (the minimum the customer is billed for, default 5 from the screenshot but editable per organisation), `maxUsers` (hard seat limit), `freeWarehouseUsers` (default 1), and an optional `ratePerUser` override for negotiated prices. "Employee" and "user" are the same billable seat.

**Plans are defaults, not hard-coded.** The four plans above ship as seeded plan templates. The super admin can edit what each plan contains, and can switch any single feature on or off for one tenant (see "Feature management"). Nothing else in code hard-codes plans.

## Target architecture

- **Base:** copy the Avenza monorepo (`apps/api`, `apps/web`, `apps/mobile`, `packages/shared`, `infra`, `docs`) into `neusaatavenza`; new git repo. Do not copy `.env*`, Firebase JSON, keystores, `node_modules`, `build`, uploads.
- **HRMS source** is copied once to `neusaatavenza/_reference/hrms` (read only, excluded from build) as the porting reference, then removed when the port is done.
- **One database, `tenantId` on every table** (Avenza already does this). Ported HRMS tables get `tenantId` + composite uniques (employee code, email, category prefix, settings key).
- **Employee = User + EmployeeProfile.** HRMS employee data becomes a 1:1 `EmployeeProfile` on the Avenza `User`. This removes `hrmsEmployeeId`, the directory sync, federated login and the whole payroll sync layer (outbox, receipts, settlement events, shadow/live modes) for native tenants. Verified workdays, mileage and approved expenses feed payroll through internal services.
- **Reuse, do not duplicate:** HRMS departments / divisions / headquarters -> Avenza `OrgUnit` and `Territory`; HRMS approvals -> `approval-routing.service.ts`; inbox / notifications -> `Notification`; audit -> `AuditLog`; documents -> existing S3 file service; expenses and travel claims stay Avenza's; roles -> RBAC matrix below.
- **Web:** one Next.js app. Sidebar groups: Field, Sales, Inventory, Org, Insights, **People (HRMS)**, Settings, plus a separate `/platform` area for the super admin.
- **Mobile:** Avenza Flutter app only (field work, orders, DCR, attendance). No HRMS screens. Module list is plan-aware through the same permission response.

## Platform (super admin) and tenant admin

### New platform layer
- `PlatformAdmin` model, separate from `User`, with its own login at `/platform/login` and JWT audience. Today `super_admin` is only a tenant role with no cross-tenant power, so it is not reused.
- Tenant additions (`apps/api/prisma/schema.prisma:266`): `status` (trial, active, suspended, expired), `planId`, `minBillableUsers`, `maxUsers`, `freeWarehouseUsers`, `ratePerUser` (optional), `planStartsAt`, `validUntil`, `billingContact`, `gstin`; plus a `TenantSubscription` history table (plan, seats and price changes, who, when, note), `TenantFeature` overrides and a `PlatformAuditLog` (see Feature management).
- Platform console (`apps/web/app/(platform)/`): list and search tenants; create organisation (name, slug, plan, minimum and maximum users, validity, first admin email, which sends an invite); change plan, seats or features; suspend / reactivate; extend validity; impersonate-view (read only, audited); usage per tenant (users, visits, orders, storage); invoice-ready summary (billable seats x rate, GST); Settings pages for plans and feature catalogue.
- API: `routes/platform.ts` (new) with `requirePlatformAdmin`. Retire the public self-signup in `routes/onboarding.ts` (keep behind a flag for demos).

### Tenant admin
- Existing `routes/admin.ts` (invite, role, deactivate, branding) stays, with new checks: `maxUsers` on invite and on import, suspended / expired tenant blocks login with a clear message. The minimum is a billing floor only; it never blocks the tenant admin.
- Add: bulk user import (Excel, validated), seat usage card, plan card (current plan, modules, valid until, upgrade request button that emails the platform admin), per-tenant settings (branding, timezone, approvals, statutory).
- Keep global-unique email: one email belongs to one organisation (matches `User.email @unique` today; no tenant code on login).

### Feature management (super admin controls what each customer gets)

Goal: the super admin turns features on and off without a code change, and can see at a glance why a feature is on or off.

**Data model (platform level)**
- `Feature` catalogue (seeded from code, read only keys): `key` (for example `sfa.orders`, `sfa.rcpa`, `hrms.leave`, `hrms.payroll`, `hrms.payroll.tds`), `name`, `product` (SFA or HRMS), `group`, `module` (the RBAC module it unlocks), `dependsOn[]`, `mobile` (whether the Avenza app shows it).
- `Plan`: `key`, `name`, `listPrice`, `isActive`, with `PlanFeature` rows (which features the plan includes). The four screenshot plans are seeded; the super admin can edit them or add a custom plan (for example "Pro + Leave").
- `TenantFeature` override: `tenantId`, `featureKey`, `state` (on or off), `reason`, optional `expiresAt` (trial or promo), `updatedBy`. No row means "follow the plan".
- Effective features for a tenant = plan features, plus overrides that are on, minus overrides that are off, ignoring expired overrides. Dependencies are validated on save (for example payroll needs employee profiles, leave and attendance; turning one off warns about dependents).
- Every change writes `PlatformAuditLog` (who, tenant, feature, old, new, reason).

**Where the super admin manages it (web, `/platform`)**
- **Settings, Plans:** a matrix of features (rows, grouped by Field, Sales, Inventory, People, Payroll, Insights) by plans (columns) with toggles; edit price and name; clone a plan.
- **Settings, Feature catalogue:** read-only list with description, dependencies and which tenants use each feature.
- **Tenant detail, Features tab:** the same feature list with a clear status per row:
  - green "In plan" (follows the plan),
  - blue "Added" (on, not in plan),
  - grey "Removed" (off, although in plan),
  - amber "Trial until date" (on with an expiry),
  and a toggle, reason box and optional expiry date. Buttons: "Reset to plan", "Copy from another tenant", filter "Show only differences from plan".
- **Tenant detail, Plan and seats tab:** plan, valid until, `minBillableUsers`, `maxUsers`, `freeWarehouseUsers`, rate override, with a live monthly estimate (billable seats x rate, plus GST) for invoicing.
- Tenant admins see a read-only "My plan and features" page: what is included, what is not, and a "Request feature" button that notifies the super admin.

### Plan and feature enforcement (one choke point)
- Add an entitlement filter in `resolveMatrix` / `resolveUserAccess` (`apps/api/src/routes/rbac.ts:221`). It removes modules whose feature is not effective for the tenant, before role permissions apply. Both web (`apps/web/lib/nav.ts`, `stores/permStore.ts`) and Flutter (`core/rbac/permissions.dart`) already read `/rbac/effective`, so UI follows with no client change. Disabled features are hidden; where upselling helps, the nav can show a locked item with "Not in your plan".
- The API must enforce too: a `preHandler` hook maps URL prefix to feature (reuse `endpointModules` in `routes/mobile.ts:77`) and returns 403 `FEATURE_NOT_ENABLED` for reads and writes. `rbacGuard` today covers writes only. Background workers and webhooks check the same helper `isFeatureEnabled(tenantId, key)`.
- Entitlement computed per tenant and cached (60 s, same pattern as `cachedMatrix`); a change by the super admin invalidates the cache and bumps `accessScopeRevision` so open web and mobile sessions refresh, as `features.roleDashboards` does now.
- Disabling a feature hides and blocks it but never deletes tenant data; re-enabling restores everything.

## HRMS port map (same business logic, rebuilt on Prisma + Fastify)

| HRMS module | Plan | Notes |
| --- | --- | --- |
| employees, documents, employee-categories, grades, locations, bank-branches | Workforce | `EmployeeProfile`, ID series per tenant |
| departments, divisions, headquarters, org-chart | Workforce | Map to `OrgUnit` / `Territory` |
| roles | Workforce | Custom roles via new `TenantRole` + permission rows; the 4-value `Role` enum stays for data scope |
| leaves, leave-policies, holidays, comp-off | Workforce | Policies and balances per tenant |
| attendance (manual, bulk) | Workforce | Basic only |
| dashboard, inbox, notifications, audit, settings, approvals | Workforce | Merge into existing equivalents |
| shifts, overtime, wfh, biometric sync and API keys | Enterprise | Biometric keys become tenant-scoped |
| Avenza field attendance (workdays, review cases) | Enterprise | Native: read `FieldDaySession` directly |
| payroll, ctc, wage-register, tax | Enterprise | Tax regime master data is platform-level seed, tenant overrides allowed |
| appraisals | Enterprise | |
| recruitment, offers, onboarding, offboarding, careers page | Enterprise | Public careers page by tenant slug |
| licenses, statutory reports | Enterprise | |
| mailcow mail management | Dropped for now | Not part of the plan list |

Per-module porting steps: read HRMS `*.repository.ts` SQL and `init.sql` / migrations -> Prisma models with `tenantId` -> Fastify route + Zod schema in `packages/shared` -> port HRMS `*.spec.ts` into Vitest -> Next.js pages from `frontend/src/app/(dashboard)` -> add module key to `MODULES` in `rbac.ts` and `PLAN_MODULES`.

Global singletons that must become per-tenant: `system_settings` keys (payroll, statutory, work schedule, comp-off, OT, leave proration, approvals), uploads folder, employee ID sequences, holidays, leave policies, shifts, CTC components, API keys, audit.

## Phases

1. **Foundation (about 2 weeks):** create repo from Avenza copy; rename and rebrand to Neusaat Avenza; docs folder with this plan; `PlatformAdmin`, tenant status / plan / seat fields, `Feature` / `Plan` / `PlanFeature` / `TenantFeature` tables with seeded catalogue, entitlement helper `isFeatureEnabled`, entitlement filter and API gate, seat checks.
2. **Platform and tenant consoles (about 2 to 3 weeks):** `/platform` UI and API, plans and feature settings pages, tenant Features and Plan-and-seats tabs, tenant admin user import and "My plan and features" page, lifecycle emails, platform audit.
3. **Core and Pro verification (about 1 week):** map every existing Avenza module to Core or Pro, test gating per plan.
4. **Workforce HRMS (about 5 to 6 weeks):** employee profile, org and custom roles, leave family, holidays, basic attendance, self-service, HR reports.
5. **Enterprise HRMS (about 8 to 10 weeks):** shifts, OT, biometric, native field attendance, payroll with CTC / wage register / PF / ESI / TDS, appraisals, joining and exit, careers page, statutory reports.
6. **Mobile (about 1 week, overlapping):** plan-aware module list, tenant branding, confirm no HRMS screens, release build per brand.
7. **Hardening and launch (about 2 weeks):** tenant-isolation test suite, load check, backups, Sentry, deploy docs, pilot tenant.

Total roughly 5 to 6 months for one developer working with Claude; phases 1 to 3 give a sellable Core / Pro SaaS first.

## Isolation and safety

- Avenza filters by `tenantId` by hand in each route. Add a Prisma client extension (or a lint rule plus a test helper) that rejects queries on tenant models without `tenantId`, and a cross-tenant test suite that logs in as tenant A and tries every list / get / update on tenant B records. Consider Postgres row-level security after launch.
- Payroll is the highest-risk port: keep HRMS payroll specs as golden tests (PF 12%, ESI limit, TDS old and new regime, LOP) and compare outputs on the same inputs before enabling.
- Secrets: nothing from `.env`, keystores or Firebase files is copied; `.gitignore` copied first.

## Deliverables written into `neusaatavenza/docs` at the start of execution

`product-plan.md` (this plan), `plans-and-modules.md` (matrix above, with module keys), `hrms-port-map.md` (table and per-module checklist), `platform-console-spec.md`, `tenant-admin-spec.md`, `data-model-changes.md` (Tenant, TenantSubscription, PlatformAdmin, EmployeeProfile, TenantRole, tenantId uniques).

## Critical files (reuse)

- `apps/api/prisma/schema.prisma` (Tenant at line 266, RbacPermission at 3298)
- `apps/api/src/routes/rbac.ts` (MODULES, resolveMatrix, `/rbac/effective`)
- `apps/api/src/routes/admin.ts` (invite, branding), `routes/onboarding.ts` (signup), `routes/auth.ts` (login, features revision)
- `apps/api/src/services/approval-routing.service.ts`, `services/ai-policy.service.ts` (tenant switch precedent)
- `apps/web/lib/nav.ts`, `stores/permStore.ts`, `hooks/useWorkspaceNav.ts`
- `apps/mobile/lib/core/rbac/permissions.dart`, `core/navigation/app_module.dart`
- HRMS reference: `backend/src/modules/*`, `database/init.sql`, `database/migrations/*`, `frontend/src/app/(dashboard)/*`

## Verification

- `pnpm typecheck`, `pnpm lint`, API Vitest, web Vitest, `flutter analyze` and `flutter test` in the new repo.
- Plan gating tests: a Core tenant gets 403 `FEATURE_NOT_ENABLED` on orders, RCPA, leave and payroll; Pro gets orders but not leave; Workforce gets leave but not payroll; Enterprise gets all. Nav and mobile module list match.
- Override tests: turn on `hrms.leave` for a Pro tenant and it works; turn off `sfa.orders` for a Pro tenant and it is blocked; an expired trial override stops working; dependency warnings fire; data survives off and on.
- Platform e2e (Playwright): super admin edits a plan in Settings, creates an organisation with its own minimum and maximum users -> invite email -> tenant admin signs in -> imports users -> `maxUsers` blocks the extra user -> super admin toggles a feature in the tenant Features tab and the tenant admin sees it appear without relogin -> suspend blocks login.
- Isolation suite: two tenants, every route family, no cross-reads or writes.
- Payroll golden tests against HRMS outputs; leave balance and approval flow tests ported from HRMS specs.
- Manual: run web + API + worker locally, walk a Core, a Workforce and an Enterprise tenant end to end; install the mobile build on a device and check module list per plan.

## Open items to confirm during build (defaults noted)

- Seat defaults for a new tenant: minimum 5 billable, 1 free warehouse user (screenshot values); the super admin can change them per tenant.
- Feature catalogue granularity: one feature per module to start, with sub-features (for example payroll TDS, e-detailing) added only where the plans differ.
- Recruitment / onboarding placed in Enterprise (joining half of lifecycle).
- Mailcow mailbox management dropped.
- Email stays globally unique (one email, one organisation).
