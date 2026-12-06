// The territory sample stock endpoints.
//
// Transfers are the only way stock gets onto a shelf — shelves deliberately
// start empty, because the existing global `Product.stock` has never been
// reconciled against what is physically in the field and splitting it would
// bake that guess into every later discrepancy.
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InventoryControlError } from "../services/inventory-batches.service.js";

const { prismaMock, serviceMock } = vi.hoisted(() => ({
  prismaMock: {
    tenant: { findUnique: vi.fn(async () => ({settings:{}})) },
    hrmsIntegration: { findUnique: vi.fn(async () => null) },
    rbacPermission: { findMany: vi.fn(async () => []) },
    order: { findFirst: vi.fn(async () => null) },
    stockRequest: { findFirst: vi.fn(async () => null) },
    tenantRolePermission: { findMany: vi.fn(async () => []) },
    territory: { findFirst: vi.fn(), findMany: vi.fn() },
    productBatch: { findFirst: vi.fn() },
    product: { findMany: vi.fn(), count: vi.fn() },
    doctor: { findFirst: vi.fn() },
    samplePlan: { findMany: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn(), groupBy: vi.fn() },
    sampleStockTxn: { findMany: vi.fn(), count: vi.fn() },
    sample: { findMany: vi.fn(), count: vi.fn() },
    repTerritoryAssignment: { findMany: vi.fn() },
    user: { findFirst: vi.fn(), count: vi.fn(async () => 0) },
    // A plan line is stamped with the tour plan it belongs to, so a rejected
    // plan can stop reserving.
    tourPlan: { findFirst: vi.fn() },
    // Planning capacity is taken under a row lock: `SELECT … FOR UPDATE` on the
    // shelf row, then the reservation recomputed inside it.
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  },
  serviceMock: {
    transferToTerritory: vi.fn(),
    returnToMaster: vi.fn(),
    shelfFor: vi.fn(),
    resolveTerritoryForRep: vi.fn(),
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../services/sample-stock.service.js", async (orig) => {
  const actual = await orig<Record<string, unknown>>();
  return { ...actual, ...serviceMock };
});

const { samplesRoutes } = await import("./samples.js");

let caller: { tenantId: string; sub: string; role: string };
let managerSampleOperations: "none" | "read" | "write" | "full";

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", (roles: string[]) => async (req: any, reply: any) => {
    req.user = caller;
    if (!roles.includes(caller.role)) return reply.code(403).send({ error: "Forbidden" });
  });
  // Sample writes are "this role list **or** inventory custody" now. These
  // tests have no custody department, which is the case the guard must leave
  // untouched — so it behaves exactly as `requireRole` does above, and every
  // assertion in this file is unchanged.
  app.decorate("requireRoleOrCustody", (roles: string[]) => async (req: any, reply: any) => {
    req.user = caller;
    if (!roles.includes(caller.role)) return reply.code(403).send({ error: "Forbidden" });
  });
  app.decorate("requirePermission", (module: string, required = "read") => async (req: any, reply: any) => {
    req.user = caller;
    const rank = { none: 0, read: 1, write: 2, full: 3 } as Record<string, number>;
    const granted = caller.role === "admin" || caller.role === "super_admin"
      ? "full"
      : module === "sample_operations"
        ? managerSampleOperations
        : "full";
    if (rank[granted]! < rank[required]!) return reply.code(403).send({ error: "Forbidden" });
  });
  await app.register(samplesRoutes, { prefix: "/samples" });
  return app;
}

const future = new Date(Date.now() + 400 * 86_400_000);

beforeEach(() => {
  vi.clearAllMocks();
  caller = { tenantId: "t1", sub: "admin-1", role: "admin" };
  managerSampleOperations = "none";
  prismaMock.rbacPermission.findMany.mockResolvedValue([]);
  prismaMock.$transaction.mockImplementation(async (fn: (c: unknown) => unknown) => fn(prismaMock));
  prismaMock.territory.findFirst.mockResolvedValue({ id: "ter-1", tenantId: "t1", name: "North" });
  prismaMock.tourPlan.findFirst.mockResolvedValue({ id: "tp-1" });
  prismaMock.product.findMany.mockResolvedValue([{id:'p1',quantityUnit:'bottle',contentQuantity:100,contentUnit:'ml',unitVersion:1}]);
  // Plenty on the shelf and nothing held, so capacity is not the thing under
  // test unless a case says so.
  prismaMock.$queryRaw.mockResolvedValue([{ batchId: "b1", onHand: 100 }]);
  prismaMock.samplePlan.groupBy.mockResolvedValue([]);
  prismaMock.territory.findMany.mockResolvedValue([{ id: "ter-1", name: "North", city: "Pune" }]);
  prismaMock.productBatch.findFirst.mockResolvedValue({
    id: "b1", tenantId: "t1", productId: "p1", batchNo: "BT1", expiryDate: future,
  });
  prismaMock.doctor.findFirst.mockResolvedValue({ id: "d1", tenantId: "t1" });
  prismaMock.samplePlan.findMany.mockResolvedValue([]);
  prismaMock.samplePlan.upsert.mockResolvedValue({});
  prismaMock.samplePlan.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.sampleStockTxn.findMany.mockResolvedValue([]);
  prismaMock.sampleStockTxn.count.mockResolvedValue(0);
  prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([]);
  prismaMock.user.findFirst.mockResolvedValue({ territory: null });
  serviceMock.transferToTerritory.mockResolvedValue({ ok: true, onHand: 100 });
  serviceMock.returnToMaster.mockResolvedValue({ ok: true });
  serviceMock.shelfFor.mockResolvedValue([
    {
      productId: "p1", productName: "Product 1", batchId: "b1", batchNo: "BT1",
      expiryDate: future, onHand: 100, reserved: 0, available: 100, held: false,
    },
  ]);
  serviceMock.resolveTerritoryForRep.mockResolvedValue("ter-1");
});

describe("moving stock onto a shelf", () => {
  it("is admin work", async () => {
    caller = { tenantId: "t1", sub: "mgr-1", role: "manager" };
    const app = await buildApp();
    const res = await app.inject({
      method: "POST", url: "/samples/transfer",
      payload: { territoryId: "ter-1", productId: "p1", batchId: "b1", quantity: 10 },
    });

    expect(res.statusCode).toBe(403);
    expect(serviceMock.transferToTerritory).not.toHaveBeenCalled();
  });

  it("moves the units and reports the new shelf figure", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST", url: "/samples/transfer",
      payload: { territoryId: "ter-1", productId: "p1", batchId: "b1", quantity: 10 },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, onHand: 100 });
  });

  it("allows automatic FEFO without a client-selected batch", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST", url: "/samples/transfer",
      payload: { territoryId: "ter-1", productId: "p1", quantity: 75 },
    });

    expect(res.statusCode).toBe(200);
    expect(serviceMock.transferToTerritory).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: "t1", territoryId: "ter-1", productId: "p1", batchId: undefined, quantity: 75,
    }));
  });

  it("refuses an expired batch, and names the date", async () => {
    // Sending stock that has already expired is how a shelf fills with units
    // nobody can hand out.
    serviceMock.transferToTerritory.mockRejectedValue(new InventoryControlError(422, "batch_expired", "The selected batch is expired."));

    const app = await buildApp();
    const res = await app.inject({
      method: "POST", url: "/samples/transfer",
      payload: { territoryId: "ter-1", productId: "p1", batchId: "b1", quantity: 10 },
    });

    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe("batch_expired");
    expect(serviceMock.transferToTerritory).toHaveBeenCalled();
  });

  it("422s with what the batch actually holds", async () => {
    serviceMock.transferToTerritory.mockResolvedValue({ ok: false, available: 3 });

    const app = await buildApp();
    const res = await app.inject({
      method: "POST", url: "/samples/transfer",
      payload: { territoryId: "ter-1", productId: "p1", batchId: "b1", quantity: 10 },
    });

    expect(res.statusCode).toBe(422);
    expect(res.json().available).toBe(3);
  });

  it("rejects a batch that belongs to a different product", async () => {
    prismaMock.productBatch.findFirst.mockResolvedValue(null);

    const app = await buildApp();
    const res = await app.inject({
      method: "POST", url: "/samples/transfer",
      payload: { territoryId: "ter-1", productId: "p1", batchId: "b-other", quantity: 10 },
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: "free_sample_batch_not_found" });
  });
});

describe("adjusting master sample stock", () => {
  it("rejects saleable or promotional batches with a clear explanation", async () => {
    prismaMock.productBatch.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    const res = await app.inject({
      method: "POST", url: "/samples/adjust",
      payload: { productId: "p1", batchId: "saleable-batch", delta: -1, reason: "Physical count", mutationId: "adjust-test-001" },
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({
      error: "free_sample_batch_not_found",
      message: expect.stringContaining("free-sample batch"),
    });
    expect(prismaMock.productBatch.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ stockClass: "free_sample" }),
    }));
  });
});

describe("reading a shelf", () => {
  it("a rep sees only the territories they hold", async () => {
    caller = { tenantId: "t1", sub: "rep-1", role: "mr" };
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
      { isPrimary: true, territory: { id: "ter-1", name: "North", city: "Pune" } },
    ]);

    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/samples/stock?territoryId=ter-2" });

    expect(res.statusCode).toBe(403);
  });

  it("an admin may read any of them", async () => {
    const app = await buildApp();
    expect((await app.inject({ method: "GET", url: "/samples/stock?territoryId=ter-9" })).statusCode)
      .toBe(200);
  });

  it("totals the lines, so the header does not have to", async () => {
    serviceMock.shelfFor.mockResolvedValue([
      { productId: "p1", productName: "A", batchId: "b1", batchNo: "BT1", expiryDate: future, onHand: 10, reserved: 4, available: 6 },
      { productId: "p1", productName: "A", batchId: "b2", batchNo: "BT2", expiryDate: future, onHand: 5, reserved: 0, available: 5 },
    ]);

    const app = await buildApp();
    const body = (await app.inject({ method: "GET", url: "/samples/stock?territoryId=ter-1" })).json();

    expect(body.items[0]).toMatchObject({ totalOnHand: 15, totalAvailable: 11 });
  });
});

describe("planning", () => {
  it("reserves nothing — a plan is only a plan", async () => {
    // The units stay on the shelf until they are actually handed over.
    // `shelfFor` derives what is spoken for by summing these rows.
    const app = await buildApp();
    caller = { tenantId: "t1", sub: "rep-1", role: "mr" };
    await app.inject({
      method: "PUT", url: "/samples/plans",
      payload: { doctorId: "d1", date: "2026-09-01T00:00:00.000Z", lines: [{ productId: "p1", batchId: "b1", quantity: 5 }] },
    });

    expect(prismaMock.samplePlan.upsert).toHaveBeenCalled();
    expect(serviceMock.transferToTerritory).not.toHaveBeenCalled();
  });

  it("normalises the date to midnight UTC", async () => {
    // The DCR variance joins on this exact value; a surviving time-of-day makes
    // every planned line read as unplanned.
    caller = { tenantId: "t1", sub: "rep-1", role: "mr" };
    const app = await buildApp();
    await app.inject({
      method: "PUT", url: "/samples/plans",
      payload: { doctorId: "d1", date: "2026-09-01T14:35:00.000Z", lines: [{ productId: "p1", batchId: "b1", quantity: 5 }] },
    });

    const created = prismaMock.samplePlan.upsert.mock.calls[0]![0].create;
    expect(created.plannedDate).toEqual(new Date("2026-09-01T00:00:00.000Z"));
  });

  it("a quantity of zero removes the line", async () => {
    // Unticking a product should not need a second endpoint.
    caller = { tenantId: "t1", sub: "rep-1", role: "mr" };
    const app = await buildApp();
    await app.inject({
      method: "PUT", url: "/samples/plans",
      payload: { doctorId: "d1", date: "2026-09-01T00:00:00.000Z", lines: [{ productId: "p1", batchId: "b1", quantity: 0 }] },
    });

    expect(prismaMock.samplePlan.deleteMany).toHaveBeenCalled();
    expect(prismaMock.samplePlan.upsert).not.toHaveBeenCalled();
  });

  it("is idempotent, because the tour plan saves the same day repeatedly", async () => {
    caller = { tenantId: "t1", sub: "rep-1", role: "mr" };
    const app = await buildApp();
    const send = () => app.inject({
      method: "PUT", url: "/samples/plans",
      payload: { doctorId: "d1", date: "2026-09-01T00:00:00.000Z", lines: [{ productId: "p1", batchId: "b1", quantity: 5 }] },
    });
    await send();
    await send();

    // Upsert on the natural key, never create — two saves are one row.
    expect(prismaMock.samplePlan.upsert).toHaveBeenCalledTimes(2);
    for (const call of prismaMock.samplePlan.upsert.mock.calls) {
      expect(call[0].where.tenantId_repId_plannedDate_doctorId_productId_batchId).toBeDefined();
    }
  });

  it("asks rather than guesses when the rep holds several territories", async () => {
    // Silently picking one would put stock movements on the wrong shelf, and
    // nothing on screen would say why.
    serviceMock.resolveTerritoryForRep.mockResolvedValue(null);
    caller = { tenantId: "t1", sub: "rep-1", role: "mr" };

    const app = await buildApp();
    const res = await app.inject({
      method: "PUT", url: "/samples/plans",
      payload: { doctorId: "d1", date: "2026-09-01T00:00:00.000Z", lines: [{ productId: "p1", batchId: "b1", quantity: 5 }] },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("territory_ambiguous");
    expect(prismaMock.samplePlan.upsert).not.toHaveBeenCalled();
  });

  it("rejects a doctor from another tenant", async () => {
    prismaMock.doctor.findFirst.mockResolvedValue(null);
    caller = { tenantId: "t1", sub: "rep-1", role: "mr" };

    const app = await buildApp();
    const res = await app.inject({
      method: "PUT", url: "/samples/plans",
      payload: { doctorId: "d-other", date: "2026-09-01T00:00:00.000Z", lines: [{ productId: "p1", batchId: "b1", quantity: 5 }] },
    });

    expect(res.statusCode).toBe(404);
  });
});

describe("the ledger", () => {
  it("is hidden from an ordinary Samples user", async () => {
    caller = { tenantId: "t1", sub: "rep-1", role: "mr" };
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/samples/ledger" });

    expect(res.statusCode).toBe(403);
    expect(prismaMock.sampleStockTxn.findMany).not.toHaveBeenCalled();
  });

  it("is scoped for a manager explicitly granted Sample Operations", async () => {
    caller = { tenantId: "t1", sub: "manager-1", role: "manager" };
    managerSampleOperations = "read";
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
      { isPrimary: true, territory: { id: "ter-1", name: "North", city: "Pune" } },
    ]);

    const app = await buildApp();
    await app.inject({ method: "GET", url: "/samples/ledger" });

    expect(prismaMock.sampleStockTxn.findMany.mock.calls[0]![0].where.territoryId)
      .toEqual({ in: ["ter-1"] });
  });

  it("is newest first — a count discrepancy is investigated backwards", async () => {
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/samples/ledger" });

    expect(prismaMock.sampleStockTxn.findMany.mock.calls[0]![0].orderBy)
      .toEqual({ createdAt: "desc" });
  });
});

describe("GET /samples/availability", () => {
  // The planner used to read `GET /stock` with no territory, which for an admin
  // is every territory in the tenant — so it offered stock from shelves the plan
  // had nothing to do with, and `PUT /plans` then refused the save because it
  // resolves exactly one territory. Display and save disagreed. This endpoint
  // exists so both use the same call.
  it("returns the one shelf the plan would draw on", async () => {
    serviceMock.resolveTerritoryForRep.mockResolvedValue("ter-1");
    serviceMock.shelfFor.mockResolvedValue([
      { productId: "p1", productName: "Amoxil", batchId: "b1", batchNo: "B-1", onHand: 10, reserved: 2, available: 8 },
    ]);

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/samples/availability?date=2026-09-01T00:00:00.000Z",
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.territoryId).toBe("ter-1");
    expect(body.lines).toHaveLength(1);
    // One shelf, not "every shelf this user may see".
    expect(serviceMock.shelfFor).toHaveBeenCalledTimes(1);
    expect(serviceMock.shelfFor.mock.calls[0]![0]).toMatchObject({ territoryId: "ter-1" });
  });

  it("resolves with the same call the save uses", async () => {
    serviceMock.resolveTerritoryForRep.mockResolvedValue("ter-1");
    serviceMock.shelfFor.mockResolvedValue([]);

    const app = await buildApp();
    await app.inject({
      method: "GET",
      url: "/samples/availability?date=2026-09-01T00:00:00.000Z&doctorId=d1",
    });

    // Same inputs as PUT /plans: the caller, the day, and the doctor.
    expect(serviceMock.resolveTerritoryForRep.mock.calls[0]![0]).toMatchObject({
      tenantId: "t1",
      repId: "admin-1",
      doctorId: "d1",
    });
  });

  it("says there is no shelf rather than erroring, and names why", async () => {
    // A display question. The planner has to render *something*, and "nothing
    // available" is a legitimate answer — an error would leave it showing a
    // failure state for an ordinary situation.
    caller = { tenantId: "t1", sub: "rep-1", role: "mr" };
    serviceMock.resolveTerritoryForRep.mockResolvedValue(null);
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([]);
    prismaMock.user.findFirst.mockResolvedValue({ territory: null });

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/samples/availability?date=2026-09-01T00:00:00.000Z",
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.territoryId).toBeNull();
    expect(body.lines).toEqual([]);
    expect(body.reason).toBe("no_territory_assigned");
    expect(body.message).toBeTruthy();
    expect(serviceMock.shelfFor).not.toHaveBeenCalled();
  });

  // Reported from the field: an admin opening the planner for a doctor that
  // plainly had a territory was told "you have no territory assigned".
  //
  // Admins and managers are never given a `RepTerritoryAssignment`, so holding
  // them to their own territories made `resolveTerritoryForRep` bail on its
  // first line before it ever looked at the doctor.
  it("does not hold an admin to territories they were never assigned", async () => {
    serviceMock.resolveTerritoryForRep.mockResolvedValue("ter-1");
    serviceMock.shelfFor.mockResolvedValue([]);

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/samples/availability?date=2026-09-01T00:00:00.000Z&doctorId=d1",
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().territoryId).toBe("ter-1");
    expect(serviceMock.resolveTerritoryForRep.mock.calls[0]![0])
      .toMatchObject({ restrictToHeld: false });
  });

  it("still holds a rep to the territories they hold", async () => {
    // Load-bearing for a rep, and the reason this is a role check rather than
    // dropping the restriction: issuing off a colleague's shelf takes stock
    // this rep never had.
    caller = { tenantId: "t1", sub: "rep-1", role: "mr" };
    serviceMock.resolveTerritoryForRep.mockResolvedValue("ter-1");
    serviceMock.shelfFor.mockResolvedValue([]);

    const app = await buildApp();
    await app.inject({ method: "GET", url: "/samples/availability?date=2026-09-01T00:00:00.000Z" });

    expect(serviceMock.resolveTerritoryForRep.mock.calls[0]![0])
      .toMatchObject({ restrictToHeld: true });
  });

  it("tells an admin the doctor has no territory, not that they have none", async () => {
    serviceMock.resolveTerritoryForRep.mockResolvedValue(null);

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/samples/availability?date=2026-09-01T00:00:00.000Z&doctorId=d1",
    });

    const body = res.json();
    expect(body.reason).toBe("entity_has_no_territory");
    expect(body.message).toContain("doctor has no territory");
    // No point asking what an admin holds — they hold nothing by design.
    expect(prismaMock.repTerritoryAssignment.findMany).not.toHaveBeenCalled();
  });

  it("distinguishes an ambiguous territory from having none", async () => {
    caller = { tenantId: "t1", sub: "rep-1", role: "mr" };
    serviceMock.resolveTerritoryForRep.mockResolvedValue(null);
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
      { isPrimary: false, territory: { id: "ter-1", name: "North", city: "Pune" } },
      { isPrimary: false, territory: { id: "ter-2", name: "South", city: "Pune" } },
    ]);
    prismaMock.user.findFirst.mockResolvedValue({ territory: null });

    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/samples/availability?date=2026-09-01T00:00:00.000Z",
    });

    expect(res.json().reason).toBe("territory_ambiguous");
  });
});

describe("PUT /samples/plans/bulk", () => {
  // The tour plan is a local draft persisted by an explicit save, and sample
  // selections have to follow the same rule. `PUT /plans` reserved the moment
  // the picker closed, so a rep who chose ten units and then abandoned the day
  // had ten units held against a day nobody ever planned.
  it("saves every entry in one transaction", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "PUT",
      url: "/samples/plans/bulk",
      payload: {
        entries: [
          {
            doctorId: "d1",
            date: "2026-09-01T00:00:00.000Z",
            lines: [{ productId: "p1", batchId: "b1", quantity: 4 }],
          },
          {
            doctorId: "d2",
            date: "2026-09-01T00:00:00.000Z",
            lines: [{ productId: "p1", batchId: "b1", quantity: 2 }],
          },
        ],
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, entries: 2 });
    expect(prismaMock.samplePlan.upsert).toHaveBeenCalledTimes(2);
    // One transaction for the lot: a day either saves its samples or does not.
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
  });

  it("stamps each line with the tour plan it belongs to", async () => {
    const app = await buildApp();
    await app.inject({
      method: "PUT",
      url: "/samples/plans/bulk",
      payload: {
        entries: [
          {
            doctorId: "d1",
            date: "2026-09-01T00:00:00.000Z",
            lines: [{ productId: "p1", batchId: "b1", quantity: 4 }],
          },
        ],
      },
    });

    expect(prismaMock.samplePlan.upsert.mock.calls[0]![0].create)
      .toMatchObject({ tourPlanId: "tp-1" });
    // Looked up from the date, never taken from the client — a caller passing
    // its own id could attach lines to somebody else's plan.
    expect(prismaMock.tourPlan.findFirst.mock.calls[0]![0].where)
      .toMatchObject({ repId: "admin-1", month: "2026-09" });
  });

  it("removes a line set to zero rather than storing it", async () => {
    const app = await buildApp();
    await app.inject({
      method: "PUT",
      url: "/samples/plans/bulk",
      payload: {
        entries: [
          {
            doctorId: "d1",
            date: "2026-09-01T00:00:00.000Z",
            lines: [{ productId: "p1", batchId: "b1", quantity: 0 }],
          },
        ],
      },
    });

    expect(prismaMock.samplePlan.deleteMany).toHaveBeenCalled();
    expect(prismaMock.samplePlan.upsert).not.toHaveBeenCalled();
  });

  it("refuses the whole batch when one entry has no territory", async () => {
    // Partially saving a day would leave the rep with samples planned for some
    // doctors and silently none for others.
    serviceMock.resolveTerritoryForRep.mockResolvedValue(null);

    const app = await buildApp();
    const res = await app.inject({
      method: "PUT",
      url: "/samples/plans/bulk",
      payload: {
        entries: [
          {
            doctorId: "d1",
            date: "2026-09-01T00:00:00.000Z",
            lines: [{ productId: "p1", batchId: "b1", quantity: 4 }],
          },
        ],
      },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("territory_ambiguous");
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
});

describe("planning capacity is binding, not advisory", () => {
  // Reservations used to be advisory: `available` subtracted everybody's plans
  // on screen, but nothing stopped two reps planning the same last unit at the
  // same moment, or one rep planning it twice on two different days. With a
  // dozen reps working one territory that is the normal case, and the loser
  // finds out standing in front of a doctor.
  const entry = (quantity: number, date = "2026-09-01T00:00:00.000Z") => ({
    doctorId: "d1",
    date,
    lines: [{ productId: "p1", batchId: "b1", quantity }],
  });

  it("refuses a save that would take units somebody else holds", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ batchId: "b1", onHand: 10 }]);
    prismaMock.samplePlan.groupBy.mockResolvedValue([
      { batchId: "b1", _sum: { plannedQty: 8 } },
    ]);

    const app = await buildApp();
    const res = await app.inject({
      method: "PUT",
      url: "/samples/plans/bulk",
      payload: { entries: [entry(5)] },
    });

    expect(res.statusCode).toBe(409);
    const body = res.json();
    expect(body.error).toBe("insufficient_sample_stock");
    expect(body.conflicts[0]).toMatchObject({
      batchId: "b1",
      requested: 5,
      reservedByOthers: 8,
      onHand: 10,
      available: 2,
    });
    // Nothing is written when any line conflicts.
    expect(prismaMock.samplePlan.upsert).not.toHaveBeenCalled();
  });

  it("takes the lock before reading what is held", async () => {
    // The whole point: reading the reservation outside the lock leaves a window
    // where two saves both see the same free units.
    const app = await buildApp();
    await app.inject({
      method: "PUT",
      url: "/samples/plans/bulk",
      payload: { entries: [entry(1)] },
    });

    const sql = String(prismaMock.$queryRaw.mock.calls[0]![0]);
    expect(sql).toContain("FOR UPDATE");
    expect(prismaMock.$queryRaw.mock.invocationCallOrder[0])
      .toBeLessThan(prismaMock.samplePlan.groupBy.mock.invocationCallOrder[0]!);
  });

  it("counts one rep's own two days against each other", async () => {
    // Planning the last unit on Monday and again on Tuesday is the same
    // double-spend as two different reps doing it.
    prismaMock.$queryRaw.mockResolvedValue([{ batchId: "b1", onHand: 6 }]);
    prismaMock.samplePlan.groupBy.mockResolvedValue([]);

    const app = await buildApp();
    const res = await app.inject({
      method: "PUT",
      url: "/samples/plans/bulk",
      payload: {
        entries: [entry(4, "2026-09-01T00:00:00.000Z"), entry(4, "2026-09-02T00:00:00.000Z")],
      },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().conflicts[0]).toMatchObject({ requested: 8, onHand: 6 });
  });

  it("does not collide with the lines it is replacing", async () => {
    // Re-saving an unchanged plan must not count its own previous rows against
    // it, or editing a day would fail the moment it used most of a batch.
    const app = await buildApp();
    await app.inject({
      method: "PUT",
      url: "/samples/plans/bulk",
      payload: { entries: [entry(3)] },
    });

    const where = prismaMock.samplePlan.groupBy.mock.calls[0]![0].where;
    expect(where.NOT.OR[0]).toMatchObject({ repId: "admin-1", doctorId: "d1" });
  });

  it("ignores lines being removed when checking capacity", async () => {
    // A zero is a delete. Counting it as demand would refuse a save that frees
    // stock rather than taking it.
    prismaMock.$queryRaw.mockResolvedValue([{ batchId: "b1", onHand: 0 }]);
    prismaMock.samplePlan.groupBy.mockResolvedValue([]);

    const app = await buildApp();
    const res = await app.inject({
      method: "PUT",
      url: "/samples/plans/bulk",
      payload: { entries: [entry(0)] },
    });

    expect(res.statusCode).toBe(200);
    expect(prismaMock.samplePlan.deleteMany).toHaveBeenCalled();
  });
});
