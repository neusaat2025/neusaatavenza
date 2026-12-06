/**
 * Tour plan events reach their recipients every time.
 *
 * Each recipient used to be skipped while they had *any* unread alert of the
 * same type for the plan — and alerts were never marked read when a single
 * notification was opened — so a revision request, and the decisions after
 * it, were silently dropped.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, append } = vi.hoisted(() => ({
  db: {
    tourPlan: { findUnique: vi.fn() },
    alert: { findFirst: vi.fn(), create: vi.fn() },
    notification: { findFirst: vi.fn() },
    user: { findMany: vi.fn() },
  } as Record<string, any>,
  append: vi.fn(),
}));
vi.mock("bullmq", () => ({ Worker: vi.fn() }));
vi.mock("node-cron", () => ({ default: { schedule: vi.fn() } }));
vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("../queues.js", () => ({ redis: {}, redisConnection: {}, notificationsQueue: { add: vi.fn() } }));
vi.mock("../routes/notifications.js", () => ({ appendNotification: append }));
vi.mock("../services/client-change-delivery.service.js", () => ({ deliverClientChangeEvents: vi.fn(), reconcileClientApprovals: vi.fn() }));
vi.mock("../services/stock-request-delivery.service.js", () => ({ processStockRequestEvents: vi.fn() }));
vi.mock("../services/order-delivery.service.js", () => ({ processOrderEvents: vi.fn() }));
vi.mock("../services/inventory-custody.service.js", () => ({ custodianIds: vi.fn() }));
vi.mock("../services/payroll/notifications.js", () => ({ deliverPayrollNotifications: vi.fn() }));
vi.mock("../services/email.service.js", () => ({ EmailService: vi.fn() }));
vi.mock("../services/inventory-notifications.service.js", () => ({ deliverInventoryNotice: vi.fn(), processInventoryExpiry: vi.fn() }));
vi.mock("../services/inventory-batches.service.js", () => ({ usableExpiryFloor: vi.fn() }));
vi.mock("../services/notification-inbox.service.js", () => ({ deliverCanonicalNotifications: vi.fn() }));
vi.mock("../services/notification-recipients.service.js", () => ({
  resolveNotificationRecipients: vi.fn(async ({ explicitUserIds }: any) => (explicitUserIds ?? []).filter(Boolean)),
}));

const { handleTourPlanEvent } = await import("./notifications.worker.js");

const plan = {
  id: "plan-1", tenantId: "t1", repId: "rep-1", month: "2026-10", currentApproverId: "mgr-1",
  version: 2, approvedRevision: 1, approverComment: "Looks fine", updatedAt: new Date("2026-10-03T05:00:00Z"),
  rep: { name: "Arun", managerId: "mgr-1", territory: { id: "ter-1", name: "Salem" } },
};
const delivered = new Set<string>();

beforeEach(() => {
  vi.clearAllMocks();
  delivered.clear();
  db.tourPlan.findUnique.mockResolvedValue(plan);
  // The old de-duplication would find this unread alert and skip the recipient.
  db.alert.findFirst.mockResolvedValue({ id: "old-unread-alert" });
  db.alert.create.mockImplementation(async ({ data }: any) => ({ id: `alert-${data.type}`, ...data }));
  append.mockImplementation(async (row: any) => { delivered.add(`${row.userId}|${row.dedupeKey}`); return row; });
  db.notification.findFirst.mockImplementation(async ({ where }: any) =>
    delivered.has(`${where.userId}|${where.dedupeKey}`) ? { id: "n" } : null);
});

describe("tour plan notifications", () => {
  it("delivers a revision request even when the manager has an older unread alert for the plan", async () => {
    await handleTourPlanEvent("tour_plan_revision_requested", { tourPlanId: "plan-1", comment: "Need to swap two days" }, "job-1");
    expect(append).toHaveBeenCalledWith(expect.objectContaining({
      userId: "mgr-1", type: "tour_plan.revision_requested", title: "Revision request on approved plan", pushRequired: true,
    }));
  });

  it("delivers each decision on the same plan, but a retried job only once", async () => {
    await handleTourPlanEvent("tour_plan_decision", { tourPlanId: "plan-1", decision: "revision_granted" }, "job-2");
    await handleTourPlanEvent("tour_plan_decision", { tourPlanId: "plan-1", decision: "approved" }, "job-3");
    await handleTourPlanEvent("tour_plan_decision", { tourPlanId: "plan-1", decision: "approved" }, "job-3");
    const titles = append.mock.calls.map((c: any[]) => c[0].title);
    expect(titles).toEqual(["Tour plan revision granted", "Tour plan approved"]);
  });

  it("labels a resubmitted plan as revised", async () => {
    await handleTourPlanEvent("tour_plan_submitted", { tourPlanId: "plan-1" }, "job-4");
    expect(append).toHaveBeenCalledWith(expect.objectContaining({ userId: "mgr-1", title: "Revised tour plan awaiting approval" }));
  });
});
