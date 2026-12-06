// Knowing which customers have been told where their order stands.
//
// The share ledger is two columns rather than a boolean, because the question
// is not "was this order ever shared" but "does the customer know its *current*
// status". Storing the status that was communicated answers that by comparison,
// so an order moving confirmed -> dispatched reopens for sharing on its own.
//
// Both paths write the same columns — the rep sharing by hand, and the WhatsApp
// Cloud API firing on a status change — so turning the API on later neither
// loses the manual history nor re-sends what the server already delivered.
import Fastify, { type LightMyRequestResponse } from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, notifyMock } = vi.hoisted(() => {
  const client = {
    $queryRaw: vi.fn(), $executeRaw: vi.fn(),
    order: {
      findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn(),
      update: vi.fn(), count: vi.fn(), create: vi.fn(), delete: vi.fn(),
      // Field references, used for column-to-column comparisons.
      fields: {
        status: { name: "status" },
        totalValueWithGst: { name: "totalValueWithGst" },
      },
    },
    stockist: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    product: { findMany: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn() },
    tenant: { findUnique: vi.fn() },
    salesScheme: { findMany: vi.fn() },
    orderOtpChallenge: { updateMany: vi.fn(async () => ({ count: 1 })) },
    // The routes under test run every stock reservation/restore inside
    // `$transaction(async (tx) => ...)`. Handing the callback this same
    // client stands in for a real transaction client — good enough here
    // because nothing in this file asserts atomicity, only which calls
    // happened and with what arguments.
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(client)),
  };
  return { prismaMock: client, notifyMock: { notifyOrderStatus: vi.fn() } };
});

vi.mock("../db.js", () => ({ prisma: prismaMock }));
// Route contract tests isolate the workflow resolver; its real authorization,
// inventory and idempotency are exercised in order-workflow.test.ts.
vi.mock("../services/order-workflow.service.js", async (original) => ({
  ...await original<Record<string, unknown>>(),
  orderActor: vi.fn(async (u: any) => ({ ...u, admin: u.role === "admin", store: false, access: "write" })),
  orderScope: vi.fn(async (u: any) => ({ tenantId: u.tenantId, repId: u.sub })),
  assertOrderStockist: vi.fn(async () => prismaMock.stockist.findFirst({})),
  confirmPrimary: vi.fn(async (tx: any, o: any) => tx.order.update({ where: { id: o.id }, data: { status: "confirmed", approvalStatus: "pending" } })),
  workflowView: vi.fn(async (order: any) => ({
    ...order,
    needsShare: order.status !== "draft" && order.lastSharedStatus !== order.status,
  })),
}));
vi.mock("../services/order-number.service.js", async (original) => ({
  ...await original<Record<string, unknown>>(),
  allocatePrimaryOrderNumber: vi.fn(async () => "PO-TEST-0001"),
}));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn() }));
vi.mock("../services/order-notify.service.js", () => notifyMock);

const scopeMock = vi.fn();
vi.mock("../lib/access-control.js", () => ({
  repScopeWhere: (...a: unknown[]) => scopeMock(...a),
  assertRepVisible: vi.fn().mockResolvedValue(true),
}));

const { orderRoutes } = await import("./orders.js");

const ORDER = {
  workflowVersion: 2, version: 0, approvalStatus: "draft", allocations: [],
  id: "o1", orderDate: new Date("2026-08-16"), deliveryDate: null,
  status: "dispatched", invoiceNo: "INV-1", notes: null, cancelReason: null,
  totalValue: 1000, taxableValue: null, totalGst: null, totalValueWithGst: 1000,
  paidAmount: 0, paymentMode: null, paymentDate: null, paymentRef: null,
  createdAt: new Date(), repId: "rep-1", stockistId: "s1", tenantId: "t1",
  lastSharedAt: null, lastSharedStatus: null, lastSharedVia: null,
  rep: { name: "Rep One", email: "r@x.com" },
  stockist: { id: "s1", name: "Acme Distributors", city: "Chennai", phone: "9000000000", phone2: null },
  items: [],
};

async function call(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown): Promise<LightMyRequestResponse> {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => {
    req.user = { sub: "rep-1", tenantId: "t1", role: "mr" };
  });
  app.decorate("requireRole", () => async (req: any) => {
    req.user = { sub: "rep-1", tenantId: "t1", role: "mr" };
  });
  app.decorate("requirePermission", () => async (req: any) => {
    req.user = { sub: "rep-1", tenantId: "t1", role: "mr" };
  });
  await app.register(orderRoutes, { prefix: "/orders" });
  const res = await app.inject({ method, url, payload: payload as never });
  return res as unknown as LightMyRequestResponse;
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.order.findUniqueOrThrow.mockImplementation(() => prismaMock.order.findUnique({}));
  scopeMock.mockResolvedValue({ ok: true, where: {} });
  prismaMock.order.findFirst.mockResolvedValue({ id: "o1", status: "dispatched" });
  prismaMock.order.findUnique.mockResolvedValue({ ...ORDER, items: [] });
  prismaMock.order.findMany.mockResolvedValue([]);
  prismaMock.order.count.mockResolvedValue(0);
  prismaMock.order.update.mockResolvedValue(ORDER);
  prismaMock.order.create.mockResolvedValue(ORDER);
  // A stock reservation succeeds unless a test narrows this to simulate a
  // product coming up short.
  prismaMock.product.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.product.findUnique.mockResolvedValue({ stock: 0 });
  prismaMock.product.findMany.mockResolvedValue([
    { id: "p1", tenantId: "t1", gstPercent: null, pts: 100, ptr: null },
  ]);
  prismaMock.tenant.findUnique.mockResolvedValue({ settings: {} });
  prismaMock.salesScheme.findMany.mockResolvedValue([]);
  prismaMock.stockist.findFirst.mockResolvedValue({
    id: "s1", tenantId: "t1", creditLimit: null, outstandingBalance: 0,
  });
  prismaMock.order.delete.mockResolvedValue(ORDER);
  notifyMock.notifyOrderStatus.mockResolvedValue(false);
});

function orderItem(overrides: Record<string, unknown> = {}) {
  return { productId: "p1", quantity: 5, freeQty: 0, unitPrice: 100, discount: 0, ...overrides };
}

describe("what the list tells a client about sharing", () => {
  it("says whether the customer knows the current status", async () => {
    prismaMock.order.findMany.mockResolvedValue([ORDER]);
    prismaMock.order.count.mockResolvedValue(1);
    const item = (await call("GET", "/orders")).json().items[0];
    expect(item.needsShare).toBe(true);
  });

  it("a status already shared does not need sharing again", async () => {
    prismaMock.order.findMany.mockResolvedValue([
      { ...ORDER, lastSharedStatus: "dispatched", lastSharedAt: new Date() },
    ]);
    prismaMock.order.count.mockResolvedValue(1);
    expect((await call("GET", "/orders")).json().items[0].needsShare).toBe(false);
  });

  it("a status that moved on since the share reopens it", async () => {
    // The whole reason the status is stored rather than a boolean.
    prismaMock.order.findMany.mockResolvedValue([
      { ...ORDER, status: "delivered", lastSharedStatus: "dispatched" },
    ]);
    prismaMock.order.count.mockResolvedValue(1);
    expect((await call("GET", "/orders")).json().items[0].needsShare).toBe(true);
  });

  it("a draft is never outstanding, however long it sits unshared", async () => {
    // Nothing has been placed with anyone yet, so "not told" is the normal
    // state of a draft rather than a backlog item.
    prismaMock.order.findMany.mockResolvedValue([
      { ...ORDER, status: "draft", lastSharedStatus: null },
    ]);
    prismaMock.order.count.mockResolvedValue(1);
    expect((await call("GET", "/orders")).json().items[0].needsShare).toBe(false);
  });

  it("carries the phone, without which a share has nowhere to go", async () => {
    prismaMock.order.findMany.mockResolvedValue([ORDER]);
    prismaMock.order.count.mockResolvedValue(1);
    expect((await call("GET", "/orders")).json().items[0].stockist.phone).toBe("9000000000");
  });
});

describe("filtering to what still needs telling", () => {
  function shareClause() {
    const where = prismaMock.order.findMany.mock.calls[0]![0].where;
    return where.AND.find((c: any) => c.OR?.some((o: any) => "lastSharedStatus" in o));
  }

  it("matches never-shared orders and stale ones together", async () => {
    await call("GET", "/orders?needsShare=true");
    // The null arm is required: in SQL `NULL <> 'draft'` is NULL, not true, so
    // a never-shared order would otherwise be filtered out.
    expect(shareClause().OR[0]).toEqual({ lastSharedStatus: null });
    // One arm per shareable status — "status is X and X is not what was told".
    expect(shareClause().OR.length).toBeGreaterThan(2);
    expect(shareClause().OR).toContainEqual({
      status: "dispatched",
      lastSharedStatus: { not: "dispatched" },
    });
  });

  it("asks for no column-to-column comparison", async () => {
    // The whole clause is plain equality. A field reference here is a
    // `prisma.order.fields.*` object, which is only as good as the generated
    // client on the machine actually running — and a client one deploy behind
    // turns this filter into a 500 rather than a wrong answer.
    await call("GET", "/orders?needsShare=true");
    for (const arm of shareClause().OR) {
      const value = arm.lastSharedStatus;
      const compared = value && typeof value === "object" && "not" in value ? value.not : value;
      expect(typeof compared === "string" || compared === null).toBe(true);
    }
  });

  it("leaves drafts out, matching what the banner counts", async () => {
    // The client hides sharing on a draft. If the filter did not, "Show only
    // these" would list rows the count above it never included.
    await call("GET", "/orders?needsShare=true");
    const and = prismaMock.order.findMany.mock.calls[0]![0].where.AND;
    expect(and).toContainEqual({ status: { not: "draft" } });
    expect(shareClause().OR).not.toContainEqual(
      expect.objectContaining({ status: "draft" }),
    );
  });

  it("does not collide with the search filter", async () => {
    // Both produce an `OR`; a single `OR` key would silently drop the first.
    await call("GET", "/orders?needsShare=true&q=acme");
    expect(prismaMock.order.findMany.mock.calls[0]![0].where.AND).toHaveLength(3);
  });

  it("is off by default", async () => {
    await call("GET", "/orders");
    expect(prismaMock.order.findMany.mock.calls[0]![0].where.AND).toBeUndefined();
  });
});

describe("marking a customer as told", () => {
  it("records the status at the moment of sharing", async () => {
    await call("POST", "/orders/o1/mark-shared", {});
    const data = prismaMock.order.update.mock.calls[0]![0].data;
    expect(data.lastSharedStatus).toBe("dispatched");
    expect(data.lastSharedVia).toBe("manual");
    expect(data.lastSharedAt).toBeInstanceOf(Date);
  });

  it("refuses an order the caller cannot see", async () => {
    prismaMock.order.findFirst.mockResolvedValue(null);
    expect((await call("POST", "/orders/o1/mark-shared", {})).statusCode).toBe(404);
  });

  it("refuses when the rep scope check fails", async () => {
    scopeMock.mockResolvedValue({ ok: false });
    expect((await call("POST", "/orders/o1/mark-shared", {})).statusCode).toBe(403);
  });

  it("returns the updated order so the card can refresh in place", async () => {
    const body = (await call("POST", "/orders/o1/mark-shared", {})).json();
    expect(body.id).toBe("o1");
    expect(body).toHaveProperty("needsShare");
  });
});

describe("the automatic path shares the same ledger", () => {
  it("records the share when WhatsApp actually sent", async () => {
    notifyMock.notifyOrderStatus.mockResolvedValue(true);
    prismaMock.order.findUnique.mockResolvedValue({ ...ORDER, status: "draft" });
    prismaMock.stockist.findUnique.mockResolvedValue({ name: "Acme", phone: "9000000000" });

    await call("PATCH", "/orders/o1/status", { status: "cancelled", cancelReason: "Duplicate" });
    await new Promise((r) => setTimeout(r, 10));

    const shareWrite = prismaMock.order.update.mock.calls
      .map((c: any) => c[0].data)
      .find((d: any) => d.lastSharedVia === "auto");
    expect(shareWrite?.lastSharedStatus).toBe("cancelled");
  });

  it("records nothing when the tenant has WhatsApp switched off", async () => {
    // `notifyOrderStatus` returns false when it skipped. Recording a share that
    // never happened would hide the order from the rep's own follow-up list.
    notifyMock.notifyOrderStatus.mockResolvedValue(false);
    prismaMock.order.findUnique.mockResolvedValue({ ...ORDER, status: "confirmed" });
    prismaMock.stockist.findUnique.mockResolvedValue({ name: "Acme", phone: null });

    await call("PATCH", "/orders/o1/status", { status: "dispatched" });
    await new Promise((r) => setTimeout(r, 10));

    const autoWrite = prismaMock.order.update.mock.calls
      .map((c: any) => c[0].data)
      .find((d: any) => d.lastSharedVia === "auto");
    expect(autoWrite).toBeUndefined();
  });
});
// Payment status is derived from `paidAmount` against `totalValueWithGst`, so
// it belongs in SQL. Both clients used to filter it out of whatever page had
// loaded, which meant "show unpaid" searched twenty rows of two hundred and
// quietly treated the rest as paid.
describe("payment status filters in SQL", () => {
  it("unpaid means nothing has been paid", async () => {
    await call("GET", "/orders?paymentStatus=unpaid");
    const and = prismaMock.order.findMany.mock.calls[0]![0].where.AND;
    expect(and).toContainEqual({ paidAmount: { lte: 0 } });
  });

  it("paid compares the payment against the order total", async () => {
    await call("GET", "/orders?paymentStatus=paid");
    const and = prismaMock.order.findMany.mock.calls[0]![0].where.AND;
    expect(JSON.stringify(and)).toContain("gte");
  });

  it("partial is strictly between the two", async () => {
    await call("GET", "/orders?paymentStatus=partial");
    const and = prismaMock.order.findMany.mock.calls[0]![0].where.AND;
    const clause = and.find((c: any) => Array.isArray(c.AND));
    expect(clause.AND).toHaveLength(2);
  });

  it("coexists with search and the needs-share filter", async () => {
    // Search, the needs-share pair, and payment — none overwriting another.
    await call("GET", "/orders?paymentStatus=paid&needsShare=true&q=acme");
    expect(prismaMock.order.findMany.mock.calls[0]![0].where.AND).toHaveLength(4);
  });

  it("rejects a status the model cannot express", async () => {
    expect((await call("GET", "/orders?paymentStatus=overdue")).statusCode).toBe(400);
  });
});

// Placing a primary order used to leave `Product.stock` untouched entirely —
// a rep could book against a product with zero warehouse stock and nothing
// would say so, and cancelling never gave anything back. This mirrors the
// guarded-decrement pattern `doctor-inventory.ts` already uses for issuing
// samples: an atomic `stock: { gte: n }` + decrement inside a transaction, so
// two reps racing the last units cannot both succeed.
describe("placing an order uses catalogue prices without reserving stock", () => {
  it("uses PTS from the product master instead of a client-supplied price", async () => {
    await call("POST", "/orders", {
      stockistId: "s1",
      items: [orderItem({ unitPrice: 1, quantity: 2 })],
    });
    const line = prismaMock.order.create.mock.calls[0]![0].data.items.create[0];
    expect(line.unitPrice).toBe(100);
  });

  it("rejects a product whose PTS is missing", async () => {
    prismaMock.product.findMany.mockResolvedValue([
      { id: "p1", tenantId: "t1", gstPercent: null, pts: null, ptr: 120 },
    ]);
    const res = await call("POST", "/orders", {
      stockistId: "s1",
      items: [orderItem()],
    });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ error: "PRICE_NOT_CONFIGURED", priceType: "PTS" });
    expect(prismaMock.order.create).not.toHaveBeenCalled();
  });

  it("creates a draft even when physical stock is unavailable, without reserving it", async () => {
    prismaMock.product.updateMany.mockResolvedValue({ count: 0 });
    const res = await call("POST", "/orders", { stockistId: "s1", items: [orderItem({ quantity: 5, freeQty: 1 })] });
    expect(res.statusCode).toBe(201);
    expect(prismaMock.product.updateMany).not.toHaveBeenCalled();
  });
});

describe("drafts never hold physical stock", () => {
  it.each([2, 5, 8])("editing to %s units leaves stock alone", async quantity => {
    prismaMock.order.findUnique.mockResolvedValue({ ...ORDER, status: "draft", items: [orderItem()] });
    const res = await call("PATCH", "/orders/o1", { items: [orderItem({ quantity })] });
    expect(res.statusCode).toBe(200);
    expect(prismaMock.product.updateMany).not.toHaveBeenCalled();
  });
  it("deleting a draft never adds imaginary stock", async () => {
    prismaMock.order.findUnique.mockResolvedValue({ ...ORDER, status: "draft", items: [orderItem()] });
    expect((await call("DELETE", "/orders/o1")).statusCode).toBe(200);
    expect(prismaMock.product.updateMany).not.toHaveBeenCalled();
  });
  it("a rep cannot cancel a confirmed order through the old status endpoint", async () => {
    prismaMock.order.findUnique.mockResolvedValue({ ...ORDER, status: "confirmed" });
    expect((await call("PATCH", "/orders/o1/status", { status: "cancelled", cancelReason: "Changed mind" })).statusCode).toBe(403);
    expect(prismaMock.product.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.stockist.update).not.toHaveBeenCalled();
  });
  it("legacy drafts are held instead of being deducted or restored automatically", async () => {
    prismaMock.order.findUnique.mockResolvedValue({ ...ORDER, status: "draft", workflowVersion: 1 });
    expect((await call("DELETE", "/orders/o1")).statusCode).toBe(409);
    expect(prismaMock.product.updateMany).not.toHaveBeenCalled();
  });
});

// `outstandingBalance` is incremented by the full order value at creation and
// only ever reduced by a recorded payment. Nothing reversed it when an order
// stopped being live — a cancelled order's value sat on the stockist's books
// forever, inflating what they appear to owe and, because order creation
// checks `outstanding + newOrderValue > creditLimit` against this same field,
// capable of blocking a real new order against a limit never actually reached.
describe("the stockist's outstanding balance is corrected the same way", () => {
  it("cancelling reverses the full order value when nothing was paid", async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      ...ORDER, status: "draft", totalValueWithGst: 1000, paidAmount: 0, items: [],
    });
    await call("PATCH", "/orders/o1/status", { status: "cancelled", cancelReason: "Duplicate order" });
    expect(prismaMock.stockist.update).toHaveBeenCalledWith({
      where: { id: "s1" }, data: { outstandingBalance: { decrement: 1000 } },
    });
  });

  it("cancelling reverses only what is still unpaid", async () => {
    // An advance payment already taken is not undone here — that is a refund,
    // which this app does not model. Only the amount still counted as owed
    // comes off the ledger.
    prismaMock.order.findUnique.mockResolvedValue({
      ...ORDER, status: "draft", totalValueWithGst: 1000, paidAmount: 400, items: [],
    });
    await call("PATCH", "/orders/o1/status", { status: "cancelled", cancelReason: "Stockist rejected delivery" });
    expect(prismaMock.stockist.update).toHaveBeenCalledWith({
      where: { id: "s1" }, data: { outstandingBalance: { decrement: 600 } },
    });
  });

  it("a fully paid order leaves nothing to reverse", async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      ...ORDER, status: "draft", totalValueWithGst: 1000, paidAmount: 1000, items: [],
    });
    await call("PATCH", "/orders/o1/status", { status: "cancelled", cancelReason: "Stockist rejected delivery" });
    expect(prismaMock.stockist.update).not.toHaveBeenCalled();
  });

  it("deleting a draft reverses its value the same way", async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      ...ORDER, status: "draft", totalValueWithGst: 500, paidAmount: 0, items: [],
    });
    await call("DELETE", "/orders/o1");
    expect(prismaMock.stockist.update).toHaveBeenCalledWith({
      where: { id: "s1" }, data: { outstandingBalance: { decrement: 500 } },
    });
  });

  it("an ordinary workflow step does not touch the balance either", async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      ...ORDER, status: "draft", totalValueWithGst: 1000, paidAmount: 0, items: [],
    });
    await call("PATCH", "/orders/o1/status", { status: "confirmed" });
    expect(prismaMock.stockist.update).not.toHaveBeenCalled();
  });
});
