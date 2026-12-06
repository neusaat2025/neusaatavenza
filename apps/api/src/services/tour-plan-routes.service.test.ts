/**
 * Turning an approved tour plan into day Routes.
 *
 * `Route` was only ever created by `POST /routes/plan` — the web Route Planner.
 * A rep who planned through Tour Plan, which is the approved workflow and the
 * only planner mobile has, had no Route on any day. The consequences were not
 * cosmetic: `routeSnapshot()` found nothing, so every check-in was recorded
 * `requiresReview: true` with `no_planned_route` and raised an alert, and My
 * Day showed "No route planned" all month.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    tourPlan: { findUnique: vi.fn() },
    route: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    routeWaypoint: { deleteMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));

const { materialiseRoutesForPlan } = await import("./tour-plan-routes.service.js");

const day = (over: Record<string, unknown> = {}) => ({
  id: "d1",
  date: new Date("2026-09-03T00:00:00.000Z"),
  workType: "field",
  doctorIds: ["doc-a", "doc-b"],
  routeOrder: null,
  estimatedKm: 18.5,
  ...over,
});

const plan = (days: unknown[]) => ({
  id: "tp1",
  tenantId: "t1",
  repId: "rep-1",
  days,
});

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.route.findFirst.mockResolvedValue(null);
  prismaMock.route.create.mockResolvedValue({ id: "r1" });
  prismaMock.$transaction.mockImplementation(async (ops: unknown) =>
    Array.isArray(ops) ? Promise.all(ops) : ops);
});

describe("materialiseRoutesForPlan", () => {
  it("creates one route per field day, with the doctors as waypoints", async () => {
    prismaMock.tourPlan.findUnique.mockResolvedValue(plan([day()]));

    const result = await materialiseRoutesForPlan("tp1");

    expect(result.created).toBe(1);
    const data = prismaMock.route.create.mock.calls[0]![0].data;
    expect(data.tenantId).toBe("t1");
    expect(data.mrId).toBe("rep-1");
    expect(data.waypoints.create).toEqual([
      { doctorId: "doc-a", order: 0 },
      { doctorId: "doc-b", order: 1 },
    ]);
  });

  it("marks the route approved, not planned", async () => {
    // It came from a plan a manager already signed off; asking them to approve
    // the same day twice would be the duplicate workflow this removes.
    prismaMock.tourPlan.findUnique.mockResolvedValue(plan([day()]));
    await materialiseRoutesForPlan("tp1");
    expect(prismaMock.route.create.mock.calls[0]![0].data.status).toBe("approved");
  });

  it("honours the visiting order the rep or the optimiser settled on", async () => {
    prismaMock.tourPlan.findUnique.mockResolvedValue(
      plan([day({ doctorIds: ["doc-a", "doc-b", "doc-c"], routeOrder: ["doc-c", "doc-a", "doc-b"] })]),
    );

    await materialiseRoutesForPlan("tp1");

    expect(prismaMock.route.create.mock.calls[0]![0].data.waypoints.create).toEqual([
      { doctorId: "doc-c", order: 0 },
      { doctorId: "doc-a", order: 1 },
      { doctorId: "doc-b", order: 2 },
    ]);
  });

  it("ignores chemists and stockists in the order, which have no waypoint", async () => {
    // `routeOrder` covers every stop type; only doctors become waypoints.
    prismaMock.tourPlan.findUnique.mockResolvedValue(
      plan([day({ doctorIds: ["doc-a"], routeOrder: ["chem-1", "doc-a", "stk-1"] })]),
    );

    await materialiseRoutesForPlan("tp1");

    expect(prismaMock.route.create.mock.calls[0]![0].data.waypoints.create).toEqual([
      { doctorId: "doc-a", order: 0 },
    ]);
  });

  it("skips office, leave and holiday days", async () => {
    prismaMock.tourPlan.findUnique.mockResolvedValue(
      plan([
        day({ id: "d1", workType: "office" }),
        day({ id: "d2", workType: "leave" }),
        day({ id: "d3", workType: "holiday" }),
      ]),
    );

    const result = await materialiseRoutesForPlan("tp1");

    expect(result.created).toBe(0);
    expect(prismaMock.route.create).not.toHaveBeenCalled();
  });

  it("skips a field day with no doctors", async () => {
    // A day planned as chemists-only produces no waypoints, and a Route with
    // none would read as a planned-but-empty day.
    prismaMock.tourPlan.findUnique.mockResolvedValue(plan([day({ doctorIds: [] })]));
    const result = await materialiseRoutesForPlan("tp1");
    expect(result.created).toBe(0);
  });

  it("refreshes an existing planned route instead of duplicating it", async () => {
    // Approving a revised plan must not leave two routes on the same day —
    // `routeSnapshot()` takes the first it finds.
    prismaMock.route.findFirst.mockResolvedValue({ id: "existing", status: "planned", estimatedKm: 5 });
    prismaMock.tourPlan.findUnique.mockResolvedValue(plan([day()]));

    const result = await materialiseRoutesForPlan("tp1");

    expect(result.updated).toBe(1);
    expect(prismaMock.route.create).not.toHaveBeenCalled();
    // The old waypoints go, so a removed doctor does not linger.
    expect(prismaMock.routeWaypoint.deleteMany).toHaveBeenCalledWith({
      where: { routeId: "existing" },
    });
  });

  it("leaves a route the rep has already started alone", async () => {
    // Overwriting it would discard the waypoint progress made that morning.
    prismaMock.route.findFirst.mockResolvedValue({ id: "existing", status: "active" });
    prismaMock.tourPlan.findUnique.mockResolvedValue(plan([day()]));

    const result = await materialiseRoutesForPlan("tp1");

    expect(result.skipped).toBe(1);
    expect(prismaMock.route.create).not.toHaveBeenCalled();
    expect(prismaMock.route.update).not.toHaveBeenCalled();
  });

  it("leaves a completed route alone, rather than rewriting history", async () => {
    prismaMock.route.findFirst.mockResolvedValue({ id: "existing", status: "completed" });
    prismaMock.tourPlan.findUnique.mockResolvedValue(plan([day()]));

    const result = await materialiseRoutesForPlan("tp1");

    expect(result.skipped).toBe(1);
  });

  it("is idempotent — approving twice does not accumulate routes", async () => {
    prismaMock.tourPlan.findUnique.mockResolvedValue(plan([day()]));

    await materialiseRoutesForPlan("tp1");
    // Second pass: the route now exists.
    prismaMock.route.findFirst.mockResolvedValue({ id: "r1", status: "approved", estimatedKm: 18.5 });
    const second = await materialiseRoutesForPlan("tp1");

    expect(second.created).toBe(0);
    expect(second.updated).toBe(1);
  });

  it("looks the day up by its own date window", async () => {
    // A month of plan days must each match their own route, not the first one
    // in the month.
    prismaMock.tourPlan.findUnique.mockResolvedValue(
      plan([
        day({ id: "d1", date: new Date("2026-09-03T00:00:00.000Z") }),
        day({ id: "d2", date: new Date("2026-09-04T00:00:00.000Z") }),
      ]),
    );

    await materialiseRoutesForPlan("tp1");

    const windows = prismaMock.route.findFirst.mock.calls.map((c) => c[0].where.date);
    expect(windows[0].gte.toISOString()).toBe("2026-09-03T00:00:00.000Z");
    expect(windows[1].gte.toISOString()).toBe("2026-09-04T00:00:00.000Z");
    // Each window is exactly one day wide.
    expect(windows[0].lt.getTime() - windows[0].gte.getTime()).toBe(86_400_000);
  });

  it("carries the plan's own distance estimate through", async () => {
    prismaMock.tourPlan.findUnique.mockResolvedValue(plan([day({ estimatedKm: 42.3 })]));
    await materialiseRoutesForPlan("tp1");
    expect(prismaMock.route.create.mock.calls[0]![0].data.estimatedKm).toBe(42.3);
  });

  it("does nothing for a plan that no longer exists", async () => {
    prismaMock.tourPlan.findUnique.mockResolvedValue(null);
    const result = await materialiseRoutesForPlan("gone");
    expect(result).toEqual({ created: 0, updated: 0, skipped: 0 });
  });
});
