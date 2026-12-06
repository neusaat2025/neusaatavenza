import { prisma } from "../../db.js";
import { isTenantAdmin, type AuthContext } from "../../lib/access-control.js";
import { isModuleEnabled } from "../entitlements/entitlements.service.js";

/**
 * Custom roles (HRMS "roles" and "additional roles"), limited to HR work.
 *
 * A company admin builds a role such as "HR executive" from the People modules
 * below and gives it to people. It only ever adds access, the highest level
 * wins (as in HRMS), and it is granted to named people. That is why it may do
 * what a role-wide setting may not: act for the whole company on that module,
 * the way only company admins could before.
 *
 * Field modules stay with the role grid. Their routes narrow data by role, and
 * the office-staff boundary only opens People routes, so granting them here
 * would be unsafe. Managing roles is never grantable, so a role cannot widen
 * itself. Warehouse staff keep their own workspace and are not given these.
 */
export const GRANTABLE_MODULES = ["hr_employees", "hr_setup", "hr_leave", "hr_attendance", "hr_shifts", "hr_biometric", "hr_field_attendance", "hr_ctc_components", "hr_compensation", "hr_payroll", "hr_wage_register", "hr_tax", "hr_appraisals", "hr_recruitment", "hr_offers", "hr_onboarding", "hr_offboarding", "hr_licences", "hr_statutory", "hr_reports"] as const;
export type GrantableModule = (typeof GRANTABLE_MODULES)[number];
export type Level = "read" | "write" | "full";
export const LEVELS: Level[] = ["read", "write", "full"];

const RANK: Record<string, number> = { none: 0, read: 1, write: 2, full: 3 };
export const atLeast = (have: string | undefined, need: Level) => RANK[have ?? "none"]! >= RANK[need]!;

const memo = new WeakMap<AuthContext, Promise<Partial<Record<GrantableModule, Level>>>>();

/** What the person's custom roles grant, highest level per module. Once per request. */
export function customGrants(user: AuthContext): Promise<Partial<Record<GrantableModule, Level>>> {
  let pending = memo.get(user);
  if (!pending) {
    pending = (async () => {
      if (!(await isModuleEnabled(user.tenantId, "hr_roles"))) return {};
      const rows = await prisma.tenantRolePermission.findMany({
        where: { role: { tenantId: user.tenantId, isActive: true, members: { some: { userId: user.sub, tenantId: user.tenantId } } } },
        select: { module: true, access: true },
      });
      const out: Partial<Record<GrantableModule, Level>> = {};
      for (const r of rows) {
        const m = r.module as GrantableModule;
        if (!(GRANTABLE_MODULES as readonly string[]).includes(m) || !LEVELS.includes(r.access as Level)) continue;
        if (!atLeast(out[m], r.access as Level)) out[m] = r.access as Level;
      }
      return out;
    })();
    memo.set(user, pending);
  }
  return pending;
}

/** A company admin, or somebody whose custom role gives this module at this level. */
export async function actsForCompany(user: AuthContext, module: GrantableModule, level: Level = "read"): Promise<boolean> {
  return isTenantAdmin(user) || atLeast((await customGrants(user))[module], level);
}
