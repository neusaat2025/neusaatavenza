import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { sendPushToUser, type PushCategory } from "./push.service.js";
import { isCurrentDirectManager } from "./notification-recipients.service.js";

export type InboxNotificationInput = {
  id?: string;
  tenantId: string;
  userId: string;
  type: string;
  category?: string;
  severity?: string;
  title: string;
  body: string;
  deepLink?: string;
  sourceType?: string;
  sourceEntityId?: string;
  dedupeKey: string;
  read?: boolean;
  createdAt?: Date;
  pushRequired?: boolean;
  subjectUserId?: string;
  recipientBasis?: string;
};

/**
 * Keep notification destinations compatible with routes that actually exist.
 * Older device-integrity producers used `/alerts`, which is an API resource
 * but has never been a web or mobile page. Translate it while reading as well
 * as writing so already-stored notifications become actionable immediately.
 */
export function normalizeNotificationDeepLink(input: {
  type?: string | null;
  deepLink?: string | null;
}) {
  const deepLink = input.deepLink?.trim();
  if (!deepLink) return undefined;
  if (deepLink === "/alerts") return "/field-days";
  return deepLink;
}

/** Idempotently add one visible inbox row for one recipient. */
export async function createInboxNotification(input: InboxNotificationInput, db: Prisma.TransactionClient | typeof prisma = prisma) {
  const deepLink = normalizeNotificationDeepLink(input);
  return db.notification.upsert({
    where: { tenantId_userId_dedupeKey: { tenantId: input.tenantId, userId: input.userId, dedupeKey: input.dedupeKey } },
    create: {
      id: input.id ?? randomUUID(), tenantId: input.tenantId, userId: input.userId,
      type: input.type, category: input.category ?? "general", severity: input.severity ?? "info",
      title: input.title, body: input.body, deepLink,
      sourceType: input.sourceType, sourceEntityId: input.sourceEntityId, dedupeKey: input.dedupeKey,
      subjectUserId: input.subjectUserId, recipientBasis: input.recipientBasis,
      readAt: input.read ? new Date() : null, createdAt: input.createdAt,
      pushRequired: input.pushRequired ?? false,
      pushStatus: input.pushRequired ? "pending" : "not_required",
    },
    update: {},
  });
}

type LegacyRow = InboxNotificationInput;

/**
 * Incrementally backfill the workflow stores a user could previously read.
 * Running on list fetch makes the migration safe during a rolling deployment:
 * old producers remain visible and the unique dedupe key prevents duplicates.
 */
export async function mirrorLegacyNotifications(input: {
  tenantId: string; userId: string; role: string; redisRows?: Array<Record<string, any>>; includeAdminPayroll?: boolean;
}) {
  const { tenantId, userId } = input;
  const alertWhere = ["admin", "super_admin"].includes(input.role)
    ? { tenantId }
    : { tenantId, userId };
  const [client, stock, payroll, alerts, canonical] = await Promise.all([
    prisma.clientChangeEvent.findMany({ where: { tenantId, userId }, orderBy: { createdAt: "desc" }, take: 200 }),
    prisma.stockRequestEvent.findMany({ where: { tenantId, userId }, orderBy: { createdAt: "desc" }, take: 200 }),
    prisma.payrollNotificationEvent.findMany({ where: { tenantId, userId, ...(!input.includeAdminPayroll ? { adminOnly: false } : {}) }, orderBy: { createdAt: "desc" }, take: 200 }),
    prisma.alert.findMany({ where: alertWhere, orderBy: { createdAt: "desc" }, take: 200 }),
    prisma.notification.findMany({ where: { tenantId, userId }, orderBy: { createdAt: "desc" }, take: 500,
      select: { id: true, title: true, body: true, createdAt: true } }),
  ]);
  // Client, stock and payroll workflows also wrote an Alert using the same
  // event ID. Mirror the durable workflow row once, not both representations.
  const workflowEventIds = new Set([
    ...client.map(e => e.id), ...stock.map(e => e.id), ...payroll.map(e => e.id),
  ]);
  const stockRequestIds = [...new Set(stock.map(event => event.requestId))];
  const stockRequests = stockRequestIds.length
    ? await prisma.stockRequest.findMany({
        where: { tenantId, id: { in: stockRequestIds } },
        select: { id: true, purpose: true, status: true, currentApproverId: true, receiverId: true },
      })
    : [];
  const stockRequestById = new Map(stockRequests.map(request => [request.id, request]));
  const stockDeepLink = (requestId: string) => {
    const request = stockRequestById.get(requestId);
    const view = request?.status === "pending" && request.currentApproverId === userId
      ? "assigned"
      : request?.status === "approved" && request.receiverId === userId
        ? "assigned"
        : request?.status === "approved" ? "fulfilment" : "mine";
    return `/stock-requests?view=${view}${request?.purpose ? `&purpose=${request.purpose}` : ""}&request=${requestId}`;
  };
  const canonicalIds = new Set(canonical.map(row => row.id));
  const tourPlanIds = [...new Set(alerts
    .filter(row => row.type.startsWith("tour_plan") && row.entityId)
    .map(row => row.entityId!))];
  const tourPlans = tourPlanIds.length
    ? await prisma.tourPlan.findMany({
        where: { tenantId, id: { in: tourPlanIds } },
        select: { id: true, month: true },
      })
    : [];
  const tourPlanMonths = new Map(tourPlans.map(plan => [plan.id, plan.month]));
  const alreadyMirrored = (row: { id: string; title: string; body: string; createdAt: Date }) =>
    canonicalIds.has(row.id) || canonical.some(existing => existing.title === row.title && existing.body === row.body
      && Math.abs(existing.createdAt.getTime() - row.createdAt.getTime()) < 5 * 60_000);
  const rows: LegacyRow[] = [
    ...client.map(e => ({ id: e.id, tenantId, userId, type: "client_change", category: "approval", title: e.title, body: e.body, deepLink: `/client-approvals?request=${e.requestId}`, sourceType: "client_change", sourceEntityId: e.requestId, dedupeKey: `client-change-event:${e.id}`, read: e.read, createdAt: e.createdAt })),
    ...stock.map(e => ({ tenantId, userId, type: "stock_request", category: "approval", title: e.title, body: e.body, deepLink: stockDeepLink(e.requestId), sourceType: "stock_request", sourceEntityId: e.requestId, dedupeKey: `stock-request-event:${e.id}`, read: e.read, createdAt: e.createdAt })),
    ...payroll.map(e => ({ tenantId, userId, type: e.type, category: e.adminOnly ? "general" : "approval", title: e.title, body: e.body, deepLink: e.deepLink, sourceType: "payroll", sourceEntityId: e.entityId, dedupeKey: `payroll-event:${e.id}`, read: e.read, createdAt: e.createdAt })),
    ...alerts.filter(e => !workflowEventIds.has(e.id) && !alreadyMirrored(e)).map(e => ({
      id: e.userId ? e.id : undefined, tenantId, userId, type: e.type,
      category: e.type.includes("approval") || e.type.includes("submitted") ? "approval" : "general",
      severity: e.severity, title: e.title, body: e.body,
      deepLink: alertDeepLink(e.type, e.entityId, tourPlanMonths),
      sourceType: "alert", sourceEntityId: e.entityId ?? undefined,
      dedupeKey: e.type === "primary_order" ? `order-event:${e.id}` : `alert:${e.id}`,
      read: e.isRead, createdAt: e.createdAt,
    })),
    ...(input.redisRows ?? []).filter(e => !canonicalIds.has(String(e.id))).map(e => ({ tenantId, userId, type: String(e.category ?? "reminder"), category: String(e.category ?? "reminder"), title: String(e.title ?? "Notification"), body: String(e.body ?? ""), deepLink: e.deepLink ? String(e.deepLink) : undefined, sourceType: "legacy_redis", sourceEntityId: String(e.id), dedupeKey: `redis:${e.id}`, read: Boolean(e.read), createdAt: new Date(String(e.createdAt)) })),
  ];
  if (!rows.length) return;
  await prisma.notification.createMany({
    data: rows.map(r => ({
      id: r.id ?? randomUUID(), tenantId: r.tenantId, userId: r.userId, type: r.type,
      category: r.category ?? "general", severity: r.severity ?? "info", title: r.title,
      body: r.body, deepLink: normalizeNotificationDeepLink(r), sourceType: r.sourceType,
      sourceEntityId: r.sourceEntityId, dedupeKey: r.dedupeKey,
      readAt: r.read ? r.createdAt ?? new Date() : null, createdAt: r.createdAt,
      pushRequired: false, pushStatus: "not_required",
    })),
    skipDuplicates: true,
  });
}

function alertDeepLink(type: string, entityId: string | null, tourPlanMonths?: Map<string, string>) {
  if (type === "primary_order") return `/orders${entityId ? `?order=${entityId}` : ""}`;
  if (type.startsWith("client")) return `/client-approvals${entityId ? `?request=${entityId}` : ""}`;
  if (type.startsWith("tour_plan")) {
    const month = entityId ? tourPlanMonths?.get(entityId) : undefined;
    return entityId && month
      ? `/tour-plan?plan=${encodeURIComponent(entityId)}&month=${encodeURIComponent(month)}`
      : "/tour-plan";
  }
  if (type.startsWith("dcr")) return "/dcr";
  if (type.includes("stock") || type.includes("inventory") || type.includes("batch")) return "/batches";
  return undefined;
}

export async function deliverCanonicalNotifications(now = new Date()) {
  const pending = await prisma.notification.findMany({
    where: { pushRequired: true, pushStatus: { in: ["pending", "retry"] }, nextPushAt: { lte: now } },
    orderBy: { createdAt: "asc" }, take: 100,
  });
  for (const item of pending) {
    const recipient = await prisma.user.findFirst({ where: { id: item.userId, tenantId: item.tenantId, accountStatus: "ACTIVE" }, select: { id: true } });
    const directManagerStillOwnsIt = item.recipientBasis !== "direct_manager" || !item.subjectUserId
      || await isCurrentDirectManager(item.tenantId, item.userId, item.subjectUserId);
    const publicationVisible = item.sourceType !== 'announcement' || !!item.sourceEntityId && await (await import('./announcements.service.js')).announcementPushEligible(item.tenantId, item.sourceEntityId, item.userId);
    if (!recipient || !directManagerStillOwnsIt || !publicationVisible) {
      await prisma.notification.update({ where: { id: item.id }, data: {
        pushStatus: "cancelled", pushLastError: !recipient ? "recipient_no_longer_active" : !publicationVisible ? "publication_no_longer_visible" : "reporting_relationship_changed",
      } });
      continue;
    }
    const outcome = await sendPushToUser({
      tenantId: item.tenantId, userId: item.userId, title: item.title, body: item.body,
      category: (["approval", "security", "reminder", "general"].includes(item.category) ? item.category : "general") as PushCategory,
      route: normalizeNotificationDeepLink(item), entityType: item.sourceType ?? undefined,
      entityId: item.sourceEntityId ?? undefined, eventId: item.dedupeKey, notificationId: item.id,
    });
    const delivered = outcome.sent > 0 || outcome.skipped === "preference_off";
    const delay = outcome.skipped === "quiet_hours" ? 60 : Math.min(360, 2 ** Math.min(item.pushAttempts, 8));
    await prisma.notification.updateMany({ where: { id: item.id, pushStatus: { in: ["pending", "retry"] } }, data: {
      pushAttempts: { increment: 1 }, pushStatus: delivered ? "delivered" : "retry",
      pushDeliveredAt: delivered ? now : null,
      nextPushAt: new Date(now.getTime() + delay * 60_000),
      pushLastError: delivered ? null : outcome.error ?? outcome.skipped ?? "Push delivery failed",
    } });
  }
}
