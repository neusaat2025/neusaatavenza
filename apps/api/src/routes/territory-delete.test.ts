// Deleting a territory, and refusing to do it quietly.
//
// There was no DELETE route at all — a territory created by mistake stayed
// forever. Adding one is not just a matter of calling `delete`: the schema
// detaches things on its own and says nothing.
//
//   RepTerritoryAssignment.territoryId  onDelete: Cascade   → rows vanish
//   User.territoryId          optional → Prisma SetNull     → reps unassigned
//   TourPlanDay.territoryId   optional → Prisma SetNull     → plans lose it
//
// So a plain delete unassigns reps and strips the territory off historical tour
// plans with nothing on screen to say so. The route refuses the first time and
// reports exactly what is attached; `?force=true` is the answer to that
// question, which is what makes the destructive path deliberate.
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    territory: { findFirst: vi.fn(), delete: vi.fn(), findMany: vi.fn() },
    repTerritoryAssignment: { count: vi.fn() },
    user: { count: vi.fn() },
    tourPlanDay: { count: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
const enqueueAudit = vi.fn();
vi.mock("../queues.js", () => ({ enqueueAudit: (...args: unknown[]) => enqueueAudit(...args) }));

const { territoriesRoutes } = await import("./territories.js");

let caller: { tenantId: string; sub: string; role: string };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", (roles: string[]) => async (req: any, reply: any) => {
    req.user = caller;
    if (!roles.includes(caller.role)) return reply.code(403).send({ error: "Forbidden" });
  });
  await app.register(territoriesRoutes, { prefix: "/territories" });
  return app;
}

/** Nothing attached — the straightforward delete. */
function unused() {
  prismaMock.repTerritoryAssignment.count.mockResolvedValue(0);
  prismaMock.user.count.mockResolvedValue(0);
  prismaMock.tourPlanDay.count.mockResolvedValue(0);
}

beforeEach(() => {
  vi.clearAllMocks();
  caller = { tenantId: "t1", sub: "admin-1", role: "admin" };
  prismaMock.territory.findFirst.mockResolvedValue({
    id: "ter-1", tenantId: "t1", name: "Chennai North", city: "Chennai", managerId: null,
  });
  prismaMock.territory.delete.mockResolvedValue({ id: "ter-1" });
  unused();
});

describe("a territory nothing depends on", () => {
  it("is deleted without ceremony", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/territories/ter-1" });

    expect(res.statusCode).toBe(200);
    expect(prismaMock.territory.delete).toHaveBeenCalledWith({ where: { id: "ter-1" } });
  });

  it("is audited, so the org structure has a history", async () => {
    const app = await buildApp();
    await app.inject({ method: "DELETE", url: "/territories/ter-1" });

    expect(enqueueAudit).toHaveBeenCalled();
    const entry = enqueueAudit.mock.calls[0]![0] as any;
    expect(entry.action).toBe("delete");
    expect(entry.entityType).toBe("territory");
    // The name, because an id alone tells a later reader nothing about which
    // territory disappeared.
    expect(entry.diff.name).toBe("Chennai North");
  });
});

describe("a territory something depends on", () => {
  it("is refused, with what is attached", async () => {
    prismaMock.repTerritoryAssignment.count.mockResolvedValue(3);
    prismaMock.tourPlanDay.count.mockResolvedValue(7);

    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/territories/ter-1" });

    expect(res.statusCode).toBe(409);
    expect(prismaMock.territory.delete).not.toHaveBeenCalled();
    const body = res.json();
    expect(body.usage.assignedReps).toBe(3);
    expect(body.usage.tourPlanDays).toBe(7);
    // Assembled server-side so every client says the same thing.
    expect(body.message).toContain("3 reps are assigned");
    expect(body.message).toContain("7 tour plan days");
  });

  it("counts a rep held by the legacy single-territory column too", async () => {
    // `User.territoryId` predates RepTerritoryAssignment and is still populated,
    // so counting only the join table would under-report who gets unassigned.
    prismaMock.user.count.mockResolvedValue(2);

    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/territories/ter-1" });

    expect(res.statusCode).toBe(409);
    expect(res.json().usage.legacyReps).toBe(2);
  });

  it("goes ahead once forced, and records what it detached", async () => {
    prismaMock.repTerritoryAssignment.count.mockResolvedValue(3);

    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/territories/ter-1?force=true" });

    expect(res.statusCode).toBe(200);
    expect(prismaMock.territory.delete).toHaveBeenCalled();
    // The audit has to say four reps were unassigned, not merely that a row
    // was removed.
    expect((enqueueAudit.mock.calls[0]![0] as any).diff.detached.assignedReps).toBe(3);
  });

  it("a manager alone does not block it", async () => {
    // Reassigning a manager is one edit. Counting it as usage would refuse
    // nearly every delete and make the guard noise rather than a safeguard.
    prismaMock.territory.findFirst.mockResolvedValue({
      id: "ter-1", tenantId: "t1", name: "Chennai North", city: "Chennai", managerId: "mgr-1",
    });

    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/territories/ter-1" });

    expect(res.statusCode).toBe(200);
  });
});

describe("who may delete, and what", () => {
  it("a manager may not", async () => {
    caller = { tenantId: "t1", sub: "mgr-1", role: "manager" };
    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/territories/ter-1" });

    expect(res.statusCode).toBe(403);
    expect(prismaMock.territory.delete).not.toHaveBeenCalled();
  });

  it("another tenant's territory is not found, not forbidden", async () => {
    // The lookup is tenant-scoped, so a cross-tenant id is indistinguishable
    // from one that never existed — which is the point.
    prismaMock.territory.findFirst.mockResolvedValue(null);

    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/territories/ter-1?force=true" });

    expect(res.statusCode).toBe(404);
    expect(prismaMock.territory.delete).not.toHaveBeenCalled();
  });

  it("force on a missing territory still 404s rather than deleting blind", async () => {
    prismaMock.territory.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    await app.inject({ method: "DELETE", url: "/territories/nope?force=true" });
    expect(prismaMock.territory.delete).not.toHaveBeenCalled();
  });
});

describe("usage can be asked for before committing to anything", () => {
  it("reports the counts without deleting", async () => {
    prismaMock.repTerritoryAssignment.count.mockResolvedValue(4);
    prismaMock.tourPlanDay.count.mockResolvedValue(1);

    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/territories/ter-1/usage" });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ assignedReps: 4, tourPlanDays: 1, total: 5 });
    expect(prismaMock.territory.delete).not.toHaveBeenCalled();
  });

  it("scopes its counts to the tenant", async () => {
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/territories/ter-1/usage" });

    expect(prismaMock.repTerritoryAssignment.count).toHaveBeenCalledWith({
      where: { territoryId: "ter-1", tenantId: "t1" },
    });
    expect(prismaMock.user.count).toHaveBeenCalledWith({
      where: { territoryId: "ter-1", tenantId: "t1" },
    });
  });
});
