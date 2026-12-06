// Strike engine — issues strikes for unusual patterns and locks accounts at threshold.
// Vocabulary policy: NEVER use "fraud/cheat/fake/caught" in user-visible strings.
// Use: "flagged" / "unusual pattern" / "under review" / "restricted".

import { prisma } from '../db.js';
import { enqueueAudit } from '../queues.js';
import { appendNotification } from '../routes/notifications.js';
import { resolveComplianceReviewChain } from './account-access.service.js';
import { isFeatureEnabled } from './entitlements/entitlements.service.js';

const STRIKE_DECAY_DAYS = 90;
const CLEAN_RESET_DAYS = 30;
/** Each company sets its own limit (Settings > Review flow). New companies start with 5. */
export const DEFAULT_STRIKE_LIMIT = 5;
export const MAX_STRIKE_LIMIT = 20;

/** Used by the next strike. Changing it never locks or unlocks anybody on its own. */
export async function strikeLimitFor(tenantId: string): Promise<number> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { strikeLimit: true } });
  return tenant?.strikeLimit ?? DEFAULT_STRIKE_LIMIT;
}

export type StrikeReason =
  | 'HIGH_INTEGRITY_SCORE'
  | 'REPEATED_MEDIUM_SCORES'
  | 'MOCK_LOCATION_SUSPECTED'
  | 'LOCATION_VARIANCE_HIGH'
  | 'WEEKLY_PATTERN_FLAGGED'
  | 'MANUAL_ADMIN';

export interface IssueStrikeInput {
  tenantId: string;
  userId: string;
  reason: StrikeReason;
  fraudScore?: number;
  visitId?: string;
  issuedBy?: string;
}

function nextCaseId(year: number, counter: number): string {
  return `PR-${year}-${String(counter).padStart(6, '0')}`;
}

async function allocateCaseId(tenantId: string): Promise<string> {
  const year = new Date().getUTCFullYear();
  const row = await prisma.$transaction(async (tx) => {
    const existing = await tx.caseSequence.findUnique({ where: { tenantId } });
    if (!existing || existing.year !== year) {
      return tx.caseSequence.upsert({
        where: { tenantId },
        update: { year, counter: 1 },
        create: { tenantId, year, counter: 1 },
      });
    }
    return tx.caseSequence.update({
      where: { tenantId },
      data: { counter: { increment: 1 } },
    });
  });
  // A WhatsApp "UNLOCK <number>" can create a case with any number. Skip numbers
  // already taken, or somebody could stop the next account from being locked.
  let { counter } = row;
  while (await prisma.unlockRequest.findUnique({
    where: { tenantId_caseId: { tenantId, caseId: nextCaseId(row.year, counter) } }, select: { id: true },
  })) {
    ({ counter } = await prisma.caseSequence.update({ where: { tenantId }, data: { counter: { increment: 1 } } }));
  }
  return nextCaseId(row.year, counter);
}

export class StrikeEngine {
  /** Expire stale strikes for a user (older than 90d). */
  static async decayStrikes(tenantId: string, userId: string) {
    const cutoff = new Date(Date.now() - STRIKE_DECAY_DAYS * 86400000);
    await prisma.strike.updateMany({
      where: { tenantId, userId, isExpired: false, issuedAt: { lt: cutoff } },
      data: { isExpired: true },
    });
  }

  /** Count active (not expired) strikes for a user. */
  static async activeStrikeCount(tenantId: string, userId: string): Promise<number> {
    await this.decayStrikes(tenantId, userId);
    return prisma.strike.count({
      where: { tenantId, userId, isExpired: false },
    });
  }

  /**
   * Issue a strike. Returns active count after issuance. Locks account at threshold.
   *
   * Does nothing when the tenant's plan has no integrity feature: nobody there
   * has the review screens, so a lock could not be resolved. The visit's
   * integrity score is still recorded by the caller.
   */
  static async issue(input: IssueStrikeInput): Promise<{ activeCount: number; locked: boolean; caseId?: string; skipped?: boolean }> {
    if (!(await isFeatureEnabled(input.tenantId, 'sfa.integrity'))) {
      return { activeCount: 0, locked: false, skipped: true };
    }
    await this.decayStrikes(input.tenantId, input.userId);
    const expiresAt = new Date(Date.now() + STRIKE_DECAY_DAYS * 86400000);
    const strike = await prisma.strike.create({
      data: {
        tenantId: input.tenantId,
        userId: input.userId,
        reason: input.reason,
        fraudScore: input.fraudScore,
        visitId: input.visitId,
        expiresAt,
        issuedBy: input.issuedBy ?? 'system',
      },
    });
    const activeCount = await this.activeStrikeCount(input.tenantId, input.userId);

    await enqueueAudit({
      tenantId: input.tenantId,
      // Automatic strikes have no acting user. AuditLog.userId is a foreign key,
      // so a placeholder such as 'system' would make the whole record fail.
      userId: input.issuedBy,
      action: 'STRIKE_ISSUED',
      entityType: 'User',
      entityId: input.userId,
      diff: { strikeId: strike.id, reason: input.reason, activeCount },
    });

    if (activeCount >= (await strikeLimitFor(input.tenantId))) {
      const caseId = await this.lockAccount(input.tenantId, input.userId, {
        triggeringStrikeId: strike.id,
        activeCount,
        reason: input.reason,
      });
      return { activeCount, locked: true, caseId };
    }
    return { activeCount, locked: false };
  }

  /** Lock an account and create an UnlockRequest. Idempotent — returns existing case if already locked. */
  static async lockAccount(
    tenantId: string,
    userId: string,
    lockReason: Record<string, unknown>,
  ): Promise<string> {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new Error('User not found');
    if (user.accountStatus === 'LOCKED' && user.currentCaseId) {
      return user.currentCaseId;
    }
    const activeStrikes = await prisma.strike.findMany({
      where: { tenantId, userId, isExpired: false },
      select: { id: true },
    });
    const caseId = await allocateCaseId(tenantId);
    // Addressed to the rep's own manager, so the case has an owner from the
    // moment it opens rather than waiting for somebody to notice it.
    const reviewChain = await resolveComplianceReviewChain(tenantId, userId);
    const approverId = reviewChain[0]?.approverId ?? null;
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          accountStatus: 'LOCKED',
          complianceStatus: 'UNDER_REVIEW',
          lockedAt: new Date(),
          lockReason: lockReason as never,
          currentCaseId: caseId,
        },
      });
      const request = await tx.unlockRequest.create({
        data: {
          caseId,
          tenantId,
          repId: userId,
          status: 'PENDING',
          currentApproverId: approverId,
          lockReason: lockReason as never,
          strikeIds: activeStrikes.map((s) => s.id),
          reviewSteps: {
            create: reviewChain.map((step) => ({
              tenantId,
              level: step.level,
              label: step.label,
              approverId: step.approverId,
            })),
          },
        },
      });
      await tx.accessCaseEvent.create({
        data: {
          tenantId,
          unlockRequestId: request.id,
          type: 'CASE_OPENED',
          title: 'Compliance review opened',
          detail: approverId ? 'The case was assigned to its first reviewer.' : null,
          metadata: { currentApproverId: approverId, reviewLevels: reviewChain.length } as never,
        },
      });
    });

    // Tell the rep, and tell their manager.
    //
    // Locking an account notified nobody at all: not the person locked out, not
    // the person who has to decide whether to restore them. The rep discovered
    // it at their next sign-in, halfway through a field day, and the manager
    // only if they happened to open the compliance screen.
    //
    // Best-effort. The lock is the security control and has already been
    // written; losing it because a notification failed would be the worse
    // outcome by a distance.
    try {
      const title = 'Your account has been locked';
      const body =
        `Case ${caseId} was opened after repeated integrity checks failed. ` +
        `You can appeal from the Compliance screen; your manager reviews it.`;
      await prisma.alert.create({
        data: {
          tenantId,
          userId,
          type: 'account.locked',
          severity: 'critical',
          title,
          body,
          entityId: caseId,
        },
      });
      await appendNotification({
        tenantId, userId, title, body,
        category: 'security', deepLink: '/compliance', pushRequired: true,
      });

      if (approverId) {
        const managerTitle = 'A rep on your team has been locked out';
        const managerBody =
          `${user.name} was locked under case ${caseId}. They cannot work until ` +
          `this is reviewed.`;
        await prisma.alert.create({
          data: {
            tenantId,
            userId: approverId,
            type: 'account.locked',
            severity: 'critical',
            title: managerTitle,
            body: managerBody,
            entityId: caseId,
          },
        });
        await appendNotification({
          tenantId, userId: approverId, title: managerTitle, body: managerBody,
          category: 'security', deepLink: '/compliance', pushRequired: true,
        });
      }
    } catch {
      // Deliberately swallowed -- see above.
    }
    await enqueueAudit({
      tenantId,
      action: 'ACCOUNT_LOCKED',
      entityType: 'User',
      entityId: userId,
      diff: { caseId, lockReason },
    });
    return caseId;
  }

  /** Reset clean — clear all expired strikes after 30d of no new strikes. */
  static async cleanResetIfDue(tenantId: string, userId: string) {
    const cutoff = new Date(Date.now() - CLEAN_RESET_DAYS * 86400000);
    const recent = await prisma.strike.count({
      where: { tenantId, userId, issuedAt: { gte: cutoff } },
    });
    if (recent === 0) {
      await prisma.strike.deleteMany({
        where: { tenantId, userId, isExpired: true },
      });
    }
  }

  /** Called from visit-completion hook with the integrity score (0-100). */
  static async evaluateVisit(opts: {
    tenantId: string;
    userId: string;
    visitId: string;
    fraudScore: number;
    mockLocationSuspected?: boolean;
    locationVariancePct?: number;
  }) {
    const { tenantId, userId, visitId, fraudScore } = opts;

    if (fraudScore >= 85) {
      await this.issue({ tenantId, userId, reason: 'HIGH_INTEGRITY_SCORE', fraudScore, visitId });
    }
    if (opts.mockLocationSuspected) {
      await this.issue({ tenantId, userId, reason: 'MOCK_LOCATION_SUSPECTED', fraudScore, visitId });
    }
    if ((opts.locationVariancePct ?? 0) >= 70) {
      await this.issue({ tenantId, userId, reason: 'LOCATION_VARIANCE_HIGH', fraudScore, visitId });
    }

    // 3-in-7-days rule (>= 60 score)
    if (fraudScore >= 60) {
      const sevenDaysAgo = new Date(Date.now() - 7 * 86400000);
      const recentHighs = await prisma.visitIntegrity.count({
        where: {
          tenantId,
          createdAt: { gte: sevenDaysAgo },
          fraudScore: { gte: 60 },
          visit: { repId: userId },
        },
      }).catch(() => 0);
      if (recentHighs >= 3) {
        await this.issue({ tenantId, userId, reason: 'REPEATED_MEDIUM_SCORES', fraudScore, visitId });
      }
    }
  }
}
