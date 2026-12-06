import { prisma } from "../db.js";
import { sendPushToUser } from "./push.service.js";
import { clientEventDeliveryUpdate } from "./client-change-delivery.service.js";
import { eligible, event, history, routingNotice, transaction } from "./stock-requests.service.js";
import { custodianIds } from "./inventory-custody.service.js";

export async function processStockRequestEvents() {
  const pending = await prisma.stockRequest.findMany({ where: { OR: [{ status: "pending", currentApproverId: { not: null } }, { status: "approved", fulfilmentStatus: { notIn: ["received", "closed_with_shortfall", "cancelled"] } }] }, select: { id: true } });
  for (const { id } of pending) await transaction(async db => {
    const r = await db.stockRequest.findUnique({ where: { id } });
    if (!r || !["pending", "approved"].includes(r.status)) return;
    const pool = r.status === "approved" ? await custodianIds(r.tenantId) : [];
    const owner = r.status === "pending" ? r.currentApproverId : null;
    if (r.status === "approved" && !pool.length && !r.resolutionReason?.startsWith("Fulfilment unavailable")) {
      const updated = await db.stockRequest.update({ where: { id }, data: { resolutionReason: "Fulfilment unavailable—administrator action required. Add people in Settings, Warehouse staff, or configure an active store department.", version: { increment: 1 } } });
      await history(db, updated, "store_unavailable", null, updated.resolutionReason!);
      await routingNotice(db, updated, false);
      return;
    }
    if (r.status === "approved" && pool.length && r.resolutionReason?.startsWith("Fulfilment unavailable")) {
      const updated = await db.stockRequest.update({ where: { id }, data: { resolutionReason: null, version: { increment: 1 } } });
      await history(db, updated, "store_available", null, "Active store department members are available again.");
      await event(db, updated, "fulfilment_available", [...pool, r.createdById, r.requestedForUserId]);
      return;
    }
    // Which capacity the holder is in decides which rule they are held to. An
    // approved request is held by its fulfilment owner, who may be a custodian
    // rather than an admin — without the distinction this sweep would strip a
    // perfectly valid warehouse owner within the hour and page admins about it.
    if (owner && !await eligible(db, r.tenantId, owner, r.status === "pending" ? [r.createdById, r.requestedForUserId] : [], r.status === "approved" ? "fulfilment" : r.stage === "central" ? "central" : "any")) {
      const updated = await db.stockRequest.update({ where: { id }, data: { ...(r.status === "pending" ? { currentApproverId: null } : { fulfilmentOwnerId: null }), resolutionReason: "The assigned owner is inactive or no longer eligible.", version: { increment: 1 } } });
      await history(db, updated, "owner_unavailable", null, updated.resolutionReason!, owner);
      await routingNotice(db, { ...updated, currentApproverId: null }, false);
    } else if ((owner || pool.length) && Date.now() - r.updatedAt.getTime() >= 48 * 3600000 && (!r.lastReminderAt || Date.now() - r.lastReminderAt.getTime() >= 24 * 3600000)) {
      const updated = await db.stockRequest.update({ where: { id }, data: { lastReminderAt: new Date(), version: { increment: 1 } } });
      const holders = r.status === "pending" ? [owner] : ["dispatched", "partially_received"].includes(r.fulfilmentStatus) ? [r.receiverId] : pool;
      await event(db, updated, "awaiting_action", holders, true);
    }
  });
  const events = await prisma.stockRequestEvent.findMany({ where: { deliveredAt: null, nextAttemptAt: { lte: new Date() } }, take: 100, orderBy: { createdAt: "asc" } });
  for (const e of events) await prisma.$transaction(async db => {
    const lock = await db.$queryRaw<Array<{ locked: boolean }>>`SELECT pg_try_advisory_xact_lock(hashtext(${e.id})) AS locked`;
    if (!lock[0]?.locked) return;
    const current = await db.stockRequestEvent.findUnique({ where: { id: e.id } });
    if (!current || current.deliveredAt) return;
    const r = await db.stockRequest.findUnique({ where: { id: e.requestId } });
    const account = await db.user.findFirst({ where: { id: e.userId, tenantId: e.tenantId, accountStatus: "ACTIVE" }, select: { role: true } });
    const pool = r ? await custodianIds(r.tenantId) : [];
    const participant = r && ([r.createdById, r.requestedForUserId, r.receiverId, r.currentApproverId].includes(e.userId) || (Array.isArray(r.route) && r.route.includes(e.userId)) || pool.includes(e.userId) || (account && ["admin", "super_admin"].includes(account.role)));
    const actionable = r && ((r.status === "pending" && (r.currentApproverId === e.userId || (e.eventKey.endsWith(":product_setup_required") && r.stage === "central" && Array.isArray(r.lines) && r.lines.some(line => line && typeof line === "object" && !Array.isArray(line) && !line.productId) && pool.includes(e.userId)))) || (r.status === "approved" && !["received", "closed_with_shortfall", "cancelled"].includes(r.fulfilmentStatus) && (pool.includes(e.userId) || (e.userId === r.receiverId && ["dispatched", "partially_received"].includes(r.fulfilmentStatus)))));
    if (!r || !account || !participant || (e.actionable && !actionable)) {
      await db.stockRequestEvent.update({ where: { id: e.id }, data: { deliveredAt: new Date(), lastError: "Action superseded" } }); return;
    }
    const canonical = await (db as any).notification?.findFirst?.({ where: { id: e.id, tenantId: e.tenantId, userId: e.userId }, select: { deepLink: true } });
    const fallbackView = r.status === "pending" || e.userId === r.receiverId ? "assigned" : r.status === "approved" && pool.includes(e.userId) ? "fulfilment" : "mine";
    const route = canonical?.deepLink ?? `/stock-requests?view=${fallbackView}&purpose=${r.purpose}&request=${e.requestId}`;
    const outcome = await sendPushToUser({ tenantId: e.tenantId, userId: e.userId, title: e.title, body: e.body, category: "approval", route, entityType: "stock_request", entityId: e.requestId, eventId: e.id, notificationId: e.id });
    const delivery = clientEventDeliveryUpdate(outcome, current.attempts);
    await db.stockRequestEvent.update({ where: { id: e.id }, data: delivery });
    const pushDone = outcome.sent > 0 || outcome.skipped === "preference_off";
    await (db as any).notification?.updateMany({ where: { id: e.id, tenantId: e.tenantId, userId: e.userId }, data: {
      pushAttempts: { increment: 1 }, pushStatus: pushDone ? "delivered" : "retry",
      pushDeliveredAt: pushDone ? new Date() : null, nextPushAt: delivery.nextAttemptAt,
      pushLastError: pushDone ? null : outcome.error ?? outcome.skipped ?? "Push delivery failed",
    } });
  }, { timeout: 30000 });
}
