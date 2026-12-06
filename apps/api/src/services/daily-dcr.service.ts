import type { Prisma } from "@prisma/client";
import { approvedWorkdayPlan } from "./payroll/approved-workday-plan.js";
import { createInboxNotification } from "./notification-inbox.service.js";
import { dcrDeadlineForWorkDate, nextDcrDeadline, validTimezone } from "./dcr-workflow.service.js";
import { recordApprovalStep } from "./approval-routing.service.js";

async function workflowTiming(tx: Prisma.TransactionClient, tenantId: string, workDate: Date, reopenedAt?: Date) {
  const tenantDelegate = (tx as Prisma.TransactionClient & { tenant?: { findUnique?: (args: unknown) => Promise<{ settings: unknown } | null> } }).tenant;
  const tenant = tenantDelegate?.findUnique ? await tenantDelegate.findUnique({ where: { id: tenantId }, select: { settings: true } }) : null;
  const zone = validTimezone(tenant?.settings);
  return reopenedAt ? nextDcrDeadline(reopenedAt, zone) : dcrDeadlineForWorkDate(workDate, zone);
}

async function dcrIsRequiredForDay(
  tx: Prisma.TransactionClient,
  tenantId: string,
  repId: string,
  day: Date,
) {
  const approved = await approvedWorkdayPlan(tx, tenantId, repId, day);
  // A legacy/unapproved day retains the existing DCR behaviour. Once an
  // immutable approved revision names this as anything other than field work,
  // its attendance record is the report and a DCR must not be created.
  // Leave and holiday are intentionally not eligible for attendance, but they
  // are still immutable plan days.  Do not mistake their ineligibility for a
  // legacy/unplanned day and reopen a DCR through a crafted visit mutation.
  if ("workType" in approved && ["leave", "holiday"].includes(approved.workType)) return false;
  return !approved.eligible || approved.workType === "field";
}

/**
 * The day a report belongs to, normalised to midnight.
 *
 * `Dcr.date` is the day key for day-level reports, so it must not carry a
 * time — otherwise two calls on the same afternoon produce two "days".
 * Historical per-visit rows keep their original timestamps and are simply
 * never matched by this.
 */
export function dcrDayKey(at: Date): Date {
  // UTC midnight, matching how the rest of the system bounds a day —
  // `daily-plan.ts` uses `new Date(`${dateStr}T00:00:00.000Z`)`. Using local
  // midnight here put the DCR's day boundary hours away from the day boundary
  // every other query uses, so on an IST server an evening call would file
  // against the wrong date.
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
}

/**
 * How many stops the rep's approved plan holds for that day.
 *
 * Read once, when the day's report is opened, rather than passed in by every
 * caller: the plan is a property of the day, not of the visit that happened to
 * be logged first.
 *
 * Without it `plannedCount` stays 0, and while a deviation is still detectable
 * (anything missed), *plan adherence* — calls made against calls planned — is
 * not computable at all, which is the number this whole report exists to feed.
 *
 * Returns 0 for an unplanned day, which is honest: nothing was planned, so
 * nothing was adhered to or departed from.
 */
async function plannedStopsForDay(
  tx: Prisma.TransactionClient,
  tenantId: string,
  repId: string,
  day: Date,
): Promise<number> {
  const end = new Date(day.getTime() + 86_400_000 - 1);
  const month = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}`;
  const plan = await tx.tourPlan.findFirst({
    where: { tenantId, repId, month },
    select: {
      days: {
        where: { date: { gte: day, lte: end } },
        select: { doctorIds: true, chemistIds: true, stockistIds: true, farmIds: true },
      },
    },
  });
  const d = plan?.days[0];
  if (!d) return 0;
  return d.doctorIds.length + d.chemistIds.length + d.stockistIds.length + d.farmIds.length;
}

/**
 * Open the day's report when the rep checks in.
 *
 * The report used to be created by the first *completed visit*, so a rep who
 * checked in and was still travelling had no report at all — and a day spent
 * entirely on calls that were never completed produced nothing to review.
 * Opening it at check-in makes it a live record of the working day, which is
 * what every downstream screen already assumes it is.
 *
 * Idempotent: check-in can be replayed from the offline queue, and the unique
 * key `(tenantId, repId, date)` is what a second create would collide with.
 * Never touches an existing report — in particular it cannot reopen one that
 * has already been submitted.
 */
export async function openDayDcr(
  tx: Prisma.TransactionClient,
  input: { tenantId: string; repId: string; date: Date },
) {
  const day = dcrDayKey(input.date);
  if (tx.$executeRaw) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dcr-day:${input.tenantId}:${input.repId}:${day.toISOString()}`}))`;
  if (!(await dcrIsRequiredForDay(tx, input.tenantId, input.repId, day))) return null;
  const existing = await tx.dcr.findUnique({
    where: { tenantId_repId_date: { tenantId: input.tenantId, repId: input.repId, date: day } },
    select: { id: true },
  });
  if (existing) return existing;

  const planned = await plannedStopsForDay(tx, input.tenantId, input.repId, day);
  const submissionDueAt = await workflowTiming(tx, input.tenantId, day);
  return tx.dcr.create({
    data: {
      tenantId: input.tenantId,
      repId: input.repId,
      date: day,
      visitsCount: 0,
      missedCount: 0,
      plannedCount: planned,
      status: "draft",
      submissionDueAt,
    },
  });
}

/**
 * Fold one visit's outcome into the rep's report for that day.
 *
 * Creates the day's report on the first call and increments it thereafter,
 * which is what makes "one DCR per rep per day" true rather than aspirational:
 * the unique key `(tenantId, repId, date)` is what a second create would hit.
 *
 * Counts are kept as running totals rather than recomputed from visits on
 * read. The report is a record of what was filed, and recomputing it later
 * would silently rewrite history when a visit is edited or deleted after
 * approval.
 */
export async function upsertDayDcr(
  tx: Prisma.TransactionClient,
  input: {
    tenantId: string;
    repId: string;
    date: Date;
    /** Completed calls to add — 1 from a completion, 0 from a miss. */
    completedDelta?: number;
    /** Missed calls to add. */
    missedDelta?: number;
    /** Planned stops for the day, set once when known. */
    plannedCount?: number;
    /** Why the day deviated from plan, when the rep gave a reason. */
    deviationReason?: string | null;
    /** Review-only integrity evidence exists. It never changes lifecycle state. */
    hold?: boolean;
    /** Visit that triggered the change, used to scope late-visit amendments. */
    visitId?: string;
    /** Standalone detailing recorded after the report closed. */
    detailingSessionId?: string;
    orderReference?: string;
  },
) {
  const day = dcrDayKey(input.date);
  if (tx.$executeRaw) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dcr-day:${input.tenantId}:${input.repId}:${day.toISOString()}`}))`;
  if (!(await dcrIsRequiredForDay(tx, input.tenantId, input.repId, day))) return null;
  const completed = input.completedDelta ?? 0;
  const missed = input.missedDelta ?? 0;

  const existing = await tx.dcr.findUnique({
    where: { tenantId_repId_date: { tenantId: input.tenantId, repId: input.repId, date: day } },
    select: { id: true, status: true, plannedCount: true, deviationReason: true, revision: true, currentApproverId: true, workflowVersion: true },
  });

  if (!existing) {
    // Resolved here, on the first call of the day, so the report knows what it
    // is measuring against from the moment it opens.
    const planned = input.plannedCount
      ?? (await plannedStopsForDay(tx, input.tenantId, input.repId, day));
    const submissionDueAt = await workflowTiming(tx, input.tenantId, day);
    return tx.dcr.create({
      data: {
        tenantId: input.tenantId,
        repId: input.repId,
        date: day,
        visitsCount: completed,
        missedCount: missed,
        plannedCount: planned,
        hasDeviation: missed > 0,
        deviationReason: input.deviationReason ?? null,
        // A draft, so the rep can actually review and submit their day. This
        // created every report as `submitted`, which made the whole review step
        // unreachable: `PATCH /:id/submit` accepts only `draft`, so the action
        // never appeared, and the 48-hour "awaiting approval" escalation fired
        // for every report ever written.
        status: "draft",
        submissionDueAt,
        integrityReviewRequired: Boolean(input.hold),
      },
    });
  }

  // A submitted or approved report is closed to further counting.
  //
  // The update below had no status check, so a call logged after submission —
  // or after approval — silently rewrote a report someone had already signed
  // off. The visit itself is still recorded and still appears in the day view,
  // which reads from `Visit` directly; what stops here is the mutation of a
  // frozen record.
  //
  // `rejected` deliberately stays open: the rep was asked to correct the day,
  // so their corrections have to land. `draft` and `hold` are open by nature.
  if (existing.status === "submitted") {
    const reopenedAt = new Date();
    const submissionDueAt = await workflowTiming(tx, input.tenantId, day, reopenedAt);
    await tx.dcrRevision.updateMany({ where: { dcrId: existing.id, revision: existing.revision, status: "submitted" },
      data: { status: "superseded", currentApproverId: null } });
    const reopened = await tx.dcr.update({ where: { id: existing.id }, data: {
      status: "draft", currentApproverId: null,
      submissionDueAt, submissionSource: null, autoSubmittedAt: null,
      workflowVersion: { increment: 1 },
      ...(input.hold ? { integrityReviewRequired: true } : {}),
      visitsCount: { increment: completed }, missedCount: { increment: missed },
      ...(missed > 0 ? { hasDeviation: true } : {}),
      ...(input.deviationReason && !existing.deviationReason ? { deviationReason: input.deviationReason } : {}),
    } });
    await recordApprovalStep(tx, { tenantId: input.tenantId, entityType: "dcr", entityId: existing.id,
      action: "reopened", fromUserId: existing.currentApproverId, toUserId: input.repId,
      comment: "New activity was recorded after submission." });
    const recipients = [...new Set([input.repId, existing.currentApproverId].filter((id): id is string => !!id))];
    for (const userId of recipients) await createInboxNotification({ tenantId: input.tenantId, userId,
      type: "dcr.resubmission_required", category: userId === input.repId ? "reminder" : "manager", severity: "warning",
      title: "DCR requires resubmission", body: "Activity was added after submission. Review the updated day and submit it again.",
      deepLink: `/dcr?report=${encodeURIComponent(existing.id)}`, sourceType: "dcr", sourceEntityId: existing.id,
      dedupeKey: `dcr-reopened:${existing.id}:${input.visitId ?? input.detailingSessionId ?? input.orderReference ?? "activity"}`, pushRequired: true,
      subjectUserId: input.repId, recipientBasis: userId === input.repId ? "self" : "current_approver",
    }, tx);
    return reopened;
  }
  if (existing.status === "approved") {
    if (input.visitId || input.detailingSessionId || input.orderReference) {
      const deadline = await workflowTiming(tx, input.tenantId, day, new Date());
      const draft = await tx.dcrRevision.findFirst({ where: { dcrId: existing.id, kind: "amendment", status: { in: ["draft", "rejected", "submitted"] } }, orderBy: { revision: "desc" } });
      const priorOrders = (draft?.snapshot as { changedOrderReferences?: string[] } | null)?.changedOrderReferences ?? [];
      const changedOrderReferences = [...new Set([...priorOrders, ...(input.orderReference ? [input.orderReference] : [])])];
      let amendmentId: string;
      if (draft) {
        const visitIds = input.visitId ? [...new Set([...draft.visitIds, input.visitId])] : draft.visitIds;
        const detailingSessionIds = input.detailingSessionId
          ? [...new Set([...draft.detailingSessionIds, input.detailingSessionId])]
          : draft.detailingSessionIds;
        await tx.dcrRevision.update({ where: { id: draft.id }, data: {
          status: "draft", visitIds, detailingSessionIds,
          snapshot: { baseRevision: existing.revision, changedOrderReferences, changedVisitIds: visitIds, changedDetailingSessionIds: detailingSessionIds },
          currentApproverId: null, decidedById: null, decidedAt: null, decisionComment: null,
          submittedById: null, submittedAt: null, submissionSource: null, submissionDueAt: deadline,
        } });
        amendmentId = draft.id;
      } else {
        const latest = await tx.dcrRevision.aggregate({ where: { dcrId: existing.id }, _max: { revision: true } });
        const revision = (latest._max.revision ?? existing.revision) + 1;
        const created = await tx.dcrRevision.create({ data: { tenantId: input.tenantId, dcrId: existing.id, revision,
          kind: "amendment", status: "draft", visitIds: input.visitId ? [input.visitId] : [],
          detailingSessionIds: input.detailingSessionId ? [input.detailingSessionId] : [],
          snapshot: { baseRevision: existing.revision, changedOrderReferences, changedVisitIds: input.visitId ? [input.visitId] : [],
            changedDetailingSessionIds: input.detailingSessionId ? [input.detailingSessionId] : [] }, submissionDueAt: deadline } });
        amendmentId = created.id;
      }
      const rep = await tx.user.findFirst({ where: { id: input.repId, tenantId: input.tenantId }, select: { managerId: true } });
      for (const userId of [...new Set([input.repId, rep?.managerId].filter((id): id is string => !!id))]) {
        await createInboxNotification({ tenantId: input.tenantId, userId,
          type: "dcr.amendment_required", category: userId === input.repId ? "reminder" : "manager", severity: "warning",
          title: input.orderReference ? "Late order needs a DCR amendment" : input.visitId ? "Late visit needs a DCR amendment" : "Late e-detailing needs a DCR amendment", body: userId === input.repId
            ? "Activity was added after approval. Review and submit the draft amendment."
            : "Late activity was added to an approved day. The rep must submit an amendment for your review.",
          deepLink: `/dcr?report=${encodeURIComponent(existing.id)}`, sourceType: "dcr_amendment", sourceEntityId: amendmentId,
          dedupeKey: `dcr-amendment-required:${amendmentId}:${input.visitId ?? input.detailingSessionId ?? input.orderReference}`, pushRequired: true,
          subjectUserId: input.repId, recipientBasis: userId === input.repId ? "self" : "direct_manager",
        }, tx);
      }
    }
    return existing;
  }

  // Backfill a report opened before the plan was known, but never overwrite a
  // count already recorded — the plan the day was measured against should not
  // change under an approver mid-review.
  const plannedCount = input.plannedCount
      ?? (existing.plannedCount > 0
          ? existing.plannedCount
          : await plannedStopsForDay(tx, input.tenantId, input.repId, day));
  const nextMissed = missed;

  return tx.dcr.update({
    where: { id: existing.id },
    data: {
      ...(existing.status === "hold" ? { status: "draft" as const, submissionDueAt: await workflowTiming(tx, input.tenantId, day, new Date()), workflowVersion: { increment: 1 } } : {}),
      visitsCount: { increment: completed },
      missedCount: { increment: nextMissed },
      ...(plannedCount !== existing.plannedCount ? { plannedCount } : {}),
      // A day deviates as soon as anything is missed. Never cleared here: a
      // later completed call does not undo a call that was skipped.
      ...(nextMissed > 0 ? { hasDeviation: true } : {}),
      ...(input.deviationReason && !existing.deviationReason
        ? { deviationReason: input.deviationReason }
        : {}),
      ...(input.hold ? { integrityReviewRequired: true } : {}),
    },
  });
}
