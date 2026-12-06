import { beforeEach, describe, expect, it, vi } from 'vitest';

const { db } = vi.hoisted(() => ({
  db: {
    verifiedWorkday: { findMany: vi.fn() },
    visitIntegrity: { findMany: vi.fn() },
    auditLog: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
  } as any,
}));

vi.mock('../../db.js', () => ({ prisma: db }));

const { attendanceReviewHistories } = await import('./attendance-review-history.js');

beforeEach(() => {
  vi.clearAllMocks();
  db.visitIntegrity.findMany.mockResolvedValue([]);
});

describe('attendance review history', () => {
  it('keeps prior revision decisions and reviewer hand-offs visible', async () => {
    db.verifiedWorkday.findMany.mockResolvedValue([
      {
        id: 'day-1', sessionId: 'session-1', revision: 1,
        calculation: { visitEvidence: { excluded: [{ visitId: 'visit-1' }] } },
        createdAt: new Date('2026-10-12T04:00:00Z'),
        attendanceReview: {
          id: 'review-1', status: 'approved', currentReviewerId: null,
          decisionComment: 'Route and visit evidence verified.',
          decidedById: 'manager-1', decidedAt: new Date('2026-10-12T05:00:00Z'),
          createdAt: new Date('2026-10-12T04:00:00Z'),
        },
      },
      {
        id: 'day-2', sessionId: 'session-1', revision: 2,
        calculation: { visitEvidence: { qualified: [{ visitId: 'visit-1' }] } },
        createdAt: new Date('2026-10-12T06:00:00Z'),
        attendanceReview: {
          id: 'review-2', status: 'pending', currentReviewerId: 'admin-1',
          decisionComment: null, decidedById: null, decidedAt: null,
          createdAt: new Date('2026-10-12T06:00:00Z'),
        },
      },
    ]);
    db.auditLog.findMany.mockResolvedValue([
      {
        id: 'audit-1', entityId: 'day-2', userId: 'admin-2',
        action: 'attendance_review_reassigned',
        diff: {
          reviewId: 'review-2', fromReviewerId: 'manager-2',
          toReviewerId: 'admin-1', reason: 'Forwarded to the available reviewer.',
        },
        createdAt: new Date('2026-10-12T06:30:00Z'),
      },
    ]);
    db.visitIntegrity.findMany.mockResolvedValue([
      {
        id: 'integrity-1', visitId: 'visit-1', clearedBy: 'manager-1',
        clearedAt: new Date('2026-10-12T04:30:00Z'),
        clearReason: 'GPS evidence and client location verified.',
      },
    ]);
    db.user.findMany.mockResolvedValue([
      { id: 'manager-1', name: 'Immediate Manager' },
      { id: 'manager-2', name: 'Previous Reviewer' },
      { id: 'admin-1', name: 'Kavi K' },
      { id: 'admin-2', name: 'Routing Admin' },
    ]);

    const histories = await attendanceReviewHistories('tenant-1', ['session-1']);

    expect(histories.get('session-1')).toEqual([
      expect.objectContaining({ revision: 1, action: 'assigned', toReviewerName: 'Immediate Manager' }),
      expect.objectContaining({ revision: 1, action: 'integrity_cleared', actorName: 'Immediate Manager',
        comment: 'GPS evidence and client location verified.' }),
      expect.objectContaining({ revision: 1, action: 'approved', actorName: 'Immediate Manager',
        comment: 'Route and visit evidence verified.' }),
      expect.objectContaining({ revision: 2, action: 'assigned', toReviewerName: 'Previous Reviewer' }),
      expect.objectContaining({ revision: 2, action: 'reassigned', actorName: 'Routing Admin',
        fromReviewerName: 'Previous Reviewer', toReviewerName: 'Kavi K',
        comment: 'Forwarded to the available reviewer.' }),
    ]);
  });

  it('does not query the database when no sessions are requested', async () => {
    await expect(attendanceReviewHistories('tenant-1', [])).resolves.toEqual(new Map());
    expect(db.verifiedWorkday.findMany).not.toHaveBeenCalled();
  });
});
