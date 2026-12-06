import { prisma } from '../../db.js';

export type AttendanceReviewTimelineEntry = {
  id: string;
  revision: number;
  action: 'assigned' | 'reassigned' | 'approved' | 'returned' | 'rejected' | 'superseded' | 'integrity_cleared';
  actorId: string | null;
  actorName: string | null;
  fromReviewerId: string | null;
  fromReviewerName: string | null;
  toReviewerId: string | null;
  toReviewerName: string | null;
  comment: string | null;
  occurredAt: string;
};

type AuditDiff = {
  reviewId?: string;
  fromReviewerId?: string | null;
  toReviewerId?: string | null;
  reason?: string;
};

function asDiff(value: unknown): AuditDiff {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  return {
    reviewId: typeof raw.reviewId === 'string' ? raw.reviewId : undefined,
    fromReviewerId: typeof raw.fromReviewerId === 'string' ? raw.fromReviewerId : null,
    toReviewerId: typeof raw.toReviewerId === 'string' ? raw.toReviewerId : null,
    reason: typeof raw.reason === 'string' ? raw.reason : undefined,
  };
}

function visitIds(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  const evidence = (value as { visitEvidence?: unknown }).visitEvidence;
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return [];
  const raw = evidence as { qualified?: unknown; excluded?: unknown };
  return [...(Array.isArray(raw.qualified) ? raw.qualified : []),
    ...(Array.isArray(raw.excluded) ? raw.excluded : [])]
    .map(item => item && typeof item === 'object' && !Array.isArray(item)
      ? (item as { visitId?: unknown }).visitId : null)
    .filter((id): id is string => typeof id === 'string');
}

/**
 * Reconstruct the visible attendance-review history for each field-day
 * session. Reviews belong to immutable evidence revisions, so looking only at
 * the latest revision hides the manager decision that produced it. Decision
 * rows and reassignment audit events are both retained and returned here.
 */
export async function attendanceReviewHistories(
  tenantId: string,
  sessionIds: string[],
): Promise<Map<string, AttendanceReviewTimelineEntry[]>> {
  const uniqueSessions = [...new Set(sessionIds.filter(Boolean))];
  if (!uniqueSessions.length) return new Map();

  const workdays = await prisma.verifiedWorkday.findMany({
    where: { tenantId, sessionId: { in: uniqueSessions } },
    orderBy: [{ sessionId: 'asc' }, { revision: 'asc' }],
    select: {
      id: true,
      sessionId: true,
      revision: true,
      calculation: true,
      createdAt: true,
      attendanceReview: {
        select: {
          id: true,
          status: true,
          currentReviewerId: true,
          decisionComment: true,
          decidedById: true,
          decidedAt: true,
          createdAt: true,
        },
      },
    },
  });
  const workdayIds = workdays.map((item) => item.id);
  const referencedVisitIds = [...new Set(workdays.flatMap(item => visitIds(item.calculation)))];
  const [audits, integrityDecisions] = await Promise.all([
    workdayIds.length ? prisma.auditLog.findMany({
        where: {
          tenantId,
          entityType: 'verified_workday',
          entityId: { in: workdayIds },
          action: {
            in: [
              'attendance_review_reassigned',
              'attendance_review_assignment_repaired',
            ],
          },
        },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          entityId: true,
          userId: true,
          action: true,
          diff: true,
          createdAt: true,
        },
      }) : [],
    referencedVisitIds.length ? prisma.visitIntegrity.findMany({
      where: { tenantId, visitId: { in: referencedVisitIds }, clearedAt: { not: null } },
      select: { id: true, visitId: true, clearedBy: true, clearedAt: true, clearReason: true },
    }) : [],
  ]);

  const auditsByReview = new Map<string, typeof audits>();
  for (const audit of audits) {
    const reviewId = asDiff(audit.diff).reviewId;
    if (!reviewId) continue;
    auditsByReview.set(reviewId, [
      ...(auditsByReview.get(reviewId) ?? []),
      audit,
    ]);
  }
  const userIds = new Set<string>();
  for (const workday of workdays) {
    const review = workday.attendanceReview;
    if (!review) continue;
    const reviewAudits = auditsByReview.get(review.id) ?? [];
    const firstDiff = reviewAudits.length ? asDiff(reviewAudits[0]!.diff) : null;
    const initialReviewerId = reviewAudits.length
      ? firstDiff?.fromReviewerId ?? null
      : review.decidedById ?? review.currentReviewerId;
    if (initialReviewerId) userIds.add(initialReviewerId);
    if (review.decidedById) userIds.add(review.decidedById);
    if (review.currentReviewerId) userIds.add(review.currentReviewerId);
  }

  for (const audit of audits) {
    if (audit.userId) userIds.add(audit.userId);
    const diff = asDiff(audit.diff);
    if (diff.fromReviewerId) userIds.add(diff.fromReviewerId);
    if (diff.toReviewerId) userIds.add(diff.toReviewerId);
  }
  for (const decision of integrityDecisions) {
    if (decision.clearedBy) userIds.add(decision.clearedBy);
  }
  const users = userIds.size
    ? await prisma.user.findMany({
        where: { tenantId, id: { in: [...userIds] } },
        select: { id: true, name: true },
      })
    : [];
  const names = new Map(users.map((user) => [user.id, user.name]));
  const result = new Map<string, AttendanceReviewTimelineEntry[]>();

  function add(sessionId: string, entry: AttendanceReviewTimelineEntry) {
    result.set(sessionId, [...(result.get(sessionId) ?? []), entry]);
  }

  for (const workday of workdays) {
    const review = workday.attendanceReview;
    if (!review) continue;
    const reviewAudits = auditsByReview.get(review.id) ?? [];
    const firstDiff = reviewAudits.length ? asDiff(reviewAudits[0]!.diff) : null;
    const initialReviewerId = reviewAudits.length
      ? firstDiff?.fromReviewerId ?? null
      : review.decidedById ?? review.currentReviewerId;
    add(workday.sessionId, {
      id: `${review.id}:assigned`,
      revision: workday.revision,
      action: 'assigned',
      actorId: null,
      actorName: null,
      fromReviewerId: null,
      fromReviewerName: null,
      toReviewerId: initialReviewerId,
      toReviewerName: initialReviewerId
        ? names.get(initialReviewerId) ?? 'Reviewer'
        : null,
      comment: null,
      occurredAt: review.createdAt.toISOString(),
    });

    for (const audit of reviewAudits) {
      const diff = asDiff(audit.diff);
      add(workday.sessionId, {
        id: audit.id,
        revision: workday.revision,
        action: 'reassigned',
        actorId: audit.userId,
        actorName: audit.userId ? names.get(audit.userId) ?? 'Administrator' : 'System',
        fromReviewerId: diff.fromReviewerId ?? null,
        fromReviewerName: diff.fromReviewerId
          ? names.get(diff.fromReviewerId) ?? 'Reviewer'
          : null,
        toReviewerId: diff.toReviewerId ?? null,
        toReviewerName: diff.toReviewerId
          ? names.get(diff.toReviewerId) ?? 'Reviewer'
          : null,
        comment: diff.reason ??
          (audit.action === 'attendance_review_assignment_repaired'
            ? 'Assignment repaired automatically.'
            : null),
        occurredAt: audit.createdAt.toISOString(),
      });
    }

    if (review.decidedAt &&
        ['approved', 'returned', 'rejected', 'superseded'].includes(review.status)) {
      add(workday.sessionId, {
        id: `${review.id}:decision`,
        revision: workday.revision,
        action: review.status as AttendanceReviewTimelineEntry['action'],
        actorId: review.decidedById,
        actorName: review.decidedById
          ? names.get(review.decidedById) ?? 'Reviewer'
          : 'System',
        fromReviewerId: null,
        fromReviewerName: null,
        toReviewerId: null,
        toReviewerName: null,
        comment: review.decisionComment,
        occurredAt: review.decidedAt.toISOString(),
      });
    }
  }

  for (const decision of integrityDecisions) {
    if (!decision.clearedAt) continue;
    const related = workdays.filter(workday => visitIds(workday.calculation).includes(decision.visitId));
    const sessions = [...new Set(related.map(workday => workday.sessionId))];
    for (const sessionId of sessions) {
      const revisions = related.filter(workday => workday.sessionId === sessionId)
        .sort((a, b) => a.revision - b.revision);
      const currentAtDecision = revisions.filter(workday => workday.createdAt <= decision.clearedAt!)
        .at(-1) ?? revisions[0];
      if (!currentAtDecision) continue;
      add(sessionId, {
        id: `${decision.id}:integrity-cleared:${sessionId}`,
        revision: currentAtDecision.revision,
        action: 'integrity_cleared',
        actorId: decision.clearedBy,
        actorName: decision.clearedBy
          ? names.get(decision.clearedBy) ?? 'Reviewer'
          : 'System',
        fromReviewerId: null,
        fromReviewerName: null,
        toReviewerId: null,
        toReviewerName: null,
        comment: decision.clearReason,
        occurredAt: decision.clearedAt.toISOString(),
      });
    }
  }

  for (const [sessionId, entries] of result) {
    entries.sort((a, b) =>
      a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id));
    result.set(sessionId, entries);
  }
  return result;
}
