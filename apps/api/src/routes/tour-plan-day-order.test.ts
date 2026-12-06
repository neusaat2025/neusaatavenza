// Re-sequencing one day's stops without reopening the plan.
//
// `POST /tour-plan` refuses a submitted or approved plan on purpose: changing
// *what* a manager signed off has to go through a revision request. The
// visiting *order* is a different thing — it is how the rep works the day, and
// optimising from wherever they actually started is the normal case rather than
// a deviation.
//
// So this endpoint is a deliberate, narrow exception. The narrowness is the
// point, and it is what these tests hold: order only, own plan only, and no id
// that is not already planned for that day — otherwise it becomes a way to move
// a stop between days while the plan is locked.
import Fastify, { type LightMyRequestResponse } from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    tourPlan: { findFirst: vi.fn() },
    tourPlanDay: { update: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({
  enqueueAudit: vi.fn(),
  notificationsQueue: { add: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock("../services/tour-plan-routes.service.js", () => ({
  materialiseRoutesForPlan: vi.fn(),
}));
vi.mock("../services/maps.service.js", () => ({
  optimizeRoute: vi.fn(),
  geocode: vi.fn(),
  haversineKm: () => 0,
}));

const { tourPlanRoutes } = await import("./tour-plan.js");

const caller = { tenantId: "t1", sub: "rep-1", role: "mr" };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", () => async (req: any) => { req.user = caller; });
  app.decorate("requirePermission", () => async (req: any) => { req.user = caller; });
  await app.register(tourPlanRoutes, { prefix: "/tour-plan" });
  return app;
}

const DATE = "2026-08-15";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.tourPlan.findFirst.mockResolvedValue({
    id: "tp1",
    status: "approved",
    days: [{
      id: "day1",
      doctorIds: ["d1", "d2"],
      chemistIds: ["c1"],
      stockistIds: [],
      farmIds: [],
    }],
  });
  prismaMock.tourPlanDay.update.mockResolvedValue({ id: "day1", routeOrder: ["c1", "d2", "d1"] });
});

async function patch(body: unknown, date = DATE): Promise<LightMyRequestResponse> {
  const app = await buildApp();
  // `inject()` is typed as an intersection that includes the chainable form, so
  // the awaited value needs narrowing before `.statusCode` is visible.
  const res = await app.inject({
    method: "PATCH",
    url: `/tour-plan/days/${date}/order`,
    payload: body as Record<string, unknown>,
  });
  return res as unknown as LightMyRequestResponse;
}

describe("saving a day's order", () => {
  it("writes routeOrder on an approved plan", async () => {
    // The whole reason this endpoint exists: `POST /tour-plan` would 409 here.
    const res = await patch({ order: ["c1", "d2", "d1"] });
    expect(res.statusCode).toBe(200);
    expect(prismaMock.tourPlanDay.update.mock.calls[0]![0].data).toEqual({
      routeOrder: ["c1", "d2", "d1"],
    });
  });

  it("touches nothing but the order", async () => {
    await patch({ order: ["d1", "d2", "c1"] });
    const data = prismaMock.tourPlanDay.update.mock.calls[0]![0].data;
    expect(Object.keys(data)).toEqual(["routeOrder"]);
  });

  it("returns the saved order", async () => {
    const res = await patch({ order: ["c1", "d2", "d1"] });
    expect(res.json()).toEqual({ id: "day1", order: ["c1", "d2", "d1"] });
  });
});

describe("what it refuses", () => {
  it("rejects an id that is not planned for that day", async () => {
    // Otherwise this is a way to move a stop between days while the plan is
    // locked — exactly what the approval lock exists to prevent.
    const res = await patch({ order: ["d1", "SOMEONE-ELSE"] });
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe("unknown_stop");
    expect(prismaMock.tourPlanDay.update).not.toHaveBeenCalled();
  });

  it("rejects a malformed date rather than guessing", async () => {
    const res = await patch({ order: ["d1"] }, "15-08-2026");
    expect(res.statusCode).toBe(400);
  });

  it("404s when the rep has no plan for that day", async () => {
    prismaMock.tourPlan.findFirst.mockResolvedValue(null);
    const res = await patch({ order: ["d1"] });
    expect(res.statusCode).toBe(404);
  });

  it("only ever looks at the caller's own plan", async () => {
    await patch({ order: ["d1"] });
    expect(prismaMock.tourPlan.findFirst.mock.calls[0]![0].where).toMatchObject({
      tenantId: "t1",
      repId: "rep-1",
    });
  });

  it("bounds the payload", async () => {
    const res = await patch({ order: Array.from({ length: 51 }, (_, i) => `x${i}`) });
    expect(res.statusCode).toBe(400);
  });
});
