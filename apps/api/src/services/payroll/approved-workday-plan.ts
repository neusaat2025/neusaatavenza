import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { dateOnly, sourceHash } from './source-contract.js';
import { clientGeofenceRadius } from '../client-geofence.js';

export const snapshotSchema = z.object({ protocolVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]), days: z.array(z.object({
  date: dateOnly, workType: z.enum(['field', 'office', 'meeting', 'training', 'travel', 'leave', 'holiday']),
  territoryId: z.string().nullable().optional(),
  doctorIds: z.array(z.string()).default([]),
  chemistIds: z.array(z.string()).default([]),
  stockistIds: z.array(z.string()).default([]),
  farmIds: z.array(z.string()).default([]),
  notes: z.string().nullable().optional(),
  stops: z.array(z.object({
    entityType: z.enum(['doctor', 'chemist', 'stockist', 'farm']), entityId: z.string(), name: z.string(),
    latitude: z.number().nullable(), longitude: z.number().nullable(), geofenceRadiusMeters: clientGeofenceRadius,
  })).optional(),
  detailings: z.array(z.object({
    targetType: z.enum(['doctor', 'chemist', 'stockist', 'farm']), targetId: z.string(),
    assetId: z.string(), assetVersion: z.number().int().positive(), assetTitle: z.string(),
    productName: z.string().nullable().optional(),
  })).default([]),
})) });

/** Current state gates NEW contributions, while older signed revisions survive. */
export async function approvedWorkdayPlan(tx: Prisma.TransactionClient, tenantId: string, repId: string, workDate: Date) {
  const key = workDate.toISOString().slice(0, 10);
  const month = key.slice(0, 7);
  // Prevent an approval/revision transition during this evidence calculation.
  await tx.$queryRaw`SELECT id FROM "TourPlan" WHERE "tenantId" = ${tenantId} AND "repId" = ${repId} AND month = ${month} FOR SHARE`;
  const plan = await tx.tourPlan.findFirst({ where: { tenantId, repId, month } });
  if (!plan) return { eligible: false as const, reason: 'approved_plan_required', planId: null };
  const state = { planId: plan.id, planVersion: plan.version, status: plan.status };
  if (plan.status !== 'approved') return { ...state, eligible: false as const, reason: 'plan_not_approved' };
  if (!plan.approvedRevision) return { ...state, eligible: false as const, reason: 'approved_plan_revision_required' };
  const revision = await tx.approvedTourPlanRevision.findUnique({ where: {
    tenantId_tourPlanId_revision: { tenantId, tourPlanId: plan.id, revision: plan.approvedRevision },
  } });
  if (!revision || revision.repId !== repId || revision.month !== month) return { ...state, eligible: false as const, reason: 'approved_plan_revision_required' };
  const parsed = snapshotSchema.safeParse(revision.snapshot);
  if (!parsed.success || sourceHash(revision.snapshot) !== revision.payloadHash) {
    return { ...state, eligible: false as const, reason: 'approved_plan_snapshot_invalid' };
  }
  const days = parsed.data.days.filter(day => day.date === key);
  if (days.length !== 1) return { ...state, eligible: false as const, reason: 'approved_workday_required' };
  const day = days[0]!;
  if (day.workType === 'leave' || day.workType === 'holiday') return { ...state, eligible: false as const,
    reason: 'hrms_leave_holiday_day', approvedRevisionId: revision.id, approvedRevision: revision.revision,
    payloadHash: revision.payloadHash, workType: day.workType, snapshotDay: day };
  return { ...state, eligible: true as const, reason: null,
    approvedRevisionId: revision.id, approvedRevision: revision.revision, payloadHash: revision.payloadHash,
    approvedById: revision.approvedById ?? null, approvedAt: revision.approvedAt?.toISOString() ?? null,
    workType: day.workType, date: key, snapshotDay: day };
}
