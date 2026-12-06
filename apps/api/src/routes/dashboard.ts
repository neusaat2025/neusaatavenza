import type { FastifyPluginAsync } from "fastify";
import { reportingApprovalSubjects } from "../services/reporting-approval.service.js";
import { prisma } from "../db.js";
import { workDateFor } from "../services/field-day.service.js";
import { pendingExpenseQueueWhere } from "../lib/approval-queue.js";
import { redis } from "../queues.js";
import { repScopeWhere, visibleRepIds } from "../lib/access-control.js";
import { companionSnapshot } from "../services/companion.service.js";
import { warehouseDashboard } from "../services/warehouse.service.js";
import { approvedWorkdayPlan } from "../services/payroll/approved-workday-plan.js";
import { activityConfirmation, closedWorkday, verifiedWorkCheckin } from "../services/payroll/workday-activity.js";
import { dashboardContext, dashboardQuery, dashboardRead } from '../services/dashboard-v2.js';

const CACHE_TTL = 300; // 5 minutes

async function cacheGet<T>(key: string): Promise<T | null> {
  try {
    const raw = await redis.get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch { return null; }
}

async function cacheSet(key: string, value: unknown): Promise<void> {
  try { await redis.setex(key, CACHE_TTL, JSON.stringify(value)); } catch { /* best-effort */ }
}

function dayStart(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

/**
 * A stable cache-key fragment for what this caller may see.
 *
 * `/stats`, `/summary` and `/activity` used a key of `dashboard:*:${tenantId}`
 * alone. Now that the payload differs per caller, that key would serve one
 * rep's dashboard to the next person who asked — so the scope is part of it.
 * `null` (a tenant admin) is a single shared bucket, which is what it was.
 */
function scopeKey(ids: string[] | null): string {
  if (ids === null) return "tenant";
  if (ids.length === 0) return "none";
  return [...ids].sort().join(",");
}

/**
 * Reps this caller may count as "active", and the `repId` filter for their
 * own records. A tenant admin gets no filter at all.
 */
async function dashboardScope(user: Parameters<typeof visibleRepIds>[0], own = false) {
  const visibleIds = own ? [user.sub] : await visibleRepIds(user);
  // Dashboards describe the current workforce. Keep former employees on their
  // historical records, but never count or name them in today's roll-ups.
  const ids = (await prisma.user.findMany({
    where: {
      tenantId: user.tenantId,
      accountStatus: "ACTIVE",
      OR: [{ hrmsEmployeeId: null }, { hrmsStatus: "active" }],
      ...(own ? {} : { role: "mr" as const }),
      ...(visibleIds === null ? {} : { id: { in: visibleIds } }),
    },
    select: { id: true },
  })).map((row) => row.id);
  return {
    ids,
    key: scopeKey(ids),
    /** Spread into a `where` on any model with a `repId`. */
    repWhere: { repId: { in: ids } },
    /** Spread into a `where` on `User` for the active-rep count. */
    userWhere: { id: { in: ids }, accountStatus: "ACTIVE" as const },
  };
}

function visitTargetKey(visit: { doctorId: string | null; chemistId: string | null; stockistId: string | null; farmId: string | null }) {
  return visit.doctorId ? `doctor:${visit.doctorId}` : visit.chemistId ? `chemist:${visit.chemistId}`
    : visit.stockistId ? `stockist:${visit.stockistId}` : visit.farmId ? `farm:${visit.farmId}` : null;
}

/** The same immutable approved-day source and id/type matching used by Daily Plan. */
async function approvedTodayMetrics(tenantId: string, scopeIds: string[] | null, today: Date, tomorrow: Date) {
  const repIds = scopeIds ?? (await prisma.user.findMany({
    where: { tenantId, role: "mr", accountStatus: "ACTIVE", OR: [{ hrmsEmployeeId: null }, { hrmsStatus: "active" }] }, select: { id: true },
  })).map(row => row.id);
  // Plans and field-day sessions are keyed on the Indian calendar date, not on
  // the server's local midnight (which is the previous UTC date in IST).
  const workDate = workDateFor();
  const [plans, completedVisits] = await Promise.all([
    Promise.all(repIds.map(repId => prisma.$transaction(tx => approvedWorkdayPlan(tx, tenantId, repId, workDate)))),
    prisma.visit.findMany({
      where: { tenantId, repId: { in: repIds }, status: "completed", scheduledAt: { gte: today, lt: tomorrow } },
      select: { repId: true, doctorId: true, chemistId: true, stockistId: true, farmId: true },
    }),
  ]);
  let plannedTotal = 0;
  let plannedCompleted = 0;
  let additionalCompleted = 0;
  const byRep = new Map<string, Set<string>>();
  for (let index = 0; index < repIds.length; index++) {
    const plan = plans[index]!;
    const day = "snapshotDay" in plan ? plan.snapshotDay : null;
    const keys = new Set<string>();
    if (day?.workType === "field") {
      for (const id of day.doctorIds) keys.add(`doctor:${id}`);
      for (const id of day.chemistIds) keys.add(`chemist:${id}`);
      for (const id of day.stockistIds) keys.add(`stockist:${id}`);
      for (const id of day.farmIds) keys.add(`farm:${id}`);
    }
    plannedTotal += keys.size;
    byRep.set(repIds[index]!, keys);
  }
  const matched = new Set<string>();
  for (const visit of completedVisits) {
    const key = visitTargetKey(visit);
    const planKeys = byRep.get(visit.repId);
    if (key && planKeys?.has(key) && !matched.has(`${visit.repId}:${key}`)) {
      matched.add(`${visit.repId}:${key}`);
      plannedCompleted++;
    } else {
      additionalCompleted++;
    }
  }
  const single = plans.length === 1 ? plans[0]! : null;
  const day = single && "snapshotDay" in single ? single.snapshotDay : null;
  return {
    workType: day?.workType ?? (plans.length > 1 ? "mixed" : null),
    planStatus: day ? "approved" : single && "status" in single ? single.status : "missing",
    plannedTotal,
    plannedCompleted,
    plannedRemaining: Math.max(0, plannedTotal - plannedCompleted),
    additionalCompleted,
    attendanceRequired: !!day && !["leave", "holiday"].includes(day.workType),
  };
}

export const dashboardRoutes: FastifyPluginAsync = async (app) => {
  for (const kind of ['overview', 'performance', 'breakdown'] as const) {
    app.get(`/v2/${kind}`, { preHandler: app.authenticate }, async (req, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      const started = performance.now();
      const context = await dashboardContext(req.user, dashboardQuery.parse(req.query));
      const result = context ? await dashboardRead(context, kind) : { version: 2, enabled: false };
      const durationMs = Math.round(performance.now() - started);
      if (durationMs >= 1000) req.log.warn({ event: 'dashboard_read', section: kind, durationMs }, 'Dashboard read slow');
      return result;
    });
  }
  app.get("/warehouse", { preHandler: app.authenticate }, async req => warehouseDashboard(req.user));
  app.get("/companion", { preHandler: app.authenticate }, async (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    return companionSnapshot(req.user, (section, error) => req.log.warn({ err: error, section }, "Companion section unavailable"));
  });
  /**
   * Headline counts + 7-day sparklines, scoped to what the caller may see.
   *
   * This counted every visit, DCR and expense in the tenant for everyone. An
   * MR's "Today's Visits" was the whole company's visit count, and a manager's
   * numbers ignored their team boundary entirely — the same omission that was
   * already fixed on `/upcoming` below.
   */
  app.get("/stats", { preHandler: app.authenticate }, async (req) => {
    const { tenantId } = req.user;
    const scope = await dashboardScope(req.user);
    const cached = await cacheGet<unknown>(`dashboard:stats:${tenantId}:${scope.key}`);
    if (cached) return cached;

    const now = new Date();
    const today = dayStart(now);
    const tomorrow = new Date(today.getTime() + 86_400_000);
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const eightHoursAgo = new Date(now.getTime() - 8 * 3_600_000);
    const sevenDaysAgo = new Date(today.getTime() - 6 * 86_400_000);

    // Main KPI counts + batch source data in parallel
    const [todayVisits, monthVisits, activeReps, pendingDCRs, allVisitsRaw, allDcrsRaw, allExpensesRaw] =
      await Promise.all([
        prisma.visit.count({ where: { tenantId, ...scope.repWhere, scheduledAt: { gte: today, lt: tomorrow } } }),
        prisma.visit.count({ where: { tenantId, ...scope.repWhere, scheduledAt: { gte: monthStart } } }),
        prisma.user.count({ where: { tenantId, ...scope.userWhere, lastCheckInAt: { gte: eightHoursAgo } } }),
        prisma.dcr.count({ where: { tenantId, status: "submitted", ...(req.user.role === "manager" ? { OR: [{ currentApproverId: req.user.sub }, { repId: { in: await reportingApprovalSubjects(tenantId, req.user.sub, "dcr") } }] } : ["admin", "super_admin"].includes(req.user.role) ? { currentApproverId: null } : { repId: "__none__" }) } }),
        // Batch: visits in last 7 days — for sparkline + rep activity
        prisma.visit.findMany({
          where: { tenantId, ...scope.repWhere, scheduledAt: { gte: sevenDaysAgo } },
          select: { scheduledAt: true, repId: true },
        }),
        // Batch: DCRs in last 7 days — for DCR sparkline
        prisma.dcr.findMany({
          where: { tenantId, ...scope.repWhere, date: { gte: sevenDaysAgo } },
          select: { date: true },
        }),
        // Batch: expenses in last 7 days — for expense sparkline
        prisma.expense.findMany({
          where: { tenantId, ...scope.repWhere, date: { gte: sevenDaysAgo } },
          select: { date: true, amount: true },
        }),
      ]);

    // Build real 7-day sparklines from batch data
    const sparkVisits: number[] = [];
    const sparkExpenses: number[] = [];
    const sparkRepActivity: number[] = [];
    const sparkDcrActivity: number[] = [];

    for (let i = 6; i >= 0; i--) {
      const from = new Date(today.getTime() - i * 86_400_000);
      const to = new Date(from.getTime() + 86_400_000);

      const dayVisits = allVisitsRaw.filter((v) => v.scheduledAt >= from && v.scheduledAt < to);
      sparkVisits.push(dayVisits.length);
      sparkRepActivity.push(new Set(dayVisits.map((v) => v.repId)).size);

      sparkDcrActivity.push(allDcrsRaw.filter((d) => d.date >= from && d.date < to).length);

      const expSum = allExpensesRaw
        .filter((e) => e.date >= from && e.date < to)
        .reduce((s, e) => s + Number(e.amount), 0);
      sparkExpenses.push(expSum);
    }

    // Web reads `/stats`, not `/summary`, so the approvals queue is served
    // here too rather than making the dashboard fetch twice.
    const isManager = scope.ids === null || scope.ids.length !== 1;
    const [pendingExpenses, pendingPlans, todayPlan, onDuty] =
      await Promise.all([
        isManager
          ? prisma.expense.count({ where: { tenantId, ...pendingExpenseQueueWhere(req.user, scope.repWhere) } })
          : Promise.resolve(0),
        isManager
          ? prisma.tourPlan.count({ where: { tenantId, ...scope.repWhere, status: "submitted" } })
          : Promise.resolve(0),
        approvedTodayMetrics(tenantId, scope.ids, today, tomorrow),
        prisma.fieldDaySession.count({
          where: {
            tenantId,
            workDate: workDateFor(),
            // `paused` counts as on duty. A rep breaks for lunch several times
            // a day now, and filtering to `active` alone made the attendance
            // figure drop and recover every time one of them did.
            status: { in: ["active", "paused"] },
            ...(scope.ids === null ? {} : { mrId: { in: scope.ids } }),
          },
        }),
      ]);

    const result = {
      todayVisits,
      monthVisits,
      activeReps,
      pendingDCRs,
      teamSubmittedDCRs: await prisma.dcr.count({ where: { tenantId, ...scope.repWhere, status: "submitted" } }),
      approvals: {
        dcrs: isManager ? pendingDCRs : 0,
        expenses: pendingExpenses,
        tourPlans: pendingPlans,
        total: isManager ? pendingDCRs + pendingExpenses + pendingPlans : 0,
      },
      today: { planned: todayPlan.plannedTotal, completed: todayPlan.plannedCompleted, onDuty, ...todayPlan },
      scope: scope.ids === null ? "tenant" : scope.ids.length === 1 ? "self" : "team",
      sparklines: {
        visits:      sparkVisits,
        expenses:    sparkExpenses,
        repActivity: sparkRepActivity,
        dcrActivity: sparkDcrActivity,
      },
    };
    void cacheSet(`dashboard:stats:${tenantId}:${scope.key}`, result);
    return result;
  });

  /**
   * Recent completed visits.
   *
   * Unscoped, this returned every rep's name alongside the doctors they had
   * just visited — to any signed-in user, including an MR. Same scoping as
   * every other cross-rep read.
   */
  app.get("/activity", { preHandler: app.authenticate }, async (req, reply) => {
    const { tenantId } = req.user;
    const scope = await repScopeWhere(req.user);
    if (!scope.ok) return reply.code(403).send({ error: "Forbidden" });
    const visits = await prisma.visit.findMany({
      where: { tenantId, ...scope.where, rep: { is: { accountStatus: 'ACTIVE', OR: [{ hrmsEmployeeId: null }, { hrmsStatus: 'active' }] } }, completedAt: { not: null } },
      orderBy: { completedAt: "desc" },
      take: 10,
      include: { doctor: true, chemist: true, stockist: true, farm: true, rep: true },
    });
    return visits.map((v) => {
      const target = v.doctor ?? v.chemist ?? v.stockist ?? v.farm;
      return {
        id: v.id,
        who: v.rep.name,
        what: `visited ${target?.name ?? "—"}`,
        where: target?.city ?? null,
        at: v.completedAt,
        score: v.feedbackScore,
      };
    });
  });

  // Mobile summary — combines stats + activity in the shape the Flutter app expects.
  // Mobile summary — same numbers as /stats, in the shape the Flutter app
  // expects, and scoped for the same reasons.
  app.get("/summary", { preHandler: app.authenticate }, async (req) => {
    const { tenantId } = req.user;
    const scope = await dashboardScope(req.user, (req.query as { view?: string }).view === 'self');
    // A rep's attendance can change several times in a day and must never sit
    // behind the five-minute dashboard cache after check-in or checkout.
    const cached = scope.ids?.length === 1
      ? null
      : await cacheGet<unknown>(`dashboard:summary:${tenantId}:${scope.key}`);
    if (cached) return cached;
    const now = new Date();
    const today = dayStart(now);
    const tomorrow = new Date(today.getTime() + 86_400_000);
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const eightHoursAgo = new Date(now.getTime() - 8 * 3_600_000);

    const [todayVisits, monthVisits, activeReps, pendingDCRs, recentVisits] = await Promise.all([
      prisma.visit.count({ where: { tenantId, ...scope.repWhere, scheduledAt: { gte: today, lt: tomorrow } } }),
      prisma.visit.count({ where: { tenantId, ...scope.repWhere, scheduledAt: { gte: monthStart } } }),
      prisma.user.count({ where: { tenantId, ...scope.userWhere, lastCheckInAt: { gte: eightHoursAgo } } }),
      prisma.dcr.count({ where: { tenantId, status: "submitted", ...(req.user.role === "manager" ? { OR: [{ currentApproverId: req.user.sub }, { repId: { in: await reportingApprovalSubjects(tenantId, req.user.sub, "dcr") } }] } : ["admin", "super_admin"].includes(req.user.role) ? { currentApproverId: null } : { repId: "__none__" }) } }),
      prisma.visit.findMany({
        where: { tenantId, ...scope.repWhere, completedAt: { not: null } },
        orderBy: { completedAt: "desc" },
        take: 10,
        include: { doctor: true, chemist: true, stockist: true, farm: true, rep: true },
      }),
    ]);

    const sevenDaysAgo = new Date(today.getTime() - 6 * 86_400_000);
    const weekVisits = await prisma.visit.findMany({
      where: { tenantId, ...scope.repWhere, scheduledAt: { gte: sevenDaysAgo } },
      select: { scheduledAt: true },
    });
    const weeklySparkline: number[] = [];
    for (let i = 6; i >= 0; i--) {
      const from = new Date(today.getTime() - i * 86_400_000);
      const to = new Date(from.getTime() + 86_400_000);
      weeklySparkline.push(weekVisits.filter((v) => v.scheduledAt >= from && v.scheduledAt < to).length);
    }

    const isManager = scope.ids === null || scope.ids.length !== 1;

    /**
     * The sections the dashboard needed and did not have.
     *
     * `alerts` was hardcoded `[]` — nothing ever populated it — and there was
     * no attendance, no approvals queue and no "what needs me today". Every
     * count below is scoped the same way the KPIs are.
     */
    const [
      openSessions,
      pendingExpenses,
      pendingPlans,
      myDraftDcrs,
      myPendingExpenses,
      todayPlan,
      unreadAlerts,
      fieldAlerts,
    ] = await Promise.all([
      // Attendance: a field day started today and not yet closed out. Includes
      // `paused` — a rep between check-ins is on duty, not absent.
      prisma.fieldDaySession.count({
        where: {
          tenantId,
          workDate: workDateFor(),
          status: { in: ["active", "paused"] },
          ...(scope.ids === null ? {} : { mrId: { in: scope.ids } }),
        },
      }),
      prisma.expense.count({ where: { tenantId, ...pendingExpenseQueueWhere(req.user, scope.repWhere) } }),
      prisma.tourPlan.count({ where: { tenantId, ...scope.repWhere, status: "submitted" } }),
      // A rep's own backlog — drafts only they can submit.
      prisma.dcr.count({ where: { tenantId, repId: req.user.sub, status: { in: ["draft", "rejected"] } } }),
      prisma.expense.count({ where: { tenantId, ...scope.repWhere, status: "pending" } }),
      approvedTodayMetrics(tenantId, scope.ids, today, tomorrow),
      // `Alert` is tenant-wide with no rep column, so it is only meaningful
      // to someone who owns the whole tenant view.
      scope.ids === null
        ? prisma.alert.findMany({
            where: { tenantId, isRead: false },
            orderBy: [{ severity: "desc" }, { createdAt: "desc" }],
            take: 5,
            select: { id: true, title: true, body: true, severity: true, createdAt: true },
          })
        : Promise.resolve([]),
      // Field-day alerts do carry an mrId, so they scope cleanly.
      prisma.fieldDayAlert.findMany({
        where: {
          tenantId,
          status: { in: ["open", "acknowledged"] },
          ...(scope.ids === null ? {} : { mrId: { in: scope.ids } }),
        },
        orderBy: [{ severity: "desc" }, { createdAt: "desc" }],
        take: 5,
        select: { id: true, title: true, body: true, severity: true, createdAt: true },
      }),
    ]);

    // `AlertSeverity` is info | warning | critical; the clients speak
    // info | warn | danger.
    const toneOf = (severity: string): "info" | "warn" | "danger" =>
      severity === "critical" || severity === "high" ? "danger"
        : severity === "warning" || severity === "medium" ? "warn"
        : "info";

    const alerts = [...unreadAlerts, ...fieldAlerts]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, 6)
      .map((a) => ({
        id: a.id,
        message: a.title,
        detail: a.body,
        severity: toneOf(a.severity),
        at: a.createdAt.toISOString(),
      }));

    let attendance: Record<string, unknown> | null = null;
    if (scope.ids?.length === 1) {
      const repId = scope.ids[0]!;
      const workDate = workDateFor();
      const [plan, session] = await Promise.all([
        prisma.$transaction((tx) => approvedWorkdayPlan(tx, tenantId, repId, workDate)),
        prisma.fieldDaySession.findFirst({
          where: { tenantId, mrId: repId, workDate },
          include: { segments: { orderBy: { sequence: "asc" } }, events: { orderBy: { occurredAt: "asc" } } },
        }),
      ]);
      const day = "snapshotDay" in plan ? plan.snapshotDay : null;
      const required = !!day && !["leave", "holiday"].includes(day.workType);
      const nonField = !!day && ["office", "meeting", "training", "travel"].includes(day.workType);
      const checkedIn = session ? verifiedWorkCheckin(session) : false;
      const checkedOut = session ? closedWorkday(session) : false;
      const revisionId = "approvedRevisionId" in plan ? plan.approvedRevisionId : null;
      const confirmation = session && revisionId ? activityConfirmation(session, revisionId) : null;
      const attendanceReview = session
        ? await prisma.workdayAttendanceReview.findFirst({
            where: { tenantId, sessionId: session.id, status: { not: "superseded" } },
            orderBy: { updatedAt: "desc" },
            select: { status: true, currentReviewerId: true, decisionComment: true, decidedById: true, decidedAt: true, reasonCodes: true },
          })
        : null;
      const reviewUserIds = [attendanceReview?.currentReviewerId, attendanceReview?.decidedById]
        .filter((id): id is string => !!id);
      const reviewUsers = reviewUserIds.length
        ? await prisma.user.findMany({ where: { tenantId, id: { in: reviewUserIds } }, select: { id: true, name: true } })
        : [];
      const reviewNames = new Map(reviewUsers.map((user) => [user.id, user.name]));
      const reviewOpen = attendanceReview != null && ["pending", "returned", "rejected"].includes(attendanceReview.status);
      const state = !required
        ? "completed"
        : !session || session.segments.length === 0
          ? "not_started"
          : reviewOpen || session.requiresReview || !checkedIn
            ? "review_required"
            : !checkedOut
              ? "checked_in"
              : nonField && !confirmation
                ? "awaiting_confirmation"
                : "completed";
      attendance = {
        workType: day?.workType ?? null,
        approvalStatus: day ? "approved" : ("status" in plan ? plan.status : "missing"),
        attendanceRequired: required,
        state,
        sessionId: session?.id ?? null,
        checkedInAt: session?.segments[0]?.startedAt ?? null,
        checkedOutAt: checkedOut ? session?.segments.at(-1)?.endedAt ?? null : null,
        activityConfirmation: confirmation ? {
          confirmedAt: confirmation.occurredAt,
          summary: (confirmation.payload as { summary?: string }).summary ?? null,
        } : null,
        // Purpose and outcome are distinct evidence: the former is frozen in
        // the approved plan, while the latter is submitted after checkout.
        plannedActivity: nonField ? day?.notes ?? null : null,
        completedOutcome: confirmation ? (confirmation.payload as { summary?: string }).summary ?? null : null,
        review: attendanceReview ? {
          status: attendanceReview.status,
          currentReviewerId: attendanceReview.currentReviewerId,
          currentReviewerName: attendanceReview.currentReviewerId ? reviewNames.get(attendanceReview.currentReviewerId) ?? "Reviewer" : null,
          decisionComment: attendanceReview.decisionComment,
          decidedById: attendanceReview.decidedById,
          decidedByName: attendanceReview.decidedById ? reviewNames.get(attendanceReview.decidedById) ?? "Reviewer" : null,
          decidedAt: attendanceReview.decidedAt,
        } : null,
        reviewReasons: state === "review_required"
          ? [...new Set([
              ...(attendanceReview?.reasonCodes ?? []),
              session?.reviewReason ?? (!checkedIn ? "check_in_not_verified" : "attendance_review_required"),
            ])]
          : [],
      };
    }

    const summary = {
      visitsToday: todayVisits,
      monthVisits,
      activeReps,
      pendingDcrs: pendingDCRs,
      weeklySparkline,
      // Today at a glance — what the field user opens the app to check.
      today: {
        planned: todayPlan.plannedTotal,
        completed: todayPlan.plannedCompleted,
        onDuty: openSessions,
        ...todayPlan,
      },
      // Manager/admin queue. A rep sees zeroes here and the clients hide it.
      approvals: {
        dcrs: isManager ? pendingDCRs : 0,
        expenses: isManager ? pendingExpenses : 0,
        tourPlans: isManager ? pendingPlans : 0,
        total: isManager ? pendingDCRs + pendingExpenses + pendingPlans : 0,
      },
      // The rep's own backlog, which nobody else can clear for them.
      myActions: {
        draftDcrs: myDraftDcrs,
        pendingExpenses: myPendingExpenses,
        visitsRemaining: todayPlan.plannedRemaining,
      },
      recentActivity: recentVisits.map((v) => {
        const target = v.doctor ?? v.chemist ?? v.stockist ?? v.farm;
        return {
          id: v.id,
          title: `Visited ${target?.name ?? "—"}`,
          subtitle: v.rep.name,
          at: v.completedAt,
        };
      }),
      alerts,
      attendance,
      // Lets a client label the numbers honestly: an MR's "Active reps" is
      // themselves, a manager's is their team, an admin's is the tenant.
      scope: scope.ids === null ? "tenant" : scope.ids.length === 1 ? "self" : "team",
    };
    if (scope.ids?.length !== 1) void cacheSet(`dashboard:summary:${tenantId}:${scope.key}`, summary);
    return summary;
  });

  app.get("/upcoming", { preHandler: app.authenticate }, async (req, reply) => {
    const { tenantId } = req.user;
    const now = new Date();
    const in7 = new Date(now.getTime() + 7 * 86_400_000);
    // Scoped like every other cross-rep read: an MR sees their own visits, a
    // manager their reports', an admin the tenant. Without this the endpoint
    // returned every rep's upcoming visits (with rep names) to any signed-in
    // user, including MRs.
    const scope = await repScopeWhere(req.user);
    if (!scope.ok) return reply.code(403).send({ error: "Forbidden" });
    const visits = await prisma.visit.findMany({
      where: { tenantId, ...scope.where, rep: { is: { accountStatus: 'ACTIVE', OR: [{ hrmsEmployeeId: null }, { hrmsStatus: 'active' }] } }, scheduledAt: { gte: now, lt: in7 }, status: { in: ["planned", "in_progress"] } },
      orderBy: { scheduledAt: "asc" },
      take: 10,
      include: { doctor: true, chemist: true, stockist: true, farm: true, rep: true },
    });
    return visits.map((v) => {
      const target = v.doctor ?? v.chemist ?? v.stockist ?? v.farm;
      return {
        id: v.id,
        doctor: target?.name ?? "—",
        specialty: v.doctor?.specialty ?? null,
        city: target?.city ?? null,
        rep: v.rep.name,
        scheduledAt: v.scheduledAt,
        status: v.status,
      };
    });
  });
};
