# Data model changes (Prisma)

All new tenant tables carry `tenantId` with cascade delete on `Tenant`. Platform tables have no tenant.

## Platform tables (no tenantId)

| Model | Fields |
| --- | --- |
| `PlatformAdmin` | id, email (unique), name, passwordHash, isActive, lastLoginAt, createdAt |
| `Feature` | key (unique), name, product (`sfa` or `hrms`), group, module, description, dependsOn (string array), mobile (bool), sortOrder |
| `Plan` | id, key (unique), name, listPrice (decimal), isActive, sortOrder |
| `PlanFeature` | planId, featureKey, unique (planId, featureKey) |
| `PlatformAuditLog` | id, adminId, tenantId (optional), action, entity, entityId, before (json), after (json), reason, createdAt |

## Tenant (existing model, additions)

`status` (`trial`, `active`, `suspended`, `expired`; default `active` for existing rows), `planId`, `minBillableUsers` (default 5), `maxUsers`, `freeWarehouseUsers` (default 1), `ratePerUser` (decimal, optional), `planStartsAt`, `validUntil`, `billingContact`, `gstin`, `entitlementRevision` (int, bumped on any plan or feature change).

## Tenant-scoped tables (new)

| Model | Fields |
| --- | --- |
| `TenantFeature` | tenantId, featureKey, state (`on` or `off`), reason, expiresAt (optional), updatedBy; unique (tenantId, featureKey) |
| `TenantSubscription` | tenantId, planId, minBillableUsers, maxUsers, ratePerUser, validFrom, validUntil, changedBy, note, createdAt |
| `EmployeeProfile` | userId (unique, 1:1 with `User`), employeeCode (unique per tenant), categoryId, gradeId, departmentId, designation, dateOfJoining, employmentType, status, personal, bank and statutory fields |
| `TenantRole` | tenantId, key, name, isSystem, plus `TenantRolePermission` (roleId, module, access) |
| HRMS tables | leave, holiday, shift, attendance, payroll, tax, appraisal, recruitment and related tables from `hrms-port-map.md`, each with `tenantId` and composite uniques |

## Rules

- Effective features = plan features, plus `TenantFeature` rows that are `on`, minus rows that are `off`, ignoring expired rows.
- Changing a plan, a tenant plan or any `TenantFeature` bumps `Tenant.entitlementRevision` and the value is folded into `accessScopeRevision` in the login response, so open sessions refresh.
- `User.email` stays globally unique: one email belongs to one organisation.
- Drop `hrmsEmployeeId`-based sync paths once `EmployeeProfile` is in place; keep the column only for imported legacy rows until removed in a later migration.
