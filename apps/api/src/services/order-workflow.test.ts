import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => {
  const state: any = { order: null, stock: 30, batch: 30, credited: 0, balance: 1000, receipts: new Map() };
  const db: any = {
    $queryRaw: vi.fn(async () => []), $executeRaw: vi.fn(async () => 0),
    tenant: { findUnique: vi.fn(async () => ({ settings: { timezone: "Asia/Kolkata" } })) },
    inventoryBatchMovement: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      upsert: vi.fn(async ({ create }: any) => create),
    },
    user: { findFirst: vi.fn(async ({ where }: any) => ({ id: where.id, role: "mr", managerId: where.id === "rep" ? "manager" : null })), findMany: vi.fn(async () => []) },
    order: {
      findFirst: vi.fn(async ({ where }: any) => JSON.stringify(where).includes('"tenantId":"other"') ? null : state.order),
      findUniqueOrThrow: vi.fn(async () => state.order),
      update: vi.fn(async ({ data }: any) => { for (const [key, value] of Object.entries(data)) state.order[key] = value && typeof value === "object" && "increment" in value ? state.order[key] + value.increment : value; return state.order; }),
    },
    stockist: { findFirst: vi.fn(async () => ({ id: "stockist", territoryId: "territory" })), update: vi.fn(async ({ data }: any) => { state.balance -= data.outstandingBalance.decrement ?? 0; }) },
    territory: { findFirst: vi.fn(async () => ({ id: "territory" })) },
    productBatch: {
      updateMany: vi.fn(async ({ where, data }: any) => { if (state.batch < where.availableQty.gte) return { count: 0 }; state.batch -= data.availableQty.decrement; return { count: 1 }; }),
      update: vi.fn(async ({ data }: any) => { state.batch += data.availableQty.increment; return { id: "batch", availableQty: state.batch }; }),
      findMany: vi.fn(async () => [{ id: "batch", batchNo: "B1", expiryDate: new Date("2030-01-01"), firstReceivedAt: new Date("2026-01-01"), availableQty: state.batch }]),
      findFirst: vi.fn(async () => ({ id: "batch", batchNo: "B1", expiryDate: new Date("2030-01-01"), firstReceivedAt: new Date("2026-01-01"), availableQty: state.batch })),
      findUniqueOrThrow: vi.fn(async () => ({ id: "batch", availableQty: state.batch })),
      aggregate: vi.fn(async () => ({ _sum: { availableQty: state.batch } })),
      count: vi.fn(async () => 1),
    },
    product: {
      findFirst: vi.fn(async ({where}: any) => ({id:where.id, quantityUnit:'bottle', contentQuantity:100, contentUnit:'ml', unitVersion:1})),
      updateMany: vi.fn(async ({ where, data }: any) => {
        if (typeof data.stock === "number") { state.stock = data.stock; return { count: 1 }; }
        if (state.stock < where.stock.gte) return { count: 0 };
        state.stock -= data.stock.decrement;
        return { count: 1 };
      }),
      update: vi.fn(async ({ data }: any) => { state.stock += data.stock.increment; }),
    },
    orderAllocation: {
      create: vi.fn(async ({ data }: any) => { const row = { id: "allocation-" + state.order.allocations.length, state: "reserved", ...data }; state.order.allocations.push(row); return row; }),
      update: vi.fn(async ({ where, data }: any) => Object.assign(state.order.allocations.find((a: any) => a.id === where.id), data)),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const rows = state.order.allocations.filter((a: any) =>
          (where.id?.in ? where.id.in.includes(a.id) : true)
          && (where.orderId ? a.orderId === where.orderId : true)
          && (where.state ? a.state === where.state : true)
          && (where.reservationPhase ? a.reservationPhase === where.reservationPhase : true));
        rows.forEach((a: any) => Object.assign(a, data));
        return { count: rows.length };
      }),
    },
    orderShipment: {
      create: vi.fn(async ({ data }: any) => { const row = { id: "shipment-" + state.order.shipments.length, status: "dispatched", ...data }; state.order.shipments.push(row); return row; }),
      update: vi.fn(async ({ where, data }: any) => Object.assign(state.order.shipments.find((s: any) => s.id === where.id), data)),
    },
    stockistInventory: { upsert: vi.fn(async ({ update }: any) => { state.credited += update.quantity.increment; }) },
    approvalStep: { create: vi.fn(), findMany: vi.fn(async () => []) },
    orderWorkflowEvent: { upsert: vi.fn() },
    orderMutation: {
      findUnique: vi.fn(async ({ where }: any) => state.receipts.get(where.tenantId_userId_key.key) ?? null),
      create: vi.fn(async ({ data }: any) => { state.receipts.set(data.key, structuredClone(data)); }),
    },
    $transaction: vi.fn(async (fn: any) => { const before = structuredClone(state); try { return await fn(db); } catch (error) { Object.assign(state, before); throw error; } }),
  };
  return { db, state };
});
vi.mock("./daily-dcr.service.js", () => ({ upsertDayDcr: vi.fn() }));
vi.mock("../db.js", () => ({ prisma: h.db }));
vi.mock("../routes/rbac.js", () => ({
  permissionFor: vi.fn(async (_t, role) => role === "mr" ? "write" : "full"),
  permissionForUser: vi.fn(async (user) => user.role === "mr" ? "write" : "full"),
  accessAtLeast: (level: string, min: string) => ["none", "read", "write", "full"].indexOf(level) >= ["none", "read", "write", "full"].indexOf(min),
}));
vi.mock("./inventory-custody.service.js", () => ({ isCustodian: vi.fn(async u => u.sub === "store"), custodianIds: vi.fn(async () => ["store"]), custodyUserWhere: (tenantId: string) => ({ tenantId }), custodyDepartmentIds: vi.fn(async () => ["dept"]) }));
vi.mock("../lib/access-control.js", () => ({ isTenantAdmin: (u: any) => ["admin", "super_admin"].includes(u.role), visibleRepIds: vi.fn(async u => [u.sub]), writableTerritoryIds: vi.fn(async () => ["territory"]) }));
import { confirmPrimary, orderActions, orderActor, primaryAction, quantities, orderWriteOnce, workflowView } from "./order-workflow.service.js";
const rep = { tenantId: "tenant", sub: "rep", role: "mr" as const };
const store = { ...rep, sub: "store" };
const manager = { ...rep, sub: "manager", role: "manager" as const };
const admin = { ...rep, sub: "admin", role: "admin" as const };
let sequence = 0;
const act = (user: typeof rep | typeof manager | typeof admin, action: string, extra = {}) => primaryAction(user, "order", action, { version: h.state.order.version, mutationId: `mutation-${++sequence}`, ...extra });
beforeEach(() => {
  vi.clearAllMocks(); sequence = 0;
  Object.assign(h.state, { stock: 30, batch: 30, credited: 0, balance: 1000, receipts: new Map(), order: {
    id: "order", tenantId: "tenant", stockistId: "stockist", repId: "rep", status: "confirmed", approvalStatus: "approved", currentApproverId: null, cancellationReason: null, resolutionReason: null,
    workflowVersion: 2, version: 0, revision: 1, fulfilmentStatus: "waiting_for_stock", totalValue: 1000, totalValueWithGst: 1000, paidAmount: 0,
    stockist: { name: "Apex" }, items: [{ id: "line", productId: "product", quantity: 10, freeQty: 2, product: { name: "Product" } }], allocations: [], shipments: [],
  } });
});

describe("independent approval and stage authority", () => {
  it("keeps manager approval as the only current step despite draft FEFO reservations", async () => {
    const response = await workflowView({
      ...h.state.order,
      approvalStatus: "pending",
      currentApproverId: "manager",
      rep: { name: "Asha", email: "asha@example.test" },
      stockist: { id: "stockist", name: "Apex", city: "Pune", address: "Main Road", phone: null, phone2: null, territoryId: "territory", creditBalance: 0 },
      payments: [],
      allocations: [{ id: "hold", lineId: "line", productId: "product", batchId: "batch", quantity: 12, state: "reserved", createdAt: new Date() }],
    } as any, await orderActor(manager));

    expect(response.workflow.steps.filter(step => step.state === "current")).toHaveLength(1);
    expect(response.workflow.steps.find(step => step.state === "current")?.key).toBe("approval");
    expect(response.workflow.steps.find(step => step.key === "allocation")?.state).toBe("pending");
  });

  it("serializes Prisma decimal fields as JSON numbers for mobile clients", async () => {
    const response = await workflowView({
      ...h.state.order,
      orderNumber: "MG26090001",
      taxableValue: "900.50",
      totalGst: "108.06",
      totalValue: "900.50",
      totalValueWithGst: "1008.56",
      paidAmount: "25.25",
      rep: { name: "Asha", email: "asha@example.test" },
      stockist: { id: "stockist", name: "Apex", city: "Pune", address: "Main Road", phone: null, phone2: null, territoryId: "territory" },
      scheme: null,
      payments: [{ id: "payment", amount: "25.25" }],
      items: [{
        id: "line", productId: "product", quantity: 10, freeQty: 2,
        unitPrice: "100.25", discount: "5.00", schemeDiscount: "2.00",
        pts: "100.25", gstPercent: "12.00", cgst: "57.14", sgst: "57.14",
        product: { id: "product", name: "Product", category: "General" },
      }],
      allocations: [], shipments: [],
    } as any, await orderActor(rep));

    expect(response).toMatchObject({
      totalValue: 900.5, taxableValue: 900.5, totalGst: 108.06,
      totalValueWithGst: 1008.56, paidAmount: 25.25,
    });
    expect(response.items[0]).toMatchObject({
      unitPrice: 100.25, discount: 5, schemeDiscount: 2, pts: 100.25,
      gstPercent: 12, cgst: 57.14, sgst: 57.14,
    });
    expect(response.payments[0]?.amount).toBe(25.25);
  });

  it("waiting-for-stock stays visible with a partial reservation", async () => {
    await act(store, "allocate", { lineId: "line", batchId: "batch", quantity: 5 });
    await act(store, "wait");
    expect(h.state.order.fulfilmentStatus).toBe("waiting_for_stock");
    expect(h.state.stock).toBe(25);
  });
  it("exposes shipment transit in the order and fulfilment queue", async () => {
    await act(store, "allocate", { lineId: "line", batchId: "batch", quantity: 12 });
    await act(store, "dispatch", { allocationIds: ["allocation-0"] });
    await act(store, "in_transit", { shipmentId: "shipment-0" });
    expect(h.state.order.status).toBe("in_transit");
    expect(h.state.order.fulfilmentStatus).toBe("in_transit");
    expect(h.state.stock).toBe(18);
  });
  it.each([rep, admin])("requires an independent manager for every creator", async user => {
    h.state.order.repId = user.sub; h.state.order.status = "draft"; h.state.order.approvalStatus = "draft";
    await confirmPrimary(h.db, h.state.order, await orderActor(user));
    expect(["pending", "admin_resolution"]).toContain(h.state.order.approvalStatus);
    expect(h.state.order.allocations).toHaveLength(1);
    expect(h.state.order.allocations[0]).toMatchObject({ quantity: 12, reservationPhase: "approval_hold" });
    expect(h.state.batch).toBe(18);
  });
  it("an assigned reviewer can approve without being a store member", async () => {
    h.state.order.approvalStatus = "pending"; h.state.order.currentApproverId = manager.sub;
    await act(manager, "approve");
    expect(h.state.order.approvalStatus).toBe("approved");
    expect(h.db.product.updateMany).not.toHaveBeenCalled();
  });
  it("store membership alone cannot approve", async () => {
    h.state.order.approvalStatus = "pending"; h.state.order.currentApproverId = manager.sub;
    await expect(act(store, "approve")).rejects.toMatchObject({ statusCode: 403 });
  });
  it("an administrator cannot approve their own order", async () => {
    Object.assign(h.state.order, { repId: admin.sub, currentApproverId: admin.sub, approvalStatus: "pending" });
    await expect(act(admin, "approve")).rejects.toMatchObject({ statusCode: 403 });
  });
  it("lets the creator request cancellation only while manager approval is pending", async () => {
    Object.assign(h.state.order, { status: "confirmed", approvalStatus: "pending", currentApproverId: "manager", cancellationReason: null });
    expect(orderActions(await orderActor(rep), h.state.order)).toContain("request_cancellation");
    h.state.order.approvalStatus = "approved";
    expect(orderActions(await orderActor(rep), h.state.order)).not.toContain("request_cancellation");
  });
  it("keeps payment collection with warehouse custodians and Full Orders administrators", async () => {
    expect(orderActions(await orderActor(store), h.state.order)).toContain("record_payment");
    expect(orderActions(await orderActor(admin), h.state.order)).toContain("record_payment");
    expect(orderActions(await orderActor(rep), h.state.order)).not.toContain("record_payment");
    expect(orderActions(await orderActor(manager), h.state.order)).not.toContain("record_payment");
    h.state.order.status = "delivered";
    expect(orderActions(await orderActor(store), h.state.order)).toContain("record_payment");
  });
  it.each([rep, manager, admin])("non-store roles cannot dispatch", async user => {
    await expect(act(user, "dispatch", { allocationIds: ["allocation"] })).rejects.toMatchObject({ statusCode: 403 });
  });
  it("cross-tenant requests are not found", async () => {
    await expect(act({ ...store, tenantId: "other" }, "allocate")).rejects.toMatchObject({ statusCode: 404 });
  });
  it("legacy orders expose reconciliation, never ordinary fulfilment", async () => {
    h.state.order.workflowVersion = 1;
    expect(orderActions(await orderActor(admin), h.state.order)).toEqual(["reconcile_legacy", "record_payment"]);
    await expect(act(store, "dispatch")).rejects.toMatchObject({ statusCode: 403 });
  });
});

describe("stock reservations, free units and partial shipment receipts", () => {
  it("allocates paid plus free quantities and refuses over-allocation", async () => {
    await act(store, "allocate", { lineId: "line", batchId: "batch", quantity: 12 });
    expect(h.state.stock).toBe(18); expect(h.state.batch).toBe(18);
    expect(quantities(h.state.order)[0]).toMatchObject({ ordered: 12, reserved: 12, availableToAllocate: 0 });
    await expect(act(store, "allocate", { lineId: "line", batchId: "batch", quantity: 1 })).rejects.toMatchObject({ statusCode: 400 });
  });
  it("repairs a stale Product.stock projection from the canonical batch balance", async () => {
    h.state.stock = 1;
    await act(store, "allocate", { lineId: "line", batchId: "batch", quantity: 3 });
    expect(h.state.batch).toBe(27);
    expect(h.state.stock).toBe(27);
    expect(h.state.order.allocations).toHaveLength(1);
  });
  it("dispatch never deducts twice; delivery credits once, including retries", async () => {
    await act(store, "allocate", { lineId: "line", batchId: "batch", quantity: 5 });
    await act(store, "dispatch", { allocationIds: ["allocation-0"] });
    expect(h.state.stock).toBe(25); expect(h.state.order.fulfilmentStatus).toBe("partially_dispatched");
    const input = { version: h.state.order.version, mutationId: "delivery-once", shipmentId: "shipment-0" };
    await primaryAction(store, "order", "deliver", input);
    await primaryAction(store, "order", "deliver", input);
    expect(h.state.credited).toBe(5); expect(h.state.order.status).not.toBe("delivered");
    await act(store, "allocate", { lineId: "line", batchId: "batch", quantity: 7 });
    await act(store, "dispatch", { allocationIds: ["allocation-1"] });
    await act(store, "deliver", { shipmentId: "shipment-1" });
    expect(h.state.credited).toBe(12); expect(h.state.order.status).toBe("delivered"); expect(h.state.stock).toBe(18);
  });
  it("release restores both ledgers once", async () => {
    await act(store, "allocate", { lineId: "line", batchId: "batch", quantity: 3 });
    const input = { version: h.state.order.version, mutationId: "release-once", allocationId: "allocation-0", reason: "Reservation no longer required" };
    await primaryAction(store, "order", "release", input); await primaryAction(store, "order", "release", input);
    expect(h.state.stock).toBe(30); expect(h.state.batch).toBe(30);
  });
  it("can dispatch only part of an existing reservation without another deduction", async () => {
    await act(store, "allocate", { lineId: "line", batchId: "batch", quantity: 12 });
    await act(store, "dispatch", { shipmentItems: [{ allocationId: "allocation-0", quantity: 5 }] });
    expect(quantities(h.state.order)[0]).toMatchObject({ reserved: 7, dispatched: 5 });
    expect(h.state.stock).toBe(18);
    await act(store, "deliver", { shipmentId: "shipment-0" });
    expect(h.state.credited).toBe(5);
    expect(h.state.order.status).not.toBe("delivered");
  });
  it("cancellation reverses only the unpaid balance, once", async () => {
    h.state.order.paidAmount = 400; h.state.balance = 600;
    await act(store, "allocate", { lineId: "line", batchId: "batch", quantity: 4 });
    await act(store, "cancel", { reason: "Duplicate booking" });
    expect(h.state.stock).toBe(30); expect(h.state.balance).toBe(0);
    await expect(act(store, "cancel", { reason: "Duplicate booking" })).rejects.toMatchObject({ statusCode: 403 });
  });
  it("whole-order cancellation is blocked after any dispatch", async () => {
    await act(store, "allocate", { lineId: "line", batchId: "batch", quantity: 1 });
    await act(store, "dispatch", { allocationIds: ["allocation-0"] });
    await expect(act(store, "cancel", { reason: "Cancel" })).rejects.toMatchObject({ statusCode: 403 });
  });
  it("rejects stale versions before touching stock", async () => {
    await expect(primaryAction(store, "order", "allocate", { version: 99, mutationId: "stale-request", lineId: "line", batchId: "batch", quantity: 1 })).rejects.toMatchObject({ statusCode: 409 });
    expect(h.db.product.updateMany).not.toHaveBeenCalled();
  });
  it("draft retries return the original receipt and reject key reuse", async () => {
    const write = vi.fn(async () => ({ id: "draft" }));
    await orderWriteOnce(rep, "draft-once", "create", { a: 1 }, write);
    expect(await orderWriteOnce(rep, "draft-once", "create", { a: 1 }, write)).toEqual({ id: "draft" });
    expect(write).toHaveBeenCalledTimes(1);
    await expect(orderWriteOnce(rep, "draft-once", "create", { a: 2 }, write)).rejects.toMatchObject({ statusCode: 409 });
  });
});
