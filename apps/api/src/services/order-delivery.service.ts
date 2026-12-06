import { prisma } from "../db.js";
import { custodianIds } from "./inventory-custody.service.js";
import { orderAdmins, primaryEvent, primaryHistory, workflowInclude } from "./order-workflow.service.js";
import { sendPushToUser } from "./push.service.js";
import { clientEventDeliveryUpdate } from "./client-change-delivery.service.js";

export async function processOrderEvents(now = new Date()) {
  const open = await prisma.order.findMany({ where: { workflowVersion: 2, status: { notIn: ["cancelled", "delivered"] }, approvalStatus: { in: ["pending", "approved"] } }, include: { tenant: { select: { settings: true } } } });
  const digests = new Map<string, { tenantId: string; userId: string; date: string; ids: string[] }>();
  for (const candidate of open) {
    const pool = await custodianIds(candidate.tenantId);
    await prisma.$transaction(async db => {
      await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${candidate.tenantId}:${candidate.id}`}))`;
      const order = await db.order.findUniqueOrThrow({ where: { id: candidate.id }, include: workflowInclude });
      if (["cancelled", "delivered"].includes(order.status)) return;
      const reviewer = order.currentApproverId && order.currentApproverId !== order.repId ? await db.user.findFirst({ where: { id: order.currentApproverId, tenantId: order.tenantId, accountStatus: "ACTIVE" } }) : null;
      const missingReviewer = order.approvalStatus === "pending" && !reviewer;
      const missingStore = order.approvalStatus === "approved" && !pool.length;
      if (missingReviewer || missingStore && !order.resolutionReason) {
        const updated = await db.order.update({ where: { id: order.id }, data: { version: { increment: 1 }, resolutionReason: missingReviewer ? "The assigned reviewer is unavailable. Administrator reassignment is required." : "Fulfilment unavailable: no active store department members.", ...(missingReviewer ? { approvalStatus: "admin_resolution", currentApproverId: null } : {}) }, include: workflowInclude });
        await primaryHistory(db, updated, "routing_attention", null, updated.resolutionReason!);
        await primaryEvent(db, updated, "routing_attention", [updated.repId, ...await orderAdmins(db, order.tenantId)]);
      } else if (order.approvalStatus === "approved" && pool.length && order.resolutionReason?.startsWith("Fulfilment unavailable")) {
        const updated = await db.order.update({ where: { id: order.id }, data: { version: { increment: 1 }, resolutionReason: null }, include: workflowInclude });
        await primaryEvent(db, updated, "warehouse_available", [updated.repId, ...pool]);
      }
    });
    if (now.getTime() - candidate.updatedAt.getTime() < 86400000) continue;
    const settings = candidate.tenant.settings as Record<string, unknown> | null;
    let zone = typeof settings?.timezone === "string" ? settings.timezone : "Asia/Kolkata";
    try { new Intl.DateTimeFormat("en", { timeZone: zone }).format(now); } catch { zone = "Asia/Kolkata"; }
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now);
    const val = (type: string) => parts.find(p => p.type === type)?.value ?? "";
    if (Number(val("hour")) < 9) continue;
    const date = `${val("year")}-${val("month")}-${val("day")}`;
    for (const userId of candidate.approvalStatus === "approved" ? pool : candidate.currentApproverId ? [candidate.currentApproverId] : []) {
      const key = `${candidate.tenantId}:${userId}:${date}`;
      const digest = digests.get(key) ?? { tenantId: candidate.tenantId, userId, date, ids: [] };
      digest.ids.push(candidate.id); digests.set(key, digest);
    }
  }
  for (const digest of digests.values()) {
    const eventKey = `order-digest:${digest.tenantId}:${digest.userId}:${digest.date}`;
    await prisma.orderWorkflowEvent.upsert({ where: { eventKey }, create: { tenantId: digest.tenantId, userId: digest.userId, orderId: digest.ids[0]!, eventKey, title: "Orders awaiting your action", body: `${digest.ids.length} order(s) have waited at least 24 hours. Open your queue to review them.`, actionable: true }, update: {} });
  }
  const events = await prisma.orderWorkflowEvent.findMany({ where: { deliveredAt: null, nextAttemptAt: { lte: now } }, take: 100, orderBy: { createdAt: "asc" } });
  for (const event of events) {
    try { await prisma.$transaction(async db => {
    const lock = await db.$queryRaw<Array<{ locked: boolean }>>`SELECT pg_try_advisory_xact_lock(hashtext(${event.id})) AS locked`;
    if (!lock[0]?.locked) return;
    const current = await db.orderWorkflowEvent.findUnique({ where: { id: event.id } }); if (!current || current.deliveredAt) return;
    const pool = await custodianIds(event.tenantId);
    let orderId = event.orderId, body = event.body;
    if (event.eventKey.startsWith("order-digest:")) {
      const eligible = await db.order.findMany({ where: { tenantId: event.tenantId, workflowVersion: 2, status: { notIn: ["cancelled", "delivered"] }, updatedAt: { lte: new Date(now.getTime() - 86400000) }, OR: [
        { approvalStatus: "pending", currentApproverId: event.userId, repId: { not: event.userId } },
        ...(pool.includes(event.userId) ? [{ approvalStatus: "approved" }] : []),
      ] }, select: { id: true }, orderBy: { updatedAt: "asc" } });
      if (!eligible.length) { await db.orderWorkflowEvent.update({ where: { id: event.id }, data: { deliveredAt: now, lastError: "Queue cleared" } }); return; }
      orderId = eligible[0]!.id;
      body = `${eligible.length} order(s) have waited at least 24 hours. Open your queue to review them.`;
    }
    const [order, user, canonicalNotification] = await Promise.all([
      db.order.findFirst({ where: { id: orderId, tenantId: event.tenantId } }),
      db.user.findFirst({ where: { id: event.userId, tenantId: event.tenantId, accountStatus: "ACTIVE" } }),
      (db as any).notification?.findFirst?.({ where: { id: event.id, tenantId: event.tenantId, userId: event.userId }, select: { deepLink: true } }),
    ]);
    const paymentEvent = event.eventKey.includes(":payment_recorded:");
    const active = order && (!['cancelled', 'delivered'].includes(order.status) || paymentEvent);
    const canAct = active && (order.approvalStatus === "pending" && order.currentApproverId === event.userId || order.approvalStatus === "approved" && pool.includes(event.userId));
    const creator = paymentEvent && order
      ? await db.user.findFirst({ where: { id: order.repId, tenantId: event.tenantId }, select: { managerId: true } })
      : null;
    const visible = order && user && (order.repId === user.id || order.currentApproverId === user.id || pool.includes(user.id) || ["admin", "super_admin"].includes(user.role) || paymentEvent && creator?.managerId === user.id);
    if (!visible || event.actionable && !canAct) { await db.orderWorkflowEvent.update({ where: { id: event.id }, data: { deliveredAt: now, lastError: "Action superseded or access removed" } }); return; }
    // The producer knows why this recipient was selected. Reusing its canonical
    // deep link keeps FCM, the inbox and legacy Alerts on the same destination;
    // recomputing from the order's later status sent manager approvals to the
    // ordinary Orders screen.
    const route = canonicalNotification?.deepLink
      ?? (order.approvalStatus === "pending" && order.currentApproverId === event.userId
        ? `/order-fulfilment?view=assigned&order=${orderId}`
        : pool.includes(event.userId) && order.approvalStatus === "approved"
          ? `/order-fulfilment?view=fulfilment&order=${orderId}`
          : `/orders?order=${orderId}`);
    await db.alert.upsert({ where: { id: event.id }, create: { id: event.id, tenantId: event.tenantId, userId: event.userId, type: "primary_order", entityId: orderId, title: event.title, body }, update: { entityId: orderId, body } });
    await (db as any).notification?.upsert({
      where: { tenantId_userId_dedupeKey: { tenantId: event.tenantId, userId: event.userId, dedupeKey: `order-event:${event.id}` } },
      create: { id: event.id, tenantId: event.tenantId, userId: event.userId, type: "primary_order", category: "approval",
        title: event.title, body, deepLink: route, sourceType: "primary_order", sourceEntityId: orderId,
        dedupeKey: `order-event:${event.id}`, pushRequired: false, pushStatus: "delegated" },
      update: { body, sourceEntityId: orderId, deepLink: route },
    });
    const result = await sendPushToUser({ tenantId: event.tenantId, userId: event.userId, title: event.title, body, category: "approval", route, entityType: "primary_order", entityId: orderId, eventId: event.id, notificationId: event.id });
    const delivery = clientEventDeliveryUpdate(result, current.attempts);
    await db.orderWorkflowEvent.update({ where: { id: event.id }, data: delivery });
    const pushDone = result.sent > 0 || result.skipped === "preference_off";
    await (db as any).notification?.updateMany({ where: { id: event.id, tenantId: event.tenantId, userId: event.userId }, data: {
      pushAttempts: { increment: 1 }, pushStatus: pushDone ? "delivered" : "retry",
      pushDeliveredAt: pushDone ? now : null, nextPushAt: delivery.nextAttemptAt,
      pushLastError: pushDone ? null : result.error ?? result.skipped ?? "Push delivery failed",
    } });
    }, { timeout: 30000 });
    } catch {
      // A bad delivery must not starve unrelated orders. The business decision
      // was committed separately; keep this event retryable with bounded backoff.
      await prisma.orderWorkflowEvent.update({ where: { id: event.id }, data: {
        attempts: { increment: 1 }, lastAttemptAt: now,
        nextAttemptAt: new Date(now.getTime() + Math.min(360, 2 ** Math.min(event.attempts, 8)) * 60000),
        lastError: "Delivery failed; the notification will be retried.",
      } });
    }
  }
}
