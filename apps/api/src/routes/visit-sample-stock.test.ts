// `POST /visits` and sample stock, at the route level.
//
// The service tests cover the arithmetic; these cover the wiring that decides
// what the client sees — which is where the offline queue's behaviour makes the
// choice of status code load-bearing:
//
//   offline_queue.dart:185  <409 → terminal, retained in sync issues
//                            409 → conflict, surfaced for a person
//                           5xx → retryable, backoff forever
//
// So a stock failure must be a 409 when a rep is on the screen, and must not be
// a failure at all when a queue is draining.
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, permissionForUserMock, operationalTerritoryIdsMock } = vi.hoisted(() => {
  const tx = {
    visit: { create: vi.fn() },
    fieldDayStop: { findFirst: vi.fn(), update: vi.fn() },
    fieldDayEvent: { create: vi.fn() },
    sample: { createMany: vi.fn() },
    territorySampleStock: { updateMany: vi.fn(), findMany: vi.fn() },
    sampleStockTxn: { create: vi.fn() },
    // The issue retires the plans it fulfils, so those units stop being counted
    // as reserved once they have physically left the shelf.
    samplePlan: { updateMany: vi.fn() },
    tenant: { findUnique: vi.fn() },
    product: { updateMany: vi.fn(), findFirst: vi.fn() },
    user: { update: vi.fn() },
    dcr: { upsert: vi.fn(), findFirst: vi.fn(), update: vi.fn(), create: vi.fn() },
  };
  return {
    permissionForUserMock: vi.fn(),
    operationalTerritoryIdsMock: vi.fn(),
    prismaMock: {
      __tx: tx,
      $transaction: vi.fn(async (fn: (c: unknown) => unknown) => fn(tx)),
      visit: { findFirst: vi.fn(), create: vi.fn() },
      product: { findFirst: vi.fn(), findMany: vi.fn() },
      doctor: { findFirst: vi.fn() },
      tourPlanDay: { findFirst: vi.fn() },
      repTerritoryAssignment: { findMany: vi.fn() },
      chemist: { findFirst: vi.fn() },
      stockist: { findFirst: vi.fn() },
      farm: { findFirst: vi.fn() },
      selfieVerification: { findFirst: vi.fn() },
      tenant: { findUnique: vi.fn() },
      user: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
      notification: { upsert: vi.fn() },
      alert: { create: vi.fn() },
      locationTrail: { createMany: vi.fn() },
    },
  };
});

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("./rbac.js", () => ({
  permissionForUser: permissionForUserMock,
  accessAtLeast: (granted: string, required: string) =>
    ({ none: 0, read: 1, write: 2, full: 3 }[granted] ?? 0) >=
    ({ none: 0, read: 1, write: 2, full: 3 }[required] ?? 0),
}));
vi.mock("../lib/access-control.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/access-control.js")>()),
  operationalTerritoryIds: operationalTerritoryIdsMock,
}));
// Stop matching moved into its own service in 1.3.10 and is tested there
// (`visit-stop-reconciliation.service.test.ts`). Here only the wiring matters:
// that the route calls it inside the visit transaction.
const { reconcileVisitStopsMock } = vi.hoisted(() => ({ reconcileVisitStopsMock: vi.fn() }));
vi.mock("../services/visit-stop-reconciliation.service.js", () => ({ reconcileVisitStops: reconcileVisitStopsMock }));
vi.mock("../services/payroll/approved-workday-plan.js", () => ({
  approvedWorkdayPlan: vi.fn().mockResolvedValue({ eligible: false, reason: "approved_plan_required" }),
}));
vi.mock("../queues.js", () => ({
  enqueueAudit: vi.fn().mockResolvedValue(undefined),
  aiInsightsQueue: { add: vi.fn().mockResolvedValue(undefined) },
}));
// Every one of these is called as `void fn(...).catch(...)` or awaited, so a
// bare `vi.fn()` returning undefined blows up on `.catch`.
vi.mock("../services/daily-dcr.service.js", () => ({
  upsertDayDcr: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../services/webhook-delivery.service.js", () => ({
  enqueueWebhookDeliveries: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../services/ai-insights.service.js", () => ({
  processTenant: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../services/fraud-detection.service.js", () => ({
  FraudDetectionService: {
    evaluate: vi.fn().mockResolvedValue(null),
    record: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock("../services/strike-engine.service.js", () => ({
  StrikeEngine: { issue: vi.fn().mockResolvedValue(undefined) },
}));

const { visitRoutes } = await import("./visits.js");

let caller = { tenantId: "t1", sub: "rep-1", role: "mr" };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", (() => async (req: any) => { req.user = caller; }) as never);
  app.decorate("requirePermission", (() => async (req: any) => { req.user = caller; }) as never);
  await app.register(visitRoutes, { prefix: "/visits" });
  return app;
}

/** A completed doctor visit issuing 5 of one product. */
const payload = {
  visitType: "doctor",
  doctorId: "doc-1",
  status: "completed",
  samples: [{ productId: "p1", quantity: 5 }],
  // The completed-visit branch only runs when this is present, and it is what
  // gates the sample block.
  locationIntegrity: {
    latitude: 12.9, longitude: 77.6, accuracy: 8, isMocked: false,
    capturedAt: new Date().toISOString(),
    gpsAgeMs: 1200, devModeEnabled: false, mockPackageInstalled: false,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  caller = { tenantId: "t1", sub: "rep-1", role: "mr" };
  permissionForUserMock.mockResolvedValue("write");
  operationalTerritoryIdsMock.mockResolvedValue(["ter-1"]);
  prismaMock.visit.findFirst.mockResolvedValue(null);
  prismaMock.doctor.findFirst.mockResolvedValue({
    id: "doc-1", tenantId: "t1", latitude: 12.9, longitude: 77.6,
    territory: "North", city: "Pune",
  });
  prismaMock.product.findMany.mockResolvedValue([{ id: "p1", name: "HeartGuard" }]);
  prismaMock.user.findFirst.mockResolvedValue({
    name: "Suresh",
    managerId: "mgr-1",
    territory: { id: "ter-1", name: "North", city: "Pune", managerId: "mgr-1" },
  });
  prismaMock.user.findMany.mockResolvedValue([{ id: "mgr-1" }]);
  prismaMock.user.findUnique.mockResolvedValue({ id: "rep-1", tenantId: "t1", role: "mr", territoryId: null });
  prismaMock.tenant.findUnique.mockResolvedValue({ id: "t1", settings: null });
  prismaMock.selfieVerification.findFirst.mockResolvedValue(null);
  prismaMock.alert.create.mockResolvedValue({});
  prismaMock.notification.upsert.mockResolvedValue({});
  prismaMock.__tx.visit.create.mockResolvedValue({ id: "v-1", tenantId: "t1" });
  prismaMock.__tx.sample.createMany.mockResolvedValue({ count: 1 });
  prismaMock.__tx.product.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.__tx.product.findFirst.mockResolvedValue({ stock: 2 });
  prismaMock.__tx.tenant.findUnique.mockResolvedValue({ settings: { timezone: "Asia/Kolkata" } });
  // The rep holds one territory, so resolution is unambiguous.
  prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
    { isPrimary: true, territory: { id: "ter-1", name: "North", city: "Pune" } },
  ]);
  prismaMock.tourPlanDay.findFirst.mockResolvedValue(null);
  prismaMock.__tx.sampleStockTxn.create.mockResolvedValue({});
  prismaMock.__tx.territorySampleStock.updateMany.mockResolvedValue({ count: 1 });
  // One batch with plenty on it.
  prismaMock.__tx.territorySampleStock.findMany.mockResolvedValue([
    { batchId: "b1", onHand: 100, batch: { batchNo: "BT1", expiryDate: new Date("2030-01-01"), status: "active" } },
  ]);
  prismaMock.__tx.user.update.mockResolvedValue({});
});

describe("a rep logging a visit right now", () => {
  it('completes the matching stop inside the visit transaction without requiring a client selfie', async () => {
    prismaMock.tenant.findUnique.mockResolvedValue({ settings: { simplifiedFieldWorkflow: true, requireSelfie: true } });
    prismaMock.__tx.visit.create.mockResolvedValue({ id: 'v-1', completedAt: new Date() });
    prismaMock.__tx.fieldDayStop.findFirst.mockResolvedValue({ id: 'stop1', sessionId: 'fd1' });
    const app = await buildApp();
    const res = await app.inject({ method: 'POST', url: '/visits', payload: { ...payload, samples: [] } });
    expect(res.statusCode).toBe(201);
    expect(prismaMock.selfieVerification.findFirst).not.toHaveBeenCalled();
    // Called with the transaction client, so the stop completes or rolls back
    // together with the visit.
    expect(reconcileVisitStopsMock).toHaveBeenCalledTimes(1);
    const [client, tenantId, repId, workDate] = reconcileVisitStopsMock.mock.calls[0]!;
    expect(client).toBe(prismaMock.__tx);
    expect([tenantId, repId]).toEqual(['t1', 'rep-1']);
    expect(workDate).toBeInstanceOf(Date);
    await app.close();
  });
  it("issues the samples when stock is there", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/visits", payload });

    expect(res.statusCode).toBeLessThan(300);
    expect(prismaMock.__tx.territorySampleStock.updateMany.mock.calls[0]![0].where.onHand)
      .toEqual({ gte: 5 });
  });

  it("gets a 409 when stock ran out, not a 400", async () => {
    // A 400 is terminal in the queue and would bin the visit.
    prismaMock.__tx.territorySampleStock.findMany.mockResolvedValue([
      { batchId: "b1", onHand: 2, batch: { batchNo: "BT1", expiryDate: new Date("2030-01-01") } },
    ]);
    prismaMock.__tx.territorySampleStock.updateMany.mockResolvedValue({ count: 0 });

    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/visits", payload });

    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("insufficient_stock");
  });

  it("is told what is actually left, so another product can be chosen", async () => {
    // The shelf genuinely holds 2 of the 5 wanted, and taking those 2 succeeds.
    prismaMock.__tx.territorySampleStock.findMany.mockResolvedValue([
      { batchId: "b1", onHand: 2, batch: { batchNo: "BT1", expiryDate: new Date("2030-01-01") } },
    ]);

    const app = await buildApp();
    const body = (await app.inject({ method: "POST", url: "/visits", payload })).json();

    expect(body).toMatchObject({ productId: "p1", requested: 5, available: 2 });
  });
});

describe("a manager or territory head logging their own visit", () => {
  it("can see and issue samples when Samples access is write and the shelf is in scope", async () => {
    caller = { tenantId: "t1", sub: "manager-1", role: "manager" };
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/visits", payload });

    expect(res.statusCode).toBeLessThan(300);
    expect(prismaMock.__tx.territorySampleStock.updateMany).toHaveBeenCalled();
  });

  it("cannot issue from a territory they neither hold nor head", async () => {
    caller = { tenantId: "t1", sub: "manager-1", role: "manager" };
    operationalTerritoryIdsMock.mockResolvedValue([]);
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/visits", payload });

    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("sample_territory_forbidden");
  });

  it("still respects Samples access control", async () => {
    caller = { tenantId: "t1", sub: "manager-1", role: "manager" };
    permissionForUserMock.mockResolvedValue("read");
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/visits", payload });

    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("sample_issue_forbidden");
  });
});

describe("a queue draining after the fact", () => {
  const replayHeaders = { "x-client-mutation-id": "cm-1" };

  it("records the visit even though stock is gone", async () => {
    // The call happened days ago. Refusing it now deletes the only record of it.
    prismaMock.__tx.territorySampleStock.findMany.mockResolvedValue([]);

    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/visits", payload, headers: replayHeaders });

    expect(res.statusCode).toBeLessThan(300);
    expect(prismaMock.__tx.sample.createMany).toHaveBeenCalled();
  });

  it("raises the discrepancy with the territory manager", async () => {
    prismaMock.__tx.territorySampleStock.findMany.mockResolvedValue([]);

    const app = await buildApp();
    await app.inject({ method: "POST", url: "/visits", payload, headers: replayHeaders });
    // Fired after the response; let the microtask run.
    await new Promise((r) => setImmediate(r));

    expect(prismaMock.alert.create.mock.calls[0]![0].data.type).toBe("sample.stock_shortfall");
  });

  it("stores the mutation id, so a retry can recognise it", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/visits", payload, headers: replayHeaders });

    expect(prismaMock.__tx.visit.create.mock.calls[0]![0].data.clientMutationId).toBe("cm-1");
  });

  it("retires the reservation for the captured visit day, not the sync day", async () => {
    const app = await buildApp();
    await app.inject({
      method: "POST",
      url: "/visits",
      payload: { ...payload, date: "2026-10-17T09:30:00.000Z" },
      headers: replayHeaders,
    });

    expect(prismaMock.__tx.samplePlan.updateMany.mock.calls[0]![0].where.plannedDate)
      .toEqual(new Date("2026-10-17T00:00:00.000Z"));
  });

  it("replaying the same id twice does not issue the stock twice", async () => {
    // The drain commits and only then writes its receipt; a crash between the
    // two has the phone retry a visit that already applied.
    prismaMock.visit.findFirst.mockResolvedValue({ id: "v-1", clientMutationId: "cm-1" });

    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/visits", payload, headers: replayHeaders });

    expect(res.statusCode).toBe(201);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.__tx.territorySampleStock.updateMany).not.toHaveBeenCalled();
  });

  it("the idempotency lookup is scoped to the tenant and the rep", async () => {
    // A mutation id is generated on a device and is not globally unique.
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/visits", payload, headers: replayHeaders });

    expect(prismaMock.visit.findFirst.mock.calls[0]![0].where).toMatchObject({
      tenantId: "t1", repId: "rep-1", clientMutationId: "cm-1",
    });
  });
});

describe("a visit with no samples", () => {
  it("touches no stock at all", async () => {
    const app = await buildApp();
    const { samples, ...noSamples } = payload;
    void samples;
    await app.inject({ method: "POST", url: "/visits", payload: noSamples });

    expect(prismaMock.__tx.territorySampleStock.updateMany).not.toHaveBeenCalled();
  });

  it("does not deduct the master warehouse — a transfer already did", async () => {
    // The double-deduction trap. `Product.stock` means free stock in the
    // warehouse; the units left it when they moved onto the shelf, so charging
    // it again at issue would take every sample off the warehouse twice.
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/visits", payload });

    expect(prismaMock.__tx.territorySampleStock.updateMany).toHaveBeenCalled();
    expect(prismaMock.__tx.product.updateMany).not.toHaveBeenCalled();
  });
});
