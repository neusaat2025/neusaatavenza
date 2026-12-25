/**
 * Regression tests for the access-control gaps in the tracking module.
 *
 * `GET /tracking/daily` returns a rep's entire movement history for a day —
 * every GPS point, every stop, the field-day session and its alerts. It checked
 * only that the rep belonged to the caller's tenant, so **any manager could read
 * any rep's full trail**, including reps on other managers' teams.
 *
 * `GET /tracking/live` auto-scoped a manager to their own territory only when no
 * `territoryId` was supplied. Passing any territory id returned that territory
 * regardless of ownership, and a manager whose user row had no territory fell
 * through to the entire tenant.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { trackingRoutes } from "./tracking.js";

const { prismaMock, redisMock } = vi.hoisted(() => ({
  prismaMock: {
    hrmsIntegration: { findUnique: vi.fn(async () => null) },
    // Read by `managerEffectiveScopeEnabled` (1.3.11). No settings means the
    // inherited-Headquarter scope is off, the default for every company.
    tenant: { findUnique: vi.fn(async () => null) },
    user: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    territory: { findMany: vi.fn() },
    repCurrentLocation: { findMany: vi.fn() },
    repTerritoryAssignment: { findMany: vi.fn() },
    fieldDaySession: { findMany: vi.fn(), findUnique: vi.fn(), count: vi.fn() },
    dailyTrail: { findUnique: vi.fn() },
    visit: { findMany: vi.fn(), groupBy: vi.fn() },
  },
  redisMock: { get: vi.fn(), setex: vi.fn() },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ redis: redisMock }));

/** The signed-in caller for a given test. */
let caller: { tenantId: string; sub: string; role: string };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", () => async (req: any) => { req.user = caller; });
  await app.register(trackingRoutes, { prefix: "/tracking" });
  return app;
}

describe("tracking access control", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    redisMock.get.mockResolvedValue(null);
    redisMock.setex.mockResolvedValue("OK");
    prismaMock.repCurrentLocation.findMany.mockResolvedValue([]);
    prismaMock.fieldDaySession.findMany.mockResolvedValue([]);
    prismaMock.fieldDaySession.count.mockResolvedValue(0);
    prismaMock.visit.groupBy.mockResolvedValue([]);
    prismaMock.visit.findMany.mockResolvedValue([]);
    prismaMock.dailyTrail.findUnique.mockResolvedValue(null);
    prismaMock.fieldDaySession.findUnique.mockResolvedValue(null);
    prismaMock.user.count.mockResolvedValue(0);
    prismaMock.territory.findMany.mockResolvedValue([]);
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
      { isPrimary: true, territory: { id: "t-west", name: "West", city: "Mumbai", latitude: null, longitude: null } },
    ]);
  });

  describe("GET /daily", () => {
    it("refuses a rep who is not on the manager's team", async () => {
      caller = { tenantId: "t1", sub: "mgr-1", role: "manager" };
      // The target rep exists in the tenant …
      prismaMock.user.findFirst.mockResolvedValue({ id: "rep-9", name: "Other", role: "mr" });
      // … but reports to a different manager.
      prismaMock.user.findMany.mockImplementation(async (args: any) => {
        if (args.where.OR) return [{ id: "rep-1" }];
        return args.where.managerId?.in?.includes("mgr-1") ? [{ id: "rep-1" }] : [];
      });

      const app = await buildApp();
      const res = await app.inject({ method: "GET", url: "/tracking/daily?mrId=rep-9" });

      expect(res.statusCode).toBe(403);
      // The trail must not have been read at all.
      expect(prismaMock.fieldDaySession.findUnique).not.toHaveBeenCalled();
      await app.close();
    });

    it("allows a rep who reports to the caller", async () => {
      caller = { tenantId: "t1", sub: "mgr-1", role: "manager" };
      prismaMock.user.findFirst.mockResolvedValue({ id: "rep-1", name: "Asha", role: "mr" });
      prismaMock.user.findMany.mockImplementation(async (args: any) => {
        if (args.where.OR) return [{ id: "rep-1" }];
        return args.where.managerId?.in?.includes("mgr-1") ? [{ id: "rep-1" }] : [];
      });

      const app = await buildApp();
      const res = await app.inject({ method: "GET", url: "/tracking/daily?mrId=rep-1" });

      expect(res.statusCode).toBe(200);
      expect(res.json().mr.id).toBe("rep-1");
      await app.close();
    });

    it("allows an admin any rep in the tenant", async () => {
      caller = { tenantId: "t1", sub: "admin-1", role: "admin" };
      prismaMock.user.findFirst.mockResolvedValue({ id: "rep-9", name: "Other", role: "mr" });

      const app = await buildApp();
      const res = await app.inject({ method: "GET", url: "/tracking/daily?mrId=rep-9" });

      expect(res.statusCode).toBe(200);
      // An admin is unrestricted, so the team lookup is never needed.
      expect(prismaMock.user.findMany).not.toHaveBeenCalled();
      await app.close();
    });
  });

  describe("GET /live", () => {
    it("rejects a territory the manager does not own", async () => {
      caller = { tenantId: "t1", sub: "mgr-1", role: "manager" };
      prismaMock.user.findMany.mockResolvedValue([{ id: "rep-1" }]);
      prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
        { isPrimary: true, territory: { id: "t-west", name: "West", city: "Mumbai", latitude: null, longitude: null } },
      ]);

      const app = await buildApp();
      const res = await app.inject({ method: "GET", url: "/tracking/live?territoryId=other" });

      // Intersection of {rep-1} and {rep-8, rep-9} is empty — nothing to show,
      // rather than the other team's positions.
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe("territory_not_authorized");
      expect(prismaMock.repCurrentLocation.findMany).not.toHaveBeenCalled();
      await app.close();
    });

    it("narrows within the caller's own reps when the territory overlaps", async () => {
      caller = { tenantId: "t1", sub: "mgr-1", role: "manager" };
      prismaMock.user.findMany.mockImplementation(async (args: any) => {
        if (args.where.OR) return [{ id: "rep-2" }];
        if (args.where.role?.in?.includes("mr")) {
          return [{ id: "rep-2", name: "Rep Two", role: "mr", territory: null }];
        }
        return args.where.managerId?.in?.includes("mgr-1") ? [{ id: "rep-1" }, { id: "rep-2" }] : [];
      });
      prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
        { isPrimary: true, territory: { id: "t-west", name: "West", city: "Mumbai", latitude: null, longitude: null } },
      ]);

      const app = await buildApp();
      await app.inject({ method: "GET", url: "/tracking/live?territoryId=t-west" });

      const where = prismaMock.repCurrentLocation.findMany.mock.calls[0]![0].where;
      expect(where.mrId).toEqual({ in: ["rep-2"] });
      await app.close();
    });

    it("a manager with no reports sees nobody, not the whole tenant", async () => {
      // Previously `repIdFilter` stayed undefined here, which meant "no filter".
      caller = { tenantId: "t1", sub: "mgr-1", role: "manager" };
      prismaMock.user.findMany.mockResolvedValue([]);

      const app = await buildApp();
      const res = await app.inject({ method: "GET", url: "/tracking/live" });

      expect(res.json().reps).toEqual([]);
      expect(prismaMock.repCurrentLocation.findMany).not.toHaveBeenCalled();
      await app.close();
    });

    it("an admin sees active MRs and managers across the tenant", async () => {
      caller = { tenantId: "t1", sub: "admin-1", role: "admin" };
      prismaMock.user.findMany.mockResolvedValue([
        { id: "rep-1", name: "Rep One", role: "mr", territory: null },
        { id: "mgr-2", name: "Field Manager", role: "manager", territory: null },
      ]);

      const app = await buildApp();
      await app.inject({ method: "GET", url: "/tracking/live" });

      const where = prismaMock.repCurrentLocation.findMany.mock.calls[0]![0].where;
      expect(where.mrId).toEqual({ in: ["rep-1", "mgr-2"] });
      expect(prismaMock.user.findMany.mock.calls[0]![0].where.role)
        .toEqual({ in: ["mr", "manager"] });
      await app.close();
    });

    it("a manager sees descendant managers and reps, but not self, ancestors, peers, or other branches", async () => {
      caller = { tenantId: "t1", sub: "mgr-1", role: "manager" };
      prismaMock.user.findMany.mockImplementation(async (args: any) => {
        if (args.where.role?.in) {
          // The final population query receives only the IDs returned by the
          // reporting-tree walk. Returning exactly those makes this assertion
          // fail if self/peer/ancestor IDs leak into the scope.
          return (args.where.id?.in ?? []).map((id: string) => ({
            id,
            name: id,
            role: id.startsWith("mgr-") ? "manager" : "mr",
            territory: null,
          }));
        }
        // `operationalVisibleRepScope` intersects the reporting descendants
        // with the manager's Headquarter scope before the final population
        // query. All descendants in this fixture belong to that Headquarter.
        if (args.where.OR) {
          return (args.where.id?.in ?? []).map((id: string) => ({ id }));
        }
        const frontier: string[] = args.where.managerId?.in ?? [];
        if (frontier.includes("mgr-1")) return [{ id: "mgr-child" }, { id: "rep-direct" }];
        if (frontier.includes("mgr-child")) return [{ id: "rep-nested" }];
        return [];
      });

      const app = await buildApp();
      const response = await app.inject({ method: "GET", url: "/tracking/live" });

      expect(response.json().reps.map((rep: any) => rep.mrId).sort())
        .toEqual(["mgr-child", "rep-direct", "rep-nested"]);
      const finalIds = prismaMock.user.findMany.mock.calls
        .find(([args]: any[]) => args.where.role?.in)?.[0].where.id.in;
      expect(finalIds).not.toContain("mgr-1");
      expect(finalIds).not.toContain("mgr-parent");
      expect(finalIds).not.toContain("mgr-peer");
      await app.close();
    });
  });

  describe("GET /summary", () => {
    it("counts only the caller's own reps", async () => {
      caller = { tenantId: "t1", sub: "mgr-1", role: "manager" };
      prismaMock.user.findMany.mockImplementation(async (args: any) => {
        if (args.where.OR) return [{ id: "rep-1" }];
        if (args.where.role?.in?.includes("mr")) return [{ id: "rep-1" }];
        return args.where.managerId?.in?.includes("mgr-1") ? [{ id: "rep-1" }] : [];
      });

      const app = await buildApp();
      const response = await app.inject({ method: "GET", url: "/tracking/summary" });

      const locWhere = prismaMock.repCurrentLocation.findMany.mock.calls[0]![0].where;
      expect(locWhere.mrId).toEqual({ in: ["rep-1"] });
      // `totalMrs` must describe the same population as the presence counts.
      expect(response.json()).toMatchObject({ totalMrs: 1, online: 0, away: 0, offline: 1 });
      expect(prismaMock.user.count).not.toHaveBeenCalled();
      await app.close();
    });

    it("assigns every active scoped rep to exactly one presence bucket", async () => {
      caller = { tenantId: "t1", sub: "admin-1", role: "admin" };
      prismaMock.user.findMany.mockResolvedValue([
        { id: "online" }, { id: "away" }, { id: "offline" }, { id: "never-seen" },
      ]);
      prismaMock.repCurrentLocation.findMany.mockResolvedValue([
        { mrId: "online", lastSeen: new Date(Date.now() - 60_000) },
        { mrId: "away", lastSeen: new Date(Date.now() - 10 * 60_000) },
        { mrId: "offline", lastSeen: new Date(Date.now() - 31 * 60_000) },
      ]);

      const app = await buildApp();
      const response = await app.inject({ method: "GET", url: "/tracking/summary" });

      expect(response.json()).toMatchObject({ totalMrs: 4, online: 1, away: 1, offline: 2 });
      await app.close();
    });
  });
});
