// TC04 — a batch past its expiry date reported "active".
//
// `BatchStatus` has an `expired` value, but nothing in the codebase ever writes
// it: there is no scheduled job, and the column defaults to `active`. So a
// batch three months past expiry sat in the list marked active, next to a
// `daysLeft` that had gone negative.
//
// The status is now derived at read time. Two things had to stay consistent:
// `quarantine` and `recalled` are deliberate decisions about stock and must not
// be overwritten by a date, and the `status` filter has to find the same rows
// the list labels — otherwise filtering "expired" would return nothing while
// expired rows were plainly visible.
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    $transaction: vi.fn(),
    tenant: { findUnique: vi.fn() },
    productBatch: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    product: { findMany: vi.fn() },
    orderAllocation: { groupBy: vi.fn() },
    stockRequestMovement: { groupBy: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn() }));

const { batchRoutes, resolveBatchBulkProduct } = await import("./batches.js");

const DAY = 86_400_000;
const caller = { tenantId: "t1", sub: "u1", role: "admin" };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", () => async (req: any) => { req.user = caller; });
  app.decorate("requireRoleOrCustody", () => async (req: any) => { req.user = caller; });
  app.decorate("requirePermission", () => async (req: any) => { req.user = caller; });
  await app.register(batchRoutes, { prefix: "/batches" });
  return app;
}

const batch = (over: Record<string, unknown> = {}) => ({
  id: "b1",
  batchNo: "B001",
  productId: "p1",
  manufacturedDate: null,
  expiryDate: new Date(Date.now() + 30 * DAY),
  quantity: 100,
  availableQty: 100,
  status: "active",
  createdAt: new Date(),
  updatedAt: new Date(),
  product: { name: "Amoxival 500", category: "Antibiotic" },
  ...over,
});

async function listWith(rows: unknown[], query = "") {
  prismaMock.productBatch.findMany.mockResolvedValue(rows);
  prismaMock.productBatch.count.mockResolvedValue(rows.length);
  const app = await buildApp();
  const res = await app.inject({ method: "GET", url: `/batches${query}` });
  return { res, body: res.json() as { items: Array<Record<string, unknown>> } };
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation(async (fn: (db: unknown) => unknown) => fn(prismaMock));
  prismaMock.tenant.findUnique.mockResolvedValue({ settings: { timezone: "Asia/Kolkata" } });
  prismaMock.orderAllocation.groupBy.mockResolvedValue([]);
  prismaMock.stockRequestMovement.groupBy.mockResolvedValue([]);
});

describe("derived expiry status", () => {
  it("reports a past-dated batch as expired, not active", async () => {
    const { body } = await listWith([batch({ expiryDate: new Date(Date.now() - 90 * DAY) })]);
    expect(body.items[0]!.status).toBe("expired");
  });

  it("leaves a future-dated batch active", async () => {
    const { body } = await listWith([batch()]);
    expect(body.items[0]!.status).toBe("active");
  });

  it("does not overwrite a recalled batch", async () => {
    // A recall is a human decision about stock and outranks the calendar.
    const { body } = await listWith([
      batch({ status: "recalled", expiryDate: new Date(Date.now() - 10 * DAY) }),
    ]);
    expect(body.items[0]!.status).toBe("recalled");
  });

  it("does not overwrite a quarantined batch", async () => {
    const { body } = await listWith([
      batch({ status: "quarantine", expiryDate: new Date(Date.now() - 10 * DAY) }),
    ]);
    expect(body.items[0]!.status).toBe("quarantine");
  });

  it("still exposes the stored column, so the two can be told apart", async () => {
    const { body } = await listWith([batch({ expiryDate: new Date(Date.now() - 1 * DAY) })]);
    expect(body.items[0]!.status).toBe("expired");
    expect(body.items[0]!.storedStatus).toBe("active");
  });
});

describe("the status filter agrees with the reported status", () => {
  function whereOf() {
    return prismaMock.productBatch.findMany.mock.calls[0]![0].where as Record<string, any>;
  }

  it("expired matches both the column and a passed date", async () => {
    await listWith([], "?status=expired");
    expect(whereOf().OR).toEqual([
      { status: "expired" },
      { status: "active", expiryDate: { lt: expect.any(Date) } },
    ]);
  });

  it("active excludes batches whose date has passed", async () => {
    // Without this, a date-expired batch would be labelled expired in the list
    // and still be returned under the "active" filter.
    await listWith([], "?status=active");
    const where = whereOf();
    expect(where.status).toBe("active");
    expect(where.expiryDate.gte).toBeInstanceOf(Date);
  });

  it("passes other statuses through untouched", async () => {
    await listWith([], "?status=recalled");
    expect(whereOf().status).toBe("recalled");
    expect(whereOf().expiryDate).toBeUndefined();
  });

  it("combines active with expiringWithinDays instead of dropping a bound", async () => {
    // Both constrain expiryDate. Assigning twice would have silently discarded
    // the lower bound, so "active, expiring within 30 days" would have included
    // batches that expired last year.
    await listWith([], "?status=active&expiringWithinDays=30");
    const range = whereOf().expiryDate;
    expect(range.gte).toBeInstanceOf(Date);
    expect(range.lte).toBeInstanceOf(Date);
    expect(range.gte.getTime()).toBeLessThan(range.lte.getTime());
  });

  it("applies expiringWithinDays alone with no lower bound", async () => {
    await listWith([], "?expiringWithinDays=30");
    const range = whereOf().expiryDate;
    expect(range.lte).toBeInstanceOf(Date);
    expect(range.gte).toBeUndefined();
  });
});

describe("batch receipt product identity", () => {
  const sameNameProducts = [
    { id: "product-a", name: "CardioMax" },
    { id: "product-b", name: "CardioMax" },
  ];

  it("uses the selected Product Master ID when names are identical", () => {
    expect(resolveBatchBulkProduct(sameNameProducts, { productId: "product-b", productName: "CardioMax" }))
      .toEqual({ product: sameNameProducts[1] });
  });

  it("rejects an ambiguous legacy name instead of selecting one arbitrarily", () => {
    expect(resolveBatchBulkProduct(sameNameProducts, { productName: "CardioMax" }).error)
      .toContain("More than one Product Master item");
  });

  it("does not accept a Product ID outside the current tenant catalogue", () => {
    expect(resolveBatchBulkProduct(sameNameProducts, { productId: "another-tenant-product" }).error)
      .toContain("Product ID was not found in this tenant");
  });
});
