import { refreshAttendanceForDcr } from '../services/payroll/attendance-sweep.js';
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import {
  recordApprovalStep,
  approvalHistory,
} from "../services/approval-routing.service.js";
import { enqueueAudit, notificationsQueue } from "../queues.js";
import { assertRepVisible, repScopeWhere } from "../lib/access-control.js";
import { canReviewDescendant, reportingApprovalSubjects, closeApprovalNotifications } from "../services/reporting-approval.service.js";
import { buildDcrDay } from "../services/dcr-day.service.js";
import { submitDcr } from "../services/dcr-submit.service.js";
import { closeDaySampleReservations, reapplyDayIssues, reapplyRevisionIssues, reverseDayIssues, reverseRevisionIssues } from "../services/dcr-sample-reversal.service.js";
import { createInboxNotification } from "../services/notification-inbox.service.js";
import { dcrAllowedActions, eligibleDcrReviewer, isEligibleDcrReviewer } from "../services/dcr-workflow.service.js";

const ListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(["draft", "submitted", "approved", "rejected"]).optional(),
  mrId: z.string().optional(),
  /** Historical alias of `entityId` with `entityType=doctor`. */
  doctorId: z.string().optional(),
  entityType: z.enum(["doctor", "chemist", "stockist", "farm"]).optional(),
  entityId: z.string().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  scope: z.enum(["mine", "assigned", "team", "unassigned"]).optional(),
});

/**
 * Report ids for days on which this rep called on a given client.
 *
 * `Dcr` has no link to the day's visits — the only relation it carries is the
 * legacy per-visit `visitId`, which is null on every day-level report. So the
 * existing filter, `visit: { doctorId }`, matched nothing at all: the one
 * filter the screen offered silently returned an empty list.
 *
 * Resolved the only way the data allows — find the visits, then the reports for
 * those rep-days.
 */
async function dcrIdsForEntity(
  tenantId: string,
  entityType: "doctor" | "chemist" | "stockist" | "farm",
  entityId: string,
  window: { gte?: Date; lte?: Date },
): Promise<string[]> {
  const column = `${entityType}Id` as const;
  const visits = await prisma.visit.findMany({
    where: {
      tenantId,
      [column]: entityId,
      ...(window.gte || window.lte ? { scheduledAt: window } : {}),
    },
    select: { repId: true, scheduledAt: true },
    // Bounded: a filter is a way to narrow a list, not to scan a year of calls.
    take: 500,
    orderBy: { scheduledAt: "desc" },
  });
  if (!visits.length) return [];

  // One report per rep per day, keyed on UTC midnight.
  const pairs = new Map<string, { repId: string; date: Date }>();
  for (const v of visits) {
    const day = new Date(Date.UTC(
      v.scheduledAt.getUTCFullYear(), v.scheduledAt.getUTCMonth(), v.scheduledAt.getUTCDate(),
    ));
    pairs.set(`${v.repId}|${day.toISOString()}`, { repId: v.repId, date: day });
  }
  const rows = await prisma.dcr.findMany({
    where: { tenantId, OR: [...pairs.values()].map((p) => ({ repId: p.repId, date: p.date })) },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

const ActionBody = z.object({ comment: z.string().optional(), expectedWorkflowVersion: z.coerce.number().int().min(0).optional() });

export const dcrRoutes: FastifyPluginAsync = async (app) => {
  app.get("/reviewers", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req, reply) => {
    if (!["admin", "super_admin"].includes(req.user.role)) return reply.code(403).send({ error: "Forbidden" });
    const candidates = await prisma.user.findMany({ where: { tenantId: req.user.tenantId, role: "manager", accountStatus: "ACTIVE" }, select: { id: true, name: true, designation: true } });
    const eligible = await Promise.all(candidates.map(async (candidate) => ({ candidate, eligible: await isEligibleDcrReviewer(req.user.tenantId, candidate.id) })));
    return { items: eligible.filter((item) => item.eligible).map(({ candidate }) => candidate) };
  });

  app.get("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId } = req.user;
    const { page, limit, status, mrId, doctorId, entityType, entityId, from, to } = parsed.data;
    const requestedScope = parsed.data.scope ?? (req.user.role === "mr" ? "mine" : req.user.role === "manager" ? "assigned" : "unassigned");
    if (requestedScope === "unassigned" && !["admin", "super_admin"].includes(req.user.role)) {
      return reply.code(403).send({ error: "Forbidden" });
    }
    const scope = await repScopeWhere(req.user, mrId);
    if (!scope.ok) return reply.code(403).send({ error: "Forbidden" });

    // `doctorId` keeps working as it always looked like it did.
    const targetId = entityId ?? doctorId;
    const targetType = entityType ?? (doctorId ? "doctor" : undefined);
    const entityDcrIds = targetId && targetType
      ? await dcrIdsForEntity(tenantId, targetType, targetId, {
          ...(from ? { gte: from } : {}),
          ...(to ? { lte: to } : {}),
        })
      : null;

    const baseWhere = {
      tenantId,
      // Retired non-field rows remain available in audit history but are never
      // a DCR work item, including for administrators viewing all reports.
      ...(status ? { status } : { status: { not: "not_required" as const } }),
      // An empty match must return nothing, not everything — `{ in: [] }` is
      // the honest encoding of "no report mentions this client".
      ...(entityDcrIds ? { id: { in: entityDcrIds } } : {}),
      ...(from || to ? { date: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
    };

    // A rep also sees reports where they are a joint-work participant.
    //
    // Only when their view is actually restricted. `repScopeWhere` returns `{}`
    // for an admin — "no restriction" — and an empty object contributes no SQL,
    // so `OR: [{}, { jointWithIds … }]` collapsed to the joint-work arm alone.
    // An admin is in nobody's `jointWithIds`, so the list came back empty for
    // exactly the roles meant to see everything. That is why the DCR screen has
    // looked empty since before any of this work.
    const unrestricted = Object.keys(scope.where).length === 0;
    const where = requestedScope === "mine"
      ? { ...baseWhere, OR: [{ repId: req.user.sub }, { jointWithIds: { has: req.user.sub } }] }
      : requestedScope === "assigned"
        ? { ...baseWhere, status: status ?? "submitted", OR: [{ currentApproverId: req.user.sub }, { repId: { in: await reportingApprovalSubjects(tenantId, req.user.sub, "dcr") } }] }
        : requestedScope === "unassigned"
          ? { ...baseWhere, status: status ?? "submitted", currentApproverId: null }
          : unrestricted ? baseWhere : { ...baseWhere, OR: [scope.where, { jointWithIds: { has: req.user.sub } }] };

    const [items, total] = await Promise.all([
      prisma.dcr.findMany({
        where,
        orderBy: { date: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        include: { rep: true, visit: { include: { doctor: true } } },
      }),
      prisma.dcr.count({ where }),
    ]);

    const reportingSubjects = new Set(await reportingApprovalSubjects(tenantId, req.user.sub, "dcr"));
    const reviewerIds = [...new Set(items.map((item) => item.currentApproverId).filter((id): id is string => Boolean(id)))];
    const reviewers = reviewerIds.length ? await prisma.user.findMany({ where: { tenantId, id: { in: reviewerIds } }, select: { id: true, name: true } }) : [];
    const reviewerNames = new Map(reviewers.map((reviewer) => [reviewer.id, reviewer.name]));
    return {
      items: await Promise.all(items.map(async (d) => ({
        id: d.id,
        date: d.date,
        repId: d.repId,
        repName: d.rep.name,
        status: d.status,
        visitsCount: d.visitsCount,
        doctorName: d.visit?.doctor?.name ?? null,
        specialty: d.visit?.doctor?.specialty ?? null,
        isJointWork: d.isJointWork,
        jointWithIds: d.jointWithIds,
        hasDeviation: d.hasDeviation,
        deviationReason: d.deviationReason,
        // Who the report is waiting on, so a client shows the decide buttons
        // only to the person who can use them. Without it the UI gates on
        // `role === "manager"` and offers an Approve button the server refuses.
        currentApproverId: d.currentApproverId ?? null,
        approverComment: d.approverComment,
        approvedAt: d.approvedAt,
        // Set when the rep did not submit and the morning sweep did.
        autoSubmittedAt: d.autoSubmittedAt ?? null,
        submissionDueAt: d.submissionDueAt ?? null,
        submissionSource: d.submissionSource ?? null,
        workflowVersion: d.workflowVersion,
        integrityReviewRequired: d.integrityReviewRequired,
        currentReviewer: d.currentApproverId ? { id: d.currentApproverId, name: reviewerNames.get(d.currentApproverId) ?? "Unavailable reviewer" } : null,
        assignmentState: d.status === "submitted" ? d.currentApproverId ? "assigned" : "unassigned" : "not_applicable",
        allowedActions: dcrAllowedActions({ reportingEligible: reportingSubjects.has(d.repId), status: d.status, repId: d.repId, currentApproverId: d.currentApproverId, actorId: req.user.sub, actorRole: req.user.role }),
      }))),
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    };
  });

  /**
   * The day's report by date, creating nothing.
   *
   * Mobile needs "today" before a report exists — and one only exists once a
   * visit has been logged, since `upsertDayDcr` is called from visit completion
   * and nowhere else. A rep who has checked in but not yet called on anybody
   * still needs to see their day, so this returns the derived day with a null
   * report rather than a 404.
   */
  app.get("/day/:date", { preHandler: app.authenticate }, async (req, reply) => {
    const { date } = req.params as { date: string };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return reply.code(400).send({ error: "invalid_date" });
    }
    const { tenantId, sub } = req.user;
    const repId = (req.query as { mrId?: string }).mrId ?? sub;
    if (repId !== sub && !(await assertRepVisible(req.user, repId))) {
      return reply.code(403).send({ error: "Forbidden" });
    }
    const day = new Date(`${date}T00:00:00.000Z`);
    const [dcr, detail] = await Promise.all([
      prisma.dcr.findFirst({
        where: { tenantId, repId, date: day },
        select: {
          id: true, status: true, visitsCount: true, plannedCount: true,
          missedCount: true, approverComment: true, approvedAt: true,
          approvedById: true, hasDeviation: true, deviationReason: true,
          currentApproverId: true, autoSubmittedAt: true,
          submissionDueAt: true, submissionSource: true, workflowVersion: true, integrityReviewRequired: true,
        },
      }),
      buildDcrDay(tenantId, repId, day),
    ]);
    const [activeSegment, activeVisit, reviewer] = dcr ? await Promise.all([
      prisma.fieldDaySegment.findFirst({ where: { tenantId, mrId: repId, status: "active", session: { workDate: day } }, select: { id: true, sessionId: true } }),
      prisma.visit.findFirst({ where: { tenantId, repId, status: "in_progress", scheduledAt: { gte: day, lt: new Date(day.getTime() + 86_400_000) } }, select: { id: true } }),
      dcr.currentApproverId ? prisma.user.findFirst({ where: { tenantId, id: dcr.currentApproverId }, select: { id: true, name: true } }) : Promise.resolve(null),
    ]) : [null, null, null];
    const allowedActions = dcr ? dcrAllowedActions({ reportingEligible: await canReviewDescendant(tenantId, sub, repId, "dcr"), status: dcr.status, repId, currentApproverId: dcr.currentApproverId, actorId: sub, actorRole: req.user.role }) : [];
    return {
      date,
      repId,
      // Null until the first visit of the day creates one. The day below is
      // real either way.
      dcr,
      canSubmit: allowedActions.includes("submit") && !activeSegment && !activeVisit,
      allowedActions,
      currentReviewer: reviewer,
      blockingReason: activeSegment || activeVisit ? "FIELD_DAY_ACTIVE" : null,
      activeSession: activeSegment ? { sessionId: activeSegment.sessionId, segmentId: activeSegment.id } : null,
      activeVisitId: activeVisit?.id ?? null,
      day: detail,
    };
  });

  app.get("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId } = req.user;
    const dcr = await prisma.dcr.findFirst({
      where: { id, tenantId },
      include: {
        rep: true,
        visit: {
          include: {
            doctor: true,
            samples: { include: { product: true } },
            expenses: true,
          },
        },
      },
    });
    if (!dcr) return reply.code(404).send({ error: "Not found" });
    if (!(await assertRepVisible(req.user, dcr.repId))) {
      return reply.code(403).send({ error: "Forbidden" });
    }

    // Resolve joint-work teammate names for display.
    const jointWith = dcr.jointWithIds.length
      ? await prisma.user.findMany({ where: { id: { in: dcr.jointWithIds }, tenantId }, select: { id: true, name: true } })
      : [];

    // The day itself, derived from the source records. `dcr.visit` below is the
    // legacy per-visit link and is null on every day-level report, which is why
    // this screen rendered empty — it was the only thing being returned.
    const [liveDay, frozenRevision, amendments, currentReviewer, timeline, activeSegment, activeVisit] = await Promise.all([
      buildDcrDay(tenantId, dcr.repId, dcr.date),
      prisma.dcrRevision.findFirst({ where: { tenantId, dcrId: dcr.id, revision: dcr.revision }, orderBy: { revision: "desc" } }),
      prisma.dcrRevision.findMany({ where: { tenantId, dcrId: dcr.id, kind: "amendment" }, orderBy: { revision: "asc" } }),
      dcr.currentApproverId ? prisma.user.findFirst({ where: { tenantId, id: dcr.currentApproverId }, select: { id: true, name: true } }) : Promise.resolve(null),
      approvalHistory(tenantId, "dcr", dcr.id),
      prisma.fieldDaySegment.findFirst({ where: { tenantId, mrId: dcr.repId, status: "active", session: { workDate: dcr.date } }, select: { id: true, sessionId: true } }),
      prisma.visit.findFirst({ where: { tenantId, repId: dcr.repId, status: "in_progress", scheduledAt: { gte: dcr.date, lt: new Date(dcr.date.getTime() + 86_400_000) } }, select: { id: true } }),
    ]);
    const frozen = (["submitted", "approved"].includes(dcr.status) ? frozenRevision?.snapshot : null) as unknown;
    const day = frozen && typeof frozen === "object" ? frozen : liveDay;
    const frozenVisitIds = new Set(frozenRevision?.visitIds ?? []);
    const frozenDetailingIds = new Set(frozenRevision?.detailingSessionIds ?? []);
    const acceptedAmendmentIds = new Set(amendments.filter(item => item.status === "approved").flatMap(item => item.visitIds));
    const acceptedAmendmentDetailingIds = new Set(amendments.filter(item => item.status === "approved").flatMap(item => item.detailingSessionIds));
    const postSubmissionActivity = frozen
      ? liveDay.visits.filter(visit => !frozenVisitIds.has(visit.id) && !acceptedAmendmentIds.has(visit.id))
      : [];
    const postSubmissionDetailings = frozen
      ? liveDay.detailings.filter(item => !frozenDetailingIds.has(item.id) && !acceptedAmendmentDetailingIds.has(item.id)
        && (item.visitId == null || !acceptedAmendmentIds.has(item.visitId)))
      : [];
    const baseAllowedActions = dcrAllowedActions({ reportingEligible: await canReviewDescendant(req.user.tenantId, req.user.sub, dcr.repId, "dcr"), status: dcr.status, repId: dcr.repId, currentApproverId: dcr.currentApproverId, actorId: req.user.sub, actorRole: req.user.role });
    const allowedActions: string[] = activeSegment || activeVisit
      ? baseAllowedActions.filter((action) => action !== "submit")
      : baseAllowedActions;
    if (dcr.repId !== req.user.sub && amendments.some(a => a.status === 'submitted') &&
      (req.user.role === 'manager' && amendments.some(a => a.status === 'submitted' && a.currentApproverId === req.user.sub)
        || await canReviewDescendant(req.user.tenantId, req.user.sub, dcr.repId, 'dcr'))) allowedActions.push('approve_amendment', 'reject_amendment');

    return {
      id: dcr.id,
      date: dcr.date.toISOString(),
      createdAt: dcr.createdAt.toISOString(),
      status: dcr.status,
      visitsCount: dcr.visitsCount,
      // Stored on the model and simply never returned, so plan adherence could
      // not be shown even though it was recorded.
      plannedCount: dcr.plannedCount,
      missedCount: dcr.missedCount,
      approvedById: dcr.approvedById ?? null,
      day,
      revision: frozenRevision ? { number: frozenRevision.revision, kind: frozenRevision.kind, status: frozenRevision.status,
        submittedAt: frozenRevision.submittedAt?.toISOString() ?? null, visitIds: frozenRevision.visitIds,
        detailingSessionIds: frozenRevision.detailingSessionIds,
        decidedById: frozenRevision.decidedById, decidedAt: frozenRevision.decidedAt?.toISOString() ?? null,
        decisionComment: frozenRevision.decisionComment } : null,
      amendments: amendments.map((item) => ({
        id: item.id,
        revision: item.revision,
        status: item.status,
        visitIds: item.visitIds,
        detailingSessionIds: item.detailingSessionIds,
        submittedAt: item.submittedAt?.toISOString() ?? null,
        currentApproverId: item.currentApproverId,
        decidedById: item.decidedById,
        decidedAt: item.decidedAt?.toISOString() ?? null,
        decisionComment: item.decisionComment,
        snapshot: item.snapshot,
      })),
      postSubmissionActivity,
      postSubmissionDetailings,
      isJointWork: dcr.isJointWork,
      jointWith,
      hasDeviation: dcr.hasDeviation,
      deviationReason: dcr.deviationReason ?? null,
      currentApproverId: dcr.currentApproverId ?? null,
      approverComment: dcr.approverComment ?? null,
      approvedAt: dcr.approvedAt?.toISOString() ?? null,
      autoSubmittedAt: dcr.autoSubmittedAt?.toISOString() ?? null,
      submissionDueAt: dcr.submissionDueAt?.toISOString() ?? null,
      submissionSource: dcr.submissionSource ?? null,
      workflowVersion: dcr.workflowVersion,
      integrityReviewRequired: dcr.integrityReviewRequired,
      currentReviewer,
      assignmentState: dcr.status === "submitted" ? dcr.currentApproverId ? "assigned" : "unassigned" : "not_applicable",
      allowedActions,
      blockingReason: activeSegment || activeVisit ? "FIELD_DAY_ACTIVE" : null,
      activeSession: activeSegment ? { sessionId: activeSegment.sessionId, segmentId: activeSegment.id } : null,
      activeVisitId: activeVisit?.id ?? null,
      timeline,
      rep: { id: dcr.rep.id, name: dcr.rep.name },
      visit: dcr.visit
        ? {
            id: dcr.visit.id,
            scheduledAt: dcr.visit.scheduledAt.toISOString(),
            completedAt: (dcr.visit as any).completedAt?.toISOString() ?? null,
            notes: (dcr.visit as any).notes ?? null,
            latitude: (dcr.visit as any).latitude ?? null,
            longitude: (dcr.visit as any).longitude ?? null,
            doctor: dcr.visit.doctor
              ? {
                  id: dcr.visit.doctor.id,
                  name: dcr.visit.doctor.name,
                  specialty: dcr.visit.doctor.specialty,
                  city: dcr.visit.doctor.city,
                }
              : null,
            samples: dcr.visit.samples.map((s) => ({
              id: s.id,
              quantity: s.quantity,
              product: { id: s.product.id, name: s.product.name },
            })),
            expenses: dcr.visit.expenses.map((e) => ({
              id: e.id,
              category: (e as any).category,
              amount: (e as any).amount,
              status: (e as any).status,
            })),
          }
        : null,
    };
  });

  // Submit own draft DCR → moves status to "submitted"
  app.patch("/:id/submit", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z.object({ expectedWorkflowVersion: z.coerce.number().int().min(0).optional() }).safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
    // Scoped to the caller's own reports; the same path the morning sweep uses
    // for drafts nobody submitted (`services/dcr-submit.service.ts`).
    const result = await submitDcr({ tenantId: req.user.tenantId, dcrId: id, actor: { userId: req.user.sub, ip: req.ip }, expectedWorkflowVersion: body.data.expectedWorkflowVersion });
    if (!result.ok) {
      return result.reason === "not_found"
        ? reply.code(404).send({ error: "Not found" })
        : result.reason === "field_day_active"
          ? reply.code(409).send({ error: "FIELD_DAY_ACTIVE", message: "Complete the active visit and check out before submitting this DCR.", details: result.details })
        : result.reason === "stale_version"
          ? reply.code(409).send({ error: "STALE_DCR_VERSION", message: "This DCR changed. Refresh it before submitting." })
          : reply.code(409).send({ error: "already_submitted" });
    }
    return { id: result.id, status: result.status, resubmitted: result.resubmitted };
  });

  app.patch("/:id/amendments/:revision/submit", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = z.object({ id: z.string(), revision: z.coerce.number().int().positive() }).safeParse(req.params);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;
    const amendment = await prisma.dcrRevision.findFirst({
      where: { tenantId, dcrId: parsed.data.id, revision: parsed.data.revision, kind: "amendment" },
      include: { dcr: { select: { repId: true, date: true } } },
    });
    if (!amendment || amendment.dcr.repId !== sub) return reply.code(404).send({ error: "Not found" });
    if (!['draft', 'rejected'].includes(amendment.status)) return reply.code(409).send({ error: 'amendment_already_submitted' });
    const activeVisit = await prisma.visit.findFirst({
      where: { tenantId, id: { in: amendment.visitIds }, status: 'in_progress' },
      select: { id: true },
    });
    if (activeVisit) return reply.code(409).send({
      error: 'FIELD_DAY_ACTIVE',
      message: 'Complete the active visit before submitting this DCR amendment.',
      details: { visitId: activeVisit.id },
    });
    const [currentApproverId, day] = await Promise.all([
      eligibleDcrReviewer(tenantId, sub),
      buildDcrDay(tenantId, sub, amendment.dcr.date),
    ]);
    const now = new Date();
    const snapshot = {
      baseRevision: (amendment.snapshot as { baseRevision?: unknown } | null)?.baseRevision ?? null,
      changedVisitIds: amendment.visitIds,
      changedDetailingSessionIds: amendment.detailingSessionIds,
      changedOrderReferences: (amendment.snapshot as { changedOrderReferences?: string[] } | null)?.changedOrderReferences ?? [],
      day: {
        ...day,
        orders: day.orders.filter(order => ((amendment.snapshot as { changedOrderReferences?: string[] } | null)?.changedOrderReferences ?? []).includes(`${order.orderType}:${order.id}`)),
        visits: day.visits.filter(visit => amendment.visitIds.includes(visit.id)),
        samples: day.samples.filter(sample => amendment.visitIds.includes(sample.visitId)),
        rcpa: day.rcpa.filter(entry => amendment.visitIds.includes(entry.visitId)),
        expenses: day.expenses.filter(expense => expense.visitId != null && amendment.visitIds.includes(expense.visitId)),
        detailings: day.detailings.filter(item => amendment.detailingSessionIds.includes(item.id)
          || (item.visitId != null && amendment.visitIds.includes(item.visitId))),
      },
    };
    const updated = await prisma.dcrRevision.updateMany({
      where: { id: amendment.id, status: amendment.status },
      data: { status: 'submitted', snapshot: JSON.parse(JSON.stringify(snapshot)), submittedById: sub,
        submittedAt: now, currentApproverId, decidedById: null, decidedAt: null, decisionComment: null,
        submissionSource: 'manual', submissionDueAt: null },
    });
    if (!updated.count) return reply.code(409).send({ error: 'amendment_already_submitted' });
    if (currentApproverId) await createInboxNotification({
      tenantId, userId: currentApproverId, type: 'dcr.amendment_submitted', category: 'manager', severity: 'warning',
      title: 'DCR amendment submitted', body: 'Late activity was submitted as an amendment to an approved DCR.',
      deepLink: `/dcr?report=${encodeURIComponent(parsed.data.id)}`, sourceType: 'dcr_amendment', sourceEntityId: amendment.id,
      dedupeKey: `dcr-amendment-submitted:${amendment.id}:${now.toISOString()}`, pushRequired: true,
      subjectUserId: sub, recipientBasis: 'current_approver',
    });
    void enqueueAudit({ tenantId, userId: sub, action: 'submit_amendment', entityType: 'dcr', entityId: parsed.data.id,
      diff: { revision: amendment.revision, visitIds: amendment.visitIds,
        detailingSessionIds: amendment.detailingSessionIds }, ip: req.ip });
    return { id: amendment.id, revision: amendment.revision, status: 'submitted', currentApproverId };
  });

  app.patch("/:id/amendments/:revision/approve", { preHandler: app.requireRole(["manager"]) }, async (req, reply) => {
    const params = z.object({ id: z.string(), revision: z.coerce.number().int().positive() }).safeParse(req.params);
    const body = ActionBody.safeParse(req.body ?? {});
    if (!params.success) return reply.code(400).send({ error: params.error.flatten() });
    if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
    const { tenantId, sub } = req.user;
    if (req.user.role !== "manager") return reply.code(403).send({ error: "NOT_CURRENT_REVIEWER" });
    const amendment = await prisma.dcrRevision.findFirst({ where: { tenantId, dcrId: params.data.id, revision: params.data.revision, kind: 'amendment' },
      include: { dcr: { select: { repId: true } } } });
    if (!amendment) return reply.code(404).send({ error: 'Not found' });
    if (!(await assertRepVisible(req.user, amendment.dcr.repId))) return reply.code(403).send({ error: 'Forbidden' });
    if (amendment.status !== 'submitted') return reply.code(409).send({ error: 'amendment_not_submitted' });
    if (amendment.dcr.repId === sub || amendment.currentApproverId !== sub && !await canReviewDescendant(tenantId, sub, amendment.dcr.repId, "dcr")) return reply.code(403).send({ error: 'NOT_CURRENT_REVIEWER' });
    const now = new Date();
    const changed = await prisma.$transaction(async tx => {
      if (!await isEligibleDcrReviewer(tenantId, sub, tx)) return false;
      if (amendment.currentApproverId !== sub && !await canReviewDescendant(tenantId, sub, amendment.dcr.repId, "dcr", tx)) return false;
      const result = await tx.dcrRevision.updateMany({ where: { id: amendment.id, status: 'submitted', submittedAt: amendment.submittedAt, currentApproverId: amendment.currentApproverId }, data: { status: 'approved', currentApproverId: null,
        decidedById: sub, decidedAt: now, decisionComment: body.data.comment ?? 'Approved' } });
      if (result.count) await closeApprovalNotifications(tx, tenantId, "dcr_amendment", amendment.id, amendment.currentApproverId);
      return result.count === 1;
    });
    if (!changed) return reply.code(409).send({ error: 'stale_amendment' });
    await reapplyRevisionIssues(amendment.id, { userId: sub, role: req.user.role, ip: req.ip, userAgent: req.headers['user-agent'] });
    await createInboxNotification({ tenantId, userId: amendment.dcr.repId, type: 'dcr.amendment_approved', category: 'approval', severity: 'info',
      title: 'DCR amendment approved', body: `Amendment ${amendment.revision} was approved.`, deepLink: `/dcr?report=${encodeURIComponent(params.data.id)}`,
      sourceType: 'dcr_amendment', sourceEntityId: amendment.id, dedupeKey: `dcr-amendment-approved:${amendment.id}`,
      pushRequired: true, subjectUserId: amendment.dcr.repId, recipientBasis: 'self' });
    void enqueueAudit({ tenantId, userId: sub, action: 'approve_amendment', entityType: 'dcr', entityId: params.data.id,
      diff: { revision: amendment.revision, comment: body.data.comment ?? null }, ip: req.ip });
    void refreshAttendanceForDcr(tenantId, params.data.id).catch(() => {});
    return { id: amendment.id, revision: amendment.revision, status: 'approved' };
  });

  app.patch("/:id/amendments/:revision/reject", { preHandler: app.requireRole(["manager"]) }, async (req, reply) => {
    const params = z.object({ id: z.string(), revision: z.coerce.number().int().positive() }).safeParse(req.params);
    const body = ActionBody.safeParse(req.body ?? {});
    if (!params.success) return reply.code(400).send({ error: params.error.flatten() });
    if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
    const { tenantId, sub } = req.user;
    if (req.user.role !== "manager") return reply.code(403).send({ error: "NOT_CURRENT_REVIEWER" });
    const amendment = await prisma.dcrRevision.findFirst({ where: { tenantId, dcrId: params.data.id, revision: params.data.revision, kind: 'amendment' },
      include: { dcr: { select: { repId: true } } } });
    if (!amendment) return reply.code(404).send({ error: 'Not found' });
    if (!(await assertRepVisible(req.user, amendment.dcr.repId))) return reply.code(403).send({ error: 'Forbidden' });
    if (amendment.status !== 'submitted') return reply.code(409).send({ error: 'amendment_not_submitted' });
    if (amendment.dcr.repId === sub || amendment.currentApproverId !== sub && !await canReviewDescendant(tenantId, sub, amendment.dcr.repId, "dcr")) return reply.code(403).send({ error: 'NOT_CURRENT_REVIEWER' });
    const now = new Date();
    const changed = await prisma.$transaction(async tx => {
      if (!await isEligibleDcrReviewer(tenantId, sub, tx)) return false;
      if (amendment.currentApproverId !== sub && !await canReviewDescendant(tenantId, sub, amendment.dcr.repId, "dcr", tx)) return false;
      const result = await tx.dcrRevision.updateMany({ where: { id: amendment.id, status: 'submitted', submittedAt: amendment.submittedAt, currentApproverId: amendment.currentApproverId }, data: { status: 'rejected', currentApproverId: null,
        decidedById: sub, decidedAt: now, decisionComment: body.data.comment ?? 'Rejected' } });
      if (result.count) await closeApprovalNotifications(tx, tenantId, "dcr_amendment", amendment.id, amendment.currentApproverId);
      return result.count === 1;
    });
    if (!changed) return reply.code(409).send({ error: 'stale_amendment' });
    await reverseRevisionIssues(amendment.id, { userId: sub, role: req.user.role, ip: req.ip, userAgent: req.headers['user-agent'] });
    await createInboxNotification({ tenantId, userId: amendment.dcr.repId, type: 'dcr.amendment_rejected', category: 'approval', severity: 'warning',
      title: 'DCR amendment returned', body: body.data.comment ?? `Amendment ${amendment.revision} needs correction.`, deepLink: `/dcr?report=${encodeURIComponent(params.data.id)}`,
      sourceType: 'dcr_amendment', sourceEntityId: amendment.id, dedupeKey: `dcr-amendment-rejected:${amendment.id}:${now.toISOString()}`,
      pushRequired: true, subjectUserId: amendment.dcr.repId, recipientBasis: 'self' });
    void enqueueAudit({ tenantId, userId: sub, action: 'reject_amendment', entityType: 'dcr', entityId: params.data.id,
      diff: { revision: amendment.revision, comment: body.data.comment ?? null }, ip: req.ip });
    return { id: amendment.id, revision: amendment.revision, status: 'rejected' };
  });

  // Edit own draft DCR (visitsCount, joint-work teammates, schedule deviation)
  app.patch("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const EditBody = z.object({
      visitsCount: z.coerce.number().int().min(0).optional(),
      isJointWork: z.boolean().optional(),
      jointWithIds: z.array(z.string()).max(10).optional(),
      hasDeviation: z.boolean().optional(),
      deviationReason: z.string().max(500).nullish(),
    });
    const parsed = EditBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const existing = await prisma.dcr.findFirst({ where: { id, tenantId, repId: sub } });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    if (existing.status !== "draft") return reply.code(409).send({ error: "not_a_draft" });

    // Validate joint-work teammates belong to this tenant and exclude self.
    let jointWithIds: string[] | undefined;
    if (parsed.data.jointWithIds !== undefined) {
      const unique = [...new Set(parsed.data.jointWithIds)].filter((tid) => tid !== sub);
      if (unique.length) {
        const found = await prisma.user.count({ where: { id: { in: unique }, tenantId } });
        if (found !== unique.length) return reply.code(400).send({ error: "invalid_teammate", message: "One or more teammates were not found." });
      }
      jointWithIds = unique;
    }

    const dcr = await prisma.dcr.update({
      where: { id },
      data: {
        ...(parsed.data.visitsCount !== undefined ? { visitsCount: parsed.data.visitsCount } : {}),
        ...(jointWithIds !== undefined ? { jointWithIds, isJointWork: jointWithIds.length > 0 } : {}),
        ...(parsed.data.isJointWork !== undefined ? { isJointWork: parsed.data.isJointWork } : {}),
        ...(parsed.data.hasDeviation !== undefined ? { hasDeviation: parsed.data.hasDeviation } : {}),
        ...(parsed.data.deviationReason !== undefined ? { deviationReason: parsed.data.deviationReason ?? null } : {}),
      },
    });
    void enqueueAudit({ tenantId, userId: sub, action: "edit", entityType: "dcr", entityId: id, ip: req.ip });
    return {
      id: dcr.id,
      visitsCount: dcr.visitsCount,
      isJointWork: dcr.isJointWork,
      jointWithIds: dcr.jointWithIds,
      hasDeviation: dcr.hasDeviation,
      deviationReason: dcr.deviationReason,
    };
  });

  app.patch(
    "/:id/approve",
    { preHandler: app.requireRole(["manager"]) },
    async (req, reply) => {
      const parsed = ActionBody.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { id } = req.params as { id: string };
      const { tenantId, sub } = req.user;
      if (req.user.role !== "manager") return reply.code(403).send({ error: "NOT_CURRENT_REVIEWER" });
      const existing = await prisma.dcr.findFirst({ where: { id, tenantId } });
      if (!existing) return reply.code(404).send({ error: "Not found" });
      if (existing.status === "not_required") return reply.code(409).send({ error: "dcr_not_required" });
      if (existing.status !== "submitted") return reply.code(409).send({ error: "DCR_NOT_SUBMITTED", message: "Only a submitted DCR can be approved." });
      // `GET /:id` checked visibility and the decision routes did not, so any
      // manager in the tenant could approve any rep's report in any territory.
      if (!(await assertRepVisible(req.user, existing.repId))) {
        return reply.code(403).send({ error: "Forbidden" });
      }
      // Visibility is not authority. A manager two levels up can see this
      // report and is still not the person deciding it -- it reaches them when
      // the manager below passes it up.
      if (existing.repId === sub) return reply.code(403).send({ error: "SELF_REVIEW_FORBIDDEN" });
      if (existing.currentApproverId !== sub && !await canReviewDescendant(tenantId, sub, existing.repId, "dcr")) return reply.code(403).send({ error: "NOT_CURRENT_REVIEWER" });
      if (parsed.data.expectedWorkflowVersion != null && parsed.data.expectedWorkflowVersion !== existing.workflowVersion) {
        return reply.code(409).send({ error: "STALE_DCR_VERSION" });
      }
      const decidedAt = new Date();
      const changed = await prisma.$transaction(async (tx) => {
        if (!await isEligibleDcrReviewer(tenantId, sub, tx)) return false;
        if (existing.currentApproverId !== sub && !await canReviewDescendant(tenantId, sub, existing.repId, "dcr", tx)) return false;
        const updated = await tx.dcr.updateMany({
          where: { id, tenantId, status: "submitted", currentApproverId: existing.currentApproverId, workflowVersion: existing.workflowVersion },
          data: {
          status: "approved",
          currentApproverId: null,
          approvedById: sub,
          approvedAt: decidedAt,
          approverComment: parsed.data.comment ?? "Approved",
          workflowVersion: { increment: 1 },
        } });
        if (!updated.count) return false;
        await closeApprovalNotifications(tx, tenantId, "dcr", id, existing.currentApproverId);
        await tx.dcrRevision.updateMany({ where: { tenantId, dcrId: id, revision: existing.revision, status: "submitted", currentApproverId: existing.currentApproverId },
          data: { status: "approved", currentApproverId: null, decidedById: sub, decidedAt, decisionComment: parsed.data.comment ?? "Approved" } });
        await recordApprovalStep(tx, { tenantId, entityType: "dcr", entityId: id, action: "approved", actorId: sub, fromUserId: existing.currentApproverId, comment: parsed.data.comment ?? "Approved" });
        return true;
      });
      if (!changed) return reply.code(409).send({ error: "STALE_DCR_VERSION" });
      // Symmetric with rejection: a day that was bounced back had its samples
      // credited to the shelf, so approving the corrected report takes them out
      // again. A no-op for a day that went straight through — the marker on the
      // DCR is what tells the two apart.
      const actor = { userId: sub, role: req.user.role, ip: req.ip, userAgent: req.headers["user-agent"] };
      await reapplyDayIssues(id, actor);
      await closeDaySampleReservations(id);
      void enqueueAudit({
        tenantId,
        userId: sub,
        action: "approve",
        entityType: "dcr",
        entityId: id,
        diff: { comment: parsed.data.comment ?? null },
        ip: req.ip,
      });
      void refreshAttendanceForDcr(tenantId, id).catch(() => {});
      void notificationsQueue.add("dcr_approved", { dcrId: id, decision: "approved", comment: parsed.data.comment }).catch(() => {});
      return prisma.dcr.findUnique({ where: { id } });
    },
  );

  app.patch(
    "/:id/reject",
    { preHandler: app.requireRole(["manager"]) },
    async (req, reply) => {
      const parsed = ActionBody.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { id } = req.params as { id: string };
      const { tenantId, sub } = req.user;
      if (req.user.role !== "manager") return reply.code(403).send({ error: "NOT_CURRENT_REVIEWER" });
      const existing = await prisma.dcr.findFirst({ where: { id, tenantId } });
      if (!existing) return reply.code(404).send({ error: "Not found" });
      if (existing.status === "not_required") return reply.code(409).send({ error: "dcr_not_required" });
      if (existing.status !== "submitted") return reply.code(409).send({ error: "DCR_NOT_SUBMITTED", message: "Only a submitted DCR can be returned." });
      // `GET /:id` checked this and the decision routes did not, so any manager
      // in the tenant could approve any rep's report in any territory.
      if (!(await assertRepVisible(req.user, existing.repId))) {
        return reply.code(403).send({ error: "Forbidden" });
      }
      if (existing.repId === sub) return reply.code(403).send({ error: "SELF_REVIEW_FORBIDDEN" });
      if (existing.currentApproverId !== sub && !await canReviewDescendant(tenantId, sub, existing.repId, "dcr")) return reply.code(403).send({ error: "NOT_CURRENT_REVIEWER" });
      if (parsed.data.expectedWorkflowVersion != null && parsed.data.expectedWorkflowVersion !== existing.workflowVersion) {
        return reply.code(409).send({ error: "STALE_DCR_VERSION" });
      }
      const decidedAt = new Date();
      const changed = await prisma.$transaction(async (tx) => {
        if (!await isEligibleDcrReviewer(tenantId, sub, tx)) return false;
        if (existing.currentApproverId !== sub && !await canReviewDescendant(tenantId, sub, existing.repId, "dcr", tx)) return false;
        const updated = await tx.dcr.updateMany({ where: { id, tenantId, status: "submitted", currentApproverId: existing.currentApproverId, workflowVersion: existing.workflowVersion }, data: {
          status: "rejected",
          currentApproverId: null,
          approvedById: sub,
          approvedAt: decidedAt,
          approverComment: parsed.data.comment ?? "Rejected",
          workflowVersion: { increment: 1 }, submissionDueAt: null,
        } });
        if (!updated.count) return false;
        await closeApprovalNotifications(tx, tenantId, "dcr", id, existing.currentApproverId);
        await tx.dcrRevision.updateMany({ where: { tenantId, dcrId: id, revision: existing.revision, status: "submitted", currentApproverId: existing.currentApproverId },
          data: { status: "rejected", currentApproverId: null, decidedById: sub, decidedAt, decisionComment: parsed.data.comment ?? "Rejected" } });
        await recordApprovalStep(tx, { tenantId, entityType: "dcr", entityId: id, action: "rejected", actorId: sub, fromUserId: existing.currentApproverId, toUserId: existing.repId, comment: parsed.data.comment ?? "Rejected" });
        return true;
      });
      if (!changed) return reply.code(409).send({ error: "STALE_DCR_VERSION" });
      // Stock moves when a visit is logged, not when the report is approved, so
      // a rejected day left its samples deducted: the manager has said the day
      // did not happen as reported and the shelf still showed them gone.
      // Idempotent — rejecting twice cannot credit twice.
      const actor = { userId: sub, role: req.user.role, ip: req.ip, userAgent: req.headers["user-agent"] };
      await reverseDayIssues(id, actor);
      void enqueueAudit({
        tenantId,
        userId: sub,
        action: "reject",
        entityType: "dcr",
        entityId: id,
        diff: { comment: parsed.data.comment ?? null },
        ip: req.ip,
      });
      void notificationsQueue.add("dcr_rejected", { dcrId: id, decision: "rejected", comment: parsed.data.comment }).catch(() => {});
      return prisma.dcr.findUnique({ where: { id } });
    },
  );

  app.patch("/:id/reassign", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req, reply) => {
    const body = z.object({ reviewerId: z.string().min(1), reason: z.string().trim().min(5).max(500), expectedWorkflowVersion: z.coerce.number().int().min(0) }).safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    if (!["admin", "super_admin"].includes(req.user.role)) return reply.code(403).send({ error: "Forbidden" });
    const report = await prisma.dcr.findFirst({ where: { id, tenantId }, select: { id: true, repId: true, status: true, revision: true, currentApproverId: true, workflowVersion: true } });
    if (!report) return reply.code(404).send({ error: "Not found" });
    if (report.status !== "submitted") return reply.code(409).send({ error: "DCR_NOT_SUBMITTED" });
    if (report.workflowVersion !== body.data.expectedWorkflowVersion) return reply.code(409).send({ error: "STALE_DCR_VERSION" });
    if (body.data.reviewerId === report.repId || !(await isEligibleDcrReviewer(tenantId, body.data.reviewerId))) {
      return reply.code(409).send({ error: "NO_ELIGIBLE_REVIEWER", message: "Select an active manager with full DCR review access." });
    }
    const changed = await prisma.$transaction(async (tx) => {
      const updated = await tx.dcr.updateMany({ where: { id, tenantId, status: "submitted", workflowVersion: report.workflowVersion },
        data: { currentApproverId: body.data.reviewerId, workflowVersion: { increment: 1 } } });
      if (!updated.count) return false;
      await tx.dcrRevision.updateMany({ where: { tenantId, dcrId: id, revision: report.revision, status: "submitted" }, data: { currentApproverId: body.data.reviewerId } });
      if (report.currentApproverId) await tx.notification.updateMany({ where: { tenantId, userId: report.currentApproverId, sourceType: "dcr", sourceEntityId: id, readAt: null }, data: { readAt: new Date(), pushStatus: "not_required" } });
      await recordApprovalStep(tx, { tenantId, entityType: "dcr", entityId: id, action: "reassigned", actorId: sub, fromUserId: report.currentApproverId, toUserId: body.data.reviewerId, comment: body.data.reason });
      await createInboxNotification({ tenantId, userId: body.data.reviewerId, type: "dcr.reassigned", category: "manager", severity: "warning",
        title: "DCR assigned for review", body: body.data.reason, deepLink: `/dcr?report=${encodeURIComponent(id)}`,
        sourceType: "dcr", sourceEntityId: id, dedupeKey: `dcr-reassigned:${id}:${report.workflowVersion + 1}`,
        pushRequired: true, subjectUserId: report.repId, recipientBasis: "current_approver" }, tx);
      return true;
    });
    if (!changed) return reply.code(409).send({ error: "STALE_DCR_VERSION" });
    void enqueueAudit({ tenantId, userId: sub, action: "reassign", entityType: "dcr", entityId: id,
      diff: { from: report.currentApproverId, to: body.data.reviewerId, reason: body.data.reason }, ip: req.ip });
    return { id, status: "submitted", currentApproverId: body.data.reviewerId, workflowVersion: report.workflowVersion + 1 };
  });

  // Bulk reject — managers may decide only work assigned to them.
  app.patch(
    "/bulk-reject",
    { preHandler: app.requireRole(["manager"]) },
    async (req, reply) => {
      const BulkBody = z.object({
        dcrIds: z.array(z.string()).min(1).max(200),
        comment: z.string().optional(),
      });
      const parsed = BulkBody.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { tenantId, sub } = req.user;
      if (req.user.role !== "manager") return reply.code(403).send({ error: "NOT_CURRENT_REVIEWER" });
      // Only the reports actually waiting on this person.
      //
      // These two routes previously filtered on `tenantId` alone -- no scope
      // check of any kind -- so any manager could decide up to 200 arbitrary
      // report ids belonging to any rep in the tenant. The single-DCR routes
      // were corrected for exactly this and the bulk ones were missed, which is
      // the more dangerous half: one call, two hundred reports.
      //
      // An admin is unrestricted here, consistently with every other scope in
      // the app, but still cannot decide their own report.
      const targets = await prisma.dcr.findMany({ where: { tenantId, id: { in: parsed.data.dcrIds }, status: "submitted", OR: [{ currentApproverId: sub }, { repId: { in: await reportingApprovalSubjects(tenantId, sub, "dcr") } }], repId: { not: sub } }, select: { id: true, repId: true, currentApproverId: true, revision: true, workflowVersion: true } });
      const decidedAt = new Date();
      const targetIds: string[] = [];
      for (const target of targets) {
        const changed = await prisma.$transaction(async (tx) => {
          if (!await isEligibleDcrReviewer(tenantId, sub, tx)) return false;
          if (target.currentApproverId !== sub && !await canReviewDescendant(tenantId, sub, target.repId, "dcr", tx)) return false;
          const updated = await tx.dcr.updateMany({ where: { id: target.id, tenantId, status: "submitted", currentApproverId: target.currentApproverId, repId: { not: sub }, workflowVersion: target.workflowVersion }, data: {
            status: "rejected", currentApproverId: null, approvedById: sub, approvedAt: decidedAt,
            approverComment: parsed.data.comment ?? "Bulk rejected", workflowVersion: { increment: 1 },
          } });
          if (!updated.count) return false;
          await closeApprovalNotifications(tx, tenantId, "dcr", target.id, target.currentApproverId);
          await tx.dcrRevision.updateMany({ where: { tenantId, dcrId: target.id, revision: target.revision, status: "submitted", currentApproverId: target.currentApproverId }, data: { status: "rejected", currentApproverId: null, decidedById: sub, decidedAt, decisionComment: parsed.data.comment ?? "Bulk rejected" } });
          await recordApprovalStep(tx, { tenantId, entityType: "dcr", entityId: target.id, action: "rejected", actorId: sub, fromUserId: target.currentApproverId, comment: parsed.data.comment ?? "Bulk rejected" });
          return true;
        });
        if (changed) targetIds.push(target.id);
      }
      // One at a time on purpose: each day credits a different set of shelves,
      // and a failure on one report must not take the rest of the batch with it.
      const actorBulk = { userId: sub, role: req.user.role, ip: req.ip, userAgent: req.headers["user-agent"] };
      for (const dcrId of targetIds) {
        await reverseDayIssues(dcrId, actorBulk).catch(() => {});
      }
      void enqueueAudit({
        tenantId,
        userId: sub,
        action: "bulk_reject",
        entityType: "dcr",
        entityId: targetIds.join(","),
        diff: { count: targetIds.length },
        ip: req.ip,
      });
      return { count: targetIds.length };
    },
  );

  // Bulk approve — manager+/admin+. Returns the count of updated rows.
  app.patch(
    "/bulk-approve",
    { preHandler: app.requireRole(["manager"]) },
    async (req, reply) => {
      const BulkBody = z.object({ dcrIds: z.array(z.string()).min(1).max(200) });
      const parsed = BulkBody.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { tenantId, sub } = req.user;
      if (req.user.role !== "manager") return reply.code(403).send({ error: "NOT_CURRENT_REVIEWER" });
      // Only the reports actually waiting on this person.
      //
      // These two routes previously filtered on `tenantId` alone -- no scope
      // check of any kind -- so any manager could decide up to 200 arbitrary
      // report ids belonging to any rep in the tenant. The single-DCR routes
      // were corrected for exactly this and the bulk ones were missed, which is
      // the more dangerous half: one call, two hundred reports.
      //
      // An admin is unrestricted here, consistently with every other scope in
      // the app, but still cannot decide their own report.
      const targets = await prisma.dcr.findMany({ where: { tenantId, id: { in: parsed.data.dcrIds }, status: "submitted", OR: [{ currentApproverId: sub }, { repId: { in: await reportingApprovalSubjects(tenantId, sub, "dcr") } }], repId: { not: sub } }, select: { id: true, repId: true, currentApproverId: true, revision: true, workflowVersion: true } });
      const decidedAt = new Date();
      const targetIds: string[] = [];
      for (const target of targets) {
        const changed = await prisma.$transaction(async (tx) => {
          if (!await isEligibleDcrReviewer(tenantId, sub, tx)) return false;
          if (target.currentApproverId !== sub && !await canReviewDescendant(tenantId, sub, target.repId, "dcr", tx)) return false;
          const updated = await tx.dcr.updateMany({ where: { id: target.id, tenantId, status: "submitted", currentApproverId: target.currentApproverId, repId: { not: sub }, workflowVersion: target.workflowVersion }, data: {
            status: "approved", currentApproverId: null, approvedById: sub, approvedAt: decidedAt,
            approverComment: "Bulk approved", workflowVersion: { increment: 1 },
          } });
          if (!updated.count) return false;
          await closeApprovalNotifications(tx, tenantId, "dcr", target.id, target.currentApproverId);
          await tx.dcrRevision.updateMany({ where: { tenantId, dcrId: target.id, revision: target.revision, status: "submitted", currentApproverId: target.currentApproverId }, data: { status: "approved", currentApproverId: null, decidedById: sub, decidedAt, decisionComment: "Bulk approved" } });
          await recordApprovalStep(tx, { tenantId, entityType: "dcr", entityId: target.id, action: "approved", actorId: sub, fromUserId: target.currentApproverId, comment: "Bulk approved" });
          return true;
        });
        if (changed) targetIds.push(target.id);
      }
      // Same reasoning as the bulk rejection: per day, and a failure on one
      // must not abandon the rest.
      const actorBulk = { userId: sub, role: req.user.role, ip: req.ip, userAgent: req.headers["user-agent"] };
      for (const dcrId of targetIds) {
        await reapplyDayIssues(dcrId, actorBulk).catch(() => {});
        void refreshAttendanceForDcr(tenantId, dcrId).catch(() => {});
        await closeDaySampleReservations(dcrId).catch(() => {});
      }
      void enqueueAudit({
        tenantId,
        userId: sub,
        action: "bulk_approve",
        entityType: "dcr",
        entityId: targetIds.join(","),
        diff: { count: targetIds.length },
        ip: req.ip,
      });
      return { count: targetIds.length };
    },
  );
};
