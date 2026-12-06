/**
 * `GET /tour-plan/nearby` powers "pick a place → see the clients around it".
 *
 * It used to load *every* geocoded doctor, chemist, stockist and farm in the
 * tenant and filter them in JavaScript — four unbounded scans per call, and the
 * radius slider calls it on every release. The bounding box below is a superset
 * of the search circle, so the haversine pass still decides what is genuinely
 * in range; it just no longer reads the whole country to do it.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tourPlanRoutes } from "./tour-plan.js";

const { prismaMock, operationalTerritoryIdsMock } = vi.hoisted(() => {
  const model = () => ({ findMany: vi.fn(), findFirst: vi.fn() });
  return {
    operationalTerritoryIdsMock: vi.fn(),
    prismaMock: {
      doctor: model(),
      chemist: model(),
      stockist: model(),
      farm: model(),
      territory: model(),
      tourPlan: model(),
      tourPlanDay: model(),
      $transaction: vi.fn(),
    },
  };
});

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn(), notificationsQueue: { add: vi.fn() } }));
vi.mock("../lib/access-control.js", () => ({
  assertRepVisible: vi.fn().mockResolvedValue(true),
  repScopeWhere: vi.fn().mockResolvedValue({ ok: true, where: {} }),
  operationalTerritoryIds: operationalTerritoryIdsMock,
}));
vi.mock("../services/maps.service.js", () => ({
  optimizeRoute: vi.fn(),
  geocode: vi.fn(),
  // The real haversine, so "is it actually in the circle" is genuinely tested.
  haversineKm: (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
    const toRad = (v: number) => (v * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);
    const x = Math.sin(dLat / 2) ** 2
      + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * 6371 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  },
}));

async function buildApp() {
  const app = Fastify();
  const user = { tenantId: "t1", sub: "rep-1", role: "mr" };
  app.decorate("authenticate", async (req: any) => { req.user = user; });
  app.decorate("requireRole", () => async (req: any) => { req.user = user; });
  await app.register(tourPlanRoutes, { prefix: "/tour-plan" });
  return app;
}

/** Pune. */
const CENTRE = { lat: 18.52, lng: 73.85 };

const client = (id: string, lat: number, lng: number) => ({
  id, name: `Client ${id}`, code: null, city: "Pune", latitude: lat, longitude: lng,
});

beforeEach(() => {
  vi.clearAllMocks();
  operationalTerritoryIdsMock.mockResolvedValue(null);
  for (const model of [prismaMock.doctor, prismaMock.chemist, prismaMock.stockist, prismaMock.farm]) {
    model.findMany.mockResolvedValue([]);
  }
});

describe("GET /tour-plan/options", () => {
  it("accepts the 200-row catalogue requested by the day editor", async () => {
    prismaMock.territory.findFirst.mockResolvedValue({ id: "territory-1" });
    prismaMock.doctor.findMany.mockResolvedValue([client("doctor-1", CENTRE.lat, CENTRE.lng)]);
    const app = await buildApp();

    const response = await app.inject({
      method: "GET",
      url: "/tour-plan/options?territoryId=territory-1&type=doctor&limit=200",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().items).toHaveLength(1);
    expect(prismaMock.doctor.findMany.mock.calls[0]![0].take).toBe(200);
  });
});

describe("GET /tour-plan/nearby", () => {
  const url = (extra = "") => `/tour-plan/nearby?lat=${CENTRE.lat}&lng=${CENTRE.lng}&radiusKm=10${extra}`;

  it("asks the database for a bounding box rather than the whole tenant", async () => {
    const app = await buildApp();
    await app.inject({ method: "GET", url: url() });

    const where = prismaMock.doctor.findMany.mock.calls[0]![0].where;
    expect(where.tenantId).toBe("t1");
    expect(where.latitude.gte).toBeCloseTo(CENTRE.lat - 10 / 111, 4);
    expect(where.latitude.lte).toBeCloseTo(CENTRE.lat + 10 / 111, 4);
    expect(where.longitude.gte).toBeLessThan(CENTRE.lng);
    expect(where.longitude.lte).toBeGreaterThan(CENTRE.lng);
  });

  it("caps how much any one type can return", async () => {
    const app = await buildApp();
    await app.inject({ method: "GET", url: url() });
    for (const model of [prismaMock.doctor, prismaMock.chemist, prismaMock.stockist, prismaMock.farm]) {
      expect(model.findMany.mock.calls[0]![0].take).toBeGreaterThan(0);
    }
  });

  it("widens the box with the radius", async () => {
    const app = await buildApp();
    await app.inject({ method: "GET", url: `/tour-plan/nearby?lat=${CENTRE.lat}&lng=${CENTRE.lng}&radiusKm=50` });
    const where = prismaMock.doctor.findMany.mock.calls[0]![0].where;
    expect(where.latitude.gte).toBeCloseTo(CENTRE.lat - 50 / 111, 4);
  });

  it("still rejects box corners that fall outside the circle", async () => {
    // The box is a superset of the circle: a point on its diagonal can be
    // inside the box and outside the radius, so the haversine pass must remain.
    prismaMock.doctor.findMany.mockResolvedValue([
      client("near", CENTRE.lat + 0.02, CENTRE.lng),          // ~2 km
      client("corner", CENTRE.lat + 0.088, CENTRE.lng + 0.09), // in the box, ~14 km out
    ]);
    const app = await buildApp();
    const body = (await app.inject({ method: "GET", url: url() })).json();

    expect(body.stops.map((s: { id: string }) => s.id)).toEqual(["near"]);
  });

  it("returns nearest first", async () => {
    prismaMock.doctor.findMany.mockResolvedValue([
      client("far", CENTRE.lat + 0.05, CENTRE.lng),
      client("close", CENTRE.lat + 0.01, CENTRE.lng),
    ]);
    const app = await buildApp();
    const body = (await app.inject({ method: "GET", url: url() })).json();
    expect(body.stops.map((s: { id: string }) => s.id)).toEqual(["close", "far"]);
  });

  it("queries only the types asked for", async () => {
    const app = await buildApp();
    await app.inject({ method: "GET", url: url("&types=chemist,farm") });
    expect(prismaMock.doctor.findMany).not.toHaveBeenCalled();
    expect(prismaMock.stockist.findMany).not.toHaveBeenCalled();
    expect(prismaMock.chemist.findMany).toHaveBeenCalled();
    expect(prismaMock.farm.findMany).toHaveBeenCalled();
  });

  it("labels each stop with its type, so the client can colour it", async () => {
    prismaMock.chemist.findMany.mockResolvedValue([client("c1", CENTRE.lat + 0.01, CENTRE.lng)]);
    const app = await buildApp();
    const body = (await app.inject({ method: "GET", url: url() })).json();
    expect(body.stops[0].type).toBe("chemist");
    expect(body.stops[0].distanceKm).toBeGreaterThan(0);
  });

  it("does not divide by zero near the poles", async () => {
    // `1 / cos(90°)` is infinite, which would make the longitude bounds NaN and
    // the query return nothing at all.
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/tour-plan/nearby?lat=89.9&lng=10&radiusKm=25" });
    expect(res.statusCode).toBe(200);
    const where = prismaMock.doctor.findMany.mock.calls[0]![0].where;
    expect(Number.isFinite(where.longitude.gte)).toBe(true);
    expect(Number.isFinite(where.longitude.lte)).toBe(true);
  });

  it("rejects a malformed centre instead of scanning", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/tour-plan/nearby?lat=200&lng=10" });
    expect(res.statusCode).toBe(400);
    expect(prismaMock.doctor.findMany).not.toHaveBeenCalled();
  });

  it("limits field users to their writable territories", async () => {
    operationalTerritoryIdsMock.mockResolvedValue(["territory-a", "territory-b"]);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: url() });

    expect(res.statusCode).toBe(200);
    expect(prismaMock.doctor.findMany.mock.calls[0]![0].where.territoryId).toEqual({
      in: ["territory-a", "territory-b"],
    });
  });

  it("returns an explicit empty-scope error for unmapped field users", async () => {
    operationalTerritoryIdsMock.mockResolvedValue([]);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: url() });

    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("no_territory_assigned");
    expect(prismaMock.doctor.findMany).not.toHaveBeenCalled();
  });

  it("validates and applies an explicitly selected territory", async () => {
    operationalTerritoryIdsMock.mockResolvedValue(["territory-a"]);
    prismaMock.territory.findFirst.mockResolvedValue({ id: "territory-a" });
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: url("&territoryId=territory-a") });

    expect(res.statusCode).toBe(200);
    expect(prismaMock.doctor.findMany.mock.calls[0]![0].where.territoryId).toBe("territory-a");
  });
});
