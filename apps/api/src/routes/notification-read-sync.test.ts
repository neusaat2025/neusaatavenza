/**
 * Opening one notification also clears the alert behind it. Alerts left unread
 * for ever used to block the next reminder of the same kind.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db } = vi.hoisted(() => ({ db: {
  notification: { updateMany: vi.fn(), findFirst: vi.fn() },
  alert: { updateMany: vi.fn() },
  clientChangeEvent: { updateMany: vi.fn() },
  stockRequestEvent: { updateMany: vi.fn() },
  payrollNotificationEvent: { updateMany: vi.fn() },
} as Record<string, any> }));
vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("../lib/kv.js", () => ({ kvGetJson: vi.fn().mockResolvedValue([]), kvSetJson: vi.fn() }));
vi.mock("./rbac.js", () => ({ permissionFor: vi.fn().mockResolvedValue("full") }));
const { notificationRoutes } = await import("./notifications.js");

async function app() {
  const server = Fastify();
  server.decorate("authenticate", async (req: any) => { req.user = { tenantId: "t1", sub: "u1", role: "manager" }; });
  await server.register(notificationRoutes, { prefix: "/notifications" });
  return server;
}

beforeEach(() => {
  vi.clearAllMocks();
  db.notification.updateMany.mockResolvedValue({ count: 1 });
});

describe("reading one notification", () => {
  it("marks the alert it came from as read too", async () => {
    db.notification.findFirst.mockResolvedValue({ id: "n1", dedupeKey: "alert:a-42" });
    const res = await (await app()).inject({ method: "PATCH", url: "/notifications/n1/read" });
    expect(res.statusCode).toBe(200);
    expect(db.alert.updateMany).toHaveBeenCalledWith({ where: { tenantId: "t1", userId: "u1", id: { in: ["n1", "a-42"] } }, data: { isRead: true } });
  });

  it("still answers 404 for someone else's notification", async () => {
    db.notification.updateMany.mockResolvedValue({ count: 0 });
    db.notification.findFirst.mockResolvedValue(null);
    expect((await (await app()).inject({ method: "PATCH", url: "/notifications/nope/read" })).statusCode).toBe(404);
  });
});
