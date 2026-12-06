/**
 * Deleting a tour plan has to give its sample reservations back.
 *
 * `reserved` on a shelf is the sum of future `SamplePlan.plannedQty`. Those rows
 * point at the plan they belong to, and the FK is ON DELETE SET NULL so that
 * deleting a plan does not destroy the record of what a rep meant to carry.
 *
 * On its own that left the lines orphaned at `tourPlanId: null` — which *still
 * reserves*, deliberately, so rows written before the link existed do not
 * quietly stop holding stock. The two rules combined meant deleting a draft
 * parked its reservations until their dates passed with nothing left to release
 * them, and for a rejected plan it was perverse: rejection released the stock,
 * then deleting the rejected plan took it straight back.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    approvalStep: { create: vi.fn() },
    samplePlan: { deleteMany: vi.fn() },
    tourPlan: { delete: vi.fn(), findFirst: vi.fn() },
  };
  return {
    prismaMock: {
      __tx: tx,
      $transaction: vi.fn(async (fn: (c: unknown) => unknown) => fn(tx)),
      tourPlan: { findFirst: vi.fn(), delete: vi.fn() },
      samplePlan: { deleteMany: vi.fn() },
    },
  };
});

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({
  enqueueAudit: vi.fn().mockResolvedValue(undefined),
  notificationsQueue: { add: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock("../services/tour-plan-routes.service.js", () => ({
  materialiseRoutesForPlan: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../services/sample-stock.service.js", () => ({
  validatePlanAgainstShelf: vi.fn().mockResolvedValue([]),
}));

const { tourPlanRoutes } = await import("./tour-plan.js");

let caller: { tenantId: string; sub: string; role: string };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => {
    req.user = caller;
  });
  app.decorate("requireRole", (roles: string[]) => async (req: any, reply: any) => {
    req.user = caller;
    if (!roles.includes(caller.role)) return reply.code(403).send({ error: "Forbidden" });
  });
  await app.register(tourPlanRoutes, { prefix: "/tour-plan" });
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
  caller = { tenantId: "t1", sub: "rep-1", role: "mr" };
  prismaMock.__tx.samplePlan.deleteMany.mockResolvedValue({ count: 3 });
  prismaMock.__tx.tourPlan.delete.mockResolvedValue({ id: "tp-1" });
  prismaMock.__tx.tourPlan.findFirst.mockResolvedValue({ id: 'tp-1', repId: 'rep-1', status: 'draft', approvedRevision: 0 });
});

describe("DELETE /tour-plan/:id", () => {
  it("releases the plan's unfulfilled sample reservations", async () => {
    prismaMock.tourPlan.findFirst.mockResolvedValue({ id: "tp-1", status: "draft" });

    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/tour-plan/tp-1" });

    expect(res.statusCode).toBe(204);
    expect(prismaMock.__tx.samplePlan.deleteMany).toHaveBeenCalledWith({
      where: { tenantId: "t1", tourPlanId: "tp-1", fulfilledAt: null },
    });
  });

  it("keeps the lines that were actually handed over", async () => {
    // A fulfilled line is the record of what was carried to a doctor — the DCR
    // planned-versus-given variance reads it — and it reserves nothing either
    // way, so there is no reason to destroy it.
    prismaMock.tourPlan.findFirst.mockResolvedValue({ id: "tp-1", status: "draft" });

    const app = await buildApp();
    await app.inject({ method: "DELETE", url: "/tour-plan/tp-1" });

    const where = prismaMock.__tx.samplePlan.deleteMany.mock.calls[0]![0].where;
    expect(where.fulfilledAt).toBeNull();
  });

  it("releases and deletes in one transaction", async () => {
    // Deleting the plan without releasing would orphan the rows at
    // `tourPlanId: null`, where they reserve forever.
    prismaMock.tourPlan.findFirst.mockResolvedValue({ id: "tp-1", status: "revising" });

    const app = await buildApp();
    await app.inject({ method: "DELETE", url: "/tour-plan/tp-1" });

    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(prismaMock.__tx.samplePlan.deleteMany.mock.invocationCallOrder[0])
      .toBeLessThan(prismaMock.__tx.tourPlan.delete.mock.invocationCallOrder[0]!);
  });

  it("does not touch anything when the plan cannot be deleted", async () => {
    // An approved plan is not deletable, and refusing it must not release the
    // samples it is still holding.
    prismaMock.tourPlan.findFirst.mockResolvedValue({ id: "tp-1", status: "approved" });

    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/tour-plan/tp-1" });

    expect(res.statusCode).toBe(409);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.__tx.samplePlan.deleteMany).not.toHaveBeenCalled();
  });

  it("does not delete somebody else's plan", async () => {
    prismaMock.tourPlan.findFirst.mockResolvedValue(null);

    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/tour-plan/tp-1" });

    expect(res.statusCode).toBe(404);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('does not release stock if approval won the race with deletion', async () => {
    prismaMock.tourPlan.findFirst.mockResolvedValue({ id: 'tp-1', status: 'draft' });
    prismaMock.__tx.tourPlan.findFirst.mockResolvedValue({ id: 'tp-1', repId: 'rep-1', status: 'approved' });
    const app = await buildApp();
    const res = await app.inject({ method: 'DELETE', url: '/tour-plan/tp-1' });
    expect(res.statusCode).toBe(409);
    expect(prismaMock.__tx.samplePlan.deleteMany).not.toHaveBeenCalled();
  });
});
