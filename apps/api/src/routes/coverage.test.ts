// Coverage arithmetic, driven through the real route.
//
// The module had no tests at all, which is how a circular universe survived:
// coverage % was (visited this month) ÷ (visited in the last 90 days), so an
// entity never visited could not appear as uncovered, and a rep who visited
// *fewer* entities raised their own score.
//
// The universe resolver is stubbed here on purpose — it has its own tests in
// `services/coverage-universe.test.ts`. What these hold is what the route does
// with a universe once it has one.
import Fastify, { type LightMyRequestResponse } from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, universeMock } = vi.hoisted(() => ({
  prismaMock: {
    visit: { findMany: vi.fn(), groupBy: vi.fn(), count: vi.fn() },
    doctor: { findMany: vi.fn() },
    chemist: { findMany: vi.fn() },
    farm: { findMany: vi.fn() },
    stockist: { findMany: vi.fn() },
    tourPlan: { findFirst: vi.fn() },
    coveragePlan: { findFirst: vi.fn() },
    user: { findFirst: vi.fn(), findMany: vi.fn() },
  },
  universeMock: { assignedUniverse: vi.fn(), unassignedCount: vi.fn() },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn() }));
vi.mock("../lib/access-control.js", () => ({
  assertRepVisible: vi.fn().mockResolvedValue(true),
  visibleRepIds: vi.fn().mockResolvedValue(["rep-1"]),
}));
vi.mock("../services/coverage-universe.service.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ...universeMock };
});

const { coverageRoutes } = await import("./coverage.js");

const caller = { tenantId: "t1", sub: "rep-1", role: "mr" };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", () => async (req: any) => { req.user = caller; });
  await app.register(coverageRoutes, { prefix: "/coverage" });
  return app;
}

async function get(url: string): Promise<LightMyRequestResponse> {
  const app = await buildApp();
  const res = await app.inject({ method: "GET", url });
  return res as unknown as LightMyRequestResponse;
}

/** The assigned universe, as ids. */
function universe(ids: string[], source: "territory" | "visit_history" = "territory") {
  universeMock.assignedUniverse.mockResolvedValue({ ids, source, territoryCount: 1 });
}

/** Completed visits this window, as [entityId, callCount] pairs. */
function completed(pairs: Array<[string, number]>, fk = "doctorId") {
  prismaMock.visit.groupBy.mockImplementation(async (args: any) => {
    const key = Array.isArray(args.by) ? args.by[0] : args.by;
    return pairs.map(([id, n]) => ({ [key]: id, _count: { _all: n } }));
  });
  prismaMock.visit.findMany.mockImplementation(async () =>
    pairs.map(([id]) => ({ [fk]: id })),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  universeMock.unassignedCount.mockResolvedValue(0);
  prismaMock.visit.count.mockResolvedValue(0);
  prismaMock.visit.findMany.mockResolvedValue([]);
  prismaMock.visit.groupBy.mockResolvedValue([]);
  prismaMock.doctor.findMany.mockResolvedValue([]);
  prismaMock.chemist.findMany.mockResolvedValue([]);
  prismaMock.farm.findMany.mockResolvedValue([]);
  prismaMock.stockist.findMany.mockResolvedValue([]);
  prismaMock.tourPlan.findFirst.mockResolvedValue(null);
  prismaMock.coveragePlan.findFirst.mockResolvedValue(null);
  universe([]);
});

describe("the defect that prompted this", () => {
  it("shows an assigned entity that has never been visited as uncovered", () => {
    // The old universe was built *from visits*, so a never-visited doctor was
    // not in it and could never be reported as a gap.
    universe(["d1", "d2", "d3"]);
    completed([["d1", 1]]);
    return get("/coverage/me?month=2026-08").then((res) => {
      const m = res.json().metrics;
      expect(m.universe).toBe(3);
      expect(m.covered).toBe(1);
      expect(m.remaining).toBe(2);
      expect(m.coveragePct).toBe(33);
    });
  });

  it("lowers coverage when the rep visits fewer entities, not raises it", async () => {
    universe(["d1", "d2", "d3", "d4"]);
    completed([["d1", 1], ["d2", 1]]);
    const busy = (await get("/coverage/me?month=2026-08")).json().metrics.coveragePct;

    vi.clearAllMocks();
    universeMock.unassignedCount.mockResolvedValue(0);
    prismaMock.visit.count.mockResolvedValue(0);
    prismaMock.doctor.findMany.mockResolvedValue([]);
    prismaMock.tourPlan.findFirst.mockResolvedValue(null);
    prismaMock.coveragePlan.findFirst.mockResolvedValue(null);
    universe(["d1", "d2", "d3", "d4"]);
    completed([["d1", 1]]);
    const idle = (await get("/coverage/me?month=2026-08")).json().metrics.coveragePct;

    expect(busy).toBe(50);
    expect(idle).toBe(25);
    expect(idle).toBeLessThan(busy);
  });

  it("says when a figure came from the fallback rather than an assignment", () => {
    // A rep with no territory on record still gets a number, but it must not be
    // presented as though it came from an assignment.
    universe(["d1"], "visit_history");
    return get("/coverage/me?month=2026-08").then((res) => {
      expect(res.json().metrics.universeSource).toBe("visit_history");
    });
  });
});

describe("coverage arithmetic", () => {
  it("cannot exceed 100% when calls land outside the universe", async () => {
    // Visiting someone not on the assigned list is real work, but it cannot
    // raise coverage *of the list*.
    universe(["d1", "d2"]);
    completed([["d1", 1], ["outsider", 4]]);
    const m = (await get("/coverage/me?month=2026-08")).json().metrics;
    expect(m.covered).toBe(1);
    expect(m.coveragePct).toBe(50);
  });

  it("counts an entity once however many times it was visited", async () => {
    // Duplicate visits were confirmed in production; they must not move coverage.
    universe(["d1", "d2"]);
    completed([["d1", 3]]);
    const m = (await get("/coverage/me?month=2026-08")).json().metrics;
    expect(m.covered).toBe(1);
    expect(m.coveragePct).toBe(50);
    expect(m.totalCalls).toBe(3);
  });

  it("reports remaining as the uncovered part of the universe", async () => {
    universe(["d1", "d2", "d3", "d4", "d5"]);
    completed([["d1", 1], ["d2", 1]]);
    const m = (await get("/coverage/me?month=2026-08")).json().metrics;
    expect(m.remaining).toBe(3);
    expect(m.covered + m.remaining).toBe(m.universe);
  });

  it("is 0%, not a crash, for an empty universe", async () => {
    universe([]);
    const m = (await get("/coverage/me?month=2026-08")).json().metrics;
    expect(m.coveragePct).toBe(0);
    expect(m.remaining).toBe(0);
  });

  it("surfaces entities no territory would ever pick up", async () => {
    // Otherwise missing master data reads as good coverage.
    universeMock.unassignedCount.mockResolvedValue(7);
    universe(["d1"]);
    const m = (await get("/coverage/me?month=2026-08")).json().metrics;
    expect(m.unassignedCount).toBe(7);
  });
});

describe("planned versus additional", () => {
  it("separates planned calls from walk-ins", async () => {
    prismaMock.tourPlan.findFirst.mockResolvedValue({
      days: [{ doctorIds: ["d1", "d2"], chemistIds: [], stockistIds: [], farmIds: [] }],
    });
    universe(["d1", "d2", "d3"]);
    completed([["d1", 1], ["d3", 1]]);
    const m = (await get("/coverage/me?month=2026-08")).json().metrics;
    expect(m.plannedUniverse).toBe(2);
    expect(m.plannedCovered).toBe(1);
    expect(m.additionalVisits).toBe(1);
  });

  it("reports no planned universe when there is no plan for the month", async () => {
    universe(["d1"]);
    completed([["d1", 1]]);
    const m = (await get("/coverage/me?month=2026-08")).json().metrics;
    expect(m.plannedUniverse).toBe(0);
    expect(m.additionalVisits).toBe(1);
  });
});

describe("targets are decided on the server", () => {
  it("returns a verdict rather than leaving each client to derive one", async () => {
    // Web and mobile each computed "On track" from raw counts, in two
    // languages. That was the one place the platforms could disagree.
    prismaMock.coveragePlan.findFirst.mockResolvedValue({
      repId: "rep-1", tierAFreq: 2, tierBFreq: 1, tierCFreq: 1, coverageTargetPct: 80,
    });
    universe(["d1", "d2"]);
    completed([["d1", 2], ["d2", 2]]);
    prismaMock.doctor.findMany.mockResolvedValue([
      { id: "d1", tier: "A" }, { id: "d2", tier: "A" },
    ]);
    const t = (await get("/coverage/me?month=2026-08")).json().metrics.target;
    expect(t.coverageTargetPct).toBe(80);
    expect(t.coverageActualPct).toBe(100);
    expect(t.coverageMet).toBe(true);
    expect(t.tiers.A).toMatchObject({ target: 2, actual: 2, met: true });
  });

  it("does not mark an untouched tier as on track", async () => {
    prismaMock.coveragePlan.findFirst.mockResolvedValue({
      repId: "rep-1", tierAFreq: 2, tierBFreq: 1, tierCFreq: 1, coverageTargetPct: 80,
    });
    universe(["d1"]);
    completed([]);
    prismaMock.doctor.findMany.mockResolvedValue([{ id: "d1", tier: "C" }]);
    const t = (await get("/coverage/me?month=2026-08")).json().metrics.target;
    expect(t.tiers.C.visited).toBe(0);
    expect(t.tiers.C.met).toBe(false);
  });

  it("falls back to the default plan when none is configured", async () => {
    universe(["d1"]);
    completed([["d1", 1]]);
    const t = (await get("/coverage/me?month=2026-08")).json().metrics.target;
    expect(t.coverageTargetPct).toBe(80);
  });
});

describe("the window", () => {
  it("counts a completed visit in the month it was completed", async () => {
    universe(["d1"]);
    completed([["d1", 1]]);
    await get("/coverage/me?month=2026-08");
    const where = prismaMock.visit.groupBy.mock.calls[0]![0].where;
    // Anchored on completedAt: a visit scheduled 31 Jul and completed 1 Aug
    // belongs to August, which is what "completed this month" means.
    expect(JSON.stringify(where)).toContain("completedAt");
  });

  it("uses UTC month boundaries", async () => {
    universe(["d1"]);
    await get("/coverage/me?month=2026-08");
    const where = prismaMock.visit.groupBy.mock.calls[0]![0].where;
    const start = where.OR[0].completedAt.gte as Date;
    expect(start.toISOString()).toBe("2026-08-01T00:00:00.000Z");
  });

  it("accepts an explicit day", async () => {
    universe(["d1"]);
    await get("/coverage/me?from=2026-08-15&to=2026-08-15");
    const where = prismaMock.visit.groupBy.mock.calls[0]![0].where;
    expect((where.OR[0].completedAt.gte as Date).toISOString()).toBe("2026-08-15T00:00:00.000Z");
    // End is exclusive and one day on, so the whole day is included.
    expect((where.OR[0].completedAt.lt as Date).toISOString()).toBe("2026-08-16T00:00:00.000Z");
  });

  it("accepts a range", async () => {
    universe(["d1"]);
    const res = await get("/coverage/me?from=2026-08-01&to=2026-08-07");
    expect(res.json().metrics.from).toBe("2026-08-01");
    expect(res.json().metrics.to).toBe("2026-08-07");
  });
});

describe("every entity kind is served", () => {
  it.each(["doctors", "chemists", "farms", "stockists"])("%s", async (path) => {
    universe(["e1", "e2"]);
    const res = await get(`/coverage/me/${path}?month=2026-08`);
    expect(res.statusCode).toBe(200);
    expect(res.json().metrics.universe).toBe(2);
  });

  it("counts missed visits for every kind, not just doctors", async () => {
    // Chemists, farms and stockists had no missed count at all.
    prismaMock.visit.count.mockResolvedValue(4);
    universe(["e1"]);
    for (const path of ["doctors", "chemists", "farms", "stockists"]) {
      const res = await get(`/coverage/me/${path}?month=2026-08`);
      expect(res.json().metrics.missedCount).toBe(4);
    }
  });

  it("counts missed by the entity column, not by visitType", async () => {
    // Doctors used `visitType: "doctor"` while every other figure used
    // `doctorId: { not: null }`, so a row where the two disagreed was counted
    // inconsistently against itself.
    universe(["d1"]);
    await get("/coverage/me?month=2026-08");
    const missedCall = prismaMock.visit.count.mock.calls[0]![0].where;
    expect(missedCall.doctorId).toEqual({ not: null });
    expect(missedCall.visitType).toBeUndefined();
  });

  it("rejects an unknown entity rather than guessing", async () => {
    const res = await get("/coverage/me/widgets?month=2026-08");
    expect(res.statusCode).toBe(400);
  });
});

describe("the uncovered list", () => {
  beforeEach(() => {
    prismaMock.doctor.findMany.mockResolvedValue([
      { id: "d2", name: "Dr Two", city: "Chennai", tier: "A", specialty: "Cardio" },
      { id: "d3", name: "Dr Three", city: "Chennai", tier: "B", specialty: "Ortho" },
    ]);
  });

  it("lists assigned entities not reached this window", async () => {
    universe(["d1", "d2", "d3"]);
    prismaMock.visit.findMany.mockResolvedValue([{ doctorId: "d1" }]);
    const items = (await get("/coverage/me/gaps?month=2026-08")).json().items;
    expect(items.map((i: { id: string }) => i.id).sort()).toEqual(["d2", "d3"]);
  });

  it("marks an entity that has never been visited at all", async () => {
    // These are the ones the old universe could not show. They are the point.
    universe(["d1", "d2", "d3"]);
    prismaMock.visit.findMany.mockResolvedValue([{ doctorId: "d1" }]);
    prismaMock.visit.groupBy.mockResolvedValue([]);
    const items = (await get("/coverage/me/gaps?month=2026-08")).json().items;
    expect(items.every((i: { neverVisited: boolean }) => i.neverVisited)).toBe(true);
  });

  it("measures the gap from the last completed visit only", async () => {
    // The caption said "last completed visit"; the query had no status filter,
    // so a missed visit reset the clock.
    universe(["d1", "d2"]);
    prismaMock.visit.findMany.mockResolvedValue([]);
    await get("/coverage/me/gaps?month=2026-08");
    const lastCall = prismaMock.visit.groupBy.mock.calls.at(-1)![0];
    expect(lastCall.where.status).toBe("completed");
  });

  it("is available for every entity kind", async () => {
    universe(["e1"]);
    prismaMock.visit.findMany.mockResolvedValue([]);
    for (const path of ["chemists", "farms", "stockists"]) {
      const res = await get(`/coverage/me/gaps/${path}?month=2026-08`);
      expect(res.statusCode).toBe(200);
    }
  });

  it("returns nothing to chase when everything is covered", async () => {
    universe(["d1"]);
    prismaMock.visit.findMany.mockResolvedValue([{ doctorId: "d1" }]);
    expect((await get("/coverage/me/gaps?month=2026-08")).json().items).toEqual([]);
  });
});
