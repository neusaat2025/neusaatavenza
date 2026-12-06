// The home "Today's approved plan" and "on duty" figures are keyed on the
// Indian calendar date, like field-day sessions (`workDateFor`). The dashboard
// used the server's local midnight and then took its UTC date, so on a server
// in IST (or on a UTC server before 05:30 IST) it read yesterday's plan and the
// rep's approved stops for today showed as 0.
import Fastify from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { planMock, sessionCount } = vi.hoisted(() => ({ planMock: vi.fn(), sessionCount: vi.fn() }));

// Every Prisma call answers with an empty result unless overridden below.
const model = (name: string) =>
  new Proxy({}, { get: (_t, op: string) =>
    name === "fieldDaySession" && op === "count" ? sessionCount
      : name === "user" && op === "findMany" ? vi.fn(async () => [{ id: "rep-1" }])
      : vi.fn(async () => (op.startsWith("findMany") || op === "groupBy" ? [] : op === "count" ? 0 : op === "aggregate" ? { _sum: {} } : null)) });
const prismaMock = new Proxy({}, { get: (_t, name: string) =>
  name === "$transaction" ? (fn: (tx: unknown) => unknown) => fn({})
    : name === "$queryRaw" ? vi.fn(async () => [])
    : model(name) });

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ redis: { get: vi.fn(async () => null), setex: vi.fn(async () => "OK") } }));
vi.mock("../lib/access-control.js", () => ({ visibleRepIds: vi.fn(async () => ["rep-1"]), repScopeWhere: vi.fn(async () => ({})) }));
vi.mock("../services/payroll/approved-workday-plan.js", () => ({ approvedWorkdayPlan: planMock }));

const { dashboardRoutes } = await import("./dashboard.js");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // 00:30 on 6 Dec in India is still 5 Dec in UTC.
  vi.setSystemTime(new Date("2026-12-05T19:00:00.000Z"));
  planMock.mockReset().mockResolvedValue({ eligible: false, reason: "approved_workday_required", planId: null });
  sessionCount.mockReset().mockResolvedValue(0);
});
afterEach(() => vi.useRealTimers());

it("reads today's approved plan and on-duty sessions for the Indian date", async () => {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = { tenantId: "t1", sub: "rep-1", role: "mr" }; });
  await app.register(dashboardRoutes, { prefix: "/dashboard" });
  const res = await app.inject({ method: "GET", url: "/dashboard/summary" });
  expect(res.statusCode, res.body).toBe(200);
  expect(planMock).toHaveBeenCalled();
  expect((planMock.mock.calls[0]![3] as Date).toISOString()).toBe("2026-12-06T00:00:00.000Z");
  expect(sessionCount.mock.calls[0]![0].where.workDate.toISOString()).toBe("2026-12-06T00:00:00.000Z");
});
