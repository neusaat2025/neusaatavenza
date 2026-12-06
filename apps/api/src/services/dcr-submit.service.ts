import { prisma } from "../db.js";
import { enqueueAudit } from "../queues.js";
import { appendNotification } from "../routes/notifications.js";
import { recordApprovalStep } from "./approval-routing.service.js";
import { resolveNotificationRecipients } from "./notification-recipients.service.js";
import { buildDcrDay } from "./dcr-day.service.js";
import { eligibleDcrReviewer } from "./dcr-workflow.service.js";
import { dayLabel as formatDay } from "../lib/day-label.js";

/**
 * Submitting a day's report — by the rep, or by the morning sweep when the rep
 * did not.
 *
 * Reports are created as drafts (at check-in and on the first visit) so the
 * rep can review their day. A draft nobody submits used to stay a draft for
 * ever, invisible to the manager; `autoSubmitDrafts` submits it the next
 * morning instead.
 */
export type SubmitActor = { userId: string; ip?: string } | "system";

export async function submitDcr(input: { tenantId: string; dcrId: string; actor: SubmitActor; expectedWorkflowVersion?: number }) {
  const system = input.actor === "system";
  const existing = await prisma.dcr.findFirst({
    where: { id: input.dcrId, tenantId: input.tenantId, ...(system ? {} : { repId: (input.actor as { userId: string }).userId }) },
    select: { id: true, status: true, date: true, repId: true, revision: true, workflowVersion: true,
      submissionDueAt: true, rep: { select: { name: true } } },
  });
  if (!existing) return { ok: false as const, reason: "not_found" as const };
  if (input.expectedWorkflowVersion != null && input.expectedWorkflowVersion !== existing.workflowVersion) {
    return { ok: false as const, reason: "stale_version" as const };
  }
  // A rejected report is resubmittable by the rep. The sweep only ever submits
  // drafts: a report sent back for correction waits for the rep.
  const allowed = system ? ["draft"] : ["draft", "rejected"];
  if (!allowed.includes(existing.status)) return { ok: false as const, reason: "already_submitted" as const };
  const resubmission = existing.status === "rejected";

  if (!system) {
    const [activeSegment, activeVisit] = await Promise.all([
      prisma.fieldDaySegment.findFirst({ where: { tenantId: input.tenantId, mrId: existing.repId, status: "active", session: { workDate: existing.date } }, select: { id: true, sessionId: true } }),
      prisma.visit.findFirst({ where: { tenantId: input.tenantId, repId: existing.repId, status: "in_progress",
        scheduledAt: { gte: existing.date, lt: new Date(existing.date.getTime() + 86_400_000) } }, select: { id: true } }),
    ]);
    if (activeSegment || activeVisit) return { ok: false as const, reason: "field_day_active" as const,
      details: { sessionId: activeSegment?.sessionId ?? null, segmentId: activeSegment?.id ?? null, visitId: activeVisit?.id ?? null } };
  }

  // Addressed to the submitter's immediate manager. A resubmission starts the
  // journey again from them rather than resuming wherever the previous round
  // was escalated to — the report has changed.
  const currentApproverId = await eligibleDcrReviewer(input.tenantId, existing.repId);
  const now = new Date();
  const snapshot = await buildDcrDay(input.tenantId, existing.repId, existing.date);
  const visitIds = snapshot.visits.map(visit => visit.id);
  // Keep the submitter compatible with older/read-model test doubles and with
  // a rolling deployment where a worker can briefly see the previous shape.
  const detailingSessionIds = (snapshot.detailings ?? []).map(detailing => detailing.id);
  // Guarded on the status read above, so a rep submitting at the same moment
  // as the sweep cannot submit the day twice.
  const nextRevision = existing.revision + 1;
  const { count } = await prisma.$transaction(async tx => {
    const updated = await tx.dcr.updateMany({
      where: { id: existing.id, status: existing.status, revision: existing.revision, workflowVersion: existing.workflowVersion },
      data: { status: "submitted", currentApproverId, revision: nextRevision,
        approverComment: null, approvedById: null, approvedAt: null, autoSubmittedAt: system ? now : null,
        submissionDueAt: null, submissionSource: system ? "automatic" : "manual", workflowVersion: { increment: 1 } },
    });
    if (updated.count) await tx.dcrRevision.create({ data: {
      tenantId: input.tenantId, dcrId: existing.id, revision: nextRevision, kind: "submission", status: "submitted",
      snapshot: JSON.parse(JSON.stringify(snapshot)), visitIds, detailingSessionIds,
      submittedById: system ? null : (input.actor as { userId: string }).userId,
      submittedAt: now, currentApproverId, submissionDueAt: existing.submissionDueAt,
      submissionSource: system ? "automatic" : "manual",
    } });
    if (updated.count) await recordApprovalStep(tx, { tenantId: input.tenantId, entityType: "dcr", entityId: existing.id,
      action: "submitted",
      fromUserId: system ? null : (input.actor as { userId: string }).userId, toUserId: currentApproverId,
      comment: currentApproverId
        ? system ? "Submitted automatically after the 06:00 deadline." : resubmission ? "Corrected report resubmitted." : null
        : "No eligible DCR reviewer was available; routed to Admin." });
    return updated;
  });
  if (!count) return { ok: false as const, reason: "already_submitted" as const };

  void enqueueAudit({
    tenantId: input.tenantId,
    userId: system ? undefined : (input.actor as { userId: string }).userId,
    action: system ? "auto_submit" : resubmission ? "resubmit" : "submit",
    entityType: "dcr", entityId: existing.id,
    ...(system ? { diff: { reason: "Not submitted by the rep; submitted automatically the next morning" } } : {}),
    ...(!system && (input.actor as { ip?: string }).ip ? { ip: (input.actor as { ip?: string }).ip } : {}),
  });

  const who = existing.rep?.name ?? "A rep";
  const on = formatDay(existing.date.toISOString().slice(0, 10));
  const title = system ? "DCR auto-submitted for approval" : resubmission ? "DCR resubmitted" : "DCR submitted for approval";
  const body = system
    ? `${who} did not submit their Daily Call Report for ${on}; it was submitted automatically.`
    : `${who} ${resubmission ? "resubmitted" : "submitted"} their Daily Call Report for ${on}.`;
  // Tell whoever holds the report — the approver, or the admins when nobody
  // active does. The inbox row and the legacy alert are written separately, so
  // one failing never loses the other. The sweep's own rows carry no push: it
  // sends one summary push per person instead (see `autoSubmitDrafts`).
  const recipients = await resolveNotificationRecipients({
    tenantId: input.tenantId, explicitUserIds: [currentApproverId], administrators: "fallback",
  }).catch(() => (currentApproverId ? [currentApproverId] : []));
  await Promise.allSettled([
    prisma.alert.create({ data: { tenantId: input.tenantId, userId: currentApproverId, type: "dcr.submitted",
      severity: "info", title, body, entityId: existing.id } }),
    ...recipients.map((userId) => appendNotification({
      tenantId: input.tenantId, userId, title, body, type: "dcr.submitted",
      category: "manager", deepLink: `/dcr?report=${encodeURIComponent(existing.id)}`, sourceType: "dcr", sourceEntityId: existing.id,
      dedupeKey: `dcr-submitted:${existing.id}:${now.toISOString()}`,
      pushRequired: !system, subjectUserId: existing.repId,
    })),
  ]);

  return { ok: true as const, id: existing.id, status: "submitted" as const, resubmitted: resubmission, autoSubmitted: system,
    approverId: currentApproverId, repId: existing.repId, date: on, recipients };
}

const BATCH = 200;

/**
 * Submit every draft report for a day before today, once it is past 6 AM in
 * the tenant's timezone. A day whose field-day session is still open is left
 * alone — the midnight reconciler closes it first. Reports sent back for
 * correction are never touched. Integrity warnings remain evidence on an
 * otherwise actionable draft. Safe to run repeatedly.
 */
export async function autoSubmitDrafts(now = new Date()) {
  const tenants = await prisma.tenant.findMany({ select: { id: true } });
  let submitted = 0, skippedOpen = 0;
  // One summary push per person per run, rather than one per report: on the
  // first morning after a long weekend a manager would otherwise get dozens.
  const digests = new Map<string, { tenantId: string; userId: string; role: "approver" | "rep"; dates: string[]; reps: Set<string> }>();
  const note = (tenantId: string, userId: string, role: "approver" | "rep", date: string, repId: string) => {
    const key = `${tenantId}|${userId}|${role}`;
    const entry = digests.get(key) ?? { tenantId, userId, role, dates: [], reps: new Set<string>() };
    entry.dates.push(date); entry.reps.add(repId);
    digests.set(key, entry);
  };
  for (const tenant of tenants) {
    let cursor: string | undefined;
    for (;;) {
      const drafts = await prisma.dcr.findMany({
        where: { tenantId: tenant.id, status: "draft", submissionDueAt: { lte: now } },
        select: { id: true, repId: true, date: true },
        orderBy: { id: "asc" }, take: BATCH,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      if (!drafts.length) break;
      const open = await prisma.fieldDaySession.findMany({
        where: { tenantId: tenant.id, status: "active", OR: drafts.map((d) => ({ mrId: d.repId, workDate: d.date })) },
        select: { mrId: true, workDate: true },
      });
      const openDays = new Set(open.map((s) => `${s.mrId}|${s.workDate.toISOString().slice(0, 10)}`));
      for (const draft of drafts) {
        if (openDays.has(`${draft.repId}|${draft.date.toISOString().slice(0, 10)}`)) { skippedOpen++; continue; }
        const result = await submitDcr({ tenantId: tenant.id, dcrId: draft.id, actor: "system" });
        if (result.ok) {
          submitted++;
          for (const userId of result.recipients) note(tenant.id, userId, "approver", result.date, result.repId);
          note(tenant.id, result.repId, "rep", result.date, result.repId);
        }
      }
      if (drafts.length < BATCH) break;
      cursor = drafts.at(-1)!.id;
    }
    const amendments = await prisma.dcrRevision.findMany({
      where: { tenantId: tenant.id, kind: "amendment", status: "draft", submissionDueAt: { lte: now } },
      include: { dcr: { select: { id: true, repId: true, date: true } } },
      orderBy: { id: "asc" }, take: BATCH,
    });
    for (const amendment of amendments) {
      const activeVisit = await prisma.visit.findFirst({ where: { tenantId: tenant.id, id: { in: amendment.visitIds }, status: "in_progress" }, select: { id: true } });
      if (activeVisit) { skippedOpen += 1; continue; }
      const [approverId, day] = await Promise.all([
        eligibleDcrReviewer(tenant.id, amendment.dcr.repId),
        buildDcrDay(tenant.id, amendment.dcr.repId, amendment.dcr.date),
      ]);
      const snapshot = {
        baseRevision: (amendment.snapshot as { baseRevision?: unknown } | null)?.baseRevision ?? null,
        changedVisitIds: amendment.visitIds,
        changedDetailingSessionIds: amendment.detailingSessionIds,
        changedOrderReferences: (amendment.snapshot as { changedOrderReferences?: string[] } | null)?.changedOrderReferences ?? [],
        day: {
          ...day,
          orders: day.orders.filter(order => ((amendment.snapshot as { changedOrderReferences?: string[] } | null)?.changedOrderReferences ?? []).includes(`${order.orderType}:${order.id}`)),
          visits: day.visits.filter((visit) => amendment.visitIds.includes(visit.id)),
          samples: day.samples.filter((sample) => amendment.visitIds.includes(sample.visitId)),
          rcpa: day.rcpa.filter((entry) => amendment.visitIds.includes(entry.visitId)),
          expenses: day.expenses.filter((expense) => expense.visitId != null && amendment.visitIds.includes(expense.visitId)),
          detailings: day.detailings.filter((item) => amendment.detailingSessionIds.includes(item.id)
            || (item.visitId != null && amendment.visitIds.includes(item.visitId))),
        },
      };
      const changed = await prisma.dcrRevision.updateMany({ where: { id: amendment.id, status: "draft", submissionDueAt: { lte: now } }, data: {
        status: "submitted", snapshot: JSON.parse(JSON.stringify(snapshot)), submittedById: null, submittedAt: now,
        submissionDueAt: null, submissionSource: "automatic", currentApproverId: approverId,
      } });
      if (!changed.count) continue;
      submitted += 1;
      if (approverId) note(tenant.id, approverId, "approver", amendment.dcr.date.toISOString().slice(0, 10), amendment.dcr.repId);
      note(tenant.id, amendment.dcr.repId, "rep", amendment.dcr.date.toISOString().slice(0, 10), amendment.dcr.repId);
      await Promise.allSettled([
        approverId ? appendNotification({ tenantId: tenant.id, userId: approverId, title: "DCR amendment auto-submitted", body: "A late-activity amendment reached its 06:00 deadline and is waiting for your review.", type: "dcr.amendment_submitted", category: "manager", deepLink: `/dcr?report=${encodeURIComponent(amendment.dcr.id)}`, sourceType: "dcr_amendment", sourceEntityId: amendment.id, dedupeKey: `dcr-amendment-auto:${amendment.id}`, pushRequired: false, subjectUserId: amendment.dcr.repId }) : Promise.resolve(),
        appendNotification({ tenantId: tenant.id, userId: amendment.dcr.repId, title: "Your DCR amendment was submitted automatically", body: "The late-activity amendment reached its 06:00 deadline.", type: "dcr.amendment_auto_submitted", category: "reminder", deepLink: `/dcr?report=${encodeURIComponent(amendment.dcr.id)}`, sourceType: "dcr_amendment", sourceEntityId: amendment.id, dedupeKey: `dcr-amendment-auto-rep:${amendment.id}`, pushRequired: false, subjectUserId: amendment.dcr.repId }),
      ]);
    }
  }
  await sendAutoSubmitDigests([...digests.values()]);
  return { submitted, skippedOpen };
}

const dayLabel = (iso: string) => new Date(`${iso}T00:00:00.000Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

async function sendAutoSubmitDigests(digests: Array<{ tenantId: string; userId: string; role: "approver" | "rep"; dates: string[]; reps: Set<string> }>) {
  const stamp = new Date().toISOString();
  await Promise.allSettled(digests.map((d) => {
    const days = [...new Set(d.dates)].sort().map(dayLabel);
    const title = d.role === "rep"
      ? days.length === 1 ? "Your DCR was submitted automatically" : `${days.length} of your DCRs were submitted automatically`
      : d.dates.length === 1 ? "A DCR was auto-submitted for your approval" : `${d.dates.length} DCRs were auto-submitted for your approval`;
    const body = d.role === "rep"
      ? `You did not submit your Daily Call Report for ${days.join(", ")}, so it went to your manager automatically.`
      : `${d.dates.length} report${d.dates.length === 1 ? "" : "s"} from ${d.reps.size} rep${d.reps.size === 1 ? "" : "s"} were not submitted in time and are now waiting for you.`;
    return appendNotification({
      tenantId: d.tenantId, userId: d.userId, title, body, type: "dcr.auto_submitted",
      category: d.role === "rep" ? "reminder" : "manager", deepLink: "/dcr",
      dedupeKey: `dcr-auto-digest:${d.role}:${stamp}`, pushRequired: true,
    });
  }));
}
