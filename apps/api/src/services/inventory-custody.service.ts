/**
 * Who holds warehouse custody: people the company admin chose
 * (`User.isWarehouseStaff`), plus members of the configured HRMS departments.
 * `custodyUserWhere` is the one definition; use it instead of testing either
 * condition alone, or somebody will see the warehouse and be refused its actions.
 *
 * Custody never grants approval.
 * Non-admin members use a restricted warehouse workspace; admins retain their
 * administration workspace. Empty configuration grants no fulfilment authority.
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import type { AuthContext } from "../lib/access-control.js";

/**
 * Configured department ids, cached per tenant.
 *
 * Read on the permission path, which now runs on every guarded request, so it
 * cannot issue a query each time. The setting changes only when an admin saves
 * the integration form, so the same short TTL plus explicit invalidation that
 * `rbac.ts` uses for the permission matrix is enough — and for the same reason.
 */
const CUSTODY_TTL_MS = 60_000;
const custodyCache = new Map<string, { ids: string[]; hasChosenStaff: boolean; expires: number }>();

/** The one definition of "holds custody". An empty department list matches nobody by department. */
export function custodyUserWhere(tenantId: string, departmentIds: string[]): Prisma.UserWhereInput {
  return {
    tenantId,
    accountStatus: "ACTIVE",
    OR: [{ isWarehouseStaff: true }, ...(departmentIds.length ? [{ departmentId: { in: departmentIds } }] : [])],
  };
}

export function invalidateCustodyCache(tenantId?: string): void {
  if (tenantId) custodyCache.delete(tenantId);
  else custodyCache.clear();
}

export async function custodyDepartmentIds(tenantId: string): Promise<string[]> {
  return (await custodyConfig(tenantId)).ids;
}

/** Cached per tenant. Removing one person is never cached: membership is read live. */
async function custodyConfig(tenantId: string): Promise<{ ids: string[]; hasChosenStaff: boolean }> {
  const hit = custodyCache.get(tenantId);
  if (hit && hit.expires > Date.now()) return hit;

  let ids: string[] = [];
  let hasChosenStaff = false;
  try {
    const cfg = await prisma.hrmsIntegration.findUnique({
      where: { tenantId },
      select: { custodyDepartmentIds: true },
    });
    ids = cfg?.custodyDepartmentIds ?? [];
    hasChosenStaff = (await prisma.user.count({ where: { tenantId, isWarehouseStaff: true } })) > 0;
  } catch (cause) {
    // Unknown membership must never restore field-sales permissions or grant
    // warehouse access. Missing configuration is a null row, not a query error.
    throw Object.assign(new Error("Warehouse authorization is temporarily unavailable.", { cause }), { statusCode: 503 });
  }

  const value = { ids, hasChosenStaff, expires: Date.now() + CUSTODY_TTL_MS };
  custodyCache.set(tenantId, value);
  return value;
}

/**
 * Custody answers, for the life of one request.
 *
 * Keyed on the request's own `req.user` object rather than on the user id, which
 * is what makes it safe: the object lives exactly as long as the request, so
 * there is no TTL to tune, nothing to invalidate when an HRMS sync moves
 * somebody between departments, and no possibility of one request reading
 * another's answer. The same reasoning — and the same `WeakMap` — as
 * `subtreeMemo` in `lib/access-control.ts`.
 *
 * This is also why the department is **not** carried in the JWT. A token copy
 * would go stale for a whole refresh window, so moving somebody out of the
 * warehouse would leave them holding the keys until they next signed in.
 */
const custodyMemo = new WeakMap<AuthContext, Promise<boolean>>();

/** Whether this caller is in a department that holds custody. */
export function isCustodian(user: AuthContext): Promise<boolean> {
  const memo = custodyMemo.get(user);
  if (memo) return memo;

  const pending = resolveCustodian(user);
  custodyMemo.set(user, pending);
  return pending;
}

async function resolveCustodian(user: AuthContext): Promise<boolean> {
  const { ids: departments, hasChosenStaff } = await custodyConfig(user.tenantId);
  // The short circuit that keeps a tenant who never configures this from paying
  // for it: no departments means no query, on every request, forever.
  if (departments.length === 0 && !hasChosenStaff) return false;

  const row = await prisma.user.findFirst({
    where: { ...custodyUserWhere(user.tenantId, departments), id: user.sub },
    select: { id: true },
  });
  return row !== null;
}

/**
 * Everyone currently holding custody — the notification and action pool.
 *
 * `accountStatus: "ACTIVE"` matters more here than it looks: the HRMS sweep sets
 * a leaver to `LOCKED` rather than deleting them, so without this a departed
 * storekeeper would keep collecting alerts nobody reads.
 */
export async function custodianIds(tenantId: string): Promise<string[]> {
  const { ids: departments, hasChosenStaff } = await custodyConfig(tenantId);
  if (departments.length === 0 && !hasChosenStaff) return [];

  const rows = await prisma.user.findMany({
    where: custodyUserWhere(tenantId, departments),
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

/** Non-administrative store staff have an operational, not field-sales, workspace. */
export async function isWarehouseUser(user: AuthContext): Promise<boolean> {
  return !["admin", "super_admin"].includes(user.role) && await isCustodian(user);
}

export type CustodyMemberSummary = {
  departmentId: string | null;
  departmentName: string | null;
  accountStatus: string;
  hrmsEmployeeId: string | null;
};

export type HrmsDepartmentSummary = {
  id: string;
  name: string;
  employeeCount: number | null;
};

/** Reconcile live HRMS headcount with the local accounts that can actually act. */
export function describeCustodyDepartments(
  departmentIds: string[],
  members: CustodyMemberSummary[],
  liveDepartments: HrmsDepartmentSummary[],
) {
  return departmentIds.map(id => {
    const local = members.filter(member => member.departmentId === id);
    const live = liveDepartments.find(department => department.id === id);
    const activeMembers = local.filter(member => member.accountStatus === "ACTIVE").length;
    const syncedMembers = local.filter(member => member.hrmsEmployeeId).length;
    return {
      id,
      name: live?.name || local.find(member => member.departmentName)?.departmentName || id,
      activeMembers,
      syncedMembers,
      inactiveMembers: local.filter(member => member.hrmsEmployeeId && member.accountStatus !== "ACTIVE").length,
      hrmsActiveEmployees: live?.employeeCount ?? null,
      syncRequired: (live?.employeeCount ?? 0) > syncedMembers,
    };
  });
}
