import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { approvedWorkdayPlan } from "../services/payroll/approved-workday-plan.js";
import { activityConfirmation, closedWorkday, segmentEvidenceHash, verifiedWorkCheckin } from "../services/payroll/workday-activity.js";
import { confirmWorkActivity } from "../services/payroll/confirm-activity.js";
import { assertDeviceIntegrity, DeviceIntegrityDenied } from "../services/device-integrity.service.js";
import { randomUUID } from "node:crypto";
import { productPresentationKey, unitSnapshot, type UnitMetadata } from '../services/product-units.js';

const Query = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  repId: z.string().optional(),
});

function dayRange(dateStr: string) {
  const start = new Date(`${dateStr}T00:00:00.000Z`);
  const end = new Date(`${dateStr}T23:59:59.999Z`);
  return { start, end };
}

export const dailyPlanRoutes: FastifyPluginAsync = async (app) => {
  // GET /daily-plan?date=YYYY-MM-DD[&repId=] — a rep's plan + activity for a day.
  app.get("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = Query.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, role, sub } = req.user;

    // MRs only see their own day; managers/admins may pass repId.
    const repId = ["admin", "super_admin", "manager"].includes(role) && parsed.data.repId ? parsed.data.repId : sub;
    const { date } = parsed.data;
    const { start, end } = dayRange(date);
    const month = date.slice(0, 7);

    const [approvedPlan, visits, expenses, allocations, attendanceSession] = await Promise.all([
      prisma.$transaction(tx => approvedWorkdayPlan(tx, tenantId, repId, start)),
      prisma.visit.findMany({
        where: { tenantId, repId, scheduledAt: { gte: start, lte: end } },
        include: {
          doctor: { select: { name: true, code: true } },
          chemist: { select: { name: true, code: true } },
          stockist: { select: { name: true, code: true } },
          farm: { select: { name: true, code: true } },
          samples: { include: { product: { select: { name: true } } } },
        },
        orderBy: { scheduledAt: "asc" },
      }),
      prisma.expense.findMany({
        where: { tenantId, repId, date: { gte: start, lte: end } },
        orderBy: { createdAt: "asc" },
      }),
      prisma.sampleAllocation.findMany({
        where: { tenantId, mrId: repId, month },
      }),
      prisma.fieldDaySession.findFirst({
        where: { tenantId, mrId: repId, workDate: start },
        include: { segments: { orderBy: { sequence: "asc" } }, events: { orderBy: { occurredAt: "asc" } } },
      }),
    ]);

    // Attendance is derived only from the immutable snapshot the approver
    // signed. Draft/revising live rows must never redefine today's obligation.
    const day = "snapshotDay" in approvedPlan ? approvedPlan.snapshotDay : null;

    // Resolve planned stop names.
    // Coordinates and status ride along with each stop.
    //
    // The select used to be `{id, name, code}`, so My Day could list the plan
    // but never plot it — the map had nothing to place. And with no per-stop
    // status the client had to re-derive "is this one done?" by cross-matching
    // `completedVisits` on name, which breaks on two clients with the same name.
    type PlannedStop = {
      type: string;
      id: string;
      name: string;
      code: string | null;
      lat: number | null;
      lng: number | null;
      status: "planned" | "completed" | "missed" | "in_progress";
      visitId: string | null;
      completedAt: Date | null;
      plannedDetailings: Array<{ assetId: string; assetVersion: number; assetTitle: string; productName?: string | null }>;
    };
    let plannedStops: PlannedStop[] = [];
    // Work type is authoritative. A non-field revision must never expose a
    // runnable route, even if a legacy snapshot retained stale client ids.
    if (day?.workType === "field") {
      const [docs, chems, stocks, farms] = await Promise.all([
        day.doctorIds.length ? prisma.doctor.findMany({ where: { tenantId, id: { in: day.doctorIds } }, select: { id: true, name: true, code: true, latitude: true, longitude: true } }) : [],
        day.chemistIds.length ? prisma.chemist.findMany({ where: { tenantId, id: { in: day.chemistIds } }, select: { id: true, name: true, code: true, latitude: true, longitude: true } }) : [],
        day.stockistIds.length ? prisma.stockist.findMany({ where: { tenantId, id: { in: day.stockistIds } }, select: { id: true, name: true, code: true, latitude: true, longitude: true } }) : [],
        day.farmIds.length ? prisma.farm.findMany({ where: { tenantId, id: { in: day.farmIds } }, select: { id: true, name: true, code: true, latitude: true, longitude: true } }) : [],
      ]);
      /**
       * Match each planned stop to its visit, by id and type.
       *
       * Matching on the target id rather than the name: two chemists in the
       * same town can share a name, and a plan that marks the wrong one done
       * sends the rep to a client they have already seen.
       */
      const visitFor = new Map<string, (typeof visits)[number]>();
      for (const v of visits) {
        const key = v.doctorId
          ? `doctor:${v.doctorId}`
          : v.chemistId
            ? `chemist:${v.chemistId}`
            : v.stockistId
              ? `stockist:${v.stockistId}`
              : v.farmId
                ? `farm:${v.farmId}`
                : null;
        // Keep the furthest-progressed visit when a stop was attempted twice.
        if (!key) continue;
        const existing = visitFor.get(key);
        if (!existing || existing.status !== "completed") visitFor.set(key, v);
      }

      const toStop = (
        type: string,
        r: { id: string; name: string; code: string | null; latitude: number | null; longitude: number | null },
      ): PlannedStop => {
        const visit = visitFor.get(`${type}:${r.id}`);
        return {
          type,
          id: r.id,
          name: r.name,
          code: r.code,
          lat: r.latitude,
          lng: r.longitude,
          // No visit row yet means the rep has not reached it — still planned.
          status: (visit?.status as PlannedStop["status"]) ?? "planned",
          visitId: visit?.id ?? null,
          completedAt: visit?.completedAt ?? null,
          plannedDetailings: (day.detailings ?? [])
            .filter(item => item.targetType === type && item.targetId === r.id)
            .map(({ assetId, assetVersion, assetTitle, productName }) => ({ assetId, assetVersion, assetTitle, productName })),
        };
      };

      plannedStops = [
        ...docs.map((d) => toStop("doctor", d)),
        ...chems.map((c) => toStop("chemist", c)),
        ...stocks.map((s) => toStop("stockist", s)),
        ...farms.map((f) => toStop("farm", f)),
      ];

      // The tour plan may carry an optimised visiting order. It was stored but
      // never surfaced, so the day always read back in "doctors, then chemists,
      // then stockists, then farms" order rather than the route the rep built.
    }

    // Samples handed over during the day, grouped by product.
    const samplesGiven = new Map<string, { productId: string; product: string; quantity: number; unitSnapshot: ReturnType<typeof unitSnapshot> }>();
    for (const v of visits) {
      for (const s of v.samples) {
        const key = productPresentationKey(s.productId, s.unitSnapshot);
        const previous = samplesGiven.get(key);
        samplesGiven.set(key, { productId: s.productId, product: s.product.name, quantity: (previous?.quantity ?? 0) + s.quantity, unitSnapshot: unitSnapshot(s.unitSnapshot as UnitMetadata | undefined) });
      }
    }

    const totalExpense = expenses.reduce((sum, e) => sum + Number(e.amount), 0);

    const attendanceRequired = !!day && !["leave", "holiday"].includes(day.workType);
    const verifiedCheckin = attendanceSession ? verifiedWorkCheckin(attendanceSession) : false;
    const checkedOut = attendanceSession ? closedWorkday(attendanceSession) : false;
    const approvedRevisionId = "approvedRevisionId" in approvedPlan ? approvedPlan.approvedRevisionId : null;
    const confirmation = attendanceSession && approvedRevisionId
      ? activityConfirmation(attendanceSession, approvedRevisionId)
      : null;
    const nonField = !!day && ["office", "meeting", "training", "travel"].includes(day.workType);
    // Attendance reviews are the sole exception workflow for non-field work.
    // Read the latest active/decided record by session so a manager opening a
    // rep's Daily Plan sees the same owner and decision as Travel & Attendance.
    const attendanceReview = attendanceSession
      ? await prisma.workdayAttendanceReview.findFirst({
          where: { tenantId, sessionId: attendanceSession.id, status: { not: "superseded" } },
          orderBy: { updatedAt: "desc" },
          select: {
            status: true, currentReviewerId: true, reasonCodes: true,
            decisionComment: true, decidedById: true, decidedAt: true,
          },
        })
      : null;
    const reviewUserIds = [attendanceReview?.currentReviewerId, attendanceReview?.decidedById]
      .filter((id): id is string => !!id);
    const reviewUsers = reviewUserIds.length
      ? await prisma.user.findMany({ where: { tenantId, id: { in: reviewUserIds } }, select: { id: true, name: true } })
      : [];
    const reviewNames = new Map(reviewUsers.map((user) => [user.id, user.name]));
    const reviewOpen = attendanceReview != null && ["pending", "returned", "rejected"].includes(attendanceReview.status);
    const attendanceState = !attendanceRequired
      ? "completed"
      : !attendanceSession || attendanceSession.segments.length === 0
        ? "not_started"
        : reviewOpen || attendanceSession.requiresReview || !verifiedCheckin
          ? "review_required"
          : !checkedOut
            ? "checked_in"
            : nonField && !confirmation
              ? "awaiting_confirmation"
              : "completed";

    return {
      date,
      repId,
      workType: day?.workType ?? null,
      approvalStatus: day ? "approved" : ("status" in approvedPlan ? approvedPlan.status : "missing"),
      approvedRevisionId,
      attendanceRequired,
      attendance: {
        state: attendanceState,
        sessionId: attendanceSession?.id ?? null,
        checkedInAt: attendanceSession?.segments[0]?.startedAt ?? null,
        checkedOutAt: checkedOut ? attendanceSession?.segments.at(-1)?.endedAt ?? null : null,
        activityConfirmation: confirmation ? {
          id: confirmation.id,
          confirmedAt: confirmation.occurredAt,
          summary: (confirmation.payload as { summary?: string }).summary ?? null,
        } : null,
        review: attendanceReview ? {
          status: attendanceReview.status,
          currentReviewerId: attendanceReview.currentReviewerId,
          currentReviewerName: attendanceReview.currentReviewerId ? reviewNames.get(attendanceReview.currentReviewerId) ?? "Reviewer" : null,
          decisionComment: attendanceReview.decisionComment,
          decidedById: attendanceReview.decidedById,
          decidedByName: attendanceReview.decidedById ? reviewNames.get(attendanceReview.decidedById) ?? "Reviewer" : null,
          decidedAt: attendanceReview.decidedAt,
        } : null,
        canCheckIn: attendanceRequired && attendanceState === "not_started",
        canCheckOut: attendanceRequired && attendanceState === "checked_in",
        canConfirmActivity: nonField && attendanceState === "awaiting_confirmation",
        segmentHash: attendanceSession ? segmentEvidenceHash(attendanceSession) : null,
        reviewReasons: attendanceState === "review_required"
          ? [...new Set([
              ...(attendanceReview?.reasonCodes ?? []),
              attendanceSession?.reviewReason ?? (!verifiedCheckin ? "check_in_not_verified" : "attendance_review_required"),
            ])]
          : [],
      },
      // Notes become the declared purpose for approved non-field workdays.
      // They are read from the immutable approved revision above, never from a
      // mutable draft plan.
      plannedActivity: nonField ? day?.notes ?? null : null,
      completedOutcome: confirmation ? (confirmation.payload as { summary?: string }).summary ?? null : null,
      notes: day?.notes ?? null,
      estimatedKm: null,
      routeOrder: null,
      plannedStops,
      plannedCount: plannedStops.length,
      completedVisits: visits.map((v) => {
        const target = v.doctor ?? v.chemist ?? v.stockist ?? v.farm;
        return {
          id: v.id,
          visitType: v.visitType,
          name: target?.name ?? "—",
          code: target?.code ?? null,
          status: v.status,
          scheduledAt: v.scheduledAt,
          completedAt: v.completedAt,
        };
      }),
      completedCount: visits.filter((v) => v.status === "completed").length,

      // Progress across the *plan*, which is what "2 of 8" on My Day means.
      // `completedCount` above counts every visit including unplanned ones, so
      // it overstates plan progress and cannot drive that indicator.
      plannedCompletedCount: plannedStops.filter((s) => s.status === "completed").length,
      missedCount: plannedStops.filter((s) => s.status === "missed").length,
      remainingCount: plannedStops.filter(
        (s) => s.status !== "completed" && s.status !== "missed",
      ).length,

      /**
       * Visits made today that were not in the approved plan.
       *
       * Surfaced separately so the UI can label them "Additional" rather than
       * silently folding them into the plan — the distinction matters to the
       * approver reading the DCR, and it is the only way the rep can see that
       * an unplanned call was recorded at all.
       */
      additionalVisits: visits
        .filter((v) => {
          const key = v.doctorId
            ? `doctor:${v.doctorId}`
            : v.chemistId
              ? `chemist:${v.chemistId}`
              : v.stockistId
                ? `stockist:${v.stockistId}`
                : v.farmId
                  ? `farm:${v.farmId}`
                  : null;
          return key !== null && !plannedStops.some((s) => `${s.type}:${s.id}` === key);
        })
        .map((v) => {
          const target = v.doctor ?? v.chemist ?? v.stockist ?? v.farm;
          return {
            id: v.id,
            name: target?.name ?? "—",
            visitType: v.visitType,
            status: v.status,
            completedAt: v.completedAt,
          };
        }),
      samplesGiven: [...samplesGiven.values()],
      sampleAllocations: allocations.map((a) => ({
        productId: a.productId,
        unitSnapshot: unitSnapshot(a.unitSnapshot as UnitMetadata | undefined),
        allocatedUnits: a.allocatedUnits,
        usedUnits: a.usedUnits,
        remaining: a.allocatedUnits - a.usedUnits,
      })),
      expenses: expenses.map((e) => ({ id: e.id, category: e.category, amount: Number(e.amount), status: e.status, isAllowance: e.isAllowance })),
      totalExpense,
    };
  });

  app.post("/:date/confirm-activity", { preHandler: app.authenticate }, async (req, reply) => {
    const params = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).safeParse(req.params);
    const body = z.object({
      clientMutationId: z.string().uuid().default(() => randomUUID()),
      summary: z.string().trim().min(5).max(1000),
      evidence: z.object({
        isMocked: z.boolean().optional(), vpnActive: z.boolean().optional(),
        vpnDetectionSupported: z.boolean().optional(), deviceEvidence: z.record(z.string(), z.unknown()).optional(),
      }),
    }).safeParse(req.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "validation_error" });
    const workDate = new Date(`${params.data.date}T00:00:00.000Z`);
    const session = await prisma.fieldDaySession.findFirst({
      where: { tenantId: req.user.tenantId, mrId: req.user.sub, workDate },
      include: { segments: { orderBy: { sequence: "asc" } }, events: { orderBy: { occurredAt: "asc" } } },
    });
    if (!session) return reply.code(409).send({ error: "ATTENDANCE_NOT_STARTED", message: "Check in and check out before confirming this activity." });
    try {
      await assertDeviceIntegrity({ tenantId: req.user.tenantId, userId: req.user.sub,
        action: "non-field activity confirmation", evidence: body.data.evidence, entityId: session.id });
    } catch (caught) {
      if (caught instanceof DeviceIntegrityDenied) return reply.code(caught.statusCode).send({ error: caught.code, message: caught.message });
      throw caught;
    }
    const plan = await prisma.$transaction(tx => approvedWorkdayPlan(tx, req.user.tenantId, req.user.sub, workDate));
    if (!plan.eligible || plan.workType === "field") return reply.code(409).send({ error: "NON_FIELD_PLAN_REQUIRED", message: "An approved non-field plan is required." });
    const confirmation = await confirmWorkActivity(req.user.tenantId, req.user.sub, session.id, {
      clientMutationId: body.data.clientMutationId,
      approvedRevisionId: plan.approvedRevisionId,
      segmentHash: segmentEvidenceHash(session),
      confirmed: true,
      summary: body.data.summary,
    });
    return { confirmation };
  });
};
