import { prisma } from "../../db.js";
import { FEATURES } from "../entitlements/catalogue.js";

/**
 * What a company would be left holding if it lost some features: work still
 * open that nobody could finish once the screens are gone.
 *
 * The console shows this before a plan change or a feature switch-off, and the
 * operator must acknowledge it (see `updateTenant` and `setFeatureOverride`).
 * Nothing is deleted or closed by the downgrade itself; switching the feature
 * back on brings it all back.
 */
export interface DowngradeImpact {
  featureKey: string;
  featureName: string;
  count: number;
  message: string;
}

type Check = (tenantId: string, now: Date) => Promise<{ count: number; message: (n: number) => string }>;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const CHECKS: Record<string, Check> = {
  // Access Reviews is hidden without integrity, so an open case cannot be decided.
  "sfa.integrity": async (tenantId) => ({
    count: await prisma.user.count({ where: { tenantId, OR: [{ lockedAt: { not: null } }, { currentCaseId: { not: null } }] } })
      + await prisma.unlockRequest.count({ where: { tenantId, status: { not: "CLOSED" }, rep: { lockedAt: null, currentCaseId: null } } }),
    message: (n) => `${plural(n, "access case")} still open. Without this feature nobody can review them, and locked people stay locked. Close them first, or keep the feature on.`,
  }),
  // Office staff keep signing in and using a seat, but their HR profile closes.
  "hrms.employees": async (tenantId) => ({
    count: await prisma.user.count({ where: { tenantId, role: "employee", accountStatus: "ACTIVE" } }),
    message: (n) => `${plural(n, "office employee")} would still sign in and use a seat, but with nothing to open. Deactivate them, or keep the HR plan.`,
  }),
  "hrms.leave": async (tenantId) => ({
    count: await prisma.hrLeaveRequest.count({ where: { tenantId, status: "pending" } }),
    message: (n) => `${plural(n, "leave request")} waiting for approval would stay undecided.`,
  }),
  "hrms.payroll": async (tenantId) => ({
    count: await prisma.hrPayroll.count({ where: { tenantId, status: { in: ["generated", "reviewed"] } } }),
    message: (n) => `${plural(n, "payslip")} not yet processed or paid would stay unfinished.`,
  }),
  "hrms.attendance.advanced": async (tenantId) => ({
    count: await prisma.hrOvertime.count({ where: { tenantId, status: "pending" } }),
    message: (n) => `${plural(n, "overtime claim")} waiting for approval would stay undecided.`,
  }),
};

/** The open work behind each feature in `losing`; features with nothing open are left out. */
export async function downgradeImpact(tenantId: string, losing: Iterable<string>, now = new Date()): Promise<DowngradeImpact[]> {
  const out: DowngradeImpact[] = [];
  for (const key of losing) {
    const check = CHECKS[key];
    if (!check) continue;
    const { count, message } = await check(tenantId, now);
    if (count > 0) out.push({ featureKey: key, featureName: FEATURES.find((f) => f.key === key)?.name ?? key, count, message: message(count) });
  }
  return out;
}

export const DOWNGRADE_CHECKED_FEATURES = Object.keys(CHECKS);
