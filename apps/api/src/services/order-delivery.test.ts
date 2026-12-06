import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({
  pool: vi.fn(), push: vi.fn(), event: vi.fn(), history: vi.fn(),
  db: { $transaction: vi.fn(), $queryRaw: vi.fn(), $executeRaw: vi.fn(), order: { findMany: vi.fn(), findFirst: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() }, orderWorkflowEvent: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), upsert: vi.fn() }, user: { findFirst: vi.fn() }, alert: { upsert: vi.fn() } },
}));
vi.mock("../db.js", () => ({ prisma: h.db }));
vi.mock("./inventory-custody.service.js", () => ({ custodianIds: h.pool }));
vi.mock("./push.service.js", () => ({ sendPushToUser: h.push }));
vi.mock("./order-workflow.service.js", () => ({ orderAdmins: vi.fn(async () => ["admin"]), primaryEvent: h.event, primaryHistory: h.history, workflowInclude: {} }));
vi.mock("./client-change-delivery.service.js", () => ({ clientEventDeliveryUpdate: (result: any) => ({ deliveredAt: result.sent ? new Date() : null, attempts: { increment: 1 } }) }));
import { processOrderEvents } from "./order-delivery.service.js";
const now = new Date("2026-09-19T03:30:00Z"); // 09:00 India
let order: any, event: any;
beforeEach(() => {
  vi.clearAllMocks();
  order = { id: "o1", tenantId: "t1", workflowVersion: 2, status: "confirmed", approvalStatus: "approved", currentApproverId: null, repId: "rep", resolutionReason: null, version: 2, updatedAt: new Date("2026-09-17T00:00:00Z"), tenant: { settings: {} } };
  event = { id: "e1", eventKey: "o1:2:approved:store", orderId: "o1", tenantId: "t1", userId: "store", actionable: true, title: "Order approved", body: "Apex · ABC123", attempts: 0 };
  h.db.$transaction.mockImplementation(async fn => fn(h.db));
  h.db.$queryRaw.mockResolvedValue([{ locked: true }]);
  h.db.order.findMany.mockResolvedValue([]);
  h.db.order.findFirst.mockImplementation(async () => order);
  h.db.order.findUniqueOrThrow.mockImplementation(async () => order);
  h.db.order.update.mockImplementation(async ({ data }) => (order = { ...order, ...data }));
  h.db.orderWorkflowEvent.findMany.mockImplementation(async () => [event]);
  h.db.orderWorkflowEvent.findUnique.mockImplementation(async () => event);
  h.db.user.findFirst.mockImplementation(async ({ where }) => ({ id: where.id, role: "mr" }));
  h.pool.mockResolvedValue(["store"]);
  h.push.mockResolvedValue({ sent: 1 });
});
describe("durable order notifications", () => {
  it("uses the same event identity for inbox and FCM", async () => {
    await processOrderEvents(now);
    expect(h.db.alert.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "e1" } }));
    expect(h.push).toHaveBeenCalledWith(expect.objectContaining({ userId: "store", eventId: "e1", route: "/order-fulfilment?view=fulfilment&order=o1" }));
  });
  it("revokes store recipients immediately after department removal", async () => {
    h.pool.mockResolvedValue([]);
    await processOrderEvents(now);
    expect(h.push).not.toHaveBeenCalled();
  });
  it("does not turn department membership into approval authority", async () => {
    order.approvalStatus = "pending"; order.currentApproverId = "manager";
    await processOrderEvents(now);
    expect(h.push).not.toHaveBeenCalled();
  });
  it("does not resend a delivered event", async () => {
    event.deliveredAt = now;
    await processOrderEvents(now);
    expect(h.push).not.toHaveBeenCalled();
  });
  it("keeps a failed push retryable without duplicating inbox identity", async () => {
    h.push.mockResolvedValue({ sent: 0 });
    await processOrderEvents(now); await processOrderEvents(now);
    expect(h.db.orderWorkflowEvent.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ deliveredAt: null }) }));
    expect(h.db.alert.upsert.mock.calls.map(([call]) => call.where.id)).toEqual(["e1", "e1"]);
  });
  it("schedules daily stale-work digests at 09:00 with a recipient/day key", async () => {
    h.db.order.findMany.mockResolvedValue([order]); h.db.orderWorkflowEvent.findMany.mockResolvedValue([]);
    await processOrderEvents(new Date("2026-09-19T03:29:00Z"));
    expect(h.db.orderWorkflowEvent.upsert).not.toHaveBeenCalled();
    await processOrderEvents(now); await processOrderEvents(now);
    expect(h.db.orderWorkflowEvent.upsert.mock.calls.map(([call]) => call.where.eventKey)).toEqual(["order-digest:t1:store:2026-09-19", "order-digest:t1:store:2026-09-19"]);
  });
  it("suppresses a reminder when its queue has cleared", async () => {
    event.eventKey = "order-digest:t1:store:2026-09-19";
    await processOrderEvents(now);
    expect(h.push).not.toHaveBeenCalled();
    expect(h.db.orderWorkflowEvent.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ lastError: "Queue cleared" }) }));
  });
  it("raises one missing-store incident then announces recovery", async () => {
    h.db.order.findMany.mockImplementation(async () => [order]); h.db.orderWorkflowEvent.findMany.mockResolvedValue([]);
    h.pool.mockResolvedValue([]);
    await processOrderEvents(now); await processOrderEvents(now);
    expect(h.history).toHaveBeenCalledTimes(1);
    h.pool.mockResolvedValue(["store"]);
    await processOrderEvents(now);
    expect(order.resolutionReason).toBeNull();
    expect(h.event).toHaveBeenCalledWith(h.db, expect.anything(), "warehouse_available", ["rep", "store"]);
  });
});
