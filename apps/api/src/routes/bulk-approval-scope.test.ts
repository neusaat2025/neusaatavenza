// The bulk routes, which had no authorisation at all.
//
// `PATCH /dcr/bulk-approve` and `/dcr/bulk-reject` filtered on `tenantId` alone.
// Not a scope check, not a self-approval check — nothing. Any manager could
// decide up to two hundred arbitrary report ids belonging to any rep in the
// tenant, in one call. The single-DCR routes were corrected for exactly this
// and the bulk pair was missed, which is the more dangerous half.
//
// `/expenses/bulk-approve` and `/bulk-reject` had `repId: { not: sub }` and
// nothing else, so a manager could clear any other rep's claims by id.
//
// These assert what reaches the database, because that is where the guarantee
// lives: a `where` that omits the holder is the whole bug, and it is invisible
// from the response.
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    rbacPermission: { findMany: vi.fn(async () => []) },
    // Read by the warehouse-staff check (1.2.38). No row means no custody
    // departments are configured; a missing table would make it fail closed.
    hrmsIntegration: { findUnique: vi.fn(async () => null) },
    // `resolveUserAccess` also grants entry from assigned orders and stock
    // requests; this admin has none.
    order: { findFirst: vi.fn(async () => null) },
    stockRequest: { findFirst: vi.fn(async () => null) },
    dcr: { updateMany: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    dcrRevision: { updateMany: vi.fn() },
    expense: {
      updateMany: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(),
      update: vi.fn(), count: vi.fn(),
    },
    allowanceRate: { findMany: vi.fn() },
    approvalStep: { create: vi.fn() },
    // Plan entitlements (Avenza) read the company row; none means no plan
    // restrictions, so every module counts as switched on.
    tenant: { findUnique: vi.fn(async () => null) },
    // Custom HR role grants (Avenza); this caller holds none.
    tenantRolePermission: { findMany: vi.fn(async () => []) },
    // `count` is the warehouse check's "staff chosen by hand" lookup; none here.
    user: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn(async () => 0) },
    $transaction: vi.fn(),
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn(), notificationsQueue: { add: vi.fn() } }));
vi.mock("../services/dcr-day.service.js", () => ({ buildDcrDay: vi.fn() }));
vi.mock("./notifications.js", () => ({ appendNotification: vi.fn() }));
vi.mock("../services/sample-stock.service.js", () => ({
  reverseDayIssues: vi.fn(), reapplyDayIssues: vi.fn(),
  resolveTerritoryForRep: vi.fn(), notifySampleShortfall: vi.fn(),
}));
vi.mock("../lib/access-control.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  assertRepVisible: vi.fn().mockResolvedValue(true),
  repScopeWhere: vi.fn().mockResolvedValue({ ok: true, where: {} }),
}));

const { dcrRoutes } = await import("./dcr.js");
const { expenseRoutes } = await import("./expenses.js");

let caller: { tenantId: string; sub: string; role: string };

async function build(which: "dcr" | "expenses") {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", () => async (req: any) => { req.user = caller; });
  app.decorate("requirePermission", ((_m: string, _l?: string) => async (req: any) => {
    req.user = caller;
  }) as never);
  await app.register(which === "dcr" ? dcrRoutes : expenseRoutes, { prefix: `/${which}` });
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
  caller = { tenantId: "t1", sub: "mgr-1", role: "manager" };
  prismaMock.user.findFirst.mockResolvedValue({ role: 'manager', accountStatus: 'ACTIVE', complianceStatus: 'CLEAR', hrmsEmployeeId: null });
  prismaMock.user.findMany.mockResolvedValue([]);
  prismaMock.dcr.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.dcr.findMany.mockImplementation(async ({ where }: any) => where.id.in.map((id: string) => ({ id, repId: 'rep', currentApproverId: 'mgr-1', revision: 1, workflowVersion: 0 })));
  prismaMock.dcr.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.dcrRevision.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock));
  prismaMock.expense.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.expense.findMany.mockResolvedValue([]);
  prismaMock.approvalStep.create.mockResolvedValue({});
});

describe("bulk DCR decisions", () => {
  for (const action of ["approve", "reject"] as const) {
    it(`only touches reports waiting on the caller when bulk-${action}ing`, async () => {
      const app = await build("dcr");

      await app.inject({
        method: "PATCH",
        url: `/dcr/bulk-${action}`,
        payload: { dcrIds: ["d1", "d2", "d3"] },
      });

      const where = prismaMock.dcr.findMany.mock.calls[0]![0].where;
      // Without this a manager decides two hundred arbitrary ids in one call.
      expect(where.OR).toEqual([{ currentApproverId: 'mgr-1' }, { repId: { in: [] } }]);
      expect(where.tenantId).toBe("t1");
    });

    it(`never lets somebody bulk-${action} their own report`, async () => {
      const app = await build("dcr");

      await app.inject({
        method: "PATCH",
        url: `/dcr/bulk-${action}`,
        payload: { dcrIds: ["d1"] },
      });

      const where = prismaMock.dcr.findMany.mock.calls[0]![0].where;
      expect(where.repId).toEqual({ not: "mgr-1" });
    });

    it(`does not let an admin bypass assignment with bulk-${action}`, async () => {
      caller = { tenantId: "t1", sub: "admin-1", role: "admin" };
      const app = await build("dcr");

      const response = await app.inject({
        method: "PATCH",
        url: `/dcr/bulk-${action}`,
        payload: { dcrIds: ["d1"] },
      });

      expect(response.statusCode).toBe(403);
      expect(prismaMock.dcr.updateMany).not.toHaveBeenCalled();
    });
  }

  it("stops the reports waiting on anybody once decided", async () => {
    const app = await build("dcr");

    await app.inject({
      method: "PATCH",
      url: "/dcr/bulk-approve",
      payload: { dcrIds: ["d1"] },
    });

    expect(prismaMock.dcr.updateMany.mock.calls[0]![0].data.currentApproverId).toBeNull();
  });
});

describe("bulk expense approval", () => {
  it("only selects claims waiting on the caller", async () => {
    const app = await build("expenses");

    await app.inject({
      method: "PATCH",
      url: "/expenses/bulk-approve",
      payload: { ids: ["e1", "e2"] },
    });

    const where = prismaMock.expense.findMany.mock.calls[0]![0].where;
    expect(where.currentApproverId).toBe("mgr-1");
    // The one check that already existed, kept.
    expect(where.repId).toEqual({ not: "mgr-1" });
  });

  it("leaves an admin unrestricted", async () => {
    caller = { tenantId: "t1", sub: "admin-1", role: "admin" };
    const app = await build("expenses");

    await app.inject({
      method: "PATCH",
      url: "/expenses/bulk-approve",
      payload: { ids: ["e1"] },
    });

    const where = prismaMock.expense.findMany.mock.calls[0]![0].where;
    expect(where.currentApproverId).toBeUndefined();
    expect(where.repId).toEqual({ not: "admin-1" });
  });
});
