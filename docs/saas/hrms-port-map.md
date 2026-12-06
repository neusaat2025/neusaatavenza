# HRMS port map

The HRMS source is in `_reference/hrms` (read only; ignored by git). Port module by module into `apps/api`, `apps/web` and `packages/shared`. Delete `_reference` when the last module is done.

## Per-module steps

1. Read the HRMS repository SQL (`_reference/hrms/backend/src/modules/<m>/*.repository.ts`) and the tables in `database/init.sql` and `database/migrations`.
2. Add Prisma models with `tenantId`, cascade delete on `Tenant`, cuid ids, and composite uniques `(tenantId, ...)`.
3. Add Zod schemas to `packages/shared`.
4. Add Fastify routes under `apps/api/src/routes/hrms/<m>.ts`; guard with the feature key (`isFeatureEnabled`) and the RBAC module.
5. Port the HRMS spec files to Vitest. Payroll, leave and tax specs are golden tests: same inputs must give the same outputs.
6. Port the Next.js pages from `_reference/hrms/frontend/src/app/(dashboard)/<page>` into `apps/web/app/(app)/people/<page>`.
7. Add the module to `MODULES` in `rbac.ts` and to the feature catalogue.

## Checklist

Workforce plan:

- [x] employees, employee-categories (ID series per tenant), grades, locations
- [x] employee documents
- [ ] bank-branches (IFSC lookup), location map position and geofence
- [x] departments, divisions (own tables; `OrgUnit` stays the field hierarchy)
- [x] org chart (reporting lines); headquarters stay with the field org chart
- [x] roles (`TenantRole`, People screens only; the `Role` enum keeps data scope)
- [x] reactivation approval
- [x] bulk employee import (new)
- [x] leaves, leave-policies, holidays (differences are in phase-4-status.md)
- [x] comp-off, with suggestions from attendance
- [x] attendance (manual, bulk upload, summaries)
- [ ] dashboard (HR), inbox, notifications, audit, approvals, settings (merge into existing services)

Enterprise plan:

- [x] shifts, overtime (Step 2.1 in launch-plan.md), wfh (with leave)
- [x] biometric sync: api_keys, installations, mappings, unmapped codes, with keys for each company (Step 2.2 in launch-plan.md)
- [x] field attendance: reads `FieldDaySession` directly, with no Avenza sync layer (Step 2.3 in launch-plan.md)
- [x] ctc API (components, employee CTC); screens still to come (Step 2.4 in launch-plan.md)
- [x] payroll formulas, matched to HRMS on 3,000 cases (`apps/api/src/services/hr/payroll/golden`)
- [x] payroll API (settings, runs, approval, lock on paid days)
- [x] payslip PDF and email, payroll messages, bank transfer sheet and employees' own payslips (API)
- [x] payroll screens: salary components, compensation, pay runs and settings, own payslips (launch-plan.md, Step 2.4, part 4)
- [x] wage-register and wage employees (launch-plan.md, Step 2.4, part 5): no sign-in, not paid seats, a limit per company; approval cannot be skipped; changes need approval again
- [x] tax (financial years, regime configs, declarations, proofs), per company, starting from HRMS's own settings (launch-plan.md, Step 2.5)
- [x] appraisals (cycles, goals, reviews), with each step held to the person whose step it is (launch-plan.md, Step 2.6 part 1)
- [x] recruitment (jobs, applications, interviews, dashboard) and the public careers page by company address (launch-plan.md, Step 2.6 part 2a)
- [x] offers, onboarding, offboarding (with the exit interview screen; completing an exit ends the employment) (launch-plan.md, Step 2.6 part 2b)
- [x] licenses and certifications; monthly PF, ESI, PT and TDS registers (new, HRMS had none) (launch-plan.md, Step 2.6 part 3)

Dropped for now: Mailcow mailbox management.

## Replaced by internal services (do not port)

HRMS `modules/avenza/*` (API-key transport, receipts, acknowledgements, settlement event queue, shadow and live modes, sync log) and Avenza `HrmsIntegration`, `HrmsPayrollConnection`, `PayrollOutbox`, `PayrollSettlementEvent`, `HrmsSyncRun` and the `hrms-*` services. Keep the business rules: attendance protection, mileage rates by grade, once-only allocation of expenses to payroll, finance corrections.

## Globals that become per-tenant

`system_settings` keys (payroll, payroll_cycle, statutory_rules, tax_approval, wage_approval, wage_attendance_rules, work_schedule, comp_off_policy, ot_settings, probation_leave_policy, leave_proration, leave_approval_notifications, reactivation_approval, security, notifications, email), uploads folder, employee ID sequences, holidays, leave policies, shifts, CTC components, API keys, audit logs, device and refresh tokens.

## Known HRMS traps

- Global uniques (`employees.email`, `employees.employee_id`, `employee_categories.prefix`, `system_settings.key`) need tenant scope.
- Migration numbers are reused (008, 043, 044, 049); do not copy the migration files, rebuild from the final schema.
- Uploads are written to a relative folder; use the S3 file service with a tenant prefix.
- Two spots build SQL outside the repositories (`roles.guard.ts`, Avenza services); check them when porting.
- No professional tax, labour welfare fund, Form 16 or bank file in HRMS; decide per customer whether to add them.
