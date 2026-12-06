// Phase 7 — Account integrity (strikes / unlock requests / appeals).
// Vocabulary: never use "fraud/cheat/fake/caught" in user-visible messages.
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { prisma } from '../db.js';
import { visibleRepIds } from '../lib/access-control.js';
import { enqueueAudit } from '../queues.js';
import { appendNotification } from './notifications.js';
import { EmailService } from '../services/email.service.js';
import { DEFAULT_STRIKE_LIMIT, MAX_STRIKE_LIMIT, StrikeEngine, type StrikeReason } from '../services/strike-engine.service.js';
import { resolveNotificationRecipients } from '../services/notification-recipients.service.js';
import { AccessCaseError, addAccessCaseEvent, decideAccessCase, ensureReviewSteps, MAX_INTERMEDIATE_COMPLIANCE_REVIEWERS } from '../services/account-access.service.js';
import { accessCaseActions, accessCaseReviewContext } from '../services/access-case-authority.js';

const ReviewBody = z.object({
  action: z.enum(['FORWARD', 'CLEAR', 'BLOCK']),
  unlockReason: z.string().min(3).max(2000),
  recommendation: z.enum(['CLEAR', 'BLOCK']).optional(),
  version: z.number().int().positive(),
  confirmed: z.literal(true),
}).superRefine((value, context) => {
  if (value.action === 'FORWARD' && !value.recommendation) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['recommendation'], message: 'A recommendation is required when forwarding' });
  }
});

const ManualStrikeBody = z.object({
  userId: z.string(),
  reason: z.enum([
    'HIGH_INTEGRITY_SCORE',
    'REPEATED_MEDIUM_SCORES',
    'MOCK_LOCATION_SUSPECTED',
    'LOCATION_VARIANCE_HIGH',
    'WEEKLY_PATTERN_FLAGGED',
    'MANUAL_ADMIN',
  ]),
  note: z.string().max(500).optional(),
});

const AppealBody = z.object({
  message: z.string().min(10).max(2000),
});

const ComplianceReviewSettingsBody = z.object({
  reviewerIds: z.array(z.string().min(1)).max(MAX_INTERMEDIATE_COMPLIANCE_REVIEWERS),
  finalAdminId: z.string().min(1),
}).superRefine((value, context) => {
  if (new Set(value.reviewerIds).size !== value.reviewerIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['reviewerIds'], message: 'Each reviewer can appear only once.' });
  }
  if (value.reviewerIds.includes(value.finalAdminId)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['finalAdminId'], message: 'The final administrator cannot also be an intermediate reviewer.' });
  }
});

function settingsObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

async function visibleRepFilter(req: FastifyRequest): Promise<{ tenantId: string; repIds?: string[] }>
{
  const { tenantId, role } = req.user;
  if (role === 'admin' || role === 'super_admin') return { tenantId };
  // The shared sub-tree walk. The local copy this replaces went one level, so a
  // manager-of-managers could not see an appeal from anybody on their teams.
  //
  // Self is included so a manager can see their own case on the compliance
  // screen. Seeing it is fine; deciding it is not, and the review route now
  // refuses that outright rather than only noting it.
  const repIds = (await visibleRepIds(req.user, { includeSelf: true })) ?? [];
  return { tenantId, repIds };
}

export const accountIntegrityRoutes: FastifyPluginAsync = async (app) => {
  // Tenant-level workflow configuration. The automatic direct-manager step is
  // intentionally not configurable: settings only control the optional middle
  // levels (maximum two) and the final administrator.
  app.get('/review-settings', { preHandler: app.requireRole(['admin', 'super_admin']) }, async (req) => {
    const [tenant, users] = await Promise.all([
      prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { settings: true, strikeLimit: true } }),
      prisma.user.findMany({
        where: { tenantId: req.user.tenantId, accountStatus: 'ACTIVE', role: { in: ['manager', 'admin', 'super_admin'] } },
        select: { id: true, name: true, email: true, role: true }, orderBy: [{ role: 'asc' }, { name: 'asc' }],
      }),
    ]);
    const compliance = settingsObject(settingsObject(tenant?.settings).compliance);
    const allowed = new Set(users.map((user) => user.id));
    const reviewerIds = (Array.isArray(compliance.reviewerIds) ? compliance.reviewerIds : [])
      .filter((id): id is string => typeof id === 'string' && allowed.has(id))
      .slice(0, MAX_INTERMEDIATE_COMPLIANCE_REVIEWERS);
    const candidateFinal = typeof compliance.finalAdminId === 'string' ? compliance.finalAdminId : null;
    const finalAdminId = users.some((user) => user.id === candidateFinal && ['admin', 'super_admin'].includes(user.role)) ? candidateFinal : null;
    return {
      review: { reviewerIds, finalAdminId, maxIntermediateReviewers: MAX_INTERMEDIATE_COMPLIANCE_REVIEWERS }, users,
      strikes: { limit: tenant?.strikeLimit ?? DEFAULT_STRIKE_LIMIT, max: MAX_STRIKE_LIMIT },
    };
  });

  // How many active strikes lock an account in this company.
  app.put('/strike-limit', { preHandler: app.requireRole(['super_admin']) }, async (req, reply) => {
    const parsed = z.object({ limit: z.number().int().min(1).max(MAX_STRIKE_LIMIT) }).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_limit', message: `Choose a whole number from 1 to ${MAX_STRIKE_LIMIT}.` });
    const { tenantId, sub } = req.user;
    const { limit } = parsed.data;
    const before = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { strikeLimit: true } });
    await prisma.tenant.update({ where: { id: tenantId }, data: { strikeLimit: limit } });
    await enqueueAudit({
      tenantId, userId: sub, action: 'strike_limit_updated', entityType: 'tenant_settings', entityId: tenantId,
      diff: { from: before?.strikeLimit ?? null, to: limit }, ip: req.ip,
    });
    return { strikes: { limit, max: MAX_STRIKE_LIMIT } };
  });

  app.put('/review-settings', { preHandler: app.requireRole(['super_admin']) }, async (req, reply) => {
    const parsed = ComplianceReviewSettingsBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const ids = [...parsed.data.reviewerIds, parsed.data.finalAdminId];
    const people = await prisma.user.findMany({
      where: { tenantId: req.user.tenantId, id: { in: ids }, accountStatus: 'ACTIVE' },
      select: { id: true, role: true },
    });
    if (people.length !== ids.length) return reply.code(400).send({ error: 'invalid_reviewer', message: 'Every configured reviewer must be an active user in this tenant.' });
    const byId = new Map(people.map((person) => [person.id, person]));
    if (!['admin', 'super_admin'].includes(byId.get(parsed.data.finalAdminId)?.role ?? '')) {
      return reply.code(400).send({ error: 'invalid_final_admin', message: 'The final reviewer must be an active Admin or Super Admin.' });
    }
    const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { settings: true } });
    const settings = settingsObject(tenant?.settings);
    const previous = settingsObject(settings.compliance);
    const updated = await prisma.tenant.update({
      where: { id: req.user.tenantId },
      data: { settings: { ...settings, compliance: { ...previous, reviewerIds: parsed.data.reviewerIds, finalAdminId: parsed.data.finalAdminId } } },
    });
    await enqueueAudit({
      tenantId: req.user.tenantId, userId: req.user.sub, action: 'compliance_review_settings_updated',
      entityType: 'tenant_settings', entityId: req.user.tenantId,
      diff: { reviewerIds: parsed.data.reviewerIds, finalAdminId: parsed.data.finalAdminId }, ip: req.ip,
    });
    const compliance = settingsObject(settingsObject(updated.settings).compliance);
    return { review: { reviewerIds: compliance.reviewerIds, finalAdminId: compliance.finalAdminId, maxIntermediateReviewers: MAX_INTERMEDIATE_COMPLIANCE_REVIEWERS } };
  });

  // GET /me — rep's own status (always accessible, even when LOCKED).
  app.get('/me', { preHandler: app.authenticate }, async (req) => {
    const { sub, tenantId } = req.user;
    const [user, strikes, openRequest] = await Promise.all([
      prisma.user.findUnique({
        where: { id: sub },
        select: {
          accountStatus: true, complianceStatus: true, hrmsStatus: true,
          lockedAt: true, lockReason: true, currentCaseId: true,
        },
      }),
      prisma.strike.findMany({
        where: { tenantId, userId: sub, isExpired: false },
        orderBy: { issuedAt: 'desc' },
      }),
      prisma.unlockRequest.findFirst({
        where: { tenantId, repId: sub, status: { in: ['PENDING', 'ESCALATED', 'FINAL_BLOCKED', 'REVIEWED'] } },
        orderBy: { createdAt: 'desc' },
        include: {
          reviewSteps: { orderBy: { level: 'asc' } },
          restorationRequests: { orderBy: { requestedAt: 'desc' }, take: 1 },
          events: { orderBy: { createdAt: 'asc' } },
        },
      }),
    ]);
    return { user, strikes, openRequest };
  });

  // POST /appeal — rep submits a written appeal on their open case.
  app.post('/appeal', { preHandler: app.authenticate }, async (req, reply) => {
    const { sub, tenantId } = req.user;
    const parsed = AppealBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const open = await prisma.unlockRequest.findFirst({
      where: { tenantId, repId: sub, status: { in: ['PENDING', 'ESCALATED'] } },
      orderBy: { createdAt: 'desc' },
    });
    if (!open) return reply.code(404).send({ error: 'No open case' });
    const previous = open.appeal && typeof open.appeal === 'object' && !Array.isArray(open.appeal)
      ? open.appeal as Record<string, unknown>
      : {};
    const updates = Array.isArray(previous.updates) ? previous.updates : [];
    const submittedAt = new Date();
    const appeal = previous.message
      ? { ...previous, updates: [...updates, { message: parsed.data.message, submittedAt }] }
      : { message: parsed.data.message, submittedAt, updates: [] };
    await prisma.unlockRequest.update({
      where: { id: open.id },
      data: { appeal: appeal as never },
    });
    const appealEvent = await addAccessCaseEvent({
      tenantId, unlockRequestId: open.id, actorId: sub,
      type: previous.message ? 'APPEAL_UPDATED' : 'APPEAL_SUBMITTED',
      title: previous.message ? 'Additional context submitted' : 'Appeal submitted',
      detail: parsed.data.message,
    });
    await enqueueAudit({
      tenantId,
      userId: sub,
      action: 'APPEAL_SUBMITTED',
      entityType: 'UnlockRequest',
      entityId: open.id,
      diff: { caseId: open.caseId },
    });

    /**
     * Tell the people who can act on it.
     *
     * The rep was told "your manager will be notified" and nobody was. The
     * appeal sat on the case until someone happened to open the compliance
     * screen, while the rep waited with a locked account.
     *
     * Routing matches tour plans and DCRs: the rep's own manager owns the
     * decision, admins see everything. It used to be the rep's territory head,
     * which is a different person from the one the compliance queue is scoped
     * to -- so the appeal could be announced to somebody who could not act on
     * it. Best-effort throughout: a notification failure must not lose an appeal
     * that is already saved.
     */
    try {
      const rep = await prisma.user.findFirst({
        where: { id: sub, tenantId },
        // Territory is still read, but for the wording of the alert rather than
        // for deciding who receives it.
        select: { name: true, email: true, managerId: true, territory: { select: { name: true } } },
      });
      const approverId = open.currentApproverId ?? rep?.managerId ?? null;
      const who = rep?.name ?? 'A rep';
      const territory = rep?.territory?.name;
      const title = 'Appeal submitted for review';
      const body = `${who} has appealed case ${open.caseId}.`
        + (territory ? ` Headquarter: ${territory}.` : '');

      if (approverId) await prisma.alert.create({
        data: {
          tenantId,
          // Null when the rep has no territory head: the alert stays tenant-wide
          // rather than being dropped. An unrouted appeal must still reach
          // somebody — the account is locked until it is answered.
          userId: approverId,
          type: 'tour_plan.submitted',
          severity: 'warning',
          title,
          body,
          entityId: open.id,
        },
      });

      // The mobile bell reads a different store from the web header's alerts.
      const admins = await prisma.user.findMany({
        where: { tenantId, role: { in: ['admin', 'super_admin'] }, accountStatus: 'ACTIVE' },
        select: { id: true, email: true, name: true },
        take: 50,
      });
      const recipients = new Set(await resolveNotificationRecipients({
        tenantId,
        explicitUserIds: [approverId, rep?.managerId],
        administrators: 'always',
      }));
      await Promise.all(
        [...recipients].map((userId) =>
          appendNotification({
            tenantId, userId, title, body,
            category: 'security', type: 'account.security', severity: 'critical',
            deepLink: '/compliance',
            sourceType: 'UnlockRequest', sourceEntityId: open.id,
            dedupeKey: `unlock-request:${open.id}:appeal:${appealEvent.id}:${userId}`, pushRequired: true,
            subjectUserId: sub,
            recipientBasis: approverId === userId ? 'direct_manager' : 'admin_resolution',
          }).catch(() => {}),
        ),
      );

      // Admins additionally by email: a locked account is not something to
      // discover on next login.
      await Promise.all(
        admins
          .filter((a) => Boolean(a.email))
          .map((a) =>
            EmailService.send({
              to: a.email!,
              subject: `Appeal submitted — case ${open.caseId}`,
              text: `${body}

"${parsed.data.message}"

Review it in Compliance.`,
            }).catch(() => {}),
          ),
      );
    } catch {
      // Already audited and saved; notification is not worth failing the call.
    }

    return { ok: true, caseId: open.caseId };
  });

  // POST /restoration-request — a blocked employee asks HR to begin reactivation.
  app.post('/restoration-request', { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = AppealBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { sub, tenantId } = req.user;
    const accessCase = await prisma.unlockRequest.findFirst({
      where: { tenantId, repId: sub, status: 'FINAL_BLOCKED', finalDecision: 'BLOCK' },
      orderBy: { createdAt: 'desc' },
      include: { rep: { select: { name: true, managerId: true, hrmsEmployeeId: true } } },
    });
    if (!accessCase) return reply.code(409).send({ error: 'final_block_required', message: 'No final blocked case is available for restoration.' });
    const existing = await prisma.accessRestorationRequest.findFirst({
      where: { unlockRequestId: accessCase.id, status: { in: ['REQUESTED', 'HR_PENDING'] } },
      orderBy: { requestedAt: 'desc' },
    });
    if (existing) return { ok: true, request: existing, deduplicated: true };

    let request;
    try {
      request = await prisma.$transaction(async (tx) => {
        const created = await tx.accessRestorationRequest.create({
          data: { tenantId, unlockRequestId: accessCase.id, repId: sub, message: parsed.data.message },
        });
        await tx.user.update({ where: { id: sub }, data: { complianceStatus: 'RESTORATION_PENDING' } });
        if (accessCase.rep.hrmsEmployeeId) {
          await tx.hrmsAccessDelivery.upsert({
            where: { unlockRequestId_operation: { unlockRequestId: accessCase.id, operation: 'RESTORATION_INTEREST' } },
            update: { status: 'PENDING', nextAttemptAt: new Date(), lastError: null },
            create: {
              tenantId, unlockRequestId: accessCase.id, employeeId: accessCase.rep.hrmsEmployeeId,
              operation: 'RESTORATION_INTEREST',
            },
          });
        }
        await tx.accessCaseEvent.create({
          data: { tenantId, unlockRequestId: accessCase.id, actorId: sub, type: 'RESTORATION_REQUESTED', title: 'Access restoration requested', detail: parsed.data.message },
        });
        return created;
      });
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2002') throw error;
      const duplicate = await prisma.accessRestorationRequest.findFirst({
        where: { unlockRequestId: accessCase.id, status: { in: ['REQUESTED', 'HR_PENDING'] } },
        orderBy: { requestedAt: 'desc' },
      });
      if (!duplicate) throw error;
      return { ok: true, request: duplicate, deduplicated: true };
    }
    const recipients = new Set(await resolveNotificationRecipients({
      tenantId, explicitUserIds: [accessCase.rep.managerId], administrators: 'always',
    }));
    await Promise.all([...recipients].map((userId) => appendNotification({
      tenantId, userId, title: 'Access restoration requested',
      body: `${accessCase.rep.name} requested restoration for case ${accessCase.caseId}. HR must raise reactivation in HRMS.`,
      type: 'access_review.restoration_requested', category: 'security', severity: 'critical',
      deepLink: '/compliance', sourceType: 'AccessRestorationRequest', sourceEntityId: request.id,
      dedupeKey: `restoration-request:${request.id}:${userId}`, pushRequired: true,
      subjectUserId: sub, recipientBasis: accessCase.rep.managerId === userId ? 'direct_manager' : 'admin_resolution',
    }).catch(() => {})));
    return { ok: true, request, deduplicated: false };
  });

  // GET /strikes — manager/admin list strikes for visible reps.
  app.get('/strikes', { preHandler: app.requireRole(['manager', 'admin', 'super_admin']) }, async (req) => {
    const f = await visibleRepFilter(req);
    return prisma.strike.findMany({
      where: {
        tenantId: f.tenantId,
        isExpired: false,
        ...(f.repIds ? { userId: { in: f.repIds } } : {}),
      },
      orderBy: { issuedAt: 'desc' },
      take: 200,
      include: { user: { select: { id: true, name: true, email: true } } },
    });
  });

  // GET /unlock-requests — manager/admin list pending cases.
  app.get(
    '/unlock-requests',
    { preHandler: app.requireRole(['manager', 'admin', 'super_admin']) },
    async (req) => {
      const f = await visibleRepFilter(req);
      const status = (req.query as { status?: string }).status ?? 'PENDING';
      const authority = await accessCaseReviewContext(f.tenantId, req.user.sub);
      const cases = await prisma.unlockRequest.findMany({
        where: {
          tenantId: f.tenantId,
          status,
          ...(f.repIds ? { OR: [
            { repId: { in: f.repIds } },
            { currentApproverId: { in: f.repIds } },
            { reviewSteps: { some: { approverId: req.user.sub } } },
          ] } : {}),
        },
        orderBy: { createdAt: 'asc' },
        include: {
          rep: { select: { id: true, name: true, email: true, managerId: true } },
          reviewer: { select: { id: true, name: true } },
          reviewSteps: { orderBy: { level: 'asc' } },
        },
      });
      return cases.map(review => ({ ...review, availableActions: accessCaseActions(authority, review) }));
    },
  );

  // GET /unlock-requests/:caseId — manager/admin detail incl. evidence.
  app.get(
    '/unlock-requests/:caseId',
    { preHandler: app.requireRole(['manager', 'admin', 'super_admin']) },
    async (req, reply) => {
      const { caseId } = req.params as { caseId: string };
      const f = await visibleRepFilter(req);
      let found = await prisma.unlockRequest.findUnique({
        where: { tenantId_caseId: { tenantId: f.tenantId, caseId } },
        include: {
          rep: { select: { id: true, name: true, email: true, managerId: true } },
          reviewer: { select: { id: true, name: true } },
          reviewSteps: { orderBy: { level: 'asc' } },
          restorationRequests: { orderBy: { requestedAt: 'desc' } },
          events: { orderBy: { createdAt: 'asc' } },
        },
      });
      if (!found || found.tenantId !== f.tenantId) return reply.code(404).send({ error: 'Not found' });
      const reviewParticipant = found.reviewSteps.some((step) => step.approverId === req.user.sub);
      if (f.repIds && !f.repIds.includes(found.repId) && !reviewParticipant
        && !(found.currentApproverId && f.repIds.includes(found.currentApproverId))) {
        return reply.code(403).send({ error: 'Forbidden' });
      }

      // Materialize legacy review steps only after tenant and visibility checks.
      if (!found.reviewSteps.length && ['PENDING', 'ESCALATED'].includes(found.status)) {
        const initialized = await ensureReviewSteps(f.tenantId, caseId);
        if (initialized) found = { ...found, ...initialized };
      }
      const authority = await accessCaseReviewContext(f.tenantId, req.user.sub);

      const strikes = found.strikeIds.length
        ? await prisma.strike.findMany({ where: { id: { in: found.strikeIds } } })
        : [];

      // Gather recent integrity context (scores only — never selfie images).
      const recentVisits = await prisma.visitIntegrity.findMany({
        where: { tenantId: f.tenantId, visit: { repId: found.repId } },
        orderBy: { createdAt: 'desc' },
        take: 30,
        select: {
          id: true,
          fraudScore: true,
          flags: true,
          createdAt: true,
          visit: { select: { id: true, scheduledAt: true, latitude: true, longitude: true, doctorId: true } },
        },
      });

      return { case: { ...found, availableActions: accessCaseActions(authority, found) }, strikes, recentVisits };
    },
  );

  // POST /unlock-requests/:caseId/review — manager/admin decision.
  // Authenticated reviewer identity, explicit confirmation, reason, assignment,
  // and optimistic case versioning are mandatory and fully audited.
  app.post(
    '/unlock-requests/:caseId/review',
    { preHandler: app.requireRole(['manager', 'admin', 'super_admin']) },
    async (req, reply) => {
      const { caseId } = req.params as { caseId: string };
      const parsed = ReviewBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const action = parsed.data.action;
      try {
        const decisionResult = await decideAccessCase({
          tenantId: req.user.tenantId,
          actorId: req.user.sub,
          actorRole: req.user.role,
          caseId,
          action,
          reason: parsed.data.unlockReason,
          recommendation: parsed.data.recommendation,
          version: parsed.data.version,
        });
        return { ok: true, caseId, action, case: decisionResult };
      } catch (error) {
        if (error instanceof AccessCaseError) {
          return reply.code(error.statusCode).send({ error: error.code, message: error.message });
        }
        throw error;
      }
      /* Removed legacy biometric/one-level review implementation. Kept in the
       * source comment temporarily for migration archaeology only.
      if (!parsed.data.biometricVerified) {
        return reply.code(412).send({
          error: 'BiometricRequired',
          message: 'Biometric confirmation is required for unlock decisions.',
        });
      }
      const { sub, tenantId, role } = req.user;
      const f = await visibleRepFilter(req);
      const found = await prisma.unlockRequest.findUnique({ where: { caseId } });
      if (!found || found.tenantId !== tenantId) return reply.code(404).send({ error: 'Not found' });
      if (f.repIds && !f.repIds.includes(found.repId)) return reply.code(403).send({ error: 'Forbidden' });

      // Nobody decides their own lock.
      //
      // `visibleRepFilter` includes the caller, so a locked manager's own case
      // was inside their permitted set and they could resolve it themselves --
      // restoring their own access after an integrity lock, which is the one
      // outcome this workflow exists to prevent. It was recorded as
      // `isOwnReport` further down and never blocked.
      if (found.repId === sub) {
        return reply.code(403).send({
          error: 'self_review',
          message:
            'You cannot decide your own case. It has to be reviewed by somebody above you.',
        });
      }

      if (found.status !== 'PENDING' && found.status !== 'ESCALATED') {
        return reply.code(409).send({ error: 'Already reviewed' });
      }

      // Manager cannot review their own direct report without leaving an audit trail
      // (record reviewerId + manager + selfReview flag for visibility — does not block).
      const repUser = await prisma.user.findUnique({
        where: { id: found.repId },
        select: { managerId: true },
      });
      const isOwnReport = repUser?.managerId === sub;

      const resolution = parsed.data.resolution;

      // Only admins/super_admins can terminate — managers must escalate instead.
      if (resolution === 'TERMINATED' && role === 'manager') {
        return reply.code(403).send({
          error: 'Forbidden',
          message: 'Only admins can terminate accounts. Use "Escalate to admin" to send for admin review.',
        });
      }
      // Managers cannot make final decisions on already-escalated cases either.
      if (found.status === 'ESCALATED' && role === 'manager') {
        return reply.code(403).send({
          error: 'Forbidden',
          message: 'This case has been escalated to admin. Only an admin can record the final decision.',
        });
      }

      const now = new Date();

      const updates = await prisma.$transaction(async (tx) => {
        // HR_ESCALATED → status ESCALATED (admin still needs to act); all other resolutions close/review.
        const newStatus =
          resolution === 'UNLOCKED' ? 'CLOSED' :
          resolution === 'HR_ESCALATED' ? 'ESCALATED' :
          'REVIEWED';

        const updated = await tx.unlockRequest.update({
          where: { id: found.id },
          data: {
            status: newStatus,
            reviewedBy: sub,
            reviewedAt: now,
            unlockReason: parsed.data.unlockReason,
            resolution,
            hrNotifiedAt: resolution === 'HR_ESCALATED' || resolution === 'TERMINATED' ? now : null,
          },
        });
        if (resolution === 'UNLOCKED' || resolution === 'WARNED') {
          await tx.user.update({
            where: { id: found.repId },
            data: { accountStatus: 'ACTIVE', lockedAt: null, currentCaseId: null },
          });
        }
        // TERMINATED / HR_ESCALATED: account stays LOCKED pending admin action.
        return updated;
      });

      // When a manager escalates, create an alert so admin is notified to take action.
      if (resolution === 'HR_ESCALATED') {
        try {
          const reviewer = await prisma.user.findUnique({ where: { id: sub }, select: { name: true } });
          const title = 'Account review requires admin decision';
          const body = `Case ${caseId} was escalated by ${reviewer?.name ?? 'a manager'} and needs your review. Open Access Reviews to record a final decision.`;
          const admins = await resolveNotificationRecipients({ tenantId, administrators: 'fallback' });
          for (const userId of admins) {
            const alert = await prisma.alert.create({ data: {
              tenantId, userId, type: 'access_review_escalated', severity: 'warning',
              title, body, entityId: found.id,
            } });
            await appendNotification({
              tenantId, userId, title, body, type: 'access_review_escalated',
              category: 'security', severity: 'critical', deepLink: '/compliance',
              sourceType: 'alert', sourceEntityId: found.id, dedupeKey: `alert:${alert.id}`,
              pushRequired: true, subjectUserId: found.repId, recipientBasis: 'admin_resolution',
            });
          }
        } catch { // non-fatal
        }
      }

      await enqueueAudit({
        tenantId,
        userId: sub,
        action: `UNLOCK_${resolution}`,
        entityType: 'UnlockRequest',
        entityId: updates.id,
        diff: {
          caseId,
          reviewerRole: role,
          isOwnReport,
          resolution,
          unlockReason: parsed.data.unlockReason,
        },
      });

      // Generate HR PDF for terminated accounts (best-effort, async).
      if (resolution === 'TERMINATED') {
        import('../services/hr-report.service.js')
          .then((m) => m.HrReportService.generateAndDeliver(tenantId, caseId).catch(() => {}))
          .catch(() => {});
      }

      return { ok: true, caseId, resolution };
      */
    },
  );

  // POST /strikes/manual — admin-only manual strike (must include reason).
  app.post(
    '/strikes/manual',
    { preHandler: app.requireRole(['admin', 'super_admin']) },
    async (req, reply) => {
      const parsed = ManualStrikeBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { tenantId, sub } = req.user;
      const target = await prisma.user.findFirst({
        where: { id: parsed.data.userId, tenantId },
        select: { id: true },
      });
      if (!target) return reply.code(404).send({ error: 'User not in tenant' });
      const result = await StrikeEngine.issue({
        tenantId,
        userId: target.id,
        reason: parsed.data.reason as StrikeReason,
        issuedBy: sub,
      });
      if (result.skipped) {
        return reply.code(403).send({
          error: 'FEATURE_NOT_ENABLED',
          code: 'FEATURE_NOT_ENABLED',
          message: 'This feature is not included in your plan. Please contact your administrator.',
        });
      }
      return result;
    },
  );
};
