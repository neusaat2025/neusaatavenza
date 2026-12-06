import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { kvGetJson, kvSetJson } from "../lib/kv.js";
import { prisma } from "../db.js";
import { createInboxNotification, mirrorLegacyNotifications, normalizeNotificationDeepLink } from "../services/notification-inbox.service.js";
import { permissionFor } from "./rbac.js";

type StoredNotification = {
  id: string; tenantId: string; userId: string; title: string; body: string;
  category: string; deepLink?: string; read: boolean; createdAt: string;
};

function keyFor(tenantId: string, userId: string) {
  return `notifications:${tenantId}:${userId}`;
}

const MAX_STORED_NOTIFICATIONS = 200;

/** Canonical writer with a bounded Redis compatibility copy for old servers. */
export async function appendNotification(entry: {
  tenantId: string; userId: string; title: string; body: string;
  category?: string; deepLink?: string; type?: string; severity?: string;
  dedupeKey?: string; sourceType?: string; sourceEntityId?: string; pushRequired?: boolean;
  subjectUserId?: string; recipientBasis?: string;
}): Promise<StoredNotification> {
  const id = randomUUID();
  const createdAt = new Date();
  const canonical = await createInboxNotification({
    id, tenantId: entry.tenantId, userId: entry.userId,
    type: entry.type ?? entry.category ?? "reminder", category: entry.category,
    severity: entry.severity, title: entry.title, body: entry.body,
    deepLink: entry.deepLink, sourceType: entry.sourceType,
    sourceEntityId: entry.sourceEntityId,
    dedupeKey: entry.dedupeKey ?? `direct:${id}`, pushRequired: entry.pushRequired,
    subjectUserId: entry.subjectUserId, recipientBasis: entry.recipientBasis,
    createdAt,
  });
  const row: StoredNotification = {
    id: canonical.id, tenantId: entry.tenantId, userId: entry.userId,
    title: entry.title, body: entry.body, category: entry.category ?? "reminder",
    deepLink: normalizeNotificationDeepLink(entry), read: false, createdAt: canonical.createdAt.toISOString(),
  };
  const key = keyFor(entry.tenantId, entry.userId);
  const rows = (await kvGetJson<StoredNotification[]>(key)) ?? [];
  await kvSetJson(key, [row, ...rows.filter(r => r.id !== row.id)].slice(0, MAX_STORED_NOTIFICATIONS));
  return row;
}

async function markLegacyRead(tenantId: string, userId: string, ids: string[]) {
  await Promise.all([
    prisma.clientChangeEvent.updateMany({ where: { tenantId, userId, id: { in: ids } }, data: { read: true } }),
    prisma.alert.updateMany({ where: { tenantId, userId, id: { in: ids } }, data: { isRead: true } }),
    prisma.stockRequestEvent.updateMany({ where: { tenantId, userId, id: { in: ids } }, data: { read: true } }),
    prisma.payrollNotificationEvent.updateMany({ where: { tenantId, userId, id: { in: ids } }, data: { read: true } }),
  ]);
  const key = keyFor(tenantId, userId);
  const rows = (await kvGetJson<StoredNotification[]>(key)) ?? [];
  const set = new Set(ids);
  let changed = false;
  for (const row of rows) if (set.has(row.id) && !row.read) { row.read = true; changed = true; }
  if (changed) await kvSetJson(key, rows);
}

export const notificationRoutes: FastifyPluginAsync = async (app) => {
  app.get("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = z.object({ cursor: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }).safeParse(req.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub, role } = req.user;
    const redisRows = (await kvGetJson<StoredNotification[]>(keyFor(tenantId, sub))) ?? [];
    const payrollAdmin = ["admin", "super_admin"].includes(role)
      && await permissionFor(tenantId, role, "integrations") === "full";
    // Test doubles and one-version-behind rolling instances have no generated
    // delegate yet. Keep the old read contract alive until the migration lands.
    if (!(prisma as any).notification) {
      const [client, stock, payroll, orders] = await Promise.all([
        prisma.clientChangeEvent.findMany({ where: { tenantId, userId: sub }, orderBy: { createdAt: "desc" }, take: parsed.data.limit }),
        prisma.stockRequestEvent.findMany({ where: { tenantId, userId: sub }, orderBy: { createdAt: "desc" }, take: parsed.data.limit }),
        prisma.payrollNotificationEvent.findMany({ where: { tenantId, userId: sub, ...(!payrollAdmin ? { adminOnly: false } : {}) }, orderBy: { createdAt: "desc" }, take: parsed.data.limit }),
        prisma.alert.findMany({ where: { tenantId, userId: sub, type: "primary_order" }, orderBy: { createdAt: "desc" }, take: parsed.data.limit }),
      ]);
      const stockRequestIds = [...new Set(stock.map(event => event.requestId))];
      const stockRequests = stockRequestIds.length ? await prisma.stockRequest.findMany({
        where: { tenantId, id: { in: stockRequestIds } },
        select: { id: true, purpose: true, status: true, currentApproverId: true, receiverId: true },
      }) : [];
      const stockRequestById = new Map(stockRequests.map(request => [request.id, request]));
      const rows = [
        ...redisRows,
        ...client.map(e => ({ id: e.id, tenantId, userId: sub, type: "client_change", severity: "info", title: e.title, body: e.body, category: "approval", deepLink: `/client-approvals?request=${e.requestId}`, read: e.read, createdAt: e.createdAt.toISOString() })),
        ...stock.map(e => {
          const request = stockRequestById.get(e.requestId);
          const view = request?.status === "pending" && request.currentApproverId === sub
            ? "assigned"
            : request?.status === "approved" && request.receiverId === sub
              ? "assigned"
              : request?.status === "approved" ? "fulfilment" : "mine";
          return { id: e.id, tenantId, userId: sub, type: "stock_request", severity: "info", title: e.title, body: e.body, category: "approval", deepLink: `/stock-requests?view=${view}${request?.purpose ? `&purpose=${request.purpose}` : ""}&request=${e.requestId}`, read: e.read, createdAt: e.createdAt.toISOString() };
        }),
        ...payroll.map(e => ({ id: e.id, tenantId, userId: sub, type: e.type, severity: "info", title: e.title, body: e.body, category: e.adminOnly ? "general" : "approval", deepLink: e.deepLink, read: e.read, createdAt: e.createdAt.toISOString() })),
        ...orders.map(e => ({ id: e.id, tenantId, userId: sub, type: "primary_order", severity: e.severity ?? "info", title: e.title, body: e.body ?? "", category: "approval", deepLink: `/order-fulfilment?view=assigned&order=${e.entityId}`, read: e.isRead, createdAt: e.createdAt.toISOString() })),
      ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const normalizedRows = [...new Map(rows.map(row => [row.id, row])).values()]
        .slice(0, parsed.data.limit)
        .map(row => ({
          ...row,
          type: "type" in row && typeof row.type === "string" ? row.type : row.category ?? "general",
          severity: "severity" in row && typeof row.severity === "string" ? row.severity : "info",
          deepLink: normalizeNotificationDeepLink({
            type: "type" in row && typeof row.type === "string" ? row.type : undefined,
            deepLink: "deepLink" in row && typeof row.deepLink === "string" ? row.deepLink : undefined,
          }),
        }));
      return { rows: normalizedRows, nextCursor: null, unreadCount: rows.filter(row => !row.read).length };
    }
    await mirrorLegacyNotifications({ tenantId, userId: sub, role, redisRows, includeAdminPayroll: payrollAdmin });
    const where = { tenantId, userId: sub };
    if (parsed.data.cursor) {
      const cursor = await prisma.notification.findFirst({ where: { id: parsed.data.cursor, ...where }, select: { id: true } });
      if (!cursor) return reply.code(400).send({ error: "invalid_cursor" });
    }
    const [items, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: parsed.data.limit + 1,
        ...(parsed.data.cursor ? { cursor: { id: parsed.data.cursor }, skip: 1 } : {}),
      }),
      prisma.notification.count({ where: { ...where, readAt: null } }),
    ]);
    const hasMore = items.length > parsed.data.limit;
    const page = items.slice(0, parsed.data.limit);
    return {
      rows: page.map(item => ({
        id: item.id, tenantId: item.tenantId, userId: item.userId,
        type: item.type, title: item.title, body: item.body, category: item.category,
        severity: item.severity, deepLink: normalizeNotificationDeepLink(item), read: item.readAt !== null,
        sourceEntityId: item.sourceEntityId,
        createdAt: item.createdAt.toISOString(),
      })),
      nextCursor: hasMore ? page.at(-1)?.id ?? null : null,
      unreadCount,
    };
  });

  app.patch("/:id/read", { preHandler: app.authenticate }, async (req, reply) => {
    const { tenantId, sub } = req.user;
    const { id } = req.params as { id: string };
    if (!(prisma as any).notification) { await markLegacyRead(tenantId, sub, [id]); return { ok: true, updated: 1 }; }
    const updated = await prisma.notification.updateMany({ where: { id, tenantId, userId: sub, readAt: null }, data: { readAt: new Date() } });
    const row = await prisma.notification.findFirst({ where: { id, tenantId, userId: sub }, select: { id: true, dedupeKey: true } });
    if (!updated.count && !row) return reply.code(404).send({ error: "Not found" });
    // The alert behind an inbox row has its own id (kept in the dedupe key), so
    // clear it too — an alert left unread forever blocks the next reminder of its kind.
    const alertId = row?.dedupeKey?.startsWith("alert:") ? row.dedupeKey.slice("alert:".length) : null;
    await markLegacyRead(tenantId, sub, alertId ? [id, alertId] : [id]);
    return { ok: true, updated: updated.count };
  });

  app.patch("/read-all", { preHandler: app.authenticate }, async (req) => {
    const { tenantId, sub } = req.user;
    const updated = (prisma as any).notification
      ? await prisma.notification.updateMany({ where: { tenantId, userId: sub, readAt: null }, data: { readAt: new Date() } })
      : { count: 0 };
    await Promise.all([
      prisma.clientChangeEvent.updateMany({ where: { tenantId, userId: sub, read: false }, data: { read: true } }),
      prisma.alert.updateMany({ where: { tenantId, userId: sub, isRead: false }, data: { isRead: true } }),
      prisma.stockRequestEvent.updateMany({ where: { tenantId, userId: sub, read: false }, data: { read: true } }),
      prisma.payrollNotificationEvent.updateMany({ where: { tenantId, userId: sub, read: false }, data: { read: true } }),
    ]);
    const key = keyFor(tenantId, sub);
    const rows = (await kvGetJson<StoredNotification[]>(key)) ?? [];
    if (rows.some(row => !row.read)) await kvSetJson(key, rows.map(row => ({ ...row, read: true })));
    return { ok: true, updated: updated.count };
  });

  // Compatibility for older Flutter builds. It now updates canonical rows.
  app.post("/mark-read", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = z.object({ ids: z.array(z.string()).min(1).max(200) }).safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;
    const updated = (prisma as any).notification
      ? await prisma.notification.updateMany({ where: { tenantId, userId: sub, id: { in: parsed.data.ids }, readAt: null }, data: { readAt: new Date() } })
      : { count: 0 };
    await markLegacyRead(tenantId, sub, parsed.data.ids);
    return { ok: true, updated: updated.count };
  });
};
