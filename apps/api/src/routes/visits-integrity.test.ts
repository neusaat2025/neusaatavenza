/**
 * Regression test for the anti-fraud bypass on `POST /visits`.
 *
 * The planned-visit short-circuit used to read:
 *
 *     if (!locationIntegrity && rest.status !== "completed") { …create planned… }
 *
 * which coupled two independent conditions. A payload of `{status:"completed"}`
 * with **no** `locationIntegrity` skipped the planned branch, then fell straight
 * through the completed path: `locationIntegrity?.isMocked` was `undefined`, no
 * fraud evaluation ran, no `VisitIntegrity` row was written, no strike was
 * possible, and the DCR was created as "submitted".
 *
 * Omitting one optional field disabled the entire integrity pipeline.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { visitRoutes } from "./visits.js";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    doctor: { findFirst: vi.fn() },
    visit: { create: vi.fn(), findFirst: vi.fn() },
    tenantSettings: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn(), redis: { get: vi.fn(), setex: vi.fn() } }));
vi.mock("../services/payroll/approved-workday-plan.js", () => ({
  approvedWorkdayPlan: vi.fn().mockResolvedValue({ eligible: false, reason: "approved_plan_required" }),
}));

describe("POST /visits — completed visits require location evidence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock));
    prismaMock.user.findUnique.mockResolvedValue({ accountStatus: "ACTIVE" });
    prismaMock.doctor.findFirst.mockResolvedValue({ id: "d-1", latitude: 18.5, longitude: 73.8 });
    prismaMock.visit.create.mockImplementation(async ({ data }: any) => ({ id: "v-1", ...data }));
  });

  async function buildApp() {
    const app = Fastify();
    app.decorate("authenticate", async (req: any) => {
      req.user = { tenantId: "t1", sub: "rep-1", role: "mr" };
    });
    app.decorate("requireRole", () => async (req: any) => {
      req.user = { tenantId: "t1", sub: "rep-1", role: "mr" };
    });
    await app.register(visitRoutes, { prefix: "/visits" });
    return app;
  }

  it("rejects a completed visit that carries no locationIntegrity", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/visits",
      payload: {
        visitType: "doctor",
        doctorId: "d-1",
        status: "completed",
        // no locationIntegrity — this used to sail through with no scoring
      },
    });

    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe("location_required");
    // Nothing may be persisted for a completed visit with no evidence.
    expect(prismaMock.visit.create).not.toHaveBeenCalled();
    await app.close();
  });

  it("still allows a planned visit with no locationIntegrity", async () => {
    // Web plans visits from the dashboard with no GPS; that path must survive.
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/visits",
      payload: {
        visitType: "doctor",
        doctorId: "d-1",
        scheduledAt: new Date(Date.now() + 86_400_000).toISOString(),
      },
    });

    expect(res.statusCode).toBe(201);
    expect(prismaMock.visit.create).toHaveBeenCalled();
    expect(prismaMock.visit.create.mock.calls[0]![0].data.status).toBe("planned");
    await app.close();
  });

  it("rejects a mocked location outright", async () => {
    // The one hard block that has always existed — assert it still fires.
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/visits",
      payload: {
        visitType: "doctor",
        doctorId: "d-1",
        status: "completed",
        locationIntegrity: {
          latitude: 18.5, longitude: 73.8, accuracy: 12,
          capturedAt: new Date().toISOString(), isMocked: true,
          gpsAgeMs: 0, devModeEnabled: false, mockPackageInstalled: false,
        },
      },
    });

    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe("MOCK_LOCATION");
    await app.close();
  });
});
