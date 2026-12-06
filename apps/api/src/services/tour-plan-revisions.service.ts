import type { Prisma, TourPlan, TourPlanStatus } from '@prisma/client';
import { prisma } from '../db.js';
import { canDecide } from './approval-routing.service.js';
import { canReviewDescendant } from './reporting-approval.service.js';
import { sourceHash } from './payroll/source-contract.js';
import { isHrmsActive } from './hrms-org.js';
import { workTypeLabel } from '../lib/work-type.js';

type Actor = { tenantId: string; sub: string; role: string };
type Action = 'submit' | 'auto_approve' | 'approve' | 'reject' | 'withdraw' |
  'request_revision' | 'grant_revision' | 'deny_revision' | 'approve_add_days';
const transitions: Record<Action, { from: TourPlanStatus[]; to: TourPlanStatus }> = {
  submit: { from: ['draft', 'revising'], to: 'submitted' },
  auto_approve: { from: ['draft', 'revising'], to: 'approved' },
  approve: { from: ['submitted'], to: 'approved' },
  reject: { from: ['submitted'], to: 'revising' },
  withdraw: { from: ['submitted'], to: 'draft' },
  request_revision: { from: ['approved'], to: 'revision_requested' },
  grant_revision: { from: ['revision_requested'], to: 'revising' },
  deny_revision: { from: ['revision_requested'], to: 'approved' },
  approve_add_days: { from: ['approved'], to: 'approved' },
};
export function planError(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode });
}

export async function lockTourPlan(tx: Prisma.TransactionClient, tenantId: string, id: string) {
  await tx.$queryRaw`SELECT id FROM "TourPlan" WHERE id = ${id} AND "tenantId" = ${tenantId} FOR UPDATE`;
  const plan = await tx.tourPlan.findFirst({ where: { tenantId, id } });
  if (!plan) planError(404, 'Tour plan not found.');
  return plan;
}

/** Every status change and its immutable approval/history commit together. */
export async function transitionTourPlan(params: {
  actor: Actor; expected: TourPlan; action: Action; data: Prisma.TourPlanUncheckedUpdateInput;
  /** Optional mutation committed before the new immutable approval snapshot. */
  mutateBeforeSnapshot?: (tx: Prisma.TransactionClient, plan: TourPlan) => Promise<void>;
}) {
  const { actor, expected, action, data, mutateBeforeSnapshot } = params;
  return prisma.$transaction(async tx => {
    const plan = await lockTourPlan(tx, actor.tenantId, expected.id);
    if (plan.version !== expected.version || plan.status !== expected.status) {
      planError(409, 'The plan changed. Refresh it before taking this action.');
    }
    const rule = transitions[action];
    if (!rule.from.includes(plan.status) || data.status !== rule.to) {
      planError(409, 'This action is not available for the current plan status.');
    }
    // Non-field work is approved against a declared purpose. It becomes part
    // of the immutable revision below, so a reviewer can always compare that
    // intention with the rep's completed-activity confirmation.
    if (['submit', 'auto_approve', 'approve'].includes(action)) {
      const days = await tx.tourPlanDay.findMany({
        where: { tenantId: plan.tenantId, tourPlanId: plan.id },
        select: { date: true, workType: true, notes: true },
      });
      const missingPurpose = days.find((day) =>
        ['office', 'meeting', 'training', 'travel'].includes(day.workType) &&
        ((day.notes ?? '').trim().length < 5 || (day.notes ?? '').trim().length > 1000),
      );
      if (missingPurpose) {
        planError(400, `Add a planned activity (5–1000 characters) for the ${workTypeLabel(missingPurpose.workType)} day on ${missingPurpose.date.toISOString().slice(0, 10)} before approval.`);
      }
    }
    if (['submit', 'auto_approve', 'approve'].includes(action)) {
      const unavailableDetailing = await tx.detailingPlan.findFirst({
        where: { tenantId: plan.tenantId, tourPlanId: plan.id, asset: { isActive: false } },
        select: { assetTitleSnapshot: true },
      });
      if (unavailableDetailing) {
        planError(409, `The planned e-detailing material “${unavailableDetailing.assetTitleSnapshot}” is archived. Remove or replace it before continuing.`);
      }
    }
    const user = await tx.user.findFirst({ where: { tenantId: actor.tenantId, id: actor.sub, accountStatus: 'ACTIVE' } });
    if (!user) planError(403, 'An active account is required.');
    if (user.hrmsEmployeeId && !isHrmsActive(user.hrmsStatus)) planError(403, 'An active HRMS account is required.');
    const review = ['approve', 'reject', 'grant_revision', 'deny_revision'].includes(action);
    if (review) {
      if (!['manager', 'admin', 'super_admin'].includes(user.role)) planError(403, 'Reviewer access is required.');
      const decision = canDecide({ actorId: user.id, actorRole: user.role,
        submitterId: plan.repId, currentApproverId: plan.currentApproverId });
      if (!decision.ok) {
        if (decision.reason === 'self_approval') planError(403, 'You cannot review your own plan.');
        // Match DCR reporting authority, including plans submitted before a
        // reporting-line change. Operational/territory visibility alone is
        // insufficient: this checks active employment and full module access
        // against the current reporting tree inside the locked transaction.
        if (!await canReviewDescendant(actor.tenantId, user.id, plan.repId, 'tour_plan', tx)) {
          planError(403, 'This plan is assigned to another reviewer.');
        }
      }
    } else if (action !== 'approve_add_days' && plan.repId !== actor.sub) {
      planError(403, 'Only the plan owner can take this action.');
    }
    // Preserve the existing top-of-hierarchy submit behavior, but recheck the
    // real account in the transaction instead of trusting a stale JWT role.
    if (action === 'auto_approve' && (!['manager', 'admin', 'super_admin'].includes(user.role) || user.managerId)) {
      planError(409, 'The reporting hierarchy changed. Submit again to route the plan for approval.');
    }
    if (mutateBeforeSnapshot) await mutateBeforeSnapshot(tx, plan);
    const newApproval = action === 'approve' || action === 'auto_approve' || action === 'approve_add_days';
    const updated = await tx.tourPlan.update({ where: { id: plan.id }, data: {
      ...data, version: { increment: 1 },
      ...(['submit', 'request_revision'].includes(action) ? { currentApproverId: user.managerId } : {}),
      ...(newApproval ? { approvedRevision: { increment: 1 } } : {}),
    } });
    if (newApproval) {
      const [days, samplePlans, detailingPlans] = await Promise.all([
        tx.tourPlanDay.findMany({ where: { tenantId: plan.tenantId, tourPlanId: plan.id }, orderBy: { date: 'asc' } }),
        tx.samplePlan.findMany({
          where: { tenantId: plan.tenantId, tourPlanId: plan.id },
          select: { plannedDate: true, doctorId: true, productId: true, batchId: true, plannedQty: true, unitSnapshot: true },
          orderBy: [{ plannedDate: 'asc' }, { doctorId: 'asc' }, { productId: 'asc' }, { batchId: 'asc' }],
        }),
        tx.detailingPlan.findMany({
          where: { tenantId: plan.tenantId, tourPlanId: plan.id },
          select: {
            plannedDate: true, targetType: true, doctorId: true, chemistId: true,
            stockistId: true, farmId: true, assetId: true, assetVersion: true,
            assetTitleSnapshot: true, productNameSnapshot: true,
          },
          orderBy: [{ plannedDate: 'asc' }, { targetType: 'asc' }, { assetTitleSnapshot: 'asc' }],
        }),
      ]);
      const clientSelect = {
        id: true, name: true, latitude: true, longitude: true, geofenceRadiusMeters: true,
        orgUnit: { select: { id: true, name: true, type: true, parent: { select: { id: true, name: true, type: true } } } },
      } as const;
      const [doctors, chemists, stockists, farms] = await Promise.all([
        tx.doctor.findMany({ where: { tenantId: plan.tenantId, id: { in: days.flatMap(day => day.doctorIds) } }, select: clientSelect }),
        tx.chemist.findMany({ where: { tenantId: plan.tenantId, id: { in: days.flatMap(day => day.chemistIds) } }, select: clientSelect }),
        tx.stockist.findMany({ where: { tenantId: plan.tenantId, id: { in: days.flatMap(day => day.stockistIds) } }, select: clientSelect }),
        tx.farm.findMany({ where: { tenantId: plan.tenantId, id: { in: days.flatMap(day => day.farmIds) } }, select: clientSelect }),
      ]);
      const clientMaps = {
        doctor: new Map(doctors.map(row => [row.id, row])),
        chemist: new Map(chemists.map(row => [row.id, row])),
        stockist: new Map(stockists.map(row => [row.id, row])),
        farm: new Map(farms.map(row => [row.id, row])),
      };
      const frozenStops = (day: typeof days[number]) => ([
        ...day.doctorIds.map(id => ({ type: 'doctor' as const, id })),
        ...day.chemistIds.map(id => ({ type: 'chemist' as const, id })),
        ...day.stockistIds.map(id => ({ type: 'stockist' as const, id })),
        ...day.farmIds.map(id => ({ type: 'farm' as const, id })),
      ]).flatMap(({ type, id }) => {
        const row = clientMaps[type].get(id);
        if (!row) return [];
        const route = row.orgUnit?.type === 'zone' ? row.orgUnit
          : row.orgUnit?.type === 'area' ? row.orgUnit.parent : null;
        const area = row.orgUnit?.type === 'area' ? row.orgUnit : null;
        return [{ entityType: type, entityId: row.id, name: row.name, latitude: row.latitude,
          longitude: row.longitude, geofenceRadiusMeters: row.geofenceRadiusMeters ?? 300,
          orgRoute: route ? { id: route.id, name: route.name } : null,
          orgArea: area ? { id: area.id, name: area.name } : null }];
      });
      const snapshot = { protocolVersion: 3, days: days.map(day => ({
        date: day.date.toISOString().slice(0, 10), workType: day.workType,
        territoryId: day.territoryId, doctorIds: day.doctorIds, chemistIds: day.chemistIds,
        stockistIds: day.stockistIds, farmIds: day.farmIds, jointWithId: day.jointWithId,
        notes: day.notes,
        stops: frozenStops(day),
        samples: samplePlans.filter(sample => sample.plannedDate.toISOString().slice(0, 10) === day.date.toISOString().slice(0, 10))
          .map(sample => ({ doctorId: sample.doctorId, productId: sample.productId,
            batchId: sample.batchId, quantity: sample.plannedQty, unitSnapshot: sample.unitSnapshot ?? null })),
        detailings: detailingPlans
          .filter(detailing => detailing.plannedDate.toISOString().slice(0, 10) === day.date.toISOString().slice(0, 10))
          .flatMap(detailing => {
            const targetId = detailing.doctorId ?? detailing.chemistId ?? detailing.stockistId ?? detailing.farmId;
            return targetId ? [{ targetType: detailing.targetType, targetId,
              assetId: detailing.assetId, assetVersion: detailing.assetVersion,
              assetTitle: detailing.assetTitleSnapshot, productName: detailing.productNameSnapshot }] : [];
          }),
        // Route order is operational and can change without reopening a plan.
        // Estimated kilometres are intentionally NOT attendance/payroll evidence.
      })) };
      await tx.approvedTourPlanRevision.create({ data: {
        tenantId: plan.tenantId, tourPlanId: plan.id, repId: plan.repId, month: plan.month,
        revision: updated.approvedRevision, planVersion: updated.version,
        approvedById: user.id, approvedAt: updated.approvedAt!, snapshot, payloadHash: sourceHash(snapshot),
      } });
    }
    await tx.approvalStep.create({ data: {
      tenantId: plan.tenantId, entityType: 'tour_plan', entityId: plan.id,
      action: action === 'submit' ? 'submitted' : newApproval ? 'approved' : action === 'reject' ? 'rejected' : action,
      actorId: actor.sub, fromUserId: plan.currentApproverId, toUserId: updated.currentApproverId,
      comment: typeof data.approverComment === 'string' ? data.approverComment :
        typeof data.repRevisionNote === 'string' ? data.repRevisionNote : null,
    } });
    return updated;
  });
}
