/**
 * /api/v1/rbac
 *
 * Role-based access control — manage per-role module permissions per tenant.
 *
 *  GET  /rbac/modules          — list of all configurable modules with metadata
 *  GET  /rbac/matrix           — full permission matrix for the tenant
 *  PUT  /rbac/matrix           — bulk-upsert permissions (admin/super_admin)
 *  GET  /rbac/effective        — current user's resolved permissions (all roles)
 */

import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import type { Prisma } from "@prisma/client";
import type { AuthContext } from "../lib/access-control.js";
import { isCustodian } from "../services/inventory-custody.service.js";
import { getTenantAiPolicy, mobileAiEntitlement } from "../services/ai-policy.service.js";
import { getTenantEntitlements } from "../services/entitlements/entitlements.service.js";
import { GRANTABLE_MODULES, actsForCompany, customGrants } from "../services/hr/custom-roles.js";
import { daysLeft } from "../services/platform/renewal.js";

/* -------------------------------------------------------------------------- */
/*  Module registry                                                            */
/* -------------------------------------------------------------------------- */

export interface ModuleMeta {
  id: string;
  label: string;
  group: string;
  description: string;
}

export const MODULES: ModuleMeta[] = [
  { id: "warehouse", label: "Warehouse Home", group: "Warehouse", description: "Store dashboard and warehouse reports" },
  { id: "warehouse_reports", label: "Warehouse Reports", group: "Warehouse", description: "Generate operational inventory, batch and fulfilment reports" },
  { id: "order_fulfilment", label: "Order Fulfilment", group: "Warehouse", description: "Approve assigned primary orders and manage allocation, dispatch and delivery; configured store-department members receive Full access automatically" },
  { id: "payroll_status", label: "My Payroll Payments", group: "Reports", description: "View your own mileage and expense payroll status and settlement history" },
  { id: "travel_attendance", label: "Travel & Attendance", group: "Reports", description: "Each field day's verified distance, and whether it counts as attendance" },
  { id: "stock_requests", label: "Stock Requests", group: "Warehouse", description: "Request, review and fulfil sample and company stock replenishment" },
  // Overview
  { id: "dashboard",    label: "Dashboard",      group: "Overview",  description: "KPI summary, live rep activity" },
  { id: "ai_agent",     label: "My Agent",       group: "Overview",  description: "Personal assistant on the phone that prepares each person's priorities" },
  { id: "live",         label: "Live Tracking",  group: "Overview",  description: "Real-time GPS map of field reps" },
  // Split out of `live`. That id gated two different screens — the manager's
  // team map and the rep's own route panel — so a rep could not be given their
  // own day without also being given everyone else's position.
  { id: "my_day",       label: "My Day",         group: "Overview",  description: "Your own route, stops and field-day progress" },
  // Field
  { id: "doctors",      label: "Doctors",        group: "Field",     description: "Doctor directory and visit history" },
  { id: "chemists",     label: "Chemists",       group: "Field",     description: "Medical store and retail pharmacy directory" },
  { id: "stockists",    label: "Stockists",      group: "Field",     description: "Stockist and distributor directory" },
  { id: "farms",        label: "Farms",          group: "Field",     description: "Veterinary farm / establishment directory" },
  { id: "tour_plan",    label: "Tour Plan",      group: "Field",     description: "Location-based monthly tour programme with route planning" },
  { id: "daily_plan",   label: "Daily Plan",     group: "Field",     description: "Per-day plan: stops, samples and complements" },
  { id: "coverage",     label: "Coverage",       group: "Field",     description: "Call coverage %, frequency and gap tracking" },
  { id: "visits",       label: "Visits",         group: "Field",     description: "Schedule and complete field visits" },
  { id: "dcr",          label: "DCR",            group: "Field",     description: "Detail Call Reports — submit and approve" },
  { id: "samples",      label: "Samples",        group: "Field",     description: "Personal sample plan, usage and visit issue workflow" },
  { id: "sample_operations", label: "Sample Operations", group: "Field", description: "Headquarter stock, distribution history, team allocations and stock operations" },
  { id: "travel_claim_approvals", label: "Travel Claim Approvals", group: "Field", description: "View reporting-team travel claims; Full permits assigned or scoped manager review" },
  { id: "expenses",     label: "Expenses",       group: "Field",     description: "Expense claims and approvals" },
  { id: "rcpa",         label: "RCPA",           group: "Field",     description: "Competitor prescription analysis" },
  { id: "routes",       label: "Route Planner",  group: "Field",     description: "Route planning and navigation" },
  { id: "detailing",    label: "e-Detailing",    group: "Field",     description: "Read: present and record sessions · Write: add/edit assets · Full: archive assets and view team analytics" },
  { id: "events",       label: "Events / CME",   group: "Field",     description: "CME, camps and conference management" },
  // Sales
  { id: "orders",           label: "Orders",           group: "Sales",      description: "Primary sales orders to stockists" },
  { id: "secondary_orders", label: "Secondary Orders", group: "Sales",      description: "POB booking and secondary sales order management" },
  { id: "schemes",          label: "Trade Schemes",    group: "Sales",      description: "Promotional scheme and offer management" },
  // Learning
  { id: "elearning",        label: "E-Learning",       group: "Learning",   description: "Training courses, content and knowledge assessments" },
  // Inventory
  { id: "inventory",        label: "Inventory Hub",    group: "Warehouse",  description: "Company, stockist, and chemist stock management" },
  { id: "batches",          label: "Batch Tracking",   group: "Warehouse",  description: "Product batch and expiry date management" },
  // Products had no module id at all until custody needed one, so every product
  // write was governed by a hardcoded admin role list and was invisible to both
  // the matrix and `rbacGuard`. The defaults below reproduce that exactly.
  { id: "products",         label: "Product Master",   group: "Warehouse",  description: "Product catalogue, pricing and pack sizes" },
  // Org
  { id: "territories",  label: "Headquarters",   group: "Org",       description: "Headquarter management and geo-fencing" },
  { id: "org",          label: "Org Chart",      group: "Org",       description: "Headquarter/Route/Area hierarchy and KPI rollups" },
  { id: "team",         label: "Team",           group: "Org",       description: "HRMS org chart and employee directory" },
  { id: "users",        label: "Users",          group: "Org",       description: "Invite and manage platform users" },
  { id: "compliance",   label: "Compliance",     group: "Org",       description: "Fraud detection and compliance review" },
  // People (HRMS)
  { id: "hr_employees", label: "Employees",       group: "People", description: "Managers with Read see their own team. Adding, editing and personal details also need a company admin" },
  { id: "hr_setup",     label: "HR Setup",        group: "People", description: "Departments, divisions, grades, work locations and employee ID series. Changes need a company admin" },
  { id: "hr_self",      label: "My HR Profile",   group: "People", description: "Your own employee record and contact details" },
  { id: "hr_leave",     label: "Leave Management", group: "People", description: "Leave policies, holidays, balances and all requests. Every part needs a company admin" },
  { id: "hr_my_leave",  label: "My Leave",        group: "People", description: "Apply for leave, and decide requests from people who report to you" },
  { id: "hr_attendance", label: "Attendance",      group: "People", description: "Daily attendance and month totals. Admins see everyone, others the people below them. Write marks days and uploads files; Full edits or deletes a saved day" },
  { id: "hr_my_attendance", label: "My Attendance", group: "People", description: "Your own attendance, day by day" },
  { id: "hr_shifts",    label: "Shifts & Overtime", group: "People", description: "Shifts, overtime rules and every overtime claim. Every part needs a company admin or an HR role" },
  { id: "hr_my_overtime", label: "My Overtime",    group: "People", description: "Claim overtime, and decide claims waiting for you" },
  { id: "hr_biometric", label: "Biometric Devices", group: "People", description: "eSSL connections, device codes, days to check and sync history. Every part needs a company admin or an HR role, and keys need a company admin" },
  { id: "hr_field_attendance", label: "Field Attendance", group: "People", description: "Field days that become attendance, days to check and the settings. Every part needs a company admin or an HR role" },
  { id: "hr_ctc_components", label: "Salary Components", group: "People", description: "The parts a salary is made of. Every part needs a company admin or an HR role" },
  { id: "hr_compensation", label: "Compensation", group: "People", description: "Every employee's salary. Every part needs a company admin or an HR role" },
  { id: "hr_payroll", label: "Payroll", group: "People", description: "Pay runs and everybody's payslips. Every part needs a company admin or an HR role" },
  { id: "hr_wage_register", label: "Wage register", group: "People", description: "Wage workers' monthly wages. Every part needs a company admin or an HR role" },
  { id: "hr_my_payslips", label: "My Payslips", group: "People", description: "Your own payslips, once they are paid" },
  { id: "hr_tax", label: "Tax", group: "People", description: "Tax settings, and everybody's tax declarations. Every part needs a company admin or an HR role" },
  { id: "hr_my_tax", label: "My Tax", group: "People", description: "Your own tax declarations and proofs" },
  { id: "hr_appraisals", label: "Appraisals", group: "People", description: "Appraisal cycles and everybody's reviews. Every part needs a company admin or an HR role" },
  { id: "hr_my_appraisal", label: "My Appraisal", group: "People", description: "Your own appraisal, and the ones you review" },
  { id: "hr_recruitment", label: "Recruitment", group: "People", description: "Jobs, applications, interviews and the careers page. Every part needs a company admin or an HR role" },
  { id: "hr_offers", label: "Offer Letters", group: "People", description: "Offers to candidates. Every part needs a company admin or an HR role" },
  { id: "hr_onboarding", label: "Onboarding", group: "People", description: "New joiners from offer to their first days. Every part needs a company admin or an HR role" },
  { id: "hr_offboarding", label: "Exits", group: "People", description: "Exits, clearances and final settlement. Completing one ends the employment. Every part needs a company admin or an HR role" },
  { id: "hr_licences", label: "Licences", group: "People", description: "Employees' licences and certifications, with expiry warnings. Every part needs a company admin or an HR role" },
  { id: "hr_statutory", label: "Statutory Registers", group: "People", description: "Monthly PF, ESI, professional tax and TDS registers from approved payslips. Downloading (full PAN) needs full access. Every part needs a company admin or an HR role" },
  { id: "hr_reports",   label: "HR Reports",      group: "People", description: "HR reports to view and download. Each report also needs the matching People screen for the whole company" },
  { id: "hr_roles",     label: "HR Roles",        group: "People", description: "Build roles such as HR executive and give them to people. Changes need a company admin" },
  // Insights
  { id: "leaderboard",  label: "Leaderboard",    group: "Reports",  description: "Rep performance rankings and badges" },
  // Its own module rather than riding on `coverage`: setting a
  // rep's number decides their appraisal, so who may do it is a decision a
  // tenant should make explicitly, and `full` here is what the write routes ask
  // for. Reading is separate — a rep sees their own progress at `read`.
  { id: "targets",      label: "Sales Targets",  group: "Reports",  description: "Set and track per-rep sales targets against secondary sales" },
  { id: "analytics",    label: "Analytics",      group: "Reports",  description: "Sales and visit analytics charts" },
  { id: "hrms_bridge",  label: "External HRMS",  group: "Settings", description: "Connection to another HR system (switched on by Neusaat)" },
  { id: "insights",     label: "Insights",       group: "Reports",  description: "Patterns and alerts from your team's activity" },
  { id: "reports",      label: "Reports",        group: "Reports",  description: "Generate and download PDF/CSV reports" },
  // Settings
  { id: "integrations", label: "Integrations",   group: "Settings",  description: "HRMS and third-party integrations" },
  { id: "rbac",         label: "Access Control", group: "Settings",  description: "Role and permission management" },
  // Read-only product walkthrough for presenting to management. No routes sit
  // behind it; the id exists so a tenant can open it to other roles.
  { id: "guide",        label: "How it works",   group: "Settings",  description: "Animated walkthrough of every workflow, for presenting the product" },
];

export const MODULE_IDS = MODULES.map((m) => m.id);
export type AccessLevel = "full" | "write" | "read" | "none";
export const ACCESS_LEVELS: AccessLevel[] = ["full", "write", "read", "none"];
export type AppRole = "super_admin" | "admin" | "manager" | "mr" | "employee";
/** Roles whose permissions a company can edit. `employee` is fixed, see EMPLOYEE_PERMISSIONS. */
export const ROLES: AppRole[] = ["super_admin", "admin", "manager", "mr"];

/* -------------------------------------------------------------------------- */
/*  Built-in default matrix (used when no DB record exists)                   */
/* -------------------------------------------------------------------------- */

type DefaultMatrix = Record<AppRole, Record<string, AccessLevel>>;

/**
 * Office staff: their own HR profile and nothing else. Not editable, because the
 * field-force routes are not safe for this role. The real boundary is
 * `employeeGuard`; this keeps menus in step with it.
 */
const EMPLOYEE_PERMISSIONS: Record<string, AccessLevel> = { hr_self: "write", hr_my_leave: "write", hr_my_attendance: "read", hr_my_overtime: "write", hr_my_payslips: "read", hr_my_tax: "write", hr_my_appraisal: "write" };

export const DEFAULT_MATRIX: DefaultMatrix = {
  super_admin: Object.fromEntries(MODULE_IDS.map((m) => [m, "full"])) as Record<string, AccessLevel>,
  employee: EMPLOYEE_PERMISSIONS,
  admin: {
    hr_employees: "full", hr_setup: "full", hr_self: "write", hr_leave: "full", hr_my_leave: "write",
    hr_attendance: "full", hr_my_attendance: "read", hr_shifts: "full", hr_biometric: "full", hr_field_attendance: "full", hr_ctc_components: "full", hr_compensation: "full", hr_payroll: "full", hr_wage_register: "full", hr_tax: "full", hr_appraisals: "full", hr_recruitment: "full", hr_offers: "full", hr_onboarding: "full", hr_offboarding: "full", hr_licences: "full", hr_statutory: "full", hr_my_overtime: "write", hr_my_payslips: "read", hr_my_tax: "write", hr_my_appraisal: "write", hr_roles: "full", hr_reports: "full",
    warehouse: "full",
    warehouse_reports: "full",
    order_fulfilment: "full",
    payroll_status: "read",
    travel_attendance: "read",
    travel_claim_approvals: "none",
    stock_requests: "full",
    // `my_day` is write, not read: the screen performs stop actions
    // (arrive / check-in / complete / skip), it is not a read-only view.
    dashboard: "full", ai_agent: "full", live: "full", my_day: "write",
    doctors: "full",   tour_plan: "full", coverage: "full",
    farms: "full",     daily_plan: "full", elearning: "full",
    visits: "full",    dcr: "full",     samples: "full", sample_operations: "full",
    expenses: "full",  rcpa: "full",    routes: "full",
    detailing: "full", events: "full",
    orders: "full",    stockists: "full",
    secondary_orders: "full", chemists: "full", schemes: "full",
    inventory: "full", batches: "full", products: "full",
    territories: "full", org: "full", team: "full",  users: "full", compliance: "full",
    leaderboard: "full", analytics: "full", insights: "full", reports: "full", targets: "full",
    integrations: "full", hrms_bridge: "full", rbac: "full", guide: "full",
  },
  manager: {
    hr_employees: "read", hr_setup: "none", hr_self: "write", hr_leave: "none", hr_my_leave: "write",
    hr_attendance: "read", hr_my_attendance: "read", hr_shifts: "none", hr_biometric: "none", hr_field_attendance: "none", hr_ctc_components: "none", hr_compensation: "none", hr_payroll: "none", hr_wage_register: "none", hr_tax: "none", hr_appraisals: "none", hr_recruitment: "none", hr_offers: "none", hr_onboarding: "none", hr_offboarding: "none", hr_licences: "none", hr_statutory: "none", hr_my_overtime: "write", hr_my_payslips: "read", hr_my_tax: "write", hr_my_appraisal: "write", hr_roles: "none", hr_reports: "none",
    warehouse_reports: "none",
    order_fulfilment: "full",
    payroll_status: "read",
    travel_attendance: "read",
    travel_claim_approvals: "none",
    stock_requests: "full",
    // `my_day` is write, not read: the screen performs stop actions
    // (arrive / check-in / complete / skip), it is not a read-only view.
    dashboard: "full", ai_agent: "full", live: "full", my_day: "write",
    doctors: "full",   tour_plan: "full", coverage: "full",
    farms: "full",     daily_plan: "full", elearning: "full",
    visits: "full",    dcr: "full",     samples: "full", sample_operations: "none",
    expenses: "full",  rcpa: "full",    routes: "full",
    detailing: "full", events: "full",
    // Stockists sat at `read` for both managers and reps while doctors,
    // chemists and farms were write-or-better. That was not a policy about
    // distributors — it broke the approval chain outright. `managerFor` routes
    // a client change to the submitter's immediate manager only if that manager
    // holds at least `write` on the module, so no manager was ever eligible and
    // every stockist change reported "No eligible immediate reporting manager"
    // and fell through to the admin queue.
    orders: "full",    stockists: "full",
    secondary_orders: "full", chemists: "full", schemes: "read",
    inventory: "full", batches: "read", products: "read",
    territories: "read", org: "none", team: "read",  users: "none", compliance: "full",
    leaderboard: "full", analytics: "read", insights: "read", reports: "read", targets: "read",
    integrations: "none", rbac: "none", guide: "none",
  },
  mr: {
    hr_employees: "none", hr_setup: "none", hr_self: "write", hr_leave: "none", hr_my_leave: "write",
    hr_attendance: "none", hr_my_attendance: "read", hr_shifts: "none", hr_biometric: "none", hr_field_attendance: "none", hr_ctc_components: "none", hr_compensation: "none", hr_payroll: "none", hr_wage_register: "none", hr_tax: "none", hr_appraisals: "none", hr_recruitment: "none", hr_offers: "none", hr_onboarding: "none", hr_offboarding: "none", hr_licences: "none", hr_statutory: "none", hr_my_overtime: "write", hr_my_payslips: "read", hr_my_tax: "write", hr_my_appraisal: "write", hr_roles: "none", hr_reports: "none",
    warehouse_reports: "none",
    order_fulfilment: "read",
    payroll_status: "read",
    travel_attendance: "read",
    travel_claim_approvals: "none",
    stock_requests: "write",
    // `live` stays none — that is the manager's team map. `my_day` is the
    // rep's own route, which they must be able to act on.
    dashboard: "read", ai_agent: "write", live: "none", my_day: "write",
    doctors: "write",  tour_plan: "write", coverage: "read",
    farms: "write",    daily_plan: "read", elearning: "write",
    visits: "write",   dcr: "write",    samples: "write", sample_operations: "none",
    expenses: "write", rcpa: "write",   routes: "write",
    // E-Detailing is intentionally module-specific: Read includes field
    // participation (present, finish and record). Asset authoring starts at
    // Write and archive/team analytics require Full.
    detailing: "read", events: "write",
    // `write`, like doctors, chemists and farms: below `full` the write becomes
    // a change request for the manager rather than a direct publish, which is
    // exactly the review a rep adding a distributor should get.
    orders: "write",   stockists: "write",
    secondary_orders: "write", chemists: "write", schemes: "read",
    inventory: "read", batches: "none", products: "read",
    territories: "none", org: "none", team: "read",  users: "none", compliance: "none",
    // Reports is "read" for an MR so self-service works: their own DCR
    // statement, TA/DA claim, sample account and call average. The catalogue
    // only ever offers a rep the definitions marked `selfScoped`, and row scope
    // pins them to their own data regardless.
    leaderboard: "full", analytics: "none", insights: "none", reports: "read", targets: "read",
    integrations: "none", rbac: "none", guide: "none",
  },
};

/* -------------------------------------------------------------------------- */
/*  Helper: resolve effective permissions for a role                          */
/* -------------------------------------------------------------------------- */

async function resolveMatrix(
  tenantId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<Record<string, Record<string, AccessLevel>>> {
  const rows = await db.rbacPermission.findMany({ where: { tenantId } });

  // Start with defaults, overlay DB overrides
  const matrix: Record<string, Record<string, AccessLevel>> = {};
  for (const role of ROLES) {
    matrix[role] = { ...(DEFAULT_MATRIX[role] ?? {}) };
  }
  for (const row of rows) {
    if (!matrix[row.role]) matrix[row.role] = {};
    matrix[row.role]![row.module] = row.access as AccessLevel;
  }
  // super_admin is always full — enforce
  matrix["super_admin"] = Object.fromEntries(MODULE_IDS.map((m) => [m, "full"])) as Record<string, AccessLevel>;

  matrix["employee"] = { ...EMPLOYEE_PERMISSIONS };

  return matrix;
}

export async function resolveEffectivePermissions(tenantId: string, role: string, db: Prisma.TransactionClient = prisma): Promise<Record<string, AccessLevel>> {
  const matrix = await resolveMatrix(tenantId, db);
  const userPerms = matrix[role] ?? DEFAULT_MATRIX[role as AppRole] ?? {};
  const blocked = (await getTenantEntitlements(tenantId))?.blockedModules;
  return Object.fromEntries(MODULE_IDS.map((module) => [module, (blocked?.has(module) ? "none" : userPerms[module] ?? "none") as AccessLevel]));
}

/* -------------------------------------------------------------------------- */
/*  Cached resolution — for use in a per-request guard                        */
/* -------------------------------------------------------------------------- */

/**
 * `resolveMatrix` issues a `rbacPermission.findMany` every call, which is fine
 * for the two endpoints that used it but far too expensive once the matrix
 * gates every request. The matrix changes only when an admin saves it, so a
 * short TTL plus explicit invalidation on write keeps it effectively free.
 */
const MATRIX_TTL_MS = 60_000;
const matrixCache = new Map<string, { matrix: Record<string, Record<string, AccessLevel>>; expires: number }>();

export function invalidatePermissionCache(tenantId?: string): void {
  if (tenantId) matrixCache.delete(tenantId);
  else matrixCache.clear();
}

async function cachedMatrix(tenantId: string): Promise<Record<string, Record<string, AccessLevel>>> {
  const hit = matrixCache.get(tenantId);
  if (hit && hit.expires > Date.now()) return hit.matrix;
  const matrix = await resolveMatrix(tenantId);
  matrixCache.set(tenantId, { matrix, expires: Date.now() + MATRIX_TTL_MS });
  return matrix;
}

const LEVEL_RANK: Record<AccessLevel, number> = { none: 0, read: 1, write: 2, full: 3 };

/** True when [granted] is at least as permissive as [required]. */
export function accessAtLeast(granted: AccessLevel | undefined, required: AccessLevel): boolean {
  return LEVEL_RANK[granted ?? "none"] >= LEVEL_RANK[required];
}

/**
 * Resolved access level for one module, via the cache.
 *
 * Role only: it does NOT apply the tenant's plan. Services use it to decide who
 * may approve or review, including reviewing an account lock that must stay
 * resolvable after a downgrade. Plan gating happens in `entitlementGuard` and
 * `resolveUserAccess`; a new route outside those must check the plan itself.
 */
export async function permissionFor(tenantId: string, role: string, module: string): Promise<AccessLevel> {
  const matrix = await cachedMatrix(tenantId);
  const userPerms = matrix[role] ?? DEFAULT_MATRIX[role as AppRole] ?? {};
  return (userPerms[module] ?? "none") as AccessLevel;
}

/* -------------------------------------------------------------------------- */
/*  Inventory custody — the one capability that is not role-derived           */
/* -------------------------------------------------------------------------- */

/** Store capabilities. They never grant approval outside a recorded assignment. */
const CUSTODY_GRANTS: Record<string, AccessLevel> = {
  warehouse: "full",
  warehouse_reports: "full",
  order_fulfilment: "full",
  inventory: "full",
  samples: "full",
  sample_operations: "full",
  batches: "full",
  products: "full",
  stock_requests: "full",
  // Compatibility for mobile builds where the fulfilment screen still used
  // the general `orders` key. Warehouse routing continues to block commercial
  // order pages and writes; new clients use `order_fulfilment` above.
  orders: "read",
};

/** The modules custody can speak for at all. Exported for tests and guards. */
export const CUSTODY_MODULES = Object.keys(CUSTODY_GRANTS);

/** Shared user/workspace permission resolver used by guards and both clients. */
export async function permissionForUser(user: AuthContext, module: string): Promise<AccessLevel> {
  return (await resolveUserAccess(user)).permissions[module] ?? "none";
}

const userAccessMemo = new WeakMap<AuthContext, Promise<UserAccess>>();
type UserAccess = { workspace: "warehouse" | "standard"; permissions: Record<string, AccessLevel>; permissionSources: Record<string, string>; capabilities: { fulfilStock: boolean; assignedStockReview: boolean } };

/** One per-request resolver. Assignments grant entry, never general approval authority. */
export function resolveUserAccess(user: AuthContext): Promise<UserAccess> {
  const memo = userAccessMemo.get(user);
  if (memo) return memo;
  const pending = (async (): Promise<UserAccess> => {
    const matrix = await cachedMatrix(user.tenantId);
    const permissions: Record<string, AccessLevel> = Object.fromEntries(MODULE_IDS.map(id => [id, matrix[user.role]?.[id] ?? "none"]));
    const permissionSources = Object.fromEntries(MODULE_IDS.map(id => [id, "role"]));
    const custody = await isCustodian(user);
    const warehouse = custody && !["admin", "super_admin"].includes(user.role);
    if (warehouse) {
      for (const id of MODULE_IDS) { permissions[id] = "none"; permissionSources[id] = "warehouse_restriction"; }
      // Their own HR profile and leave stay available, like their expenses and payments.
      Object.assign(permissions, { dashboard: "read", hr_self: matrix[user.role]?.hr_self ?? "none", hr_my_leave: matrix[user.role]?.hr_my_leave ?? "none", hr_my_attendance: matrix[user.role]?.hr_my_attendance ?? "none", hr_my_overtime: matrix[user.role]?.hr_my_overtime ?? "none", hr_my_payslips: matrix[user.role]?.hr_my_payslips ?? "none", hr_my_tax: matrix[user.role]?.hr_my_tax ?? "none", hr_my_appraisal: matrix[user.role]?.hr_my_appraisal ?? "none" });
      permissionSources.dashboard = "personal";
      permissionSources.hr_self = "personal";
      permissionSources.hr_my_leave = "personal";
      permissionSources.hr_my_attendance = "personal";
      permissionSources.hr_my_overtime = "personal";
      permissionSources.hr_my_payslips = "personal";
      permissionSources.hr_my_tax = "personal";
      permissionSources.hr_my_appraisal = "personal";
    }
    if (custody) for (const [id, level] of Object.entries(CUSTODY_GRANTS)) { permissions[id] = level; permissionSources[id] = "store_department"; }
    if (permissions.order_fulfilment === "none" && await prisma.order.findFirst({ where: { tenantId: user.tenantId, currentApproverId: user.sub, approvalStatus: "pending" }, select: { id: true } })) {
      permissions.order_fulfilment = "read"; permissionSources.order_fulfilment = "order_assignment";
    }
    const assigned = !!await prisma.stockRequest.findFirst({ where: { tenantId: user.tenantId, status: "pending", currentApproverId: user.sub }, select: { id: true } });
    if (!accessAtLeast(permissions.stock_requests, "write")) {
      const participant = assigned || !!await prisma.stockRequest.findFirst({ where: { tenantId: user.tenantId, OR: [{ route: { array_contains: [user.sub] } }, { createdById: user.sub }, { requestedForUserId: user.sub }, { receiverId: user.sub }] }, select: { id: true } });
      if (participant) { permissions.stock_requests = "write"; permissionSources.stock_requests = "request_assignment"; }
    }
    // A recorded assignment must not show an employee menus they cannot open.
    if (user.role === "employee" && !custody) {
      for (const id of MODULE_IDS) permissions[id] = EMPLOYEE_PERMISSIONS[id] ?? "none";
    }
    // Custom HR roles add People access to the named people who hold them.
    if (!warehouse) {
      for (const [id, level] of Object.entries(await customGrants(user))) {
        if (!accessAtLeast(permissions[id], level)) { permissions[id] = level; permissionSources[id] = "custom_role"; }
      }
    }
    // Plan gate, applied last so nothing above (super_admin, custody, request
    // assignment) can re-open a module the tenant has not bought. Both clients
    // read this map, so hidden modules disappear from web and mobile together.
    const entitlements = await getTenantEntitlements(user.tenantId);
    if (entitlements) {
      const inactive = entitlements.status === "suspended" || entitlements.status === "expired";
      for (const id of MODULE_IDS) {
        if (inactive || entitlements.blockedModules.has(id)) {
          permissions[id] = "none";
          permissionSources[id] = inactive ? "tenant_inactive" : "plan";
        }
      }
    }
    return { workspace: warehouse ? "warehouse" : "standard", permissions, permissionSources, capabilities: { fulfilStock: custody, assignedStockReview: assigned } };
  })();
  userAccessMemo.set(user, pending);
  return pending;
}

/* -------------------------------------------------------------------------- */
/*  Routes                                                                    */
/* -------------------------------------------------------------------------- */

export const rbacRoutes: FastifyPluginAsync = async (app) => {

  // GET /rbac/modules
  app.get("/modules", { preHandler: app.authenticate }, async () => {
    return { modules: MODULES };
  });

  // GET /rbac/matrix — full matrix for the tenant (admin only)
  app.get(
    "/matrix",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req) => {
      const { tenantId } = req.user;
      const matrix = await resolveMatrix(tenantId);
      return { matrix, modules: MODULES, roles: ROLES, accessLevels: ACCESS_LEVELS };
    },
  );

  // PUT /rbac/matrix — bulk upsert
  // Only the company owner changes who can do what; admins can read the
  // matrix but a slip there could hand salaries or ID numbers to every rep.
  app.put(
    "/matrix",
    { preHandler: app.requireRole(["super_admin"]) },
    async (req, reply) => {
      const Body = z.object({
        permissions: z.array(
          z.object({
            module: z.string().refine((m) => MODULE_IDS.includes(m), "Unknown module"),
            role: z.enum(["admin", "manager", "mr"]), // super_admin not editable
            access: z.enum(["full", "write", "read", "none"]),
          }),
        ),
      });
      const parsed = Body.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

      const { tenantId } = req.user;

      await Promise.all(
        parsed.data.permissions.map((p) =>
          prisma.rbacPermission.upsert({
            where: { tenantId_module_role: { tenantId, module: p.module, role: p.role } },
            create: { tenantId, module: p.module, role: p.role, access: p.access },
            update: { access: p.access },
          }),
        ),
      );

      // Drop the cached copy so the new matrix gates the very next request
      // rather than up to a TTL later.
      invalidatePermissionCache(tenantId);

      const matrix = await resolveMatrix(tenantId);
      return { matrix, modules: MODULES, roles: ROLES, accessLevels: ACCESS_LEVELS };
    },
  );

  // GET /rbac/effective — current user's resolved module:access map
  app.get("/effective", { preHandler: app.authenticate }, async (req) => {
    const { tenantId, role } = req.user;

    const [access, aiPolicy, entitlements] = await Promise.all([
      resolveUserAccess(req.user),
      getTenantAiPolicy(tenantId),
      getTenantEntitlements(tenantId),
    ]);

    // Custody raised on top of the role matrix.
    //
    // Both clients read this one endpoint — web nav, `ModuleGuard` and every
    // `can(...)`, and the mobile module grid and its `canAccessProvider`. So
    // overlaying here is what lets a warehouse storekeeper see Inventory Hub and
    // Samples appear with no web or mobile change at all.
    //
    // Only reached when somebody actually holds custody; `permissionForUser`
    // short-circuits on the empty configuration before any lookup.
    // People modules this person handles for the whole company: an admin, or a custom HR role.
    const companyHr = (await Promise.all(GRANTABLE_MODULES.map(async (m) => (access.permissions[m] !== "none" && await actsForCompany(req.user, m)) ? m : null)))
      .filter((m): m is (typeof GRANTABLE_MODULES)[number] => !!m);
    return {
      role,
      companyHr,
      ...access,
      ai: mobileAiEntitlement(aiPolicy),
      // Screens the company's plan leaves out, so the web can say "not in your
      // plan" when one is opened by its address instead of showing it empty.
      notInPlan: entitlements ? [...entitlements.blockedModules].sort() : [],
      // Read-only summary for the tenant's "My plan and features" page.
      subscription: entitlements
        ? {
            status: entitlements.status,
            plan: entitlements.planKey,
            planName: entitlements.planName,
            restricted: entitlements.restricted,
            validUntil: entitlements.validUntil,
            // Counted in the company's zone; 0 is the last paid day. Drives the renewal banner.
            daysLeft: entitlements.validUntil ? daysLeft(entitlements.validUntil, new Date(), entitlements.zone) : null,
            maxUsers: entitlements.maxUsers,
            features: [...entitlements.features].sort(),
          }
        : null,
    };
  });
};
