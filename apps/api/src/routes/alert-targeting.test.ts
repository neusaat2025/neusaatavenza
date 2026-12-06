import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    alert: {
      count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(),
      update: vi.fn(), updateMany: vi.fn(),
    },
    tourPlan: { findMany: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
const { alertRoutes } = await import("./alerts.js");
let caller: { tenantId: string; sub: string; role: string };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  await app.register(alertRoutes, { prefix: "/alerts" });
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
  caller = { tenantId: "t1", sub: "mgr-north", role: "manager" };
  prismaMock.alert.count.mockResolvedValue(0);
  prismaMock.alert.findMany.mockResolvedValue([]);
  prismaMock.alert.findFirst.mockResolvedValue({ id: "a1", tenantId: "t1" });
  prismaMock.alert.update.mockResolvedValue({});
  prismaMock.alert.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.tourPlan.findMany.mockResolvedValue([]);
});

describe("targeted legacy alert compatibility", () => {
  it("a manager list contains only alerts addressed to that manager", async () => {
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/alerts" });
    expect(prismaMock.alert.findMany.mock.calls[0]![0].where).toEqual({ tenantId: "t1", userId: "mgr-north" });
  });

  it("a different manager gets a different queue and no untargeted broadcasts", async () => {
    caller = { tenantId: "t1", sub: "mgr-south", role: "manager" };
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/alerts" });
    expect(prismaMock.alert.findMany.mock.calls[0]![0].where).toEqual({ tenantId: "t1", userId: "mgr-south" });
  });

  it("gives legacy Tour Plan alerts the exact plan and month link", async () => {
    prismaMock.alert.findMany.mockResolvedValue([{
      id: "a-tour", tenantId: "t1", userId: "mgr-north",
      type: "tour_plan.submitted", entityId: "tp-1",
    }]);
    prismaMock.tourPlan.findMany.mockResolvedValue([{ id: "tp-1", month: "2026-09" }]);
    const app = await buildApp();
    const response = await app.inject({ method: "GET", url: "/alerts" });
    expect(response.json().items[0].deepLink).toBe("/tour-plan?plan=tp-1&month=2026-09");
  });

  it("unread count uses the same recipient scope", async () => {
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/alerts/count" });
    expect(prismaMock.alert.count.mock.calls[0]![0].where).toEqual({ tenantId: "t1", userId: "mgr-north", isRead: false });
  });

  it("read-all cannot clear another manager's alerts", async () => {
    const app = await buildApp();
    await app.inject({ method: "PATCH", url: "/alerts/read-all" });
    expect(prismaMock.alert.updateMany.mock.calls[0]![0].where).toEqual({ tenantId: "t1", userId: "mgr-north", isRead: false });
  });

  it("marking one alert checks both tenant and recipient", async () => {
    const app = await buildApp();
    await app.inject({ method: "PATCH", url: "/alerts/a1/read" });
    expect(prismaMock.alert.findFirst.mock.calls[0]![0].where).toEqual({ id: "a1", tenantId: "t1", userId: "mgr-north" });
  });

  it("returns 404 for another user's alert", async () => {
    prismaMock.alert.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    const response = await app.inject({ method: "PATCH", url: "/alerts/other/read" });
    expect(response.statusCode).toBe(404);
    expect(prismaMock.alert.update).not.toHaveBeenCalled();
  });
});

describe("administrator resolution queue", () => {
  for (const role of ["admin", "super_admin"]) {
    it(`${role} retains tenant-wide visibility`, async () => {
      caller = { tenantId: "t1", sub: "boss", role };
      const app = await buildApp();
      await app.inject({ method: "GET", url: "/alerts" });
      expect(prismaMock.alert.findMany.mock.calls[0]![0].where).toEqual({ tenantId: "t1" });
    });
  }

  it("ordinary employees also see only explicitly addressed alerts", async () => {
    caller = { tenantId: "t1", sub: "rep-1", role: "mr" };
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/alerts" });
    expect(prismaMock.alert.findMany.mock.calls[0]![0].where).toEqual({ tenantId: "t1", userId: "rep-1" });
  });
});
