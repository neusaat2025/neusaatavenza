# Platform console (super admin)

Web area `/platform`, separate login (`/platform/login`), separate JWT audience, `PlatformAdmin` accounts only. API prefix `/api/v1/platform`, guarded by `requirePlatformAdmin`.

## Screens

| Screen | What the super admin does |
| --- | --- |
| Tenants list | Search and filter by status and plan; see users used against maximum, valid until, last activity |
| Create organisation | Name, slug, plan, minimum billable users, maximum users, free warehouse users, rate override, valid until, billing contact, GSTIN, first admin name and email; sends the invite |
| Tenant detail: Overview | Status, plan, usage (users, visits, orders, storage), recent platform audit entries |
| Tenant detail: Plan and seats | Change plan, seat numbers, rate, validity; live monthly estimate = billable seats x rate + 18% GST; history from `TenantSubscription` |
| Tenant detail: Features | Every feature with a status badge and a toggle (see below) |
| Tenant detail: Actions | Suspend, reactivate, extend validity, read-only impersonation (audited), reset first admin password |
| Settings: Plans | Matrix of features (rows) by plans (columns) with toggles; edit price and name; clone or add a plan |
| Settings: Feature catalogue | Read-only list: description, dependencies, tenants using it |
| Platform admins | Add, disable and reset platform admin accounts |
| Audit log | Filter by tenant, admin, action, date |

## Feature status badges (tenant Features tab)

| Badge | Meaning |
| --- | --- |
| In plan (green) | Follows the plan |
| Added (blue) | On for this tenant although the plan does not include it |
| Removed (grey) | Off for this tenant although the plan includes it |
| Trial until date (amber) | On with an expiry date |

Controls: toggle, reason box (required for Added and Removed), optional expiry date; buttons Reset to plan, Copy from another tenant, and a filter Show only differences from plan. Saving checks dependencies and warns about dependents.

## API sketch

- `POST /platform/auth/login`, `GET /platform/me`
- `GET/POST /platform/tenants`, `GET/PATCH /platform/tenants/:id`
- `POST /platform/tenants/:id/suspend`, `/reactivate`, `/extend`
- `GET /platform/tenants/:id/features`, `PUT /platform/tenants/:id/features/:key`, `POST /platform/tenants/:id/features/reset`, `POST /platform/tenants/:id/features/copy-from/:otherId`
- `GET/POST/PATCH /platform/plans`, `PUT /platform/plans/:id/features`
- `GET /platform/features`
- `GET /platform/audit`

Every write creates a `PlatformAuditLog` row and bumps `Tenant.entitlementRevision`.

## Built in Phase 2 (differences from this spec)

- All screens above exist except **read-only impersonation**, which is not built.
- Settings pages are the Plans and Feature catalogue screens; the tenant Features and Plan and seats tabs match this spec.
- Extra: Audit and requests screen also lists feature requests from customer admins.
- See [phase-2-status.md](phase-2-status.md).
