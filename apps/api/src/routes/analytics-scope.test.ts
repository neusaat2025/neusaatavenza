// A manager's analytics are their team's, not the company's.
//
// `/analytics/overview` and `/analytics/territory` are gated by
// `requireRole(["manager", "admin", "super_admin"])`, which decides who may open
// them and says nothing about whose numbers come back. Every query inside
// filtered on `tenantId` alone, so a manager received the whole company's rep
// leaderboard — names and DCR approval rates — its top doctors, and its total
// visit trend.
//
// `/dashboard/stats` and `/dashboard/upcoming` were both corrected for exactly
// this omission; these two were missed. The tests below pin the correction at
// the level it actually matters: what reaches the database, and what the answer
// is filed under in Redis.
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, accessMock, redisMock } = vi.hoisted(() => ({
  prismaMock: {
    visit: { count: vi.fn(), groupBy: vi.fn() },
    doctor: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
    sample: { groupBy: vi.fn() },
    product: { findMany: vi.fn() },
    territory: { findMany: vi.fn() },
    repTerritoryAssignment: { findMany: vi.fn() },
    dcr: { count: vi.fn() },
    expense: { aggregate: vi.fn() },
  },
  accessMock: { visibleRepIds: vi.fn() },
  redisMock: { redis: { get: vi.fn(), setex: vi.fn() } },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => redisMock);
vi.mock("../lib/access-control.js", () => accessMock);

const { analyticsRoutes } = await import("./analytics.js");

async function get(url: string, role: string) {
  const app = Fastify();
  app.decorate("requireRole", () => async (req: any) => {
    req.user = { tenantId: "t1", sub: "mgr-1", role };
  });
  app.decorate("authenticate", async (req: any) => {
    req.user = { tenantId: "t1", sub: "mgr-1", role };
  });
  await app.register(analyticsRoutes, { prefix: "/analytics" });
  return app.inject({ method: "GET", url });
}

/** Every `where` the mocks were called with, flattened for inspection. */
function allWheres(): any[] {
  const calls = [
    ...prismaMock.visit.count.mock.calls,
    ...prismaMock.visit.groupBy.mock.calls,
    ...prismaMock.user.findMany.mock.calls,
    ...prismaMock.sample.groupBy.mock.calls,
    ...prismaMock.repTerritoryAssignment.findMany.mock.calls,
  ];
  return calls.map((c) => c[0]?.where).filter(Boolean);
}

beforeEach(() => {
  vi.clearAllMocks();
  // Cache always misses, so each test observes the real queries.
  redisMock.redis.get.mockResolvedValue(null);
  redisMock.redis.setex.mockResolvedValue("OK");

  prismaMock.visit.count.mockResolvedValue(0);
  prismaMock.visit.groupBy.mockResolvedValue([]);
  prismaMock.doctor.findMany.mockResolvedValue([]);
  prismaMock.user.findMany.mockImplementation(async (args: any) => {
    // The first user query resolves the current active workforce. Later user
    // queries hydrate leaderboard/territory rows.
    if (args?.select?.id === true && Object.keys(args.select).length === 1) {
      const ids = args.where?.id?.in ?? ["rep-1", "rep-2", "rep-3"];
      return ids.map((id: string) => ({ id }));
    }
    return [];
  });
  prismaMock.sample.groupBy.mockResolvedValue([]);
  prismaMock.product.findMany.mockResolvedValue([]);
  prismaMock.territory.findMany.mockResolvedValue([]);
  prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([]);
  prismaMock.dcr.count.mockResolvedValue(0);
  prismaMock.expense.aggregate.mockResolvedValue({ _sum: { amount: 0 } });
});

describe("GET /analytics/overview", () => {
  it('separates legacy and configured quantities and compares issue counts', async () => {
    accessMock.visibleRepIds.mockResolvedValue(['rep-1']);
    prismaMock.product.findMany.mockResolvedValue([{ id: 'p1', name: 'Syrup', category: '' }]);
    prismaMock.sample.groupBy.mockResolvedValue([
      { productId: 'p1', unitSnapshot: null, _sum: { quantity: 2 }, _count: { _all: 1 } },
      { productId: 'p1', unitSnapshot: { quantityUnit: 'bottle' }, _sum: { quantity: 3 }, _count: { _all: 2 } },
    ]);
    const res = await get('/analytics/overview', 'manager');
    expect(res.statusCode).toBe(200);
    expect(res.json().productCoverage[0]).toMatchObject({
      samplesGiven: 5, issueCount: 3,
      unitBreakdown: [{ quantity: 2, label: '2 units' }, { quantity: 3, label: '3 bottles' }],
    });
  });
  it("restricts every query to the manager's own reps", async () => {
    accessMock.visibleRepIds.mockResolvedValue(["rep-1", "rep-2"]);

    const res = await get("/analytics/overview", "manager");
    expect(res.statusCode).toBe(200);

    const wheres = allWheres();
    expect(wheres.length).toBeGreaterThan(0);

    // Not one query may go out on tenantId alone. The trend, the top doctors,
    // the leaderboard and the samples were all tenant-wide before this.
    for (const where of wheres) {
      const scoped =
        where.repId !== undefined ||
        where.id !== undefined ||
        where.visit !== undefined;
      expect(scoped, `unscoped query: ${JSON.stringify(where)}`).toBe(true);
    }
  });

  it("names reps by id rather than by role when scoped", async () => {
    accessMock.visibleRepIds.mockResolvedValue(["rep-1", "rep-2"]);

    await get("/analytics/overview", "manager");

    const repQuery = prismaMock.user.findMany.mock.calls[0]![0].where;
    expect(repQuery.id).toEqual({ in: ["rep-1", "rep-2"] });
    expect(repQuery.role).toBe("mr");
    expect(repQuery.accountStatus).toBe("ACTIVE");
  });

  it("reaches a sample's rep through its visit", async () => {
    // `Sample` has no `repId` column — only `tenantId`, `visitId`, `productId`.
    accessMock.visibleRepIds.mockResolvedValue(["rep-1"]);

    await get("/analytics/overview", "manager");

    const where = prismaMock.sample.groupBy.mock.calls[0]![0].where;
    expect(where.visit).toEqual({ repId: { in: ["rep-1"] } });
  });

  it("leaves an admin unfiltered, because company-wide is their scope", async () => {
    accessMock.visibleRepIds.mockResolvedValue(null);

    await get("/analytics/overview", "admin");

    const repQuery = prismaMock.user.findMany.mock.calls[0]![0].where;
    expect(repQuery).toEqual({ tenantId: "t1", role: "mr", accountStatus: "ACTIVE" });
    expect(prismaMock.sample.groupBy.mock.calls[0]![0].where.visit).toEqual({ repId: { in: ["rep-1", "rep-2", "rep-3"] } });
  });

  it("files the answer under the scope that produced it", async () => {
    // The half that makes the scoping real. Without the scope in the key, the
    // first manager to ask warms a cache the next manager reads, and every
    // filter above buys nothing.
    accessMock.visibleRepIds.mockResolvedValue(["rep-2", "rep-1"]);
    await get("/analytics/overview", "manager");
    const managerKey = redisMock.redis.get.mock.calls[0]![0];

    vi.clearAllMocks();
    redisMock.redis.get.mockResolvedValue(null);
    prismaMock.visit.count.mockResolvedValue(0);
    prismaMock.visit.groupBy.mockResolvedValue([]);
    prismaMock.user.findMany.mockImplementation(async (args: any) => {
      if (args?.select?.id === true && Object.keys(args.select).length === 1) {
        const ids = args.where?.id?.in ?? ["rep-1", "rep-2", "rep-3"];
        return ids.map((id: string) => ({ id }));
      }
      return [];
    });
    prismaMock.sample.groupBy.mockResolvedValue([]);
    prismaMock.doctor.findMany.mockResolvedValue([]);
    prismaMock.product.findMany.mockResolvedValue([]);

    accessMock.visibleRepIds.mockResolvedValue(null);
    await get("/analytics/overview", "admin");
    const adminKey = redisMock.redis.get.mock.calls[0]![0];

    expect(managerKey).not.toBe(adminKey);
  });

  it("keys two managers with the same reps identically, whatever the order", async () => {
    // The ids are sorted before they become a key, so an incidental ordering
    // difference does not fragment the cache for no reason.
    accessMock.visibleRepIds.mockResolvedValue(["rep-1", "rep-2"]);
    await get("/analytics/overview", "manager");
    const first = redisMock.redis.get.mock.calls[0]![0];

    redisMock.redis.get.mockClear();
    accessMock.visibleRepIds.mockResolvedValue(["rep-2", "rep-1"]);
    await get("/analytics/overview", "manager");

    expect(redisMock.redis.get.mock.calls[0]![0]).toBe(first);
  });
});

describe("GET /analytics/territory", () => {
  it("only counts reps the manager can see", async () => {
    accessMock.visibleRepIds.mockResolvedValue(["rep-1"]);

    const res = await get("/analytics/territory", "manager");
    expect(res.statusCode).toBe(200);

    expect(prismaMock.repTerritoryAssignment.findMany.mock.calls[0]![0].where).toEqual({
      tenantId: "t1",
      repId: { in: ["rep-1"] },
    });
    expect(prismaMock.user.findMany.mock.calls[0]![0].where).toMatchObject({
      id: { in: ["rep-1"] }, accountStatus: "ACTIVE",
    });
  });

  it("omits territories none of the manager's reps work", async () => {
    accessMock.visibleRepIds.mockResolvedValue(["rep-1"]);
    prismaMock.territory.findMany.mockResolvedValue([
      { id: "ter-1", name: "North", city: "Chennai" },
      { id: "ter-2", name: "South", city: "Bangalore" },
    ]);
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
      { repId: "rep-1", territoryId: "ter-1" },
    ]);

    const res = await get("/analytics/territory", "manager");
    const body = res.json();

    // Returning South with its numbers zeroed would still disclose the shape of
    // the organisation, which is not this manager's to read.
    expect(body.map((t: any) => t.name)).toEqual(["North"]);
  });

  it("gives an admin every territory, including the empty ones", async () => {
    accessMock.visibleRepIds.mockResolvedValue(null);
    prismaMock.territory.findMany.mockResolvedValue([
      { id: "ter-1", name: "North", city: "Chennai" },
      { id: "ter-2", name: "South", city: "Bangalore" },
    ]);

    const res = await get("/analytics/territory", "admin");

    // An unstaffed territory is a finding for an admin, not noise.
    expect(res.json().map((t: any) => t.name)).toEqual(["North", "South"]);
  });
});
