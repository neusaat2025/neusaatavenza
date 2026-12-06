import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, operationalTerritoryIdsMock } = vi.hoisted(() => {
  const model = () => ({ findMany: vi.fn(), findFirst: vi.fn(), groupBy: vi.fn() });
  return {
    operationalTerritoryIdsMock: vi.fn(),
    prismaMock: {
      doctor: model(), chemist: model(), stockist: model(), farm: model(),
      territory: model(), orgUnit: model(), tourPlan: model(), tourPlanDay: model(),
      $transaction: vi.fn(),
    },
  };
});

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn(), notificationsQueue: { add: vi.fn() } }));
vi.mock("../lib/access-control.js", () => ({
  assertRepVisible: vi.fn(), repScopeWhere: vi.fn().mockResolvedValue({ ok: true, where: {} }),
  operationalTerritoryIds: operationalTerritoryIdsMock,
}));
vi.mock("../services/maps.service.js", () => ({ optimizeRoute: vi.fn(), geocode: vi.fn(), haversineKm: vi.fn() }));

const { tourPlanRoutes } = await import("./tour-plan.js");

async function app() {
  const instance = Fastify();
  const user = { tenantId: "tenant-1", sub: "rep-1", role: "mr" };
  instance.decorate("authenticate", async (req: any) => { req.user = user; });
  instance.decorate("requireRole", () => async (req: any) => { req.user = user; });
  instance.decorate("requirePermission", () => async (req: any) => { req.user = user; });
  await instance.register(tourPlanRoutes, { prefix: "/tour-plan" });
  return instance;
}

beforeEach(() => {
  vi.clearAllMocks();
  operationalTerritoryIdsMock.mockResolvedValue(["hq-1"]);
  prismaMock.territory.findFirst.mockResolvedValue({
    id: "hq-1", name: "Central HQ", headquarterOrgUnitId: "root-1",
  });
  prismaMock.orgUnit.findMany.mockResolvedValue([
    { id: "route-1", name: "North", children: [{ id: "area-1" }] },
  ]);
  for (const model of [prismaMock.doctor, prismaMock.chemist, prismaMock.stockist, prismaMock.farm]) {
    model.groupBy.mockResolvedValue([]);
    model.findMany.mockResolvedValue([]);
  }
});

describe("Tour Plan organisation Routes", () => {
  it("returns complete counts for direct Route and Area placements", async () => {
    prismaMock.doctor.groupBy.mockResolvedValue([
      { orgUnitId: "route-1", _count: { _all: 2 } },
      { orgUnitId: "area-1", _count: { _all: 3 } },
    ]);
    prismaMock.chemist.groupBy.mockResolvedValue([{ orgUnitId: "area-1", _count: { _all: 1 } }]);
    const instance = await app();
    const response = await instance.inject({ method: "GET", url: "/tour-plan/org-routes?territoryId=hq-1" });

    expect(response.statusCode).toBe(200);
    expect(response.json().items[0]).toMatchObject({
      id: "route-1", counts: { doctor: 5, chemist: 1, stockist: 0, farm: 0, total: 6 }, isEmpty: false,
    });
    expect(prismaMock.doctor.groupBy.mock.calls[0]![0].where.orgUnitId.in).toEqual(["route-1", "area-1"]);
    await instance.close();
  });

  it("rejects a Headquarter outside the caller's operational scope", async () => {
    const instance = await app();
    const response = await instance.inject({ method: "GET", url: "/tour-plan/org-routes?territoryId=hq-2" });
    expect(response.statusCode).toBe(403);
    expect(prismaMock.territory.findFirst).not.toHaveBeenCalled();
    await instance.close();
  });

  it("returns all four active client types under the Route and its Areas", async () => {
    prismaMock.orgUnit.findFirst.mockResolvedValue({
      id: "route-1", name: "North", children: [{ id: "area-1", name: "Clinic Road" }],
    });
    prismaMock.doctor.findMany.mockResolvedValue([{ id: "d1", name: "Dr One", orgUnitId: "area-1", latitude: null, longitude: null }]);
    prismaMock.chemist.findMany.mockResolvedValue([{ id: "c1", name: "Chemist", orgUnitId: "route-1", latitude: 1, longitude: 2 }]);
    prismaMock.stockist.findMany.mockResolvedValue([{ id: "s1", name: "Stockist", orgUnitId: "route-1", latitude: null, longitude: null }]);
    prismaMock.farm.findMany.mockResolvedValue([{ id: "f1", name: "Farm", orgUnitId: "area-1", latitude: null, longitude: null }]);
    const instance = await app();
    const response = await instance.inject({ method: "GET", url: "/tour-plan/org-routes/route-1/clients?territoryId=hq-1" });

    expect(response.statusCode).toBe(200);
    expect(response.json().items.map((row: { type: string }) => row.type)).toEqual(["doctor", "chemist", "stockist", "farm"]);
    expect(response.json().items[0]).toMatchObject({ area: { id: "area-1", name: "Clinic Road" }, hasCoordinates: false });
    for (const model of [prismaMock.doctor, prismaMock.chemist, prismaMock.stockist, prismaMock.farm]) {
      expect(model.findMany.mock.calls[0]![0].where).toMatchObject({
        tenantId: "tenant-1", territoryId: "hq-1", orgUnitId: { in: ["route-1", "area-1"] },
      });
      expect(model.findMany.mock.calls[0]![0].take).toBeUndefined();
    }
    await instance.close();
  });

  it("rejects a Route that is not an active child of the selected Headquarter", async () => {
    prismaMock.orgUnit.findFirst.mockResolvedValue(null);
    const instance = await app();
    const response = await instance.inject({ method: "GET", url: "/tour-plan/org-routes/other-route/clients?territoryId=hq-1" });
    expect(response.statusCode).toBe(404);
    expect(prismaMock.doctor.findMany).not.toHaveBeenCalled();
    await instance.close();
  });
});
