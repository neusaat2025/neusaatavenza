import { z } from 'zod';
import { prisma } from '../../db.js';
import { isHrmsActive } from '../hrms-org.js';
import { approvedWorkdayPlan } from './approved-workday-plan.js';
import { activityConfirmation, closedWorkday, segmentEvidenceHash, verifiedWorkCheckin } from './workday-activity.js';
import { sourceHash } from './source-contract.js';
import { fieldAttendanceOn } from '../hr/field-policy.js';

export const confirmationInput = z.object({
  clientMutationId: z.string().uuid(), approvedRevisionId: z.string().min(1).max(100),
  segmentHash: z.string().regex(/^[a-f0-9]{64}$/),
  confirmed: z.literal(true), summary: z.string().trim().min(5).max(1000),
}).strict();
function fail(statusCode: number, message: string): never { throw Object.assign(new Error(message), { statusCode }); }

/** Explicit employee confirmation is evidence only, never an attendance override. */
export async function confirmWorkActivity(tenantId: string, userId: string, sessionId: string, input: z.infer<typeof confirmationInput>) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "FieldDaySession" WHERE id = ${sessionId} AND "tenantId" = ${tenantId} AND "mrId" = ${userId} FOR UPDATE`;
    const day = await tx.fieldDaySession.findFirst({ where: { id: sessionId, tenantId, mrId: userId },
      include: { segments: { orderBy: { sequence: 'asc' } }, events: { where: { type: { in: ['start', 'resume', 'payroll_activity_confirmed'] } } } } });
    if (!day) fail(404, 'Workday not found.');
    const user = await tx.user.findFirst({ where: { tenantId, id: userId, accountStatus: 'ACTIVE' } });
    if (!user || (user.hrmsEmployeeId && !isHrmsActive(user.hrmsStatus))) fail(403, 'An active account is required.');
    const enrollment = await tx.hrmsPayrollEnrollment.findFirst({ where: { tenantId, repId: userId,
      effectiveFrom: { lte: day.workDate }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: day.workDate } }] }, include: { connection: true } });
    const native = !enrollment && await fieldAttendanceOn(tx, tenantId, day.workDate);
    if (!enrollment && !native) fail(409, 'Field attendance is not on for this workday.');
    const automatic = native || (enrollment?.connection?.attendancePolicyFrom && enrollment.connection.attendancePolicyFrom <= day.workDate);
    const payload = { protocolVersion: 1, approvedRevisionId: input.approvedRevisionId,
      ...(automatic ? { attendancePolicyVersion: 1, sessionIdentityHash: sourceHash(day.segments.map(s => ({ id: s.id, startedAt: s.startedAt }))) } : {}),
      segmentHash: input.segmentHash, confirmedById: userId, summary: input.summary };
    const existing = await tx.fieldDayEvent.findUnique({ where: { sessionId_clientMutationId: { sessionId, clientMutationId: input.clientMutationId } } });
    if (existing) {
      if (existing.type !== 'payroll_activity_confirmed' || sourceHash(existing.payload) !== sourceHash(payload)) fail(409, 'This submission key was already used with different evidence.');
      return { id: existing.id, confirmedAt: existing.occurredAt, postingEnabled: false };
    }
    const plan = await approvedWorkdayPlan(tx, tenantId, userId, day.workDate);
    if (!plan.eligible || plan.approvedRevisionId !== input.approvedRevisionId || plan.workType === 'field') {
      fail(409, 'An approved Admin Activity, Meeting, Training or Travel day is required. Refresh the report.');
    }
    if (automatic ? day.segments.length === 0 : (!closedWorkday(day) || !verifiedWorkCheckin(day))) fail(409, 'Record your work session before confirming this activity.');
    if (segmentEvidenceHash(day) !== input.segmentHash) fail(409, 'Your check-in sessions changed. Refresh the report before confirming.');
    const previous = activityConfirmation(day, input.approvedRevisionId);
    if (previous) {
      if (sourceHash(previous.payload) !== sourceHash(payload)) fail(409, 'This activity is already confirmed. Its recorded confirmation cannot be overwritten.');
      return { id: previous.id, confirmedAt: previous.occurredAt, postingEnabled: false };
    }
    const event = await tx.fieldDayEvent.create({ data: { sessionId, type: 'payroll_activity_confirmed',
      clientMutationId: input.clientMutationId, occurredAt: new Date(), trusted: true, payload } });
    return { id: event.id, confirmedAt: event.occurredAt, postingEnabled: false };
  });
}
