/**
 * `SampleBudgetService.getBudgetForRep` joins doctor and product names.
 *
 * Tester finding TC10: "My Allocation" was missing from web Samples. The page
 * existed at `/sample-budget` but was unlinked — and once linked, it rendered
 * `Doctor {id.slice(0, 8)}` and `Product {id.slice(0, 8)}`, which is almost
 * certainly why nobody linked it.
 *
 * `SampleAllocation` stores bare ids with no Prisma relation to either table,
 * so the names cannot be `include`d. Mobile worked around it by resolving them
 * from two other lists it happened to have loaded; web did not work around it
 * at all. Joining once on the server means neither client has to, and a client
 * that has not loaded the doctor list still shows a name.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    sampleAllocation: { findMany: vi.fn() },
    doctor: { findMany: vi.fn() },
    product: { findMany: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));

const { SampleBudgetService } = await import("./sample-budget.service.js");

const allocation = (over: Record<string, unknown> = {}) => ({
  id: "a1", tenantId: "t1", mrId: "rep1", doctorId: "doc1", productId: "prod1",
  month: "2026-08", allocatedUnits: 50, usedUnits: 20, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.doctor.findMany.mockResolvedValue([{
    id: "doc1",
    name: "Dr Anita Sharma",
    territoryId: "territory-1",
    territoryRef: { name: "South Chennai" },
  }]);
  prismaMock.product.findMany.mockResolvedValue([{ id: "prod1", name: "Amoxycillin 500mg" }]);
});

describe("name joining", () => {
  it("attaches the doctor and product names", async () => {
    prismaMock.sampleAllocation.findMany.mockResolvedValue([allocation()]);

    const [row] = await SampleBudgetService.getBudgetForRep("t1", "rep1");

    expect(row).toMatchObject({
      doctorName: "Dr Anita Sharma",
      productName: "Amoxycillin 500mg",
      territoryId: "territory-1",
      territoryName: "South Chennai",
    });
  });

  it("keeps every original field", async () => {
    // Additive: the ids and unit counts the UI already renders must survive.
    prismaMock.sampleAllocation.findMany.mockResolvedValue([allocation()]);
    const [row] = await SampleBudgetService.getBudgetForRep("t1", "rep1");
    expect(row).toMatchObject({ id: "a1", doctorId: "doc1", allocatedUnits: 50, usedUnits: 20 });
  });

  it("returns null for a doctor or product that no longer exists", async () => {
    // Not a fabricated placeholder — the UI says "Unknown doctor" in its own
    // words. A server-invented name would be indistinguishable from a real one.
    prismaMock.doctor.findMany.mockResolvedValue([]);
    prismaMock.product.findMany.mockResolvedValue([]);
    prismaMock.sampleAllocation.findMany.mockResolvedValue([allocation()]);

    const [row] = await SampleBudgetService.getBudgetForRep("t1", "rep1");

    expect(row!.doctorName).toBeNull();
    expect(row!.productName).toBeNull();
  });

  it("looks each id up once, however many rows reference it", async () => {
    // A rep with twenty allocations against one doctor must not produce twenty
    // ids in the IN clause.
    prismaMock.sampleAllocation.findMany.mockResolvedValue([
      allocation({ id: "a1", productId: "prod1" }),
      allocation({ id: "a2", productId: "prod2" }),
      allocation({ id: "a3", productId: "prod1" }),
    ]);

    await SampleBudgetService.getBudgetForRep("t1", "rep1");

    expect(prismaMock.doctor.findMany.mock.calls[0]![0].where.id.in).toEqual(["doc1"]);
    expect(prismaMock.product.findMany.mock.calls[0]![0].where.id.in).toEqual(["prod1", "prod2"]);
  });

  it("scopes the lookups to the tenant", async () => {
    prismaMock.sampleAllocation.findMany.mockResolvedValue([allocation()]);
    await SampleBudgetService.getBudgetForRep("t1", "rep1");
    expect(prismaMock.doctor.findMany.mock.calls[0]![0].where.tenantId).toBe("t1");
    expect(prismaMock.product.findMany.mock.calls[0]![0].where.tenantId).toBe("t1");
  });

  it("does not query names at all when the rep has no allocations", async () => {
    // Two round trips to fetch nothing, on a screen most reps open with an
    // empty budget.
    prismaMock.sampleAllocation.findMany.mockResolvedValue([]);

    expect(await SampleBudgetService.getBudgetForRep("t1", "rep1")).toEqual([]);
    expect(prismaMock.doctor.findMany).not.toHaveBeenCalled();
    expect(prismaMock.product.findMany).not.toHaveBeenCalled();
  });
});
