import type { Prisma, VerifiedWorkday } from '@prisma/client';
import { prisma } from '../../db.js';
import { sourceHash } from './source-contract.js';
import { recordPayrollNotification } from './notifications.js';
import { releaseApprovedWorkday } from './workday-outbox.js';
import { permissionFor } from '../../routes/rbac.js';

const openStatuses = ['pending', 'returned'] as const;

function istDate(value: Date) {
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }).format(value);
}

async function activeReviewer(tx: Prisma.TransactionClient, day: VerifiedWorkday) {
  const rep = await tx.user.findFirst({ where: { id: day.repId, tenantId: day.tenantId },
    select: { name: true, managerId: true } });
  const visited = new Set<string>([day.repId]);
  let managerId = rep?.managerId ?? null;
  for (let depth = 0; managerId && depth < 50; depth += 1) {
    if (visited.has(managerId)) break;
    visited.add(managerId);
    const manager = await tx.user.findFirst({ where: { id: managerId, tenantId: day.tenantId },
      select: { id: true, name: true, role: true, managerId: true, accountStatus: true, hrmsEmployeeId: true, hrmsStatus: true } });
    if (!manager) break;
    const active = manager.accountStatus === 'ACTIVE' && (!manager.hrmsEmployeeId || manager.hrmsStatus === 'active');
    if (active && manager.id !== day.repId && await permissionFor(day.tenantId, manager.role, 'travel_attendance') !== 'none') {
      return { id: manager.id, name: manager.name, repName: rep?.name ?? 'Employee' };
    }
    managerId = manager.managerId;
  }
  const fallbacks = await tx.user.findMany({ where: { tenantId: day.tenantId, role: { in: ['super_admin', 'admin'] },
    id: { not: day.repId },
    accountStatus: 'ACTIVE', OR: [{ hrmsEmployeeId: null }, { hrmsStatus: 'active' }] },
    orderBy: [{ role: 'asc' }, { createdAt: 'asc' }], select: { id: true, name: true, role: true } });
  for (const fallback of fallbacks) {
    if (await permissionFor(day.tenantId, fallback.role, 'travel_attendance') === 'full') {
      return { id: fallback.id, name: fallback.name, repName: rep?.name ?? 'Employee' };
    }
  }
  return null;
}

async function supersedeReviews(tx: Prisma.TransactionClient, day: VerifiedWorkday, comment: string, preserveDecisions = false) {
  const stale = await tx.workdayAttendanceReview.findMany({ where: { tenantId: day.tenantId,
    sessionId: day.sessionId, verifiedWorkdayId: { not: day.id }, status: { in: [...openStatuses] } }, select: { id: true, status: true } });
  if (!stale.length) return;
  const ids = stale.map(item => item.id);
  const now = new Date();
  const undecided = preserveDecisions ? stale.filter(item => item.status === 'pending').map(item => item.id) : ids;
  if (undecided.length) await tx.workdayAttendanceReview.updateMany({ where: { id: { in: undecided }, ...(preserveDecisions ? { status: 'pending' } : {}) }, data: { status: 'superseded',
    currentReviewerId: null, decidedAt: now, decisionComment: comment } });
  await tx.notification.updateMany({ where: { tenantId: day.tenantId, sourceType: 'payroll',
    sourceEntityId: { in: ids }, readAt: null }, data: { readAt: now, pushRequired: false, pushStatus: 'cancelled' } });
  await tx.alert.updateMany({ where: { tenantId: day.tenantId, entityId: { in: ids }, isRead: false }, data: { isRead: true } });
  await tx.payrollNotificationEvent.updateMany({ where: { tenantId: day.tenantId, entityId: { in: ids }, deliveredAt: null },
    data: { deliveredAt: now, lastError: 'attendance_review_superseded' } });
}

/** Ensure exactly one review belongs to an immutable evidence revision. */
export async function ensureAttendanceReview(tx: Prisma.TransactionClient, day: VerifiedWorkday) {
  if ((day.calculation as { attendanceDecision?: unknown }).attendanceDecision) {
    // DCR/compliance retain their own decisions; a telemetry revision never creates another task.
    await supersedeReviews(tx, day, 'Attendance now follows approved work; technical issues are operational alerts.', true);
    return null;
  }
  if (day.attendanceStatus === 'eligible') {
    await supersedeReviews(tx, day, 'A newer evidence revision is eligible.');
    return null;
  }
  const existing = await tx.workdayAttendanceReview.findUnique({ where: { verifiedWorkdayId: day.id } });
  if (existing) return existing;
  await supersedeReviews(tx, day, 'Superseded by a newer evidence revision.');
  const reviewer = await activeReviewer(tx, day);
  const review = await tx.workdayAttendanceReview.create({ data: { tenantId: day.tenantId, verifiedWorkdayId: day.id,
    sessionId: day.sessionId, repId: day.repId, currentReviewerId: reviewer?.id ?? null, reasonCodes: day.reasons } });
  if (reviewer) {
    const eventId = sourceHash({ type: 'workday_attendance_review_requested', reviewId: review.id, userId: reviewer.id });
    await recordPayrollNotification(tx, { id: eventId, tenantId: day.tenantId, userId: reviewer.id,
      type: 'workday_attendance_review_requested', entityId: review.id, adminOnly: false,
      title: 'Attendance evidence needs review',
      body: `${reviewer.repName} · ${istDate(day.workDate)} · ${day.reasons.length} item${day.reasons.length === 1 ? '' : 's'} need a decision`,
      deepLink: `/travel-attendance?workday=${encodeURIComponent(day.id)}&review=${encodeURIComponent(review.id)}` });
  }
  return review;
}

export type AttendanceReviewAction = 'approve' | 'return' | 'reject';

/** Lock and decide one review. Retries with the same mutation ID are harmless. */
export async function decideAttendanceReview(input: { tenantId: string; reviewId: string; actorId: string;
  action: AttendanceReviewAction; comment: string; mutationId: string }) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "WorkdayAttendanceReview" WHERE id = ${input.reviewId} AND "tenantId" = ${input.tenantId} FOR UPDATE`;
    const review = await tx.workdayAttendanceReview.findFirst({ where: { id: input.reviewId, tenantId: input.tenantId },
      include: { workday: true } });
    if (!review) throw Object.assign(new Error('Attendance review not found'), { statusCode: 404 });
    const latest = await tx.verifiedWorkday.findFirst({ where: { tenantId: input.tenantId, sessionId: review.sessionId }, orderBy: { revision: 'desc' } });
    if ((latest?.calculation as { attendanceDecision?: unknown } | null)?.attendanceDecision)
      throw Object.assign(new Error('Attendance now follows the DCR/work activity. Refresh to see its current status.'), { statusCode: 409 });
    if (review.decisionMutationId === input.mutationId) return review;
    if (review.status !== 'pending') throw Object.assign(new Error('This attendance review has already been decided.'), { statusCode: 409 });
    if (review.repId === input.actorId) throw Object.assign(new Error('You cannot review your own attendance.'), {
      statusCode: 403, code: 'SELF_REVIEW_FORBIDDEN' });
    if (review.currentReviewerId !== input.actorId) throw Object.assign(new Error('This attendance review is assigned to another reviewer.'), {
      statusCode: 403, code: 'REVIEW_NOT_ASSIGNED' });
    const now = new Date();
    const status = input.action === 'approve' ? 'approved' : input.action === 'return' ? 'returned' : 'rejected';
    const updated = await tx.workdayAttendanceReview.update({ where: { id: review.id }, data: { status,
      decisionComment: input.comment, decidedById: input.actorId, decidedAt: now,
      decisionMutationId: input.mutationId, currentReviewerId: null } });
    await tx.auditLog.create({ data: { tenantId: input.tenantId, userId: input.actorId,
      action: `attendance_review_${input.action}`, entityType: 'verified_workday', entityId: review.verifiedWorkdayId,
      diff: { reviewId: review.id, evidenceHash: review.workday.evidenceHash, comment: input.comment } } });
    await tx.notification.updateMany({ where: { tenantId: input.tenantId, userId: input.actorId,
      sourceType: 'payroll', sourceEntityId: review.id, readAt: null }, data: { readAt: now } });
    await tx.alert.updateMany({ where: { tenantId: input.tenantId, userId: input.actorId,
      entityId: review.id, isRead: false }, data: { isRead: true } });
    if (input.action === 'approve') await releaseApprovedWorkday(tx, review.workday);
    const eventId = sourceHash({ type: `workday_attendance_review_${status}`, reviewId: review.id, userId: review.repId });
    await recordPayrollNotification(tx, { id: eventId, tenantId: input.tenantId, userId: review.repId,
      type: `workday_attendance_review_${status}`, entityId: review.id, adminOnly: false,
      title: input.action === 'approve' ? 'Attendance evidence reviewed' : input.action === 'return' ? 'Attendance evidence returned' : 'Attendance evidence rejected',
      body: `${istDate(review.workday.workDate)} · ${input.comment}`,
      deepLink: `/travel-attendance?workday=${encodeURIComponent(review.workday.id)}&review=${encodeURIComponent(review.id)}` });
    return updated;
  });
}

export async function reassignAttendanceReview(input: { tenantId: string; reviewId: string; actorId: string;
  reviewerId: string; reason: string; expectedUpdatedAt: Date }) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "WorkdayAttendanceReview" WHERE id = ${input.reviewId} AND "tenantId" = ${input.tenantId} FOR UPDATE`;
    const review = await tx.workdayAttendanceReview.findFirst({ where: { id: input.reviewId, tenantId: input.tenantId },
      include: { workday: true } });
    if (!review) throw Object.assign(new Error('Attendance review not found'), { statusCode: 404 });
    if (review.status !== 'pending') throw Object.assign(new Error('Only a pending review can be reassigned.'), {
      statusCode: 409, code: 'REVIEW_ALREADY_DECIDED' });
    if (+review.updatedAt !== +input.expectedUpdatedAt) throw Object.assign(new Error('This review changed. Refresh before reassigning it.'), {
      statusCode: 409, code: 'REVIEW_VERSION_CONFLICT' });
    if (review.repId === input.reviewerId) throw Object.assign(new Error('An employee cannot review their own attendance.'), {
      statusCode: 400, code: 'SELF_REVIEW_FORBIDDEN' });
    const target = await tx.user.findFirst({ where: { id: input.reviewerId, tenantId: input.tenantId,
      accountStatus: 'ACTIVE', OR: [{ hrmsEmployeeId: null }, { hrmsStatus: 'active' }] },
      select: { id: true, name: true, role: true } });
    if (!target || await permissionFor(input.tenantId, target.role, 'travel_attendance') === 'none') {
      throw Object.assign(new Error('Choose an active reviewer with Travel & Attendance access.'), {
        statusCode: 400, code: 'REVIEWER_INELIGIBLE' });
    }
    const now = new Date();
    const updated = await tx.workdayAttendanceReview.update({ where: { id: review.id },
      data: { currentReviewerId: target.id } });
    await tx.notification.updateMany({ where: { tenantId: input.tenantId, sourceType: 'payroll',
      sourceEntityId: review.id, readAt: null }, data: { readAt: now, pushRequired: false, pushStatus: 'cancelled' } });
    await tx.auditLog.create({ data: { tenantId: input.tenantId, userId: input.actorId,
      action: 'attendance_review_reassigned', entityType: 'verified_workday', entityId: review.verifiedWorkdayId,
      diff: { reviewId: review.id, fromReviewerId: review.currentReviewerId, toReviewerId: target.id, reason: input.reason } } });
    const rep = await tx.user.findFirst({ where: { id: review.repId, tenantId: input.tenantId }, select: { name: true } });
    await recordPayrollNotification(tx, { id: sourceHash({ type: 'workday_attendance_review_reassigned', reviewId: review.id,
      reviewerId: target.id, updatedAt: updated.updatedAt }), tenantId: input.tenantId, userId: target.id,
      type: 'workday_attendance_review_requested', entityId: review.id, adminOnly: false,
      title: 'Attendance evidence assigned to you',
      body: `${rep?.name ?? 'Employee'} · ${istDate(review.workday.workDate)} · ${input.reason}`,
      deepLink: `/travel-attendance?workday=${encodeURIComponent(review.workday.id)}&review=${encodeURIComponent(review.id)}` });
    return updated;
  });
}

/** Repair legacy or stale assignments in bounded batches. Safe across API replicas. */
export async function repairAttendanceReviewAssignments(limit = 100) {
  const candidates = await prisma.workdayAttendanceReview.findMany({ where: { status: 'pending' },
    include: { workday: true }, orderBy: { updatedAt: 'asc' }, take: limit });
  let repaired = 0;
  for (const candidate of candidates) {
    let valid = false;
    if (candidate.currentReviewerId && candidate.currentReviewerId !== candidate.repId) {
      const current = await prisma.user.findFirst({ where: { id: candidate.currentReviewerId, tenantId: candidate.tenantId },
        select: { role: true, accountStatus: true, hrmsEmployeeId: true, hrmsStatus: true } });
      valid = !!current && current.accountStatus === 'ACTIVE' && (!current.hrmsEmployeeId || current.hrmsStatus === 'active') &&
        await permissionFor(candidate.tenantId, current.role, 'travel_attendance') !== 'none';
    }
    if (valid) continue;
    const changed = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "WorkdayAttendanceReview" WHERE id = ${candidate.id} FOR UPDATE`;
      const fresh = await tx.workdayAttendanceReview.findUnique({ where: { id: candidate.id }, include: { workday: true } });
      if (!fresh || fresh.status !== 'pending' || fresh.updatedAt > candidate.updatedAt) return false;
      const reviewer = await activeReviewer(tx, fresh.workday);
      if (!reviewer || reviewer.id === fresh.repId) return false;
      const updated = await tx.workdayAttendanceReview.update({ where: { id: fresh.id }, data: { currentReviewerId: reviewer.id } });
      const now = new Date();
      await tx.notification.updateMany({ where: { tenantId: fresh.tenantId, sourceType: 'payroll',
        sourceEntityId: fresh.id, readAt: null }, data: { readAt: now, pushRequired: false, pushStatus: 'cancelled' } });
      await tx.auditLog.create({ data: { tenantId: fresh.tenantId, userId: null,
        action: 'attendance_review_assignment_repaired', entityType: 'verified_workday', entityId: fresh.verifiedWorkdayId,
        diff: { reviewId: fresh.id, fromReviewerId: fresh.currentReviewerId, toReviewerId: reviewer.id } } });
      await recordPayrollNotification(tx, { id: sourceHash({ type: 'workday_attendance_review_assignment_repaired',
        reviewId: fresh.id, reviewerId: reviewer.id, updatedAt: updated.updatedAt }), tenantId: fresh.tenantId,
        userId: reviewer.id, type: 'workday_attendance_review_requested', entityId: fresh.id, adminOnly: false,
        title: 'Attendance evidence assigned to you',
        body: `${reviewer.repName} · ${istDate(fresh.workday.workDate)} · review required`,
        deepLink: `/travel-attendance?workday=${encodeURIComponent(fresh.workday.id)}&review=${encodeURIComponent(fresh.id)}` });
      return true;
    });
    if (changed) repaired += 1;
  }
  return repaired;
}
