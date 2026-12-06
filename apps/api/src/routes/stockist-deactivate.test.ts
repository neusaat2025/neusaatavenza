import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    rbacPermission: { findMany: vi.fn().mockResolvedValue([]) },
    stockist: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
    user: { findUnique: vi.fn() },
    repTerritoryAssignment: { findMany: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn().mockResolvedValue(undefined) }));

const { stockistRoutes } = await import("./stockists.js");

let caller: { tenantId: string; sub: string; role: string };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", (roles: string[]) => async (req: any, reply: any) => {
    req.user = caller;
    if (!roles.includes(caller.role)) return reply.code(403).send({ error: "Forbidden" });
  });
  app.decorate("requirePermission", ((_module: string, _level?: string) => async (req: any) => {
    req.user = caller;
  }) as never);
  await app.register(stockistRoutes, { prefix: "/stockists" });
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
  caller = { tenantId: "t1", sub: "admin-1", role: "admin" };
  prismaMock.rbacPermission.findMany.mockResolvedValue([]);
  prismaMock.stockist.findFirst.mockResolvedValue({ id: "st-1" });
  prismaMock.stockist.findMany.mockResolvedValue([]);
  prismaMock.stockist.count.mockResolvedValue(0);
  prismaMock.stockist.findUnique.mockResolvedValue({ id: "st-1", tenantId: "t1", name: "North Distributor" });
  prismaMock.stockist.update.mockResolvedValue({ id: "st-1", isActive: false });
  prismaMock.user.findUnique.mockResolvedValue({ id: "admin-1", role: "admin", territoryId: null });
  prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([]);
});

describe("stockist deactivation", () => {
  it("hides inactive stockists from the default list", async () => {
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/stockists" });

    expect(prismaMock.stockist.findMany.mock.calls[0]![0].where.isActive).toBe(true);
  });

  it("can explicitly list inactive stockists", async () => {
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/stockists?isActive=false" });

    expect(prismaMock.stockist.findMany.mock.calls[0]![0].where.isActive).toBe(false);
  });

  it("soft-deactivates rather than deleting referenced history", async () => {
    const app = await buildApp();
    const response = await app.inject({ method: "DELETE", url: "/stockists/st-1" });

    expect(response.statusCode).toBe(200);
    expect(prismaMock.stockist.update).toHaveBeenCalledWith({
      where: { id: "st-1" },
      data: { isActive: false },
    });
  });

  it("does not deactivate another tenant's stockist", async () => {
    prismaMock.stockist.findUnique.mockResolvedValue({ id: "st-1", tenantId: "other", name: "North Distributor" });
    const app = await buildApp();

    expect((await app.inject({ method: "DELETE", url: "/stockists/st-1" })).statusCode).toBe(404);
    expect(prismaMock.stockist.update).not.toHaveBeenCalled();
  });
});
