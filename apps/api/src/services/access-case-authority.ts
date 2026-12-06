import { prisma } from '../db.js';
import { subtreeUserIds } from '../lib/hierarchy.js';
import { accessAtLeast, permissionFor } from '../routes/rbac.js';

export type AccessCaseAction = 'FORWARD' | 'CLEAR' | 'BLOCK';
export interface AccessCaseReviewContext {
  tenantId: string;
  actorId: string;
  eligible: boolean;
  admin: boolean;
  reportingIds: string[];
}

export async function accessCaseReviewContext(tenantId: string, actorId: string): Promise<AccessCaseReviewContext> {
  const context: AccessCaseReviewContext = { tenantId, actorId, eligible: false, admin: false, reportingIds: [] };
  const actor = await prisma.user.findFirst({ where: { tenantId, id: actorId }, select: {
    role: true, accountStatus: true, complianceStatus: true, hrmsEmployeeId: true, hrmsStatus: true,
  } });
  if (!actor || !['manager', 'admin', 'super_admin'].includes(actor.role)
    || actor.accountStatus !== 'ACTIVE' || actor.complianceStatus !== 'CLEAR'
    || actor.hrmsEmployeeId && actor.hrmsStatus?.toLowerCase() !== 'active'
    || !accessAtLeast(await permissionFor(tenantId, actor.role, 'compliance'), 'full')) return context;
  context.eligible = true;
  context.admin = actor.role === 'admin' || actor.role === 'super_admin';
  if (!context.admin) context.reportingIds = await subtreeUserIds(tenantId, actorId, { includeSelf: false });
  return context;
}

export function accessCaseActions(context: AccessCaseReviewContext, review: {
  tenantId: string;
  repId: string;
  status: string;
  currentStage: number;
  currentApproverId: string | null;
  reviewSteps: { level: number; approverId: string; status: string }[];
}): AccessCaseAction[] {
  if (!context.eligible || context.tenantId !== review.tenantId || context.actorId === review.repId
    || !['PENDING', 'ESCALATED'].includes(review.status)) return [];
  const current = review.reviewSteps.find(step => step.level === review.currentStage && step.status === 'PENDING');
  if (!current || current.approverId !== review.currentApproverId) return [];
  const canReview = context.admin || current.approverId === context.actorId
    || context.reportingIds.includes(current.approverId);
  if (!canReview) return [];
  const hasNext = review.reviewSteps.some(step => step.level === current.level + 1 && step.status === 'PENDING');
  return [...(hasNext ? ['FORWARD' as const] : []), ...(context.admin ? ['CLEAR' as const, 'BLOCK' as const] : [])];
}
