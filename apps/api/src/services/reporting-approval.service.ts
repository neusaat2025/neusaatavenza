import { prisma } from '../db.js';
import type { Prisma } from '@prisma/client';
import { accessAtLeast, permissionFor } from '../routes/rbac.js';

/** Reporting authority is independent of the default approval inbox owner. */
export async function reportingApprovalSubjects(tenantId: string, actorId: string, module: string, db: Prisma.TransactionClient = prisma): Promise<string[]> {
  return (await reportingApprovalSubjectsForModules(tenantId, actorId, [module], db))[module] ?? [];
}

/** Several dashboard queues share the same reporting tree; traverse it once. */
export async function reportingApprovalSubjectsForModules(tenantId: string, actorId: string, modules: string[], db: Prisma.TransactionClient = prisma): Promise<Record<string, string[]>> {
  const result: Record<string, string[]> = Object.fromEntries(modules.map(module => [module, []]));
  if (!modules.length) return result;
  const actor = await db.user.findFirst({ where: { tenantId, id: actorId }, select: {
    role: true, accountStatus: true, complianceStatus: true, hrmsEmployeeId: true, hrmsStatus: true,
  } });
  if (!actor || actor.role !== 'manager' || actor.accountStatus !== 'ACTIVE' || actor.complianceStatus !== 'CLEAR'
    || actor.hrmsEmployeeId && actor.hrmsStatus?.toLowerCase() !== 'active') return result;
  const allowed = (await Promise.all(modules.map(async module => accessAtLeast(await permissionFor(tenantId, actor.role, module as Parameters<typeof permissionFor>[2]), 'full') ? module : null))).filter((module): module is string => module !== null);
  if (!allowed.length) return result;
  const seen = new Set([actorId]);
  let frontier = [actorId];
  for (let depth = 0; frontier.length && depth < 12; depth++) {
    const rows = await db.user.findMany({ where: { tenantId, managerId: { in: frontier } }, select: { id: true } });
    frontier = rows.map(row => row.id).filter(id => !seen.has(id));
    frontier.forEach(id => seen.add(id));
  }
  seen.delete(actorId);
  for (const module of allowed) result[module] = [...seen];
  return result;
}

export async function canReviewDescendant(tenantId: string, actorId: string, subjectId: string, module: string, db: Prisma.TransactionClient = prisma) {
  return actorId !== subjectId && (await reportingApprovalSubjects(tenantId, actorId, module, db)).includes(subjectId);
}

export async function closeApprovalNotifications(db: Prisma.TransactionClient, tenantId: string, sourceType: string, sourceEntityId: string, holder: string | null) {
  if (holder) await db.notification?.updateMany?.({ where: { tenantId, userId: holder, sourceType, sourceEntityId, readAt: null },
    data: { readAt: new Date(), pushStatus: 'not_required' } });
}
