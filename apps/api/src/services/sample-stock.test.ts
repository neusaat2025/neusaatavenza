// Moving sample stock: master warehouse → territory shelf → doctor.
//
// Two rules carry this whole subsystem, and both are easy to get subtly wrong:
//
//   1. The sufficiency test lives *inside* the UPDATE's WHERE. A
//      read-then-compare-then-write lets two racers both read a sufficient
//      balance and both proceed. `visits.ts` had no test at all and drove
//      `Product.stock` negative.
//
//   2. A guarded decrement can fail — and the offline queue replays visits days
//      after the call happened. A visit is the record of a call that occurred;
//      it must never be discarded because a number moved afterwards.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    territorySampleStock: {
      updateMany: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), upsert: vi.fn(),
    },
    sampleStockTxn: { create: vi.fn() },
    sample: { aggregate: vi.fn() },
    samplePlan: { groupBy: vi.fn() },
    product: { updateMany: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    productBatch: { updateMany: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), aggregate: vi.fn() },
    inventoryBatchMovement: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
    tenant: { findUnique: vi.fn() },
    tourPlanDay: { findFirst: vi.fn() },
    doctor: { findFirst: vi.fn() },
    // Samples are handed over at chemist and farm calls too, so the resolver
    // reads whichever entity the visit was against.
    chemist: { findFirst: vi.fn() },
    farm: { findFirst: vi.fn() },
    stockist: { findFirst: vi.fn() },
    repTerritoryAssignment: { findMany: vi.fn() },
    user: { findFirst: vi.fn(), findMany: vi.fn() },
    alert: { create: vi.fn() },
    notification: { upsert: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));

const {
  issueSamples, notifySampleShortfall, InsufficientSampleStock,
  transferToTerritory, returnToMaster, shelfFor, fefoBatches, resolveTerritoryForRep,
  validateSampleIssueCompliance,
} = await import("./sample-stock.service.js");

/** Stands in for the transaction client the route passes through. */
const tx = prismaMock as never;
const actor = { userId: "rep-1" };
const base = { tenantId: "t1", territoryId: "ter-1", actor };

it.each(['transfer', 'return'])('rejects a stale unit definition before a %s moves stock', async (kind) => {
  prismaMock.product.findFirst.mockResolvedValue({ sampleEnabled: true, unitVersion: 2 });
  const input = { ...base, productId: 'p1', batchId: 'b1', quantity: 3, unitVersion: 1 };
  await expect(kind === 'transfer' ? transferToTerritory(input) : returnToMaster(input)).rejects.toThrow(/Refresh/);
  expect(prismaMock.productBatch.updateMany).not.toHaveBeenCalled();
  expect(prismaMock.territorySampleStock.updateMany).not.toHaveBeenCalled();
  expect(prismaMock.sampleStockTxn.create).not.toHaveBeenCalled();
});

it('issues three bottles as three stock units, never 300 ml of inventory', async () => {
  prismaMock.product.findFirst.mockResolvedValue({ sampleEnabled: true, quantityUnit: 'bottle', contentQuantity: 100, contentUnit: 'ml', unitVersion: 1 });
  const result = await issueSamples(tx, { ...base, lines: [{ productId: 'p1', quantity: 3 }], replay: false });
  expect(result.issued).toEqual([expect.objectContaining({ productId: 'p1', quantity: 3 })]);
  expect(prismaMock.territorySampleStock.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { onHand: { decrement: 3 } } }));
  expect(prismaMock.sampleStockTxn.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ quantity: 3, unitSnapshot: expect.objectContaining({ quantityUnit: 'bottle', contentQuantity: 100 }) }) }));
});

/** Two batches of one product; b1 expires first. */
const earlier = { batchId: "b1", onHand: 4, batch: { batchNo: "BT1", expiryDate: new Date("2027-01-01"), status: "active" } };
const later = { batchId: "b2", onHand: 50, batch: { batchNo: "BT2", expiryDate: new Date("2029-01-01"), status: "active" } };

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation(async (fn: (c: unknown) => unknown) => fn(prismaMock));
  // The product being moved is set up as a sample (transfers refuse others).
  prismaMock.product.findFirst.mockResolvedValue({ sampleEnabled: true });
  prismaMock.territorySampleStock.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.territorySampleStock.findMany.mockResolvedValue([later]);
  prismaMock.territorySampleStock.upsert.mockResolvedValue({ onHand: 100 });
  prismaMock.sampleStockTxn.create.mockResolvedValue({});
  prismaMock.samplePlan.groupBy.mockResolvedValue([]);
  prismaMock.productBatch.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.productBatch.findMany.mockResolvedValue([{ id: "b1", batchNo: "BT1", expiryDate: new Date("2027-01-01"), firstReceivedAt: new Date("2026-01-01"), availableQty: 100 }]);
  prismaMock.productBatch.findFirst.mockResolvedValue({ id: "b1", batchNo: "BT1", expiryDate: new Date("2027-01-01"), firstReceivedAt: new Date("2026-01-01"), availableQty: 100 });
  prismaMock.productBatch.findUniqueOrThrow.mockResolvedValue({ availableQty: 90 });
  prismaMock.productBatch.aggregate.mockResolvedValue({ _sum: { availableQty: 90 } });
  prismaMock.inventoryBatchMovement.findFirst.mockResolvedValue(null);
  prismaMock.inventoryBatchMovement.findMany.mockResolvedValue([]);
  prismaMock.inventoryBatchMovement.findUnique.mockResolvedValue(null);
  prismaMock.inventoryBatchMovement.upsert.mockResolvedValue({});
  prismaMock.tenant.findUnique.mockResolvedValue({ settings: { timezone: "Asia/Kolkata" } });
  prismaMock.product.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.product.findMany.mockResolvedValue([{ id: "p1", name: "HeartGuard" }]);
  prismaMock.sample.aggregate.mockResolvedValue({ _sum: { quantity: 0 } });
  // The territory head is deliberately a different person from the rep's own
  // manager, so a test can tell which one the alert followed.
  prismaMock.user.findFirst.mockResolvedValue({
    name: "Suresh",
    managerId: "rsm-1",
    territory: { managerId: "terr-head-1" },
  });
  prismaMock.user.findMany.mockResolvedValue([{ id: "rsm-1" }]);
  prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([]);
  prismaMock.alert.create.mockResolvedValue({});
  prismaMock.notification.upsert.mockResolvedValue({ id: "notification-1" });
});

describe("sample recipient and annual controls", () => {
  it("does not activate regulatory blocking until an administrator enables it", async () => {
    prismaMock.tenant.findUnique.mockResolvedValue({ settings: { sampleCompliance: { enforced: false } } });
    await expect(validateSampleIssueCompliance(tx, { tenantId: "t1", doctorId: "missing", at: new Date(), lines: [{ productId: "p1", quantity: 99 }] })).resolves.toBeUndefined();
  });

  it("enforces prescriber eligibility and the rolling pack limit when enabled", async () => {
    prismaMock.tenant.findUnique.mockResolvedValue({ settings: { sampleCompliance: { enforced: true } } });
    prismaMock.doctor.findFirst.mockResolvedValue({ doctorType: "prescriber", qualification: "MBBS" });
    prismaMock.product.findMany.mockResolvedValue([{ id: "p1", samplePackSize: 2, maxSamplePacksPerIssue: 3, maxSamplePacksRollingYear: 12, sampleRestricted: false }]);
    prismaMock.sample.aggregate.mockResolvedValue({ _sum: { quantity: 22 } });
    await expect(validateSampleIssueCompliance(tx, { tenantId: "t1", doctorId: "d1", at: new Date(), lines: [{ productId: "p1", quantity: 4 }] }))
      .rejects.toMatchObject({ code: "sample_annual_limit", statusCode: 422 });
  });
});

describe("master → territory", () => {
  it("guards the batch, so two dispatches cannot oversell it", async () => {
    await transferToTerritory({ ...base, productId: "p1", batchId: "b1", quantity: 10 });

    const call = prismaMock.productBatch.updateMany.mock.calls[0]![0];
    expect(call.where.availableQty).toEqual({ gte: 10 });
    expect(call.data.availableQty).toEqual({ decrement: 10 });
  });

  it("takes the units off the master warehouse too", async () => {
    // `Product.stock` means free stock in the warehouse from here on. If a
    // transfer did not deduct it, the same units would appear in two places.
    await transferToTerritory({ ...base, productId: "p1", batchId: "b1", quantity: 10 });

    expect(prismaMock.product.updateMany.mock.calls[0]![0].data.stock).toBe(90);
  });

  it("refuses without touching anything else when the batch is short", async () => {
    prismaMock.productBatch.updateMany.mockResolvedValue({ count: 0 });
    prismaMock.productBatch.findFirst.mockResolvedValue({
      id: "b1", batchNo: "BT1", expiryDate: new Date("2027-01-01"),
      firstReceivedAt: new Date("2026-01-01"), availableQty: 3,
    });

    const result = await transferToTerritory({ ...base, productId: "p1", batchId: "b1", quantity: 10 });

    expect(result).toEqual({ ok: false, available: 3 });
    expect(prismaMock.product.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.territorySampleStock.upsert).not.toHaveBeenCalled();
  });

  it("records who moved it", async () => {
    await transferToTerritory({ ...base, productId: "p1", batchId: "b1", quantity: 10 });

    const txn = prismaMock.sampleStockTxn.create.mock.calls[0]![0].data;
    expect(txn.type).toBe("transfer_in");
    expect(txn.holderUserId).toBe("rep-1");
    expect(txn.quantity).toBe(10);
  });
});

describe("territory → master", () => {
  it("credits the warehouse back on a return", async () => {
    await returnToMaster({ ...base, productId: "p1", batchId: "b1", quantity: 4 });

    // Product.stock is now a projection of usable batch stock, not an
    // independently incremented counter.
    expect(prismaMock.product.updateMany.mock.calls[0]![0].data.stock).toBe(90);
    expect(prismaMock.sampleStockTxn.create.mock.calls[0]![0].data.type).toBe("return");
  });

  it("credits nothing on a write-off, because the units are gone", async () => {
    await returnToMaster({ ...base, productId: "p1", batchId: "b1", quantity: 4, discard: true });

    expect(prismaMock.product.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.productBatch.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.sampleStockTxn.create.mock.calls[0]![0].data.type).toBe("write_off");
  });

  it("cannot return more than the shelf holds", async () => {
    prismaMock.territorySampleStock.updateMany.mockResolvedValue({ count: 0 });
    prismaMock.territorySampleStock.findFirst.mockResolvedValue({ onHand: 1 });

    expect(await returnToMaster({ ...base, productId: "p1", batchId: "b1", quantity: 4 }))
      .toEqual({ ok: false, available: 1 });
  });
});

describe("FEFO", () => {
  it("asks for the earliest expiry first", async () => {
    await fefoBatches(tx, { tenantId: "t1", territoryId: "ter-1", productId: "p1" });

    const call = prismaMock.territorySampleStock.findMany.mock.calls[0]![0];
    expect(call.orderBy).toEqual([
      { batch: { expiryDate: "asc" } },
      { batch: { firstReceivedAt: "asc" } },
      { batch: { batchNo: "asc" } },
    ]);
  });

  it("excludes expired stock on the date, not on a status somebody maintains", async () => {
    await fefoBatches(tx, { tenantId: "t1", territoryId: "ter-1", productId: "p1" });

    const where = prismaMock.territorySampleStock.findMany.mock.calls[0]![0].where;
    // A date-only expiry remains usable through the end of that tenant day.
    expect(where.batch.expiryDate.gte).toBeInstanceOf(Date);
    expect(where.onHand).toEqual({ gt: 0 });
  });

  it("drains the earliest batch before starting the next", async () => {
    // b1 has 4, b2 has 50, and 10 are needed: 4 then 6.
    prismaMock.territorySampleStock.findMany.mockResolvedValue([earlier, later]);

    const outcome = await issueSamples(tx, {
      ...base,
      lines: [{ productId: "p1", quantity: 10 }],
      replay: false,
    });

    expect(outcome.issued).toEqual([
      { productId: "p1", batchId: "b1", quantity: 4 },
      { productId: "p1", batchId: "b2", quantity: 6 },
    ]);
  });

  it("rejects a later named batch for an interactive issue", async () => {
    prismaMock.territorySampleStock.findMany.mockResolvedValue([earlier, later]);

    await expect(issueSamples(tx, {
      ...base,
      lines: [{ productId: "p1", quantity: 2, batchId: "b2" }],
      replay: false,
    })).rejects.toBeInstanceOf(InsufficientSampleStock);

    expect(prismaMock.territorySampleStock.updateMany).not.toHaveBeenCalled();
  });
});

describe("issuing from the shelf", () => {
  it("guards the decrement", async () => {
    await issueSamples(tx, { ...base, lines: [{ productId: "p1", quantity: 3 }], replay: false });

    const call = prismaMock.territorySampleStock.updateMany.mock.calls[0]![0];
    expect(call.where.onHand).toEqual({ gte: 3 });
    expect(call.where.territoryId).toBe("ter-1");
  });

  it("never touches Product.stock — the units already left the warehouse", async () => {
    // The double-deduction trap: a transfer already took them off master.
    await issueSamples(tx, { ...base, lines: [{ productId: "p1", quantity: 3 }], replay: false });

    expect(prismaMock.product.updateMany).not.toHaveBeenCalled();
  });

  it("sums repeated lines for one batch before contending", async () => {
    await issueSamples(tx, {
      ...base,
      lines: [
        { productId: "p1", quantity: 3, batchId: "b2" },
        { productId: "p1", quantity: 3, batchId: "b2" },
      ],
      replay: false,
    });

    expect(prismaMock.territorySampleStock.updateMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.territorySampleStock.updateMany.mock.calls[0]![0].where.onHand).toEqual({ gte: 6 });
  });

  it("writes a ledger row per batch it drew from", async () => {
    prismaMock.territorySampleStock.findMany.mockResolvedValue([earlier, later]);

    await issueSamples(tx, { ...base, lines: [{ productId: "p1", quantity: 10 }], replay: false });

    expect(prismaMock.sampleStockTxn.create).toHaveBeenCalledTimes(2);
    expect(prismaMock.sampleStockTxn.create.mock.calls[0]![0].data.type).toBe("issue");
  });
});

describe("a rep on the screen right now", () => {
  it("is refused when the shelf cannot cover it", async () => {
    prismaMock.territorySampleStock.findMany.mockResolvedValue([earlier]); // only 4

    await expect(
      issueSamples(tx, { ...base, lines: [{ productId: "p1", quantity: 10 }], replay: false }),
    ).rejects.toBeInstanceOf(InsufficientSampleStock);
  });

  it("is told how many were actually available, so another product can be chosen", async () => {
    prismaMock.territorySampleStock.findMany.mockResolvedValue([earlier]);

    const error = await issueSamples(tx, {
      ...base,
      lines: [{ productId: "p1", quantity: 10 }],
      replay: false,
    }).catch((e) => e);

    expect(error.requested).toBe(10);
    expect(error.available).toBe(4);
  });
});

describe("a queue being replayed", () => {
  it("never throws — the call already happened", async () => {
    prismaMock.territorySampleStock.findMany.mockResolvedValue([earlier]);

    const outcome = await issueSamples(tx, {
      ...base,
      lines: [{ productId: "p1", quantity: 10 }],
      replay: true,
    });

    expect(outcome.shortfalls).toEqual([{ productId: "p1", requested: 10, available: 4 }]);
  });

  it("flags the unbacked units in the ledger rather than hiding them", async () => {
    prismaMock.territorySampleStock.findMany.mockResolvedValue([earlier]);

    await issueSamples(tx, { ...base, lines: [{ productId: "p1", quantity: 10 }], replay: true });

    const rows = prismaMock.sampleStockTxn.create.mock.calls.map((c) => c[0].data);
    const unbacked = rows.find((r) => r.unbacked === true);
    expect(unbacked).toBeDefined();
    // 4 were real, 6 were not.
    expect(unbacked!.quantity).toBe(6);
  });

  it("still records a batch on the unbacked row, so the lot is known", async () => {
    prismaMock.territorySampleStock.findMany.mockResolvedValue([earlier]);

    await issueSamples(tx, { ...base, lines: [{ productId: "p1", quantity: 10 }], replay: true });

    const unbacked = prismaMock.sampleStockTxn.create.mock.calls
      .map((c) => c[0].data)
      .find((r) => r.unbacked === true);
    expect(unbacked!.batchId).toBe("b1");
  });

  it("does not stop at the first short line", async () => {
    prismaMock.territorySampleStock.findMany
      .mockResolvedValueOnce([earlier])   // p1: only 4 of 10
      .mockResolvedValueOnce([later]);    // p2: plenty

    const outcome = await issueSamples(tx, {
      ...base,
      lines: [
        { productId: "p1", quantity: 10 },
        { productId: "p2", quantity: 2 },
      ],
      replay: true,
    });

    expect(outcome.shortfalls.map((s) => s.productId)).toEqual(["p1"]);
    expect(outcome.issued.some((i) => i.productId === "p2")).toBe(true);
  });

  it("an empty shelf yields a shortfall, not a crash", async () => {
    prismaMock.territorySampleStock.findMany.mockResolvedValue([]);

    const outcome = await issueSamples(tx, {
      ...base,
      lines: [{ productId: "p1", quantity: 5 }],
      replay: true,
    });

    expect(outcome.shortfalls[0]!.available).toBe(0);
  });
});

describe("availability", () => {
  const shelfRow = {
    productId: "p1", batchId: "b1", onHand: 100,
    product: { name: "HeartGuard" },
    batch: { batchNo: "BT1", expiryDate: new Date("2029-01-01"), status: "active" },
  };

  it("subtracts what is planned but not yet given", async () => {
    prismaMock.territorySampleStock.findMany.mockResolvedValue([shelfRow]);
    prismaMock.samplePlan.groupBy.mockResolvedValue([
      { productId: "p1", batchId: "b1", _sum: { plannedQty: 10 } },
    ]);

    const [line] = await shelfFor({ tenantId: "t1", territoryId: "ter-1" });
    expect(line).toMatchObject({ onHand: 100, reserved: 10, available: 90 });
  });

  it("counts only plans from today forward, so a stale one frees itself", async () => {
    // The reason reservations are derived rather than stored: a plan whose day
    // passed with no visit would otherwise hold its units forever, and
    // reclaiming them needs a timezone-aware sweeper that must not race a
    // late-syncing offline visit.
    prismaMock.territorySampleStock.findMany.mockResolvedValue([shelfRow]);
    await shelfFor({ tenantId: "t1", territoryId: "ter-1", now: new Date("2026-08-23T09:00:00Z") });

    const where = prismaMock.samplePlan.groupBy.mock.calls[0]![0].where;
    expect(where.plannedDate.gte).toEqual(new Date("2026-08-23T00:00:00.000Z"));
  });

  it("a rejected tour plan stops reserving", async () => {
    // A plan whose day simply passes frees itself, because the reservation is
    // derived from dates still ahead. A *rejected* plan does not: its days are
    // still in the future and its lines kept holding stock against work nobody
    // was going to do, so those units were invisible to every other rep in the
    // territory until the dates rolled by.
    prismaMock.territorySampleStock.findMany.mockResolvedValue([shelfRow]);
    await shelfFor({ tenantId: "t1", territoryId: "ter-1" });

    const where = prismaMock.samplePlan.groupBy.mock.calls[0]![0].where;
    expect(where.OR).toContainEqual({ tourPlan: { status: { not: "rejected" } } });
  });

  it("a line with no tour plan still reserves", async () => {
    // Rows written before the link existed have no plan to judge. Letting them
    // fall out of the sum would be the dangerous direction: the same units
    // could then be planned twice.
    prismaMock.territorySampleStock.findMany.mockResolvedValue([shelfRow]);
    await shelfFor({ tenantId: "t1", territoryId: "ter-1" });

    const where = prismaMock.samplePlan.groupBy.mock.calls[0]![0].where;
    expect(where.OR).toContainEqual({ tourPlanId: null });
  });

  it("a plan that has been handed over stops reserving", async () => {
    // The bug behind "the available count does not match the stock screen".
    //
    // An issue moves units out of `onHand`. A plan that goes on reserving those
    // same units afterwards subtracts them twice, so `available` reads low by
    // exactly the amount already given out. The original design named this rule
    // — "AND no matching Sample exists" — and it was never implemented.
    prismaMock.territorySampleStock.findMany.mockResolvedValue([shelfRow]);
    await shelfFor({ tenantId: "t1", territoryId: "ter-1" });

    const where = prismaMock.samplePlan.groupBy.mock.calls[0]![0].where;
    expect(where.fulfilledAt).toBeNull();
  });

  it("never reports a negative availability", async () => {
    // Over-planning is a planning problem; a negative number reads as
    // corruption and would break every progress bar downstream.
    prismaMock.territorySampleStock.findMany.mockResolvedValue([shelfRow]);
    prismaMock.samplePlan.groupBy.mockResolvedValue([
      { productId: "p1", batchId: "b1", _sum: { plannedQty: 250 } },
    ]);

    expect((await shelfFor({ tenantId: "t1", territoryId: "ter-1" }))[0]!.available).toBe(0);
  });
});

describe("which shelf a rep draws from", () => {
  it("prefers the territory they declared on the tour plan for that day", async () => {
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
      { isPrimary: true, territory: { id: "ter-primary", name: "North", city: "Pune" } },
      { isPrimary: false, territory: { id: "ter-planned", name: "South", city: "Pune" } },
    ]);
    prismaMock.user.findFirst.mockResolvedValue({ territory: null });
    prismaMock.tourPlanDay.findFirst.mockResolvedValue({ territoryId: "ter-planned" });

    const resolved = await resolveTerritoryForRep({
      tenantId: "t1", repId: "rep-1", date: new Date("2026-08-23T09:00:00Z"),
    });
    expect(resolved).toBe("ter-planned");
  });

  it("ignores a declared territory the rep does not hold", async () => {
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
      { isPrimary: true, territory: { id: "ter-primary", name: "North", city: "Pune" } },
    ]);
    prismaMock.user.findFirst.mockResolvedValue({ territory: null });
    prismaMock.tourPlanDay.findFirst.mockResolvedValue({ territoryId: "ter-someone-else" });

    const resolved = await resolveTerritoryForRep({
      tenantId: "t1", repId: "rep-1", date: new Date("2026-08-23T09:00:00Z"),
    });
    expect(resolved).toBe("ter-primary");
  });

  it("falls back to the doctor's own territory", async () => {
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
      { isPrimary: false, territory: { id: "ter-north", name: "North", city: "Pune" } },
      { isPrimary: false, territory: { id: "ter-south", name: "South", city: "Pune" } },
    ]);
    prismaMock.user.findFirst.mockResolvedValue({ territory: null });
    prismaMock.doctor.findFirst.mockResolvedValue({ territory: "South", city: "Pune" });

    expect(await resolveTerritoryForRep({ tenantId: "t1", repId: "rep-1", doctorId: "d1" }))
      .toBe("ter-south");
  });

  it("matches a doctor by city only when their territory is blank", async () => {
    // The same rule `territoryMatchWhere` uses. Two answers to "is this doctor
    // mine" would be worse than none.
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
      { isPrimary: false, territory: { id: "ter-north", name: "North", city: "Nagpur" } },
      { isPrimary: false, territory: { id: "ter-south", name: "South", city: "Pune" } },
    ]);
    prismaMock.user.findFirst.mockResolvedValue({ territory: null });
    prismaMock.doctor.findFirst.mockResolvedValue({ territory: null, city: "Pune" });

    expect(await resolveTerritoryForRep({ tenantId: "t1", repId: "rep-1", doctorId: "d1" }))
      .toBe("ter-south");
  });

  it("prefers the doctor's territory reference over the legacy name", async () => {
    // The exact branch. A record edited since the master became mandatory has a
    // `territoryId`, and the stale `territory` string it may still carry — from
    // before a move — must not win.
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
      { isPrimary: false, territory: { id: "ter-north", name: "North", city: "Pune" } },
      { isPrimary: false, territory: { id: "ter-south", name: "South", city: "Pune" } },
    ]);
    prismaMock.user.findFirst.mockResolvedValue({ territory: null });
    prismaMock.doctor.findFirst.mockResolvedValue({
      territoryId: "ter-north",
      territory: "South",
      city: "Pune",
    });

    expect(await resolveTerritoryForRep({ tenantId: "t1", repId: "rep-1", doctorId: "d1" }))
      .toBe("ter-north");
  });

  it("will not draw off a shelf the rep does not hold", async () => {
    // A doctor can legitimately belong to a colleague's territory — covering, or
    // a record an admin filed. Issuing their samples from that shelf would take
    // stock the rep never had.
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
      { isPrimary: true, territory: { id: "ter-north", name: "North", city: "Pune" } },
    ]);
    prismaMock.user.findFirst.mockResolvedValue({ territory: null });
    prismaMock.doctor.findFirst.mockResolvedValue({
      territoryId: "ter-elsewhere",
      territory: null,
      city: "Nowhere",
    });

    // Falls through to the rep's primary rather than the doctor's own.
    expect(await resolveTerritoryForRep({ tenantId: "t1", repId: "rep-1", doctorId: "d1" }))
      .toBe("ter-north");
  });

  it("reads the chemist on a chemist call", async () => {
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
      { isPrimary: false, territory: { id: "ter-north", name: "North", city: "Pune" } },
      { isPrimary: false, territory: { id: "ter-south", name: "South", city: "Pune" } },
    ]);
    prismaMock.user.findFirst.mockResolvedValue({ territory: null });
    prismaMock.chemist.findFirst.mockResolvedValue({
      territoryId: "ter-south",
      territory: null,
      city: "Pune",
    });

    expect(await resolveTerritoryForRep({ tenantId: "t1", repId: "rep-1", chemistId: "c1" }))
      .toBe("ter-south");
    expect(prismaMock.doctor.findFirst).not.toHaveBeenCalled();
  });

  it("reads the farm on a farm call", async () => {
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
      { isPrimary: false, territory: { id: "ter-north", name: "North", city: "Pune" } },
      { isPrimary: false, territory: { id: "ter-south", name: "South", city: "Pune" } },
    ]);
    prismaMock.user.findFirst.mockResolvedValue({ territory: null });
    prismaMock.farm.findFirst.mockResolvedValue({
      territoryId: "ter-north",
      territory: null,
      city: "Pune",
    });

    expect(await resolveTerritoryForRep({ tenantId: "t1", repId: "rep-1", farmId: "f1" }))
      .toBe("ter-north");
  });

  it("resolves from the entity for a caller who holds no territory of their own", async () => {
    // The field report: an admin opened the sample planner for a doctor that
    // plainly had a territory and was told "you have no territory assigned".
    // Admins are never given a `RepTerritoryAssignment`, so the held-territory
    // check bailed on the first line before the doctor was ever read.
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([]);
    prismaMock.user.findFirst.mockResolvedValue({ territory: null });
    prismaMock.doctor.findFirst.mockResolvedValue({
      territoryId: "ter-north",
      territory: null,
      city: "Pune",
    });

    expect(
      await resolveTerritoryForRep({
        tenantId: "t1",
        repId: "admin-1",
        doctorId: "d1",
        restrictToHeld: false,
      }),
    ).toBe("ter-north");
  });

  it("still returns null for a rep who holds nothing", async () => {
    // Unchanged, and deliberately: a rep with no assignment has no shelf, and
    // guessing one would move stock nobody issued to them.
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([]);
    prismaMock.user.findFirst.mockResolvedValue({ territory: null });
    prismaMock.doctor.findFirst.mockResolvedValue({
      territoryId: "ter-north",
      territory: null,
      city: "Pune",
    });

    expect(await resolveTerritoryForRep({ tenantId: "t1", repId: "rep-1", doctorId: "d1" }))
      .toBeNull();
  });

  it("an unrestricted caller is not limited to the territories they hold", async () => {
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
      { isPrimary: true, territory: { id: "ter-north", name: "North", city: "Pune" } },
    ]);
    prismaMock.user.findFirst.mockResolvedValue({ territory: null });
    prismaMock.doctor.findFirst.mockResolvedValue({
      territoryId: "ter-elsewhere",
      territory: null,
      city: "Nowhere",
    });

    // A rep falls through to their own primary; an admin takes the doctor's.
    expect(await resolveTerritoryForRep({ tenantId: "t1", repId: "rep-1", doctorId: "d1" }))
      .toBe("ter-north");
    expect(
      await resolveTerritoryForRep({
        tenantId: "t1",
        repId: "admin-1",
        doctorId: "d1",
        restrictToHeld: false,
      }),
    ).toBe("ter-elsewhere");
  });

  it("returns null rather than guessing between several", async () => {
    // The caller must ask. Silently picking one would put stock movements on
    // the wrong shelf and nobody would know why.
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
      { isPrimary: false, territory: { id: "a", name: "A", city: "Pune" } },
      { isPrimary: false, territory: { id: "b", name: "B", city: "Nagpur" } },
    ]);
    prismaMock.user.findFirst.mockResolvedValue({ territory: null });

    expect(await resolveTerritoryForRep({ tenantId: "t1", repId: "rep-1" })).toBeNull();
  });

  it("returns null for a rep with no territory at all", async () => {
    prismaMock.user.findFirst.mockResolvedValue({ territory: null });
    expect(await resolveTerritoryForRep({ tenantId: "t1", repId: "rep-1" })).toBeNull();
  });
});

describe("telling somebody about a shortfall", () => {
  it("routes to the rep's own manager, not the territory head", async () => {
    // A shortfall is something the rep has to be asked about, so it belongs
    // with whoever manages them rather than whoever owns the shelf. It followed
    // the territory head until the reporting line became the one hierarchy —
    // and those are routinely different people.
    await notifySampleShortfall({
      tenantId: "t1", repId: "rep-1", visitId: "v-1",
      shortfalls: [{ productId: "p1", requested: 5, available: 2 }],
    });

    const alert = prismaMock.alert.create.mock.calls[0]![0].data;
    expect(alert.userId).toBe("rsm-1");
    expect(alert.userId).not.toBe("terr-head-1");
    expect(alert.type).toBe("sample.stock_shortfall");
  });

  it("names the product and the numbers", async () => {
    await notifySampleShortfall({
      tenantId: "t1", repId: "rep-1", visitId: "v-1",
      shortfalls: [{ productId: "p1", requested: 5, available: 2 }],
    });

    const body = prismaMock.alert.create.mock.calls[0]![0].data.body;
    expect(body).toContain("HeartGuard");
    expect(body).toContain("needed 5");
  });

  it("routes to an administrator when there is no manager", async () => {
    prismaMock.user.findFirst.mockResolvedValue({ name: "Suresh", territory: null });
    prismaMock.user.findMany.mockResolvedValue([{ id: "admin-1" }]);

    await notifySampleShortfall({
      tenantId: "t1", repId: "rep-1", visitId: "v-1",
      shortfalls: [{ productId: "p1", requested: 5, available: 2 }],
    });

    expect(prismaMock.alert.create.mock.calls[0]![0].data.userId).toBe("admin-1");
  });

  it("says nothing when nothing was short", async () => {
    await notifySampleShortfall({ tenantId: "t1", repId: "rep-1", visitId: "v-1", shortfalls: [] });
    expect(prismaMock.alert.create).not.toHaveBeenCalled();
  });

  it("swallows its own failure — the visit is already committed", async () => {
    prismaMock.alert.create.mockRejectedValue(new Error("db down"));

    await expect(
      notifySampleShortfall({
        tenantId: "t1", repId: "rep-1", visitId: "v-1",
        shortfalls: [{ productId: "p1", requested: 5, available: 2 }],
      }),
    ).resolves.toBeUndefined();
  });
});
