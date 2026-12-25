/**
 * The shape of a secondary-order row.
 *
 * Tester finding TC16 said search, filters and quick status were missing from
 * mobile Secondary Orders. The cause was that the module had **no API contract
 * at all**, so the generic screen never called the server and rendered whatever
 * the offline cache held — there was nothing for a filter to filter.
 *
 * Wiring it up exposed the second half: the row sends `chemist`/`stockist` as
 * nested objects, and a client that renders flat scalar keys has no name to put
 * in a title. These pin the flattened aliases, because a client reading a key
 * the API never sends fails *silently* — the field is simply blank, which is
 * the single most common defect in this codebase.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { secondaryOrderRoutes } from "./secondary-orders.js";

const { prismaMock, notifyMock, prismaMockRef } = vi.hoisted(() => {
  const prismaMockRef: { value: unknown } = { value: null };
  return {
  prismaMockRef,
  prismaMock: {
    approvalStep: { create: vi.fn() },
    $queryRaw: vi.fn(), $executeRaw: vi.fn(),
    secondaryOrder: {
      findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), count: vi.fn(),
      groupBy: vi.fn(), aggregate: vi.fn(), update: vi.fn(), create: vi.fn(),
    },
    chemist: { findUnique: vi.fn(), findFirst: vi.fn() },
    stockist: { findFirst: vi.fn() },
    product: { findMany: vi.fn() },
    tenant: { findUnique: vi.fn() },
    salesScheme: { findMany: vi.fn() },
    orderOtpChallenge: { findMany: vi.fn(), updateMany: vi.fn() },
    // The status transition runs in a transaction now: the confirmation code an
    // order left draft on has to be spent in the same commit as the status
    // change, or a request that lost the race would advance on a code another
    // already redeemed. Passing the mock straight through keeps every existing
    // assertion about `secondaryOrder.update` working unchanged.
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prismaMockRef.value)),
  },
  notifyMock: { notifyOrderStatus: vi.fn() },
  };
});
prismaMockRef.value = prismaMock;

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("./rbac.js", () => ({ permissionForUser: vi.fn(async () => "write"), accessAtLeast: () => true }));
vi.mock("../lib/access-control.js", () => ({
  visibleRepIds: vi.fn(async (u: any) => u.role === "mr" ? [u.sub] : u.role === "manager" ? [u.sub, "rep1"] : null),
}));
vi.mock("../services/order-customer.service.js", () => ({
  loadOrderCustomer: vi.fn(async (_u: any, type: string, id: string) => ({ id, type, name: "Apollo Pharmacy", phone: "9000000000", tier: "A", stockistId: "s1" })),
  orderOptions: vi.fn(),
}));
vi.mock("../services/order-workflow.service.js", async original => ({
  ...await original<Record<string, unknown>>(),
  assertOrderStockist: vi.fn(async () => ({ id: "s1" })),
}));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn(), redis: { get: vi.fn(), setex: vi.fn(), incr: vi.fn() } }));
vi.mock("../services/order-notify.service.js", () => notifyMock);
// Booking also updates the rep's day report, which now consults the approved
// tour plan and the DCR table. None of that is what this file tests, and it is
// covered in the DCR service's own tests, so the day report is stubbed here.
vi.mock("../services/daily-dcr.service.js", async (original) => ({
  ...(await original<typeof import("../services/daily-dcr.service.js")>()),
  upsertDayDcr: vi.fn().mockResolvedValue(null),
}));
vi.mock("../services/order-number.service.js", async (original) => ({
  ...await original<Record<string, unknown>>(),
  allocateSecondaryOrderNumber: vi.fn(async () => "SO-TEST-0001"),
}));

const caller = { tenantId: "t1", sub: "u1", role: "manager" };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", () => async (req: any) => { req.user = caller; });
  await app.register(secondaryOrderRoutes, { prefix: "/secondary-orders" });
  return app;
}

const order = (over: Record<string, unknown> = {}) => ({
  version: 0, revision: 0, customerType: "chemist", customerId: "c1",
  id: "so1",
  orderDate: new Date("2026-08-10T00:00:00.000Z"),
  deliveryDate: null,
  status: "draft",
  invoiceNo: "INV-1",
  notes: null,
  cancelReason: null,
  totalValue: 12500,
  totalGst: 1500,
  schemeId: "sch1",
  scheme: { id: "sch1", name: "Monsoon 10+1", type: "qty_free" },
  createdAt: new Date("2026-08-10T00:00:00.000Z"),
  repId: "rep1",
  rep: { name: "Anita Sharma" },
  chemist: { id: "c1", name: "Apollo Pharmacy", city: "Pune", tier: "A" },
  stockist: { id: "s1", name: "Metro Distributors", city: "Pune" },
  items: [],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  caller.role = "manager"; caller.sub = "u1";
  prismaMock.secondaryOrder.findUniqueOrThrow.mockImplementation(() => prismaMock.secondaryOrder.findUnique({}));
  prismaMock.secondaryOrder.findMany.mockResolvedValue([order()]);
  prismaMock.secondaryOrder.count.mockResolvedValue(1);
  prismaMock.secondaryOrder.groupBy.mockResolvedValue([]);
  prismaMock.secondaryOrder.aggregate.mockResolvedValue({ _sum: { totalValue: 0 } });
  prismaMock.secondaryOrder.findFirst.mockResolvedValue({ id: "so1", status: "booked" });
  prismaMock.secondaryOrder.findUnique.mockResolvedValue({ ...order(), tenantId: "t1" });
  prismaMock.secondaryOrder.update.mockImplementation(async ({ data }: any) => order({ ...data }));
  prismaMock.secondaryOrder.create.mockResolvedValue(order());
  prismaMock.chemist.findUnique.mockResolvedValue({ name: "Apollo Pharmacy", phone: "9000000000" });
  prismaMock.chemist.findFirst.mockResolvedValue({ id: "c1", tenantId: "t1", territory: "Pune", tier: "A" });
  prismaMock.stockist.findFirst.mockResolvedValue({ id: "s1", tenantId: "t1" });
  prismaMock.product.findMany.mockResolvedValue([{ id: "p1", gstPercent: 12, ptr: 91 }]);
  prismaMock.tenant.findUnique.mockResolvedValue({ name: "Tenant", settings: {} });
  prismaMock.salesScheme.findMany.mockResolvedValue([]);
  notifyMock.notifyOrderStatus.mockResolvedValue(false);
});

const list = async (query = "") => {
  const app = await buildApp();
  return (await app.inject({ method: "GET", url: `/secondary-orders${query}` })).json();
};

describe("row shape", () => {
  it("flattens the names a flat-row client needs", async () => {
    const row = (await list()).items[0];
    expect(row).toMatchObject({
      chemistName: "Apollo Pharmacy",
      chemistCity: "Pune",
      chemistId: "c1",
      stockistName: "Metro Distributors",
      stockistId: "s1",
      schemeName: "Monsoon 10+1",
      repName: "Anita Sharma",
    });
  });

  it("keeps the nested objects, because web reads those", async () => {
    // Additive, not a replacement — removing them would break the web table.
    const row = (await list()).items[0];
    expect(row.chemist).toMatchObject({ id: "c1", name: "Apollo Pharmacy" });
    expect(row.stockist).toMatchObject({ id: "s1", name: "Metro Distributors" });
  });

  it("leaves schemeName null when no scheme is attached", async () => {
    prismaMock.secondaryOrder.findMany.mockResolvedValue([order({ scheme: null, schemeId: null })]);
    expect((await list()).items[0].schemeName).toBeNull();
  });

  it("carries the keys the mobile quick-status figures read", async () => {
    // `status` drives the draft count and the status filter; `totalValue` the
    // value total; `orderDate` the date presets. A rename here silently zeroes
    // the strip rather than failing.
    const row = (await list()).items[0];
    for (const key of ["status", "totalValue", "orderDate", "chemistId"]) {
      expect(row, `missing ${key}`).toHaveProperty(key);
    }
    expect(typeof row.totalValue).toBe("number");
  });
});

describe("master pricing", () => {
  it('prices three bottles as three transaction units and freezes the pack definition', async () => {
    prismaMock.product.findMany.mockResolvedValue([{ id: 'p1', gstPercent: 0, ptr: 80, quantityUnit: 'bottle', contentQuantity: 100, contentUnit: 'ml', unitVersion: 2 }]);
    const app = await buildApp();
    const response = await app.inject({ method: 'POST', url: '/secondary-orders', payload: { chemistId: 'c1', stockistId: 's1', items: [{ productId: 'p1', quantity: 3, unitVersion: 2 }] } });
    expect(response.statusCode).toBe(201);
    expect(prismaMock.secondaryOrder.create.mock.calls[0]![0].data).toMatchObject({ totalValue: 240, items: { create: [expect.objectContaining({ quantity: 3, ptr: 80, unitSnapshot: expect.objectContaining({ quantityUnit: 'bottle', contentQuantity: 100, unitVersion: 2 }) })] } });
    await app.close();
  });
  it('rejects stale offline units before creating an order', async () => {
    prismaMock.product.findMany.mockResolvedValue([{ id: 'p1', ptr: 80, quantityUnit: 'bottle', unitVersion: 2 }]);
    const app = await buildApp();
    const response = await app.inject({ method: 'POST', url: '/secondary-orders', payload: { chemistId: 'c1', stockistId: 's1', items: [{ productId: 'p1', quantity: 3, unitVersion: 1 }] } });
    expect(response.statusCode).toBe(409);
    expect(response.json().message).toMatch(/Refresh/);
    expect(prismaMock.secondaryOrder.create).not.toHaveBeenCalled();
    await app.close();
  });
  it.each(["doctor", "chemist", "farm"])("accepts %s with an unpriced custom proposal and no master creation", async customerType => {
    prismaMock.product.findMany.mockResolvedValue([]);
    const app = await buildApp();
    const customLines = [{ name: "Requested product", pack: "10 tablets", quantity: 3, manufacturer: "Proposed make" }];
    const response = await app.inject({ method: "POST", url: "/secondary-orders", payload: { customerType, customerId: "customer", stockistId: "s1", customLines, items: [] } });
    expect(response.statusCode).toBe(201);
    expect(prismaMock.secondaryOrder.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ customerType, customerId: "customer", chemistId: customerType === "chemist" ? "customer" : null, customLines, totalValue: 0, items: { create: [] } }) }));
    expect(prismaMock.secondaryOrder.create.mock.calls[0]![0].data.customLines[0]).not.toHaveProperty("price");
  });
  it("rejects conflicting customer selections", async () => {
    const app = await buildApp();
    const response = await app.inject({ method: "POST", url: "/secondary-orders", payload: { customerType: "doctor", customerId: "doctor", chemistId: "chemist", stockistId: "s1", items: [{ productId: "p1", quantity: 1 }] } });
    expect(response.statusCode).toBe(400);
    expect(prismaMock.secondaryOrder.create).not.toHaveBeenCalled();
  });
  it("uses PTR from the product master instead of the submitted rate", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/secondary-orders",
      payload: {
        chemistId: "c1",
        stockistId: "s1",
        items: [{ productId: "p1", quantity: 2, ptr: 1, discount: 0, freeQty: 0 }],
      },
    });
    expect(res.statusCode).toBe(201);
    const line = prismaMock.secondaryOrder.create.mock.calls[0]![0].data.items.create[0];
    expect(line.ptr).toBe(91);
  });

  it("rejects products without a configured PTR", async () => {
    prismaMock.product.findMany.mockResolvedValue([{ id: "p1", gstPercent: 12, ptr: null }]);
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/secondary-orders",
      payload: {
        chemistId: "c1",
        stockistId: "s1",
        items: [{ productId: "p1", quantity: 2, discount: 0, freeQty: 0 }],
      },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ code: "PRICE_NOT_CONFIGURED" });
    expect(prismaMock.secondaryOrder.create).not.toHaveBeenCalled();
  });
});

describe("list filtering", () => {
  const where = () => prismaMock.secondaryOrder.findMany.mock.calls[0]![0].where;

  it("filters by status", async () => {
    await list("?status=delivered");
    expect(where().status).toBe("delivered");
  });

  it("filters by chemist and stockist", async () => {
    await list("?chemistId=c1&stockistId=s1");
    expect(where()).toMatchObject({ chemistId: "c1", stockistId: "s1" });
  });

  it("filters by a date window", async () => {
    await list("?from=2026-08-01&to=2026-08-31");
    expect(where().orderDate).toHaveProperty("gte");
    expect(where().orderDate).toHaveProperty("lte");
  });

  it("scopes a rep to their own orders regardless of what they ask for", async () => {
    const app = await buildApp();
    (caller as { role: string; sub: string }).role = "mr";
    (caller as { role: string; sub: string }).sub = "rep-me";
    expect((await app.inject({ method: "GET", url: "/secondary-orders?repId=someone-else" })).statusCode).toBe(403);
    expect(prismaMock.secondaryOrder.findMany).not.toHaveBeenCalled();
    caller.role = "manager";
    caller.sub = "u1";
  });

  // The mobile screen filtered a hard-capped 50 rows in Dart across ten status
  // tabs, so an order past the cap was invisible in every tab including "All".
  // Search has to reach the query for the same reason.
  it("searches the names a rep would actually type", async () => {
    await list("?q=apollo");
    const clause = where().AND.find((c: any) => Array.isArray(c.OR));
    const fields = clause.OR.map((o: any) => Object.keys(o)[0]);
    expect(fields).toEqual(expect.arrayContaining(["chemist", "stockist", "rep", "invoiceNo"]));
  });

  it("search coexists with the other filters rather than replacing them", async () => {
    await list("?q=apollo&status=booked&chemistId=c1");
    expect(where()).toMatchObject({ status: "booked", chemistId: "c1" });
    expect(where().AND).toHaveLength(1);
  });

  it("counts the same set it lists, so the total is not of a wider query", async () => {
    await list("?q=apollo&status=booked");
    const listWhere = prismaMock.secondaryOrder.findMany.mock.calls[0]![0].where;
    const countWhere = prismaMock.secondaryOrder.count.mock.calls[0]![0].where;
    expect(countWhere).toEqual(listWhere);
  });
});

// The header sat above the list reading tenant-wide figures while the list
// beneath it was narrowed to the caller's own orders — two numbers describing
// two different sets, on one screen.
describe("summary is scoped exactly as the list is", () => {
  const summary = async () => {
    const app = await buildApp();
    return (await app.inject({ method: "GET", url: "/secondary-orders/summary" })).json();
  };

  it("narrows an MR to their own orders", async () => {
    (caller as { role: string; sub: string }).role = "mr";
    (caller as { role: string; sub: string }).sub = "rep-me";
    await summary();
    for (const call of prismaMock.secondaryOrder.count.mock.calls) {
      expect(call[0].where.repId).toEqual({ in: ["rep-me"] });
    }
    expect(prismaMock.secondaryOrder.groupBy.mock.calls[0]![0].where.repId).toEqual({ in: ["rep-me"] });
    caller.role = "manager";
    caller.sub = "u1";
  });

  it("scopes managers to their reporting team, like their list", async () => {
    await summary();
    expect(prismaMock.secondaryOrder.count.mock.calls[0]![0].where.repId).toEqual({ in: ["u1", "rep1"] });
  });

  it("carries a value per status, not only a count", async () => {
    prismaMock.secondaryOrder.groupBy.mockResolvedValue([
      { status: "booked", _count: 3, _sum: { totalValue: 4500 } },
    ]);
    const body = await summary();
    expect(body.statusBreakdown).toMatchObject({ booked: 3 });
    expect(body.statusValue).toMatchObject({ booked: 4500 });
    expect(body.totalValue).toBe(4500);
  });
});

describe("the share ledger, mirroring primary orders", () => {
  it("says whether the chemist knows the current status", async () => {
    const row = (await list()).items[0];
    expect(row).toHaveProperty("needsShare");
    expect(row).toHaveProperty("lastSharedAt");
  });

  it("a draft is never outstanding, however long it sits unshared", async () => {
    prismaMock.secondaryOrder.findMany.mockResolvedValue([
      order({ status: "draft", lastSharedStatus: null }),
    ]);
    expect((await list()).items[0].needsShare).toBe(false);
  });

  it("a status already shared does not need sharing again", async () => {
    prismaMock.secondaryOrder.findMany.mockResolvedValue([
      order({ status: "booked", lastSharedStatus: "booked" }),
    ]);
    expect((await list()).items[0].needsShare).toBe(false);
  });

  it("a status that moved on since the share reopens it", async () => {
    prismaMock.secondaryOrder.findMany.mockResolvedValue([
      order({ status: "delivered", lastSharedStatus: "booked" }),
    ]);
    expect((await list()).items[0].needsShare).toBe(true);
  });

  it("carries the chemist phone, without which a share has nowhere to go", async () => {
    prismaMock.secondaryOrder.findMany.mockResolvedValue([
      order({ chemist: { id: "c1", name: "Apollo Pharmacy", city: "Pune", tier: "A", phone: "9000000000" } }),
    ]);
    expect((await list()).items[0].chemist.phone).toBe("9000000000");
  });

  it("filters to what still needs telling, without a column comparison", async () => {
    // Plain equality per status: a field reference is only as good as the
    // generated client on the machine running, and a stale one turns the
    // filter into a 500 rather than a wrong answer.
    await list("?needsShare=true");
    const clause = prismaMock.secondaryOrder.findMany.mock.calls[0]![0].where.AND
      .find((c: any) => c.OR?.some((o: any) => "lastSharedStatus" in o));
    expect(clause.OR[0]).toEqual({ lastSharedStatus: null });
    for (const arm of clause.OR) {
      const value = arm.lastSharedStatus;
      const compared = value && typeof value === "object" && "not" in value ? value.not : value;
      expect(typeof compared === "string" || compared === null).toBe(true);
    }
  });

  it("leaves drafts out of that filter, matching what the banner counts", async () => {
    await list("?needsShare=true");
    expect(prismaMock.secondaryOrder.findMany.mock.calls[0]![0].where.AND)
      .toContainEqual({ status: { not: "draft" } });
  });

  it("records the status at the moment of sharing", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/secondary-orders/so1/mark-shared", payload: {} });
    const data = prismaMock.secondaryOrder.update.mock.calls[0]![0].data;
    expect(data.lastSharedStatus).toBe("booked");
    expect(data.lastSharedVia).toBe("manual");
    expect(data.lastSharedAt).toBeInstanceOf(Date);
  });

  it("refuses to mark an order the caller cannot see", async () => {
    prismaMock.secondaryOrder.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/secondary-orders/so1/mark-shared", payload: {} });
    expect(res.statusCode).toBe(404);
  });

  it("scopes an MR's mark-shared to their own orders", async () => {
    (caller as { role: string; sub: string }).role = "mr";
    (caller as { role: string; sub: string }).sub = "rep-me";
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/secondary-orders/so1/mark-shared", payload: {} });
    expect(prismaMock.secondaryOrder.findFirst.mock.calls[0]![0].where.repId).toEqual({ in: ["rep-me"] });
    caller.role = "manager";
    caller.sub = "u1";
  });

  it("the automatic path writes the same ledger when WhatsApp actually sent", async () => {
    caller.sub = "rep1";
    notifyMock.notifyOrderStatus.mockResolvedValue(true);
    prismaMock.secondaryOrder.findUnique.mockResolvedValue({ ...order({ status: "draft", schemeId: null, scheme: null }), tenantId: "t1" });
    const app = await buildApp();
    await app.inject({ method: "PATCH", url: "/secondary-orders/so1/status", payload: { status: "booked" } });
    await new Promise((r) => setTimeout(r, 10));
    const write = prismaMock.secondaryOrder.update.mock.calls
      .map((c: any) => c[0].data)
      .find((d: any) => d.lastSharedVia === "auto");
    expect(write?.lastSharedStatus).toBe("booked");
  });

  it("records nothing when the tenant has WhatsApp switched off", async () => {
    notifyMock.notifyOrderStatus.mockResolvedValue(false);
    prismaMock.secondaryOrder.findUnique.mockResolvedValue({ ...order({ status: "draft", schemeId: null, scheme: null }), tenantId: "t1" });
    const app = await buildApp();
    await app.inject({ method: "PATCH", url: "/secondary-orders/so1/status", payload: { status: "booked" } });
    await new Promise((r) => setTimeout(r, 10));
    const write = prismaMock.secondaryOrder.update.mock.calls
      .map((c: any) => c[0].data)
      .find((d: any) => d.lastSharedVia === "auto");
    expect(write).toBeUndefined();
  });
});
