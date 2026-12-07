/**
 * Sellable feature catalogue and default plans for Neusaat Avenza.
 *
 * This file is the code-side source of truth for two things:
 *   1. which RBAC modules each feature unlocks (`modules`), and
 *   2. the first seed of the `Feature` / `Plan` / `PlanFeature` tables.
 *
 * Plans are *templates*: after seeding, the platform super admin edits them in
 * the database. The `modules` and `dependsOn` mapping stays here, because a
 * route can only be gated by something the code knows about.
 *
 * Module ids are the ones in `MODULES` (routes/rbac.ts). A module that appears
 * in no feature here is never gated (dashboard, guide, rbac, integrations ...).
 * A module listed under several features is enabled when ANY of them is on.
 */

export type FeatureProduct = "sfa" | "hrms";

export interface FeatureDef {
  key: string;
  name: string;
  product: FeatureProduct;
  group: string;
  description: string;
  /** RBAC module ids this feature unlocks. Empty = not wired to a module yet. */
  modules: string[];
  dependsOn: string[];
  /** Whether the mobile app shows this feature. For HRMS, only the self-service
   *  part is on the phone (own leave, attendance, overtime and payslips); the
   *  company-wide screens are web only. */
  mobile: boolean;
}

export const FEATURES: FeatureDef[] = [
  // ---- Core -------------------------------------------------------------
  { key: "sfa.users", name: "Users and managers", product: "sfa", group: "Core", description: "Employees, managers, teams, org chart and headquarters", modules: ["users", "team", "territories", "org"], dependsOn: [], mobile: false },
  { key: "sfa.clients", name: "Doctor, chemist, stockist and farm masters", product: "sfa", group: "Core", description: "Client directories with codes, approvals and bulk import", modules: ["doctors", "chemists", "stockists", "farms"], dependsOn: [], mobile: true },
  { key: "sfa.tourplan", name: "Tour plan and daily plan", product: "sfa", group: "Core", description: "Monthly tour plan, route planning, daily plan and coverage", modules: ["tour_plan", "daily_plan", "routes", "coverage"], dependsOn: ["sfa.clients"], mobile: true },
  { key: "sfa.visits", name: "Visits and DCR", product: "sfa", group: "Core", description: "Field visits, daily call reports and approvals", modules: ["visits", "dcr", "my_day"], dependsOn: ["sfa.clients"], mobile: true },
  { key: "sfa.tracking", name: "GPS tracking", product: "sfa", group: "Core", description: "Live map and field-day tracking", modules: ["live"], dependsOn: ["sfa.visits"], mobile: true },
  { key: "sfa.expenses", name: "Expenses and travel claims", product: "sfa", group: "Core", description: "Expense claims, allowances and travel claim approvals", modules: ["expenses", "travel_claim_approvals"], dependsOn: [], mobile: true },
  { key: "sfa.reports.basic", name: "Dashboards and basic reports", product: "sfa", group: "Core", description: "Role dashboards and downloadable reports", modules: ["reports"], dependsOn: [], mobile: true },

  // ---- Pro --------------------------------------------------------------
  { key: "sfa.rcpa", name: "RCPA and competitor tracking", product: "sfa", group: "Pro", description: "Competitor prescription analysis", modules: ["rcpa"], dependsOn: ["sfa.visits"], mobile: true },
  { key: "sfa.detailing", name: "e-Detailing and CME events", product: "sfa", group: "Pro", description: "Digital detailing decks, sessions, CME and events", modules: ["detailing", "events"], dependsOn: ["sfa.clients"], mobile: true },
  { key: "sfa.samples", name: "Sample management and stock requests", product: "sfa", group: "Pro", description: "Sample plans, territory stock, stock requisitions", modules: ["samples", "sample_operations", "stock_requests"], dependsOn: [], mobile: true },
  { key: "sfa.orders", name: "Orders and schemes", product: "sfa", group: "Pro", description: "Primary and secondary orders, schemes, fulfilment", modules: ["orders", "secondary_orders", "schemes", "order_fulfilment", "products"], dependsOn: ["sfa.clients"], mobile: true },
  { key: "sfa.inventory", name: "Inventory and warehouse", product: "sfa", group: "Pro", description: "Company stock, batches and expiry, warehouse workspace", modules: ["inventory", "batches", "products", "warehouse", "warehouse_reports"], dependsOn: [], mobile: true },
  { key: "sfa.targets", name: "Sales targets and incentives", product: "sfa", group: "Pro", description: "Sales targets, incentive schemes and payouts, leaderboard and badges", modules: ["targets", "leaderboard"], dependsOn: [], mobile: true },
  { key: "sfa.analytics", name: "Advanced reports and analytics", product: "sfa", group: "Pro", description: "Analytics, trends and the executive summary", modules: ["analytics", "insights", "ai_agent"], dependsOn: ["sfa.reports.basic"], mobile: true },
  { key: "sfa.integrity", name: "Compliance and integrity review", product: "sfa", group: "Pro", description: "Location integrity, strikes and unlock appeals", modules: ["compliance"], dependsOn: ["sfa.visits"], mobile: true },
  { key: "sfa.elearning", name: "e-Learning", product: "sfa", group: "Pro", description: "Courses, content and assessments", modules: ["elearning"], dependsOn: [], mobile: true },

  // ---- Workforce (HRMS, web only; modules are wired as each is ported) -----
  { key: "hrms.employees", name: "Employee profiles and directory", product: "hrms", group: "Workforce", description: "Employee records, departments, divisions, grades, locations and ID series", modules: ["hr_employees", "hr_setup"], dependsOn: [], mobile: false },
  { key: "hrms.org", name: "Organisation and custom roles", product: "hrms", group: "Workforce", description: "Org structure and custom role permissions", modules: ["hr_roles"], dependsOn: ["hrms.employees"], mobile: false },
  { key: "hrms.leave", name: "Leave, holidays and comp-off", product: "hrms", group: "Workforce", description: "Leave policies, balances, approvals, holidays", modules: ["hr_leave", "hr_my_leave"], dependsOn: ["hrms.employees"], mobile: true },
  { key: "hrms.attendance.basic", name: "Basic attendance", product: "hrms", group: "Workforce", description: "Daily attendance, bulk upload, summaries", modules: ["hr_attendance", "hr_my_attendance"], dependsOn: ["hrms.employees"], mobile: true },
  { key: "hrms.selfservice", name: "Employee self-service", product: "hrms", group: "Workforce", description: "Employees view their own record and update contact details", modules: ["hr_self"], dependsOn: ["hrms.employees"], mobile: false },
  { key: "hrms.reports", name: "HR reports and dashboards", product: "hrms", group: "Workforce", description: "Headcount, attendance and leave reports", modules: ["hr_reports"], dependsOn: ["hrms.employees"], mobile: false },

  // ---- Enterprise (HRMS) ---------------------------------------------------
  { key: "hrms.attendance.advanced", name: "Shifts, overtime and biometric", product: "hrms", group: "Enterprise", description: "Shifts, late and short-hours checks, overtime claims and approval, biometric sync", modules: ["hr_shifts", "hr_my_overtime", "hr_biometric"], dependsOn: ["hrms.attendance.basic"], mobile: true },
  { key: "hrms.attendance.field", name: "Field attendance from Avenza", product: "hrms", group: "Enterprise", description: "Verified field days feed attendance and payroll", modules: ["payroll_status", "travel_attendance", "hr_field_attendance"], dependsOn: ["hrms.attendance.basic", "hrms.attendance.advanced", "sfa.tracking"], mobile: false },
  { key: "hrms.payroll", name: "Payroll and CTC", product: "hrms", group: "Enterprise", description: "CTC components, payroll runs, payslips, wage register", modules: ["hr_ctc_components", "hr_compensation", "hr_payroll", "hr_my_payslips", "hr_wage_register"], dependsOn: ["hrms.employees", "hrms.leave", "hrms.attendance.basic"], mobile: true },
  { key: "hrms.payroll.statutory", name: "PF, ESI, TDS and tax", product: "hrms", group: "Enterprise", description: "Statutory deductions, tax regimes, declarations and proofs", modules: ["hr_tax", "hr_my_tax"], dependsOn: ["hrms.payroll"], mobile: false },
  { key: "hrms.appraisals", name: "Appraisals", product: "hrms", group: "Enterprise", description: "Review cycles, goals and reviews", modules: ["hr_appraisals", "hr_my_appraisal"], dependsOn: ["hrms.employees"], mobile: false },
  { key: "hrms.lifecycle", name: "Recruitment, onboarding and exit", product: "hrms", group: "Enterprise", description: "Requisitions, offers, onboarding, offboarding", modules: ["hr_recruitment", "hr_offers", "hr_onboarding", "hr_offboarding"], dependsOn: ["hrms.employees"], mobile: false },
  { key: "hrms.compliance", name: "Compliance and statutory reports", product: "hrms", group: "Enterprise", description: "Licences and certifications with expiry warnings, and monthly PF, ESI, PT and TDS registers", modules: ["hr_licences", "hr_statutory"], dependsOn: ["hrms.payroll.statutory"], mobile: false },

  // ---- Add-ons: in no plan; the platform switches them on per company -----
  // Hands sign-in and employee records to an outside HR system, so a company
  // only gets it when Neusaat has set it up with them.
  { key: "integration.external_hrms", name: "External HRMS connection", product: "hrms", group: "Add-on", description: "Sync employees from another HR system and let it handle their sign-in", modules: ["hrms_bridge"], dependsOn: [], mobile: false },
];

export const FEATURE_KEYS: string[] = FEATURES.map((f) => f.key);

export interface PlanDef {
  key: string;
  name: string;
  /** Rupees per user per month, excluding 18% GST. */
  listPrice: number;
  /** Plans are cumulative: a plan includes every feature of the earlier groups. */
  groups: string[];
  sortOrder: number;
}

export const PLANS: PlanDef[] = [
  { key: "core", name: "Avenza Core", listPrice: 199, groups: ["Core"], sortOrder: 1 },
  { key: "pro", name: "Avenza Pro", listPrice: 349, groups: ["Core", "Pro"], sortOrder: 2 },
  { key: "workforce", name: "Avenza Workforce", listPrice: 449, groups: ["Core", "Pro", "Workforce"], sortOrder: 3 },
  { key: "enterprise", name: "Avenza Enterprise", listPrice: 599, groups: ["Core", "Pro", "Workforce", "Enterprise"], sortOrder: 4 },
];

export function featureKeysForPlan(plan: PlanDef): string[] {
  return FEATURES.filter((f) => plan.groups.includes(f.group)).map((f) => f.key);
}

/** module id -> feature keys that unlock it. Modules in no feature are ungated. */
export const MODULE_FEATURES: Record<string, string[]> = (() => {
  const map: Record<string, string[]> = {};
  for (const f of FEATURES) for (const m of f.modules) (map[m] ??= []).push(f.key);
  return map;
})();
