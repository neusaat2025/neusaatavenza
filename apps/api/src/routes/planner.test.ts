import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, approvedPlanMock, kvGetMock, kvSetMock } = vi.hoisted(() => ({
  prismaMock: {
    $transaction: vi.fn(),
    doctor: { findMany: vi.fn() },
  },
  approvedPlanMock: vi.fn(),
  kvGetMock: vi.fn(),
  kvSetMock: vi.fn(),
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../lib/kv.js", () => ({ kvGetJson: kvGetMock, kvSetJson: kvSetMock }));
vi.mock("../services/payroll/approved-workday-plan.js", () => ({
  approvedWorkdayPlan: approvedPlanMock,
}));

const { plannerRoutes } = await import("./planner.js");

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => {
    req.user = { tenantId: "tenant-1", sub: "rep-1", role: "mr" };
  });
  await app.register(plannerRoutes, { prefix: "/planner" });
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock));
  kvGetMock.mockResolvedValue(null);
  kvSetMock.mockResolvedValue(undefined);
});

describe("planner route isolation", () => {
  it("returns no route or suggestions for an approved non-field day", async () => {
    approvedPlanMock.mockResolvedValue({
      eligible: true,
      snapshotDay: {
        workType: "office",
        doctorIds: ["unrelated-doctor"],
        chemistIds: [],
        stockistIds: [],
        farmIds: [],
      },
    });
    const app = await buildApp();

    const [today, suggestions] = await Promise.all([
      app.inject({ method: "GET", url: "/planner/today" }),
      app.inject({ method: "GET", url: "/planner/suggestions" }),
    ]);

    expect(today.statusCode).toBe(200);
    expect(today.json().slots).toEqual([]);
    expect(today.json().reason).toBe("non_field_day");
    expect(suggestions.json().suggestions).toEqual([]);
    expect(prismaMock.doctor.findMany).not.toHaveBeenCalled();
  });

  it("returns no tenant-wide fallback when there is no approved workday", async () => {
    approvedPlanMock.mockResolvedValue({
      eligible: false,
      reason: "approved_workday_required",
    });
    const app = await buildApp();

    const response = await app.inject({ method: "GET", url: "/planner/today" });

    expect(response.json().slots).toEqual([]);
    expect(response.json().reason).toBe("no_approved_field_plan");
    expect(prismaMock.doctor.findMany).not.toHaveBeenCalled();
  });

  it("queries only doctors frozen into the approved field revision", async () => {
    approvedPlanMock.mockResolvedValue({
      eligible: true,
      snapshotDay: {
        workType: "field",
        doctorIds: ["approved-2", "approved-1"],
        chemistIds: [],
        stockistIds: [],
        farmIds: [],
      },
    });
    prismaMock.doctor.findMany.mockResolvedValue([
      {
        id: "approved-1",
        name: "Dr One",
        tier: "A",
        specialty: "GP",
        hospital: null,
        latitude: 12,
        longitude: 77,
        city: "Chennai",
        visits: [],
      },
      {
        id: "approved-2",
        name: "Dr Two",
        tier: "B",
        specialty: "GP",
        hospital: null,
        latitude: 13,
        longitude: 78,
        city: "Chennai",
        visits: [],
      },
    ]);
    const app = await buildApp();

    const response = await app.inject({ method: "GET", url: "/planner/today" });

    expect(prismaMock.doctor.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: "tenant-1", id: { in: ["approved-2", "approved-1"] } },
      }),
    );
    expect(response.json().slots.map((slot: any) => slot.doctorId)).toEqual([
      "approved-2",
      "approved-1",
    ]);
  });
});
