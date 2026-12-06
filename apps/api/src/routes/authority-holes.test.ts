// Five places where holding a role stood in for holding the relationship.
//
// Each of these passed `requireRole(["manager", ...])` and then did nothing
// further, so any manager in the tenant could act on any rep — or, in one case,
// on any tenant. They are grouped here because they are the same mistake five
// times, and because the guarantee in every one of them is invisible from the
// response: what matters is the `where` that reaches the database.
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, accessMock, targetMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findMany: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn() },
    doctor: { findMany: vi.fn() },
    announcement: { findFirst: vi.fn(), update: vi.fn(), delete: vi.fn() },
    unlockRequest: { findUnique: vi.fn(), update: vi.fn() },
    visit: { findMany: vi.fn(), count: vi.fn() },
    visitIntegrity: { findMany: vi.fn(), count: vi.fn() },
  },
  accessMock: {
    visibleRepIds: vi.fn(),
    assertRepVisible: vi.fn(),
    isTenantAdmin: vi.fn().mockReturnValue(false),
  },
  targetMock: { TargetService: { upsertTarget: vi.fn(), getMyTarget: vi.fn() } },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn() }));
vi.mock("../lib/access-control.js", () => accessMock);
vi.mock("../services/target.service.js", () => targetMock);

let caller: { tenantId: string; sub: string; role: string };

async function app(routes: unknown, prefix: string) {
  const a = Fastify();
  a.decorate("authenticate", async (req: any) => { req.user = caller; });
  a.decorate("requireRole", (roles: string[]) => async (req: any, reply: any) => { req.user = caller; if (!roles.includes(caller.role)) return reply.code(403).send({error:'Forbidden'}); });
  a.decorate("requirePermission", ((_m: string) => async (req: any) => {
    req.user = caller;
  }) as never);
  await a.register(routes as never, { prefix });
  return a;
}

beforeEach(() => {
  vi.clearAllMocks();
  caller = { tenantId: "t1", sub: "mgr-1", role: "manager" };
  accessMock.visibleRepIds.mockResolvedValue(["rep-1", "rep-2"]);
  accessMock.assertRepVisible.mockResolvedValue(true);
  prismaMock.user.findMany.mockResolvedValue([]);
  prismaMock.user.findFirst.mockResolvedValue({ id: "rep-9" });
  prismaMock.doctor.findMany.mockResolvedValue([]);
  targetMock.TargetService.upsertTarget.mockResolvedValue({ id: "t" });
});

describe("setting a rep's targets", () => {
  const body = {
    mrId: "rep-9", month: "2026-09",
    visitTarget: 10, tierATarget: 2, dcrTarget: 10, expenseBudget: 5000,
  };

  it("refuses a rep who does not report to the caller", async () => {
    // `mrId` came straight from the body with nothing checking it, three lines
    // below a `GET /team` that scoped correctly. Targets drive incentives and
    // appraisal, so this is somebody's pay.
    accessMock.assertRepVisible.mockResolvedValue(false);
    const { targetRoutes } = await import("./targets.js");
    const a = await app(targetRoutes, "/targets");

    const res = await a.inject({ method: "POST", url: "/targets", payload: body });

    expect(res.statusCode).toBe(403);
    expect(targetMock.TargetService.upsertTarget).not.toHaveBeenCalled();
  });

  it("allows it for a rep who does", async () => {
    const { targetRoutes } = await import("./targets.js");
    const a = await app(targetRoutes, "/targets");

    const res = await a.inject({ method: "POST", url: "/targets", payload: body });

    expect(res.statusCode).toBe(200);
  });

  it("refuses an inactive rep even for a tenant administrator", async () => {
    caller = { tenantId: "t1", sub: "admin-1", role: "admin" };
    prismaMock.user.findFirst.mockResolvedValue(null);
    const { targetRoutes } = await import("./targets.js");
    const a = await app(targetRoutes, "/targets");

    const res = await a.inject({ method: "POST", url: "/targets", payload: body });

    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe("active_rep_not_found");
    expect(targetMock.TargetService.upsertTarget).not.toHaveBeenCalled();
  });
});

describe("the team status board", () => {
  it("shows the caller's own reps, not the whole company", async () => {
    // This loaded every rep in the tenant regardless of who asked: names,
    // today's call counts, last known position. The sibling route on the same
    // controller had been scoped since it was written.
    const { teamRoutes } = await import("./team.js");
    const a = await app(teamRoutes, "/team");

    await a.inject({ method: "GET", url: "/team/status" });

    const where = prismaMock.user.findMany.mock.calls[0]![0].where;
    expect(where.id).toEqual({ in: ["rep-1", "rep-2"] });
    expect(where.accountStatus).toBe("ACTIVE");
    // `role: "mr"` would re-widen it to the whole tenant.
    expect(where.role).toBeUndefined();
  });

  it("leaves an admin seeing everybody", async () => {
    accessMock.visibleRepIds.mockResolvedValue(null);
    const { teamRoutes } = await import("./team.js");
    const a = await app(teamRoutes, "/team");

    await a.inject({ method: "GET", url: "/team/status" });

    const where = prismaMock.user.findMany.mock.calls[0]![0].where;
    expect(where.id).toBeUndefined();
    expect(where.role).toBe("mr");
    expect(where.accountStatus).toBe("ACTIVE");
  });

  it("narrows coverage gaps to doctors the caller's reps visit", async () => {
    const { teamRoutes } = await import("./team.js");
    const a = await app(teamRoutes, "/team");

    await a.inject({ method: "GET", url: "/team/coverage-gaps" });

    const where = prismaMock.doctor.findMany.mock.calls[0]![0].where;
    expect(where.visits.some.repId).toEqual({ in: ["rep-1", "rep-2"] });
  });
});

describe("changing an announcement", () => {
  const notice = { id: "a1", tenantId: "t1", createdBy: "mgr-7", title: "x", body: "y" };

  it("refuses a manager who did not publish it", async () => {
    // Any manager could rewrite or delete any other manager's notice, including
    // an admin's -- which is how a company-wide notice quietly changes meaning.
    prismaMock.announcement.findFirst.mockResolvedValue(notice);
    const { announcementRoutes } = await import("./announcements.js");
    const a = await app(announcementRoutes, "/announcements");

    const res = await a.inject({
      method: "PATCH", url: "/announcements/a1", payload: { title: "changed" },
    });

    expect(res.statusCode).toBe(403);
    expect(prismaMock.announcement.update).not.toHaveBeenCalled();
  });

  it("preserves historical manager posts but no longer lets managers edit them", async () => {
    prismaMock.announcement.findFirst.mockResolvedValue({ ...notice, createdBy: "mgr-1" });
    prismaMock.announcement.update.mockResolvedValue({ ...notice, createdBy: "mgr-1" });
    const { announcementRoutes } = await import("./announcements.js");
    const a = await app(announcementRoutes, "/announcements");

    const res = await a.inject({
      method: "PATCH", url: "/announcements/a1", payload: { title: "changed" },
    });

    expect(res.statusCode).toBe(403);
    expect(prismaMock.announcement.update).not.toHaveBeenCalled();
  });
});

describe("the fraud console", () => {
  it("keeps a super_admin inside their own tenant", async () => {
    // `scope: "all"` made the callers omit the tenant clause entirely -- a
    // cross-tenant read of every flagged visit and integrity case in the
    // database. `super_admin` is a role *within* a tenant here; every model is
    // tenant-scoped with a cascade on Tenant, and nothing else in the app
    // crosses that line.
    caller = { tenantId: "t1", sub: "root", role: "super_admin" };
    prismaMock.visitIntegrity.findMany.mockResolvedValue([]);
    prismaMock.visitIntegrity.count.mockResolvedValue(0);
    const { fraudRoutes } = await import("./fraud.js");
    const a = await app(fraudRoutes, "/fraud");

    await a.inject({ method: "GET", url: "/fraud/visits" });

    const where = prismaMock.visitIntegrity.findMany.mock.calls[0]![0].where;
    expect(where.tenantId).toBe("t1");
  });
});
