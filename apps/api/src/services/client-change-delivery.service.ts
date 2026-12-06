import { prisma } from "../db.js";
import { atomic, eligible, historyStep, notify, routingNotice, type ClientType } from "./client-changes.service.js";
import { sendPushToUser, type PushOutcome } from "./push.service.js";

export function clientEventDeliveryUpdate(outcome: PushOutcome, attempts: number, now = new Date()) {
  const terminal = outcome.sent > 0 || outcome.skipped === "preference_off";
  const delayMinutes = outcome.skipped === "quiet_hours"
    ? 60
    : Math.min(360, 2 ** Math.min(attempts, 8));
  return {
    attempts: { increment: 1 as const },
    lastAttemptAt: now,
    nextAttemptAt: new Date(now.getTime() + delayMinutes * 60000),
    deliveredAt: terminal ? now : null,
    lastError: terminal ? null : outcome.error ?? outcome.skipped ?? "Push delivery failed",
  };
}

export async function reconcileClientApprovals(tenantId?: string) {
  const rows = await prisma.clientChangeRequest.findMany({ where: { ...(tenantId ? { tenantId } : {}), status: "pending" }, select: { id: true } });
  for (const item of rows) await atomic(async tx => {
    const r = await tx.clientChangeRequest.findUnique({ where: { id: item.id } });
    if (!r || r.status !== "pending") return;
    if (r.currentApproverId && !await eligible(tx, r.tenantId, r.currentApproverId, r.clientType as ClientType, r.submitterId)) {
      const updated = await tx.clientChangeRequest.update({ where: { id: r.id }, data: { currentApproverId: null, resolutionReason: "Previous reviewer is inactive or no longer has permission." } });
      await historyStep(tx, updated, "unassigned", null, updated.resolutionReason!, r.currentApproverId);
      await routingNotice(tx, updated, "needs assignment");
    } else if (r.currentApproverId && Date.now() - r.submittedAt.getTime() >= 48 * 3600000 && (!r.lastReminderAt || Date.now() - r.lastReminderAt.getTime() >= 24 * 3600000)) {
      await tx.clientChangeRequest.update({ where: { id: r.id }, data: { lastReminderAt: new Date() } });
      await notify(tx, r, "awaiting review for over 48 hours", [r.currentApproverId]);
    }
  });
}

// The DB event is already the mobile inbox entry and the identically-keyed Alert
// is already in the web inbox. This worker only delivers the optional push.
export async function deliverClientChangeEvents() {
  const events = await prisma.clientChangeEvent.findMany({ where: { deliveredAt: null, nextAttemptAt: { lte: new Date() } }, orderBy: { createdAt: "asc" }, take: 100 });
  for (const event of events) {
    // An advisory lock prevents separate worker processes sending concurrently.
    await prisma.$transaction(async tx => {
      const lock = await tx.$queryRaw<Array<{ locked: boolean }>>`SELECT pg_try_advisory_xact_lock(hashtext(${event.id})) AS locked`;
      if (!lock[0]?.locked) return;
      const current = await tx.clientChangeEvent.findUnique({ where: { id: event.id } });
      if (!current || current.deliveredAt) return;
      const outcome = await sendPushToUser({
        tenantId: event.tenantId, userId: event.userId, title: event.title, body: event.body,
        category: "approval", route: `/client-approvals?request=${event.requestId}`,
        entityType: "client_change", entityId: event.requestId, eventId: event.id, notificationId: event.id,
      });
      // A preference opt-out is a completed delivery decision. Everything else
      // stays in the durable outbox until a device registers, credentials are
      // repaired, quiet hours end, or FCM recovers.
      await tx.clientChangeEvent.update({
        where: { id: event.id },
        data: clientEventDeliveryUpdate(outcome, current.attempts),
      });
      const pushDone = outcome.sent > 0 || outcome.skipped === "preference_off";
      await (tx as any).notification?.updateMany({
        where: { id: event.id, tenantId: event.tenantId, userId: event.userId },
        data: {
          pushAttempts: { increment: 1 },
          pushStatus: pushDone ? "delivered" : "retry",
          pushDeliveredAt: pushDone ? new Date() : null,
          nextPushAt: clientEventDeliveryUpdate(outcome, current.attempts).nextAttemptAt,
          pushLastError: pushDone ? null : outcome.error ?? outcome.skipped ?? "Push delivery failed",
        },
      });
    }, { timeout: 30000 });
  }
}
