import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The route only needs the queue; prisma and rbac are pulled in by the module
// but not exercised by these cases.
const { queueMock } = vi.hoisted(() => ({
  queueMock: { add: vi.fn() },
}));

vi.mock("../queues.js", () => ({
  notificationsQueue: queueMock,
  aiInsightsQueue: { add: vi.fn() },
  auditQueue: { add: vi.fn() },
  reportsQueue: { add: vi.fn() },
  visitPredictionQueue: { add: vi.fn() },
  churnPredictionQueue: { add: vi.fn() },
  coachingQueue: { add: vi.fn() },
  deadLetterQueue: { add: vi.fn() },
  redisConnection: {},
}));

vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("./rbac.js", () => ({
  resolveEffectivePermissions: vi.fn(async () => ({})),
}));

const { mobileRoutes } = await import("./mobile.js");

describe("POST /mobile/reminders", () => {
  beforeEach(() => vi.clearAllMocks());

  async function buildApp() {
    const app = Fastify();
    app.decorate("authenticate", async (req: any) => {
      req.user = { tenantId: "tenant-1", sub: "rep-1", role: "mr" };
    });
    app.decorate("requireRole", () => async (req: any) => {
      req.user = { tenantId: "tenant-1", sub: "rep-1", role: "mr" };
    });
    await app.register(mobileRoutes, { prefix: "/mobile" });
    return app;
  }

  it("enqueues a delayed job matching fireAt", async () => {
    const app = await buildApp();
    const fireAt = new Date(Date.now() + 60_000).toISOString();

    const res = await app.inject({
      method: "POST",
      url: "/mobile/reminders",
      payload: { title: "Visit Dr Rao", body: "Clinic closes at 6pm", fireAt },
    });

    expect(res.statusCode).toBe(202);
    expect(queueMock.add).toHaveBeenCalledTimes(1);
    const [name, data, opts] = queueMock.add.mock.calls[0]!;
    expect(name).toBe("user_reminder");
    expect(data).toMatchObject({ tenantId: "tenant-1", userId: "rep-1", title: "Visit Dr Rao" });
    // Allow for the milliseconds spent building the request.
    expect(opts.delay).toBeGreaterThan(55_000);
    expect(opts.delay).toBeLessThanOrEqual(60_000);
  });

  it("fires immediately when fireAt has already passed", async () => {
    // The device may have been offline when the reminder was due; dropping it
    // would lose the reminder entirely.
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/mobile/reminders",
      payload: {
        title: "Overdue",
        body: "Missed while offline",
        fireAt: new Date(Date.now() - 60_000).toISOString(),
      },
    });

    expect(res.statusCode).toBe(202);
    expect(queueMock.add.mock.calls[0]![2].delay).toBe(0);
  });

  it("rejects a fireAt beyond the 90 day cap", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/mobile/reminders",
      payload: {
        title: "Far future",
        body: "Almost certainly a client bug",
        fireAt: new Date(Date.now() + 200 * 24 * 3600 * 1000).toISOString(),
      },
    });

    expect(res.statusCode).toBe(400);
    expect(queueMock.add).not.toHaveBeenCalled();
  });

  it("rejects a malformed body", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/mobile/reminders",
      payload: { title: "", body: "no title", fireAt: "not-a-date" },
    });

    expect(res.statusCode).toBe(400);
    expect(queueMock.add).not.toHaveBeenCalled();
  });
});
