// My Day is built on the approved plan, so `/daily-plan` has to carry enough
// to drive it.
//
// It already returned the plan's stops in route order, across all four client
// types. What it did not return was where they are or how they are going:
//
//   * the select was `{id, name, code}`, so the map had nothing to plot — which
//     is why My Day fell back to `/routes`, and `Route` waypoints are
//     doctor-only (`RouteWaypoint.doctorId` is non-nullable), so chemists,
//     stockists and farms vanished from the day entirely;
//   * with no per-stop status the client had to guess by cross-matching names
//     against `completedVisits`, which is wrong the moment two clients in the
//     same town share a name.
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, approvedPlanMock } = vi.hoisted(() => ({
  prismaMock: {
    $transaction: vi.fn(),
    visit: { findMany: vi.fn() },
    expense: { findMany: vi.fn() },
    sampleAllocation: { findMany: vi.fn() },
    doctor: { findMany: vi.fn() },
    chemist: { findMany: vi.fn() },
    stockist: { findMany: vi.fn() },
    farm: { findMany: vi.fn() },
    fieldDaySession: { findFirst: vi.fn() },
  },
  approvedPlanMock: vi.fn(),
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../services/payroll/approved-workday-plan.js", () => ({ approvedWorkdayPlan: approvedPlanMock }));

const { dailyPlanRoutes } = await import("./daily-plan.js");

const caller = { tenantId: "t1", sub: "rep-1", role: "mr" };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  await app.register(dailyPlanRoutes, { prefix: "/daily-plan" });
  return app;
}

const DATE = "2026-08-13";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock));
  approvedPlanMock.mockResolvedValue({
    eligible: true,
    status: "approved",
    approvedRevisionId: "rev-1",
    snapshotDay: {
      date: new Date(`${DATE}T00:00:00.000Z`),
      workType: "field",
      notes: null,
      doctorIds: ["doc-1"],
      chemistIds: ["chem-1"],
      stockistIds: [],
      farmIds: [],
    },
  });
  prismaMock.doctor.findMany.mockResolvedValue([
    { id: "doc-1", name: "Dr Anita Rao", code: "D1", latitude: 12.97, longitude: 77.59 },
  ]);
  prismaMock.chemist.findMany.mockResolvedValue([
    { id: "chem-1", name: "MedPlus", code: "C1", latitude: 12.95, longitude: 77.6 },
  ]);
  prismaMock.stockist.findMany.mockResolvedValue([]);
  prismaMock.farm.findMany.mockResolvedValue([]);
  prismaMock.visit.findMany.mockResolvedValue([]);
  prismaMock.expense.findMany.mockResolvedValue([]);
  prismaMock.sampleAllocation.findMany.mockResolvedValue([]);
  prismaMock.fieldDaySession.findFirst.mockResolvedValue(null);
});

async function get() {
  const app = await buildApp();
  const res = await app.inject({ method: "GET", url: `/daily-plan?date=${DATE}` });
  return res.json() as any;
}

describe("the plan can be plotted", () => {
  it("never exposes stale field stops on an approved non-field day", async () => {
    approvedPlanMock.mockResolvedValue({
      eligible: true,
      status: "approved",
      approvedRevisionId: "rev-office",
      snapshotDay: {
        date: DATE,
        workType: "office",
        notes: "Regional planning meeting",
        // Simulates an old revision that retained ids after its work type was
        // changed. The work type must win over these stale values.
        doctorIds: ["doc-1"],
        chemistIds: ["chem-1"],
        stockistIds: [],
        farmIds: [],
      },
    });

    const body = await get();

    expect(body.workType).toBe("office");
    expect(body.plannedStops).toEqual([]);
    expect(body.plannedCount).toBe(0);
    expect(prismaMock.doctor.findMany).not.toHaveBeenCalled();
    expect(prismaMock.chemist.findMany).not.toHaveBeenCalled();
  });

  it("returns coordinates for every stop type", async () => {
    const body = await get();
    const chemist = body.plannedStops.find((s: any) => s.type === "chemist");
    expect(chemist.lat).toBe(12.95);
    expect(chemist.lng).toBe(77.6);
  });

  it("includes non-doctor stops, which the Route model cannot represent", async () => {
    const body = await get();
    expect(body.plannedStops.map((s: any) => s.type)).toContain("chemist");
  });

  it("uses the stop ordering frozen in the approved revision", async () => {
    const body = await get();
    expect(body.approvedRevisionId).toBe("rev-1");
    expect(body.plannedStops.map((s: any) => s.id)).toEqual(["doc-1", "chem-1"]);
  });

  it("tolerates a stop with no coordinates rather than dropping it", async () => {
    prismaMock.chemist.findMany.mockResolvedValue([
      { id: "chem-1", name: "MedPlus", code: "C1", latitude: null, longitude: null },
    ]);
    const body = await get();
    const chemist = body.plannedStops.find((s: any) => s.type === "chemist");
    expect(chemist).toBeDefined();
    expect(chemist.lat).toBeNull();
  });
});

describe("per-stop status", () => {
  it("is planned when no visit exists yet", async () => {
    const body = await get();
    expect(body.plannedStops.every((s: any) => s.status === "planned")).toBe(true);
  });

  it("reflects a completed visit, matched by id not name", async () => {
    prismaMock.visit.findMany.mockResolvedValue([
      { id: "v1", doctorId: "doc-1", status: "completed", completedAt: new Date(), visitType: "field", samples: [] },
    ]);
    const body = await get();
    const doctor = body.plannedStops.find((s: any) => s.type === "doctor");
    expect(doctor.status).toBe("completed");
    expect(doctor.visitId).toBe("v1");
  });

  it("does not mark a same-named client at a different id", async () => {
    // The defect a name match would cause: two chemists called MedPlus, one
    // visited, and the plan ticks off the wrong one.
    prismaMock.visit.findMany.mockResolvedValue([
      { id: "v9", chemistId: "chem-OTHER", status: "completed", completedAt: new Date(), visitType: "field", samples: [] },
    ]);
    const body = await get();
    expect(body.plannedStops.find((s: any) => s.type === "chemist").status).toBe("planned");
  });

  it("carries a missed stop through", async () => {
    prismaMock.visit.findMany.mockResolvedValue([
      { id: "v2", chemistId: "chem-1", status: "missed", completedAt: null, visitType: "field", samples: [] },
    ]);
    const body = await get();
    expect(body.plannedStops.find((s: any) => s.type === "chemist").status).toBe("missed");
    expect(body.missedCount).toBe(1);
  });
});

describe("progress across the plan", () => {
  it("counts completed, missed and remaining against the plan only", async () => {
    prismaMock.visit.findMany.mockResolvedValue([
      { id: "v1", doctorId: "doc-1", status: "completed", completedAt: new Date(), visitType: "field", samples: [] },
      { id: "v2", doctorId: "doc-UNPLANNED", status: "completed", completedAt: new Date(), visitType: "field", samples: [], doctor: { name: "Dr Walk-in", code: null } },
    ]);
    const body = await get();
    // Two visits completed, but only one of them was planned — "1 of 2".
    expect(body.completedCount).toBe(2);
    expect(body.plannedCompletedCount).toBe(1);
    expect(body.remainingCount).toBe(1);
  });

  it("lists an unplanned call separately so it can be labelled Additional", async () => {
    prismaMock.visit.findMany.mockResolvedValue([
      { id: "v2", doctorId: "doc-UNPLANNED", status: "completed", completedAt: new Date(), visitType: "field", samples: [], doctor: { name: "Dr Walk-in", code: null } },
    ]);
    const body = await get();
    expect(body.additionalVisits).toHaveLength(1);
    expect(body.additionalVisits[0].name).toBe("Dr Walk-in");
  });

  it("does not treat a planned stop as additional", async () => {
    prismaMock.visit.findMany.mockResolvedValue([
      { id: "v1", doctorId: "doc-1", status: "completed", completedAt: new Date(), visitType: "field", samples: [], doctor: { name: "Dr Anita Rao", code: "D1" } },
    ]);
    const body = await get();
    expect(body.additionalVisits).toHaveLength(0);
  });
});
