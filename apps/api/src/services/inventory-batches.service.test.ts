import { describe, expect, it, vi } from "vitest";
import { allocateBatchStock, fefoPlan, InventoryControlError, usableExpiryFloor } from "./inventory-batches.service.js";

const batch = (id: string, expiry: string, availableQty: number, firstReceivedAt: string) => ({
  id, batchNo: id.toUpperCase(), expiryDate: new Date(`${expiry}T00:00:00.000Z`),
  firstReceivedAt: new Date(firstReceivedAt), availableQty,
});

function txWith(rows: ReturnType<typeof batch>[]) {
  return {
    tenant: { findUnique: vi.fn().mockResolvedValue({ settings: { timezone: "Asia/Kolkata", inventoryFefoEnforced: true } }) },
    productBatch: {
      findMany: vi.fn().mockResolvedValue(rows),
      findFirst: vi.fn(), updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: vi.fn().mockResolvedValue({ availableQty: 0 }),
      aggregate: vi.fn().mockResolvedValue({ _sum: { availableQty: 0 } }),
    },
    inventoryBatchMovement: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
      upsert: vi.fn().mockResolvedValue({}),
    },
    product: { findFirst: vi.fn().mockResolvedValue({quantityUnit:'bottle',contentQuantity:100,contentUnit:'ml',unitVersion:1}), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
  } as any;
}

describe("pharmaceutical FEFO allocation", () => {
  it("splits across earliest expiry batches and requests FIFO receipt ordering as the tie-breaker", async () => {
    const db = txWith([
      batch("early-old", "2026-10-01", 4, "2026-01-01T00:00:00Z"),
      batch("early-new", "2026-10-01", 3, "2026-02-01T00:00:00Z"),
      batch("later", "2026-12-01", 9, "2025-01-01T00:00:00Z"),
    ]);
    const plan = await fefoPlan(db, { tenantId: "tenant", productId: "product", quantity: 8, at: new Date("2026-09-19T12:00:00Z") });
    expect(plan.map(row => [row.batchId, row.quantity])).toEqual([["early-old", 4], ["early-new", 3], ["later", 1]]);
    expect(db.productBatch.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ expiryDate: "asc" }, { firstReceivedAt: "asc" }, { batchNo: "asc" }],
    }));
  });

  it("keeps commercial and free-sample stock in separate FEFO pools", async () => {
    const db = txWith([batch("sample", "2026-10-01", 5, "2026-01-01T00:00:00Z")]);
    await fefoPlan(db, { tenantId: "tenant", productId: "product", quantity: 2, at: new Date("2026-09-19T12:00:00Z"), stockClass: "free_sample" });
    expect(db.productBatch.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ stockClass: "free_sample" }),
    }));
    db.productBatch.findMany.mockClear();
    await fefoPlan(db, { tenantId: "tenant", productId: "product", quantity: 2, at: new Date("2026-09-19T12:00:00Z") });
    expect(db.productBatch.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ stockClass: "saleable" }),
    }));
  });

  it("treats the stated expiry calendar date as usable for that entire tenant day", async () => {
    const db = txWith([]);
    const floor = await usableExpiryFloor(db, "tenant", new Date("2026-09-19T18:00:00.000Z"));
    expect(floor.toISOString()).toBe("2026-09-19T00:00:00.000Z");
  });

  it("rejects a later manually selected batch and returns a structured FEFO conflict", async () => {
    const rows = [batch("first", "2026-10-01", 10, "2026-01-01T00:00:00Z")];
    const db = txWith(rows);
    db.productBatch.findFirst.mockResolvedValue(batch("later", "2026-12-01", 10, "2026-01-01T00:00:00Z"));
    await expect(allocateBatchStock(db, { tenantId: "tenant", productId: "product", quantity: 2, actorId: "user", referenceType: "order", referenceId: "order-1", mutationId: "mutation-1", requestedBatchId: "later" }))
      .rejects.toMatchObject({ code: "fefo_conflict", statusCode: 409 } satisfies Partial<InventoryControlError>);
  });

  it("requires both Full-access authorization and a reason for a FEFO override", async () => {
    const db = txWith([batch("first", "2026-10-01", 10, "2026-01-01T00:00:00Z")]);
    db.productBatch.findFirst.mockResolvedValue(batch("later", "2026-12-01", 10, "2026-01-01T00:00:00Z"));
    const input = { tenantId: "tenant", productId: "product", quantity: 2, actorId: "user", referenceType: "order", referenceId: "order-1", mutationId: "mutation-2", requestedBatchId: "later", override: true };
    await expect(allocateBatchStock(db, input)).rejects.toMatchObject({ code: "fefo_override_forbidden" });
    await expect(allocateBatchStock(db, { ...input, overrideAuthorized: true })).rejects.toMatchObject({ code: "fefo_override_reason_required" });
  });

  it("records a legacy later-batch choice in shadow mode instead of blocking rollout", async () => {
    const db = txWith([batch("first", "2026-10-01", 10, "2026-01-01T00:00:00Z")]);
    db.tenant.findUnique.mockResolvedValue({ settings: { timezone: "Asia/Kolkata", inventoryFefoEnforced: false } });
    db.productBatch.findFirst.mockResolvedValue(batch("later", "2026-12-01", 10, "2026-01-01T00:00:00Z"));
    const result = await allocateBatchStock(db, {
      tenantId: "tenant", productId: "product", quantity: 2, actorId: "user",
      referenceType: "order", referenceId: "order-1", mutationId: "shadow-key", requestedBatchId: "later",
    });
    expect(result.mode).toBe("shadow_selection");
    expect(db.inventoryBatchMovement.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ metadata: expect.objectContaining({ shadowConflict: true }), unitSnapshot:expect.objectContaining({quantityUnit:'bottle',contentQuantity:100}) }),
    }));
  });

  it("returns a prior allocation on retry without decrementing stock again", async () => {
    const db = txWith([]);
    db.inventoryBatchMovement.findMany.mockResolvedValue([{ batchId: "first", quantityDelta: -3, balanceAfter: 7, metadata: { allocationMode: "automatic_fefo" }, batch: batch("first", "2026-10-01", 7, "2026-01-01T00:00:00Z") }]);
    const result = await allocateBatchStock(db, { tenantId: "tenant", productId: "product", quantity: 3, actorId: "user", referenceType: "order", referenceId: "order-1", mutationId: "retry-key" });
    expect(result.allocations[0]?.quantity).toBe(3);
    expect(db.productBatch.updateMany).not.toHaveBeenCalled();
  });

  it("fails safely when another transaction consumes the planned batch first", async () => {
    const db = txWith([batch("first", "2026-10-01", 3, "2026-01-01T00:00:00Z")]);
    db.productBatch.updateMany.mockResolvedValue({ count: 0 });
    await expect(allocateBatchStock(db, {
      tenantId: "tenant", productId: "product", quantity: 3, actorId: "user",
      referenceType: "order", referenceId: "order-1", mutationId: "concurrent-key",
    })).rejects.toMatchObject({ code: "stock_changed", statusCode: 409 });
    expect(db.inventoryBatchMovement.upsert).not.toHaveBeenCalled();
  });
});
