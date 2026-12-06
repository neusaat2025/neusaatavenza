# Plans, features and module keys

Source of truth for the first seed of the `Feature`, `Plan` and `PlanFeature` tables. Plans are templates the super admin can edit; per-tenant overrides live in `TenantFeature`. Prices exclude 18% GST. Plans are cumulative.

| Plan | Rs per user per month | Includes |
| --- | --- | --- |
| Core | 199 | Core features |
| Pro | 349 | Core + Pro features |
| Workforce | 449 | Pro + Workforce features |
| Enterprise | 599 | Workforce + Enterprise features |

Seat defaults for a new tenant (editable per tenant): minimum billable 5, free warehouse users 1, maximum users set by the super admin.

## Feature catalogue (first seed)

The code-side source is `apps/api/src/services/entitlements/catalogue.ts`; this table is generated from it. Module ids are the RBAC module ids in `apps/api/src/routes/rbac.ts`. Modules in no feature (dashboard, guide, rbac, integrations) are never gated. A module listed under several features is on when any of them is on. HRMS features show "not wired yet" until their module is ported.

| Feature key | Name | Plan | RBAC modules unlocked | Mobile | Depends on |
| --- | --- | --- | --- | --- | --- |
| `sfa.users` | Users and managers | Core | `users`, `team`, `territories`, `org` | no |  |
| `sfa.clients` | Doctor, chemist, stockist and farm masters | Core | `doctors`, `chemists`, `stockists`, `farms` | yes |  |
| `sfa.tourplan` | Tour plan and daily plan | Core | `tour_plan`, `daily_plan`, `routes`, `coverage` | yes | `sfa.clients` |
| `sfa.visits` | Visits and DCR | Core | `visits`, `dcr`, `my_day` | yes | `sfa.clients` |
| `sfa.tracking` | GPS tracking | Core | `live` | yes | `sfa.visits` |
| `sfa.expenses` | Expenses and travel claims | Core | `expenses`, `travel_claim_approvals` | yes |  |
| `sfa.reports.basic` | Dashboards and basic reports | Core | `reports` | yes |  |
| `sfa.rcpa` | RCPA and competitor tracking | Pro | `rcpa` | yes | `sfa.visits` |
| `sfa.detailing` | e-Detailing and CME events | Pro | `detailing`, `events` | yes | `sfa.clients` |
| `sfa.samples` | Sample management and stock requests | Pro | `samples`, `sample_operations`, `stock_requests` | yes |  |
| `sfa.orders` | Orders and schemes | Pro | `orders`, `secondary_orders`, `schemes`, `order_fulfilment`, `products` | yes | `sfa.clients` |
| `sfa.inventory` | Inventory and warehouse | Pro | `inventory`, `batches`, `products`, `warehouse`, `warehouse_reports` | yes |  |
| `sfa.targets` | Sales targets and incentives | Pro | `targets`, `leaderboard` | yes |  |
| `sfa.analytics` | Advanced reports and analytics | Pro | `analytics`, `insights`, `ai_agent` | yes | `sfa.reports.basic` |
| `sfa.integrity` | Compliance and integrity review | Pro | `compliance` | yes | `sfa.visits` |
| `sfa.elearning` | e-Learning | Pro | `elearning` | yes |  |
| `hrms.employees` | Employee profiles and directory | Workforce | `hr_employees`, `hr_setup` | no |  |
| `hrms.org` | Organisation and custom roles | Workforce | `hr_roles` | no | `hrms.employees` |
| `hrms.leave` | Leave, holidays and comp-off | Workforce | `hr_leave`, `hr_my_leave` | no | `hrms.employees` |
| `hrms.attendance.basic` | Basic attendance | Workforce | `hr_attendance`, `hr_my_attendance` | no | `hrms.employees` |
| `hrms.selfservice` | Employee self-service | Workforce | `hr_self` | no | `hrms.employees` |
| `hrms.reports` | HR reports and dashboards | Workforce | `hr_reports` | no | `hrms.employees` |
| `hrms.attendance.advanced` | Shifts, overtime and biometric | Enterprise | `hr_shifts`, `hr_my_overtime`, `hr_biometric` | no | `hrms.attendance.basic` |
| `hrms.attendance.field` | Field attendance from Avenza | Enterprise | `payroll_status`, `travel_attendance`, `hr_field_attendance` | no | `hrms.attendance.basic`, `hrms.attendance.advanced`, `sfa.tracking` |
| `hrms.payroll` | Payroll and CTC | Enterprise | `hr_ctc_components`, `hr_compensation`, `hr_payroll`, `hr_my_payslips`, `hr_wage_register` | no | `hrms.employees`, `hrms.leave`, `hrms.attendance.basic` |
| `hrms.payroll.statutory` | PF, ESI, TDS and tax | Enterprise | `hr_tax`, `hr_my_tax` | no | `hrms.payroll` |
| `hrms.appraisals` | Appraisals | Enterprise | `hr_appraisals`, `hr_my_appraisal` | no | `hrms.employees` |
| `hrms.lifecycle` | Recruitment, onboarding and exit | Enterprise | `hr_recruitment`, `hr_offers`, `hr_onboarding`, `hr_offboarding` | no | `hrms.employees` |
| `hrms.compliance` | Compliance and statutory reports | Enterprise | `hr_licences`, `hr_statutory` | no | `hrms.payroll.statutory` |

Rules:

- HRMS features are web only (`mobile = no`).
- Turning a feature off hides and blocks it; data is kept.
- Dependencies are checked when the super admin saves a plan or a tenant override.
- Add a sub-feature only when two plans differ inside one module.
