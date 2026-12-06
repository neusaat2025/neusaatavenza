import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { accessAtLeast, permissionFor } from "../routes/rbac.js";
import { createInboxNotification } from "./notification-inbox.service.js";
import { recordApprovalStep } from "./approval-routing.service.js";

type WorkflowDb = Prisma.TransactionClient | typeof prisma;

const partsIn = (instant: Date, timeZone: string) => {
  const values = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(instant).filter((part) => part.type !== "literal").map((part) => [part.type, Number(part.value)]),
  );
  return values as Record<"year" | "month" | "day" | "hour" | "minute" | "second", number>;
};

export function validTimezone(settings: unknown): string {
  const candidate = (settings as { timezone?: unknown } | null)?.timezone;
  if (typeof candidate !== "string") return "Asia/Kolkata";
  try {
    new Intl.DateTimeFormat("en", { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return "Asia/Kolkata";
  }
}

/** Convert a wall-clock instant in an IANA timezone to its UTC instant. */
function zonedInstant(parts: { year: number; month: number; day: number; hour: number }, timeZone: string): Date {
  const target = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, 0, 0, 0);
  let guess = target;
  // Two passes cover ordinary offsets and DST transitions; the third makes the
  // result stable for zones whose offset changes at an unusual local hour.
  for (let i = 0; i < 3; i += 1) {
    const seen = partsIn(new Date(guess), timeZone);
    const seenAsUtc = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute, seen.second);
    guess += target - seenAsUtc;
  }
  return new Date(guess);
}

function plusLocalDays(parts: { year: number; month: number; day: number }, days: number) {
  const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
}

/** The 06:00 cutoff following the immutable work-date key. */
export function dcrDeadlineForWorkDate(workDate: Date, timeZone: string): Date {
  const next = plusLocalDays({ year: workDate.getUTCFullYear(), month: workDate.getUTCMonth() + 1, day: workDate.getUTCDate() }, 1);
  return zonedInstant({ ...next, hour: 6 }, timeZone);
}

/** The first tenant-local 06:00 strictly after a reopening/activity instant. */
export function nextDcrDeadline(after: Date, timeZone: string): Date {
  const local = partsIn(after, timeZone);
  const todayAtSix = zonedInstant({ year: local.year, month: local.month, day: local.day, hour: 6 }, timeZone);
  if (after < todayAtSix) return todayAtSix;
  return zonedInstant({ ...plusLocalDays(local, 1), hour: 6 }, timeZone);
}

const accountCanReview = (user: {
  role: string;
  accountStatus: string;
  complianceStatus: string;
  hrmsEmployeeId: string | null;
  hrmsStatus: string | null;
}) => user.role === "manager" &&
  user.accountStatus === "ACTIVE" &&
  user.complianceStatus === "CLEAR" &&
  (!user.hrmsEmployeeId || user.hrmsStatus?.toLowerCase() === "active");

export async function isEligibleDcrReviewer(tenantId: string, userId: string, db: WorkflowDb = prisma): Promise<boolean> {
  const user = await db.user.findFirst({
    where: { id: userId, tenantId },
    select: { role: true, accountStatus: true, complianceStatus: true, hrmsEmployeeId: true, hrmsStatus: true },
  });
  return !!user && accountCanReview(user) && accessAtLeast(await permissionFor(tenantId, user.role, "dcr"), "full");
}

/** Nearest active reporting manager who can actually review DCRs. */
export async function eligibleDcrReviewer(tenantId: string, repId: string, db: WorkflowDb = prisma): Promise<string | null> {
  const seen = new Set<string>([repId]);
  let cursor = repId;
  for (let depth = 0; depth < 12; depth += 1) {
    const row = await db.user.findFirst({ where: { id: cursor, tenantId }, select: { managerId: true } });
    const managerId = row?.managerId ?? null;
    if (!managerId || seen.has(managerId)) return null;
    seen.add(managerId);
    if (await isEligibleDcrReviewer(tenantId, managerId, db)) return managerId;
    cursor = managerId;
  }
  return null;
}

export type DcrAllowedAction = "submit" | "approve" | "reject" | "reassign";

export function dcrAllowedActions(input: {
  status: string;
  repId: string;
  currentApproverId: string | null;
  actorId: string;
  actorRole: string;
  reportingEligible?: boolean;
}): DcrAllowedAction[] {
  if (input.repId === input.actorId && ["draft", "rejected"].includes(input.status)) return ["submit"];
  if (input.status === "submitted" && input.repId !== input.actorId && input.actorRole === "manager" && (input.currentApproverId === input.actorId || input.reportingEligible === true)) return ["approve", "reject"];
  if (["admin", "super_admin"].includes(input.actorRole) && input.status === "submitted") return ["reassign"];
  return [];
}

/**
 * Idempotently repair deadlines and submitted-report ownership after deploy or
 * an HRMS hierarchy/access change. Unassignable reports remain visible in the
 * Admin routing queue rather than granting an Admin decision authority.
 */
export async function repairDcrWorkflow(now = new Date()) {
  const tenants = await prisma.tenant.findMany({ select: { id: true, settings: true } });
  let deadlines = 0;
  let reassigned = 0;
  let unassigned = 0;
  const unassignedIds: string[] = [];
  for (const tenant of tenants) {
    const zone = validTimezone(tenant.settings);
    const drafts = await prisma.dcr.findMany({
      where: { tenantId: tenant.id, status: "draft", submissionDueAt: null },
      select: { id: true, date: true, integrityReviewRequired: true },
    });
    for (const draft of drafts) {
      const due = draft.integrityReviewRequired
        ? nextDcrDeadline(now, zone)
        : dcrDeadlineForWorkDate(draft.date, zone);
      await prisma.dcr.updateMany({ where: { id: draft.id, status: "draft", submissionDueAt: null }, data: { submissionDueAt: due } });
      deadlines += 1;
    }

    const pending = await prisma.dcr.findMany({
      where: { tenantId: tenant.id, status: "submitted" },
      select: { id: true, repId: true, revision: true, currentApproverId: true, workflowVersion: true },
    });
    for (const report of pending) {
      const valid = report.currentApproverId != null && report.currentApproverId !== report.repId &&
        await isEligibleDcrReviewer(tenant.id, report.currentApproverId);
      if (valid) {
        await prisma.dcrRevision.updateMany({
          where: { tenantId: tenant.id, dcrId: report.id, revision: report.revision, status: "submitted", currentApproverId: { not: report.currentApproverId } },
          data: { currentApproverId: report.currentApproverId },
        });
        continue;
      }
      const replacement = await eligibleDcrReviewer(tenant.id, report.repId);
      if (!replacement) {
        unassigned += 1;
        unassignedIds.push(report.id);
        if (report.currentApproverId) {
          await prisma.$transaction(async (tx) => {
            await tx.dcr.updateMany({ where: { id: report.id, status: "submitted", workflowVersion: report.workflowVersion }, data: { currentApproverId: null, workflowVersion: { increment: 1 } } });
            await tx.dcrRevision.updateMany({ where: { tenantId: tenant.id, dcrId: report.id, revision: report.revision, status: "submitted" }, data: { currentApproverId: null } });
            await recordApprovalStep(tx, { tenantId: tenant.id, entityType: "dcr", entityId: report.id, action: "reassigned", fromUserId: report.currentApproverId, toUserId: null, comment: "Previous reviewer is no longer eligible." });
          });
        }
        continue;
      }
      const changed = await prisma.$transaction(async (tx) => {
        const updated = await tx.dcr.updateMany({ where: { id: report.id, status: "submitted", workflowVersion: report.workflowVersion }, data: { currentApproverId: replacement, workflowVersion: { increment: 1 } } });
        if (!updated.count) return false;
        await tx.dcrRevision.updateMany({ where: { tenantId: tenant.id, dcrId: report.id, revision: report.revision, status: "submitted" }, data: { currentApproverId: replacement } });
        if (report.currentApproverId) await tx.notification.updateMany({ where: { tenantId: tenant.id, userId: report.currentApproverId, sourceType: "dcr", sourceEntityId: report.id, readAt: null }, data: { readAt: now, pushStatus: "not_required" } });
        await recordApprovalStep(tx, { tenantId: tenant.id, entityType: "dcr", entityId: report.id, action: "reassigned", fromUserId: report.currentApproverId, toUserId: replacement, comment: "Automatic repair of invalid DCR reviewer." });
        await createInboxNotification({ tenantId: tenant.id, userId: replacement, type: "dcr.reassigned", category: "manager", severity: "warning", title: "DCR assigned for review", body: "A submitted DCR was reassigned to you after its previous reviewer became unavailable.", deepLink: `/dcr?report=${encodeURIComponent(report.id)}`, sourceType: "dcr", sourceEntityId: report.id, dedupeKey: `dcr-repair:${report.id}:${replacement}`, pushRequired: true, subjectUserId: report.repId, recipientBasis: "current_approver" }, tx);
        return true;
      });
      if (changed) reassigned += 1;
    }
  }
  return { deadlines, reassigned, unassigned, unassignedIds };
}
