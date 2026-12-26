// Territories must be reachable from the tree, and the tree must not quietly
// drop them.
//
// Two failures motivate this file. First, `Territory.orgUnitId` had no bulk write
// path, so a screen fixing fifty unmapped territories had to read and rewrite
// each whole record through `PUT /territories/:id`. Second, `DELETE /org/:id`
// counted a unit's children and members before refusing, but never its
// territories -- and the foreign key is `ON DELETE SET NULL`, so deleting an area
// succeeded and unmapped everything under it without a word.
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    orgUnit: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    territory: { findMany: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
    repTerritoryAssignment: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
    visit: { count: vi.fn() },
    dcr: { count: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn() }));

const { orgRoutes } = await import("./org.js");

let caller: { tenantId: string; sub: string; role: string };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", (_roles: string[]) => async (req: any) => { req.user = caller; });
  app.decorate("requirePermission", (_m: string, _l?: string) => async (req: any) => { req.user = caller; });
  await app.register(orgRoutes, { prefix: "/org" });
  return app;
}

const UNITS = [
  { id: "hq", name: "Head Office", type: "hq", parentId: null, headUserId: null, head: null, _count: { members: 0 } },
  { id: "z1", name: "South Zone", type: "zone", parentId: "hq", headUserId: null, head: null, _count: { members: 0 } },
  { id: "r1", name: "Chennai Region", type: "region", parentId: "z1", headUserId: null, head: null, _count: { members: 0 } },
  { id: "a1", name: "Chennai North Area", type: "area", parentId: "r1", headUserId: null, head: null, _count: { members: 0 } },
  { id: "a2", name: "Chennai South Area", type: "area", parentId: "r1", headUserId: null, head: null, _count: { members: 0 } },
];

const ter = (id: string, name: string, orgUnitId: string | null, city = "Chennai") => ({
  id, name, city, orgUnitId, managerId: null, manager: null, _count: { assignments: 0 },
});

beforeEach(() => {
  vi.clearAllMocks();
  caller = { tenantId: "t1", sub: "admin-1", role: "admin" };
  prismaMock.orgUnit.findMany.mockImplementation(async (args: any) =>
    args?.where?.type === "area"
      ? UNITS.filter((u) => u.type === "area").map((u) => ({ id: u.id, name: u.name }))
      : UNITS,
  );
  prismaMock.territory.findMany.mockResolvedValue([]);
  prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([]);
  prismaMock.user.findMany.mockResolvedValue([]);
  prismaMock.territory.updateMany.mockResolvedValue({ count: 0 });
});

describe("GET /org/tree", () => {
  it("hangs territories off their area and rolls the count up", async () => {
    prismaMock.territory.findMany.mockResolvedValue([
      ter("t-a", "Chennai North", "a1"),
      ter("t-b", "Chennai South", "a2"),
    ]);

    const res = await (await buildApp()).inject({ method: "GET", url: "/org/tree" });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    expect(body.roots[0].id).toBe("hq");
    expect(body.roots[0].territoryCount).toBe(2);
    expect(body.totals).toMatchObject({ territories: 2, mapped: 2, unmapped: 0 });
  });

  it("returns the unmapped ones rather than leaving them out", async () => {
    // The whole reason the endpoint exists: a tree that renders only what is
    // connected cannot show what is not.
    prismaMock.territory.findMany.mockResolvedValue([
      ter("t-a", "Chennai North", "a1"),
      ter("t-x", "Erode", null, "Erode"),
    ]);

    const body = (await (await buildApp()).inject({ method: "GET", url: "/org/tree" })).json();

    expect(body.unmapped.map((t: any) => t.id)).toEqual(["t-x"]);
    expect(body.totals).toMatchObject({ mapped: 1, unmapped: 1 });
  });

  it("proposes an area for an unmapped territory from where its reps sit", async () => {
    prismaMock.territory.findMany.mockResolvedValue([ter("t-x", "Somewhere", null)]);
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
      { territoryId: "t-x", rep: { orgUnitId: "a2" } },
      { territoryId: "t-x", rep: { orgUnitId: "a2" } },
    ]);

    const body = (await (await buildApp()).inject({ method: "GET", url: "/org/tree" })).json();

    expect(body.suggestions["t-x"]).toMatchObject({ areaId: "a2", basis: "reps" });
    expect(body.suggestions["t-x"].reason).toContain("Chennai South Area");
    // Proposed, never applied.
    expect(prismaMock.territory.updateMany).not.toHaveBeenCalled();
  });

  it("proposes nothing when the answer is not obvious", async () => {
    prismaMock.territory.findMany.mockResolvedValue([ter("t-x", "Unknowable", null, "Kochi")]);
    const body = (await (await buildApp()).inject({ method: "GET", url: "/org/tree" })).json();
    expect(body.suggestions).toEqual({});
  });

  it("does not go looking for suggestions when nothing is unmapped", async () => {
    prismaMock.territory.findMany.mockResolvedValue([ter("t-a", "Chennai North", "a1")]);
    await (await buildApp()).inject({ method: "GET", url: "/org/tree" });
    expect(prismaMock.repTerritoryAssignment.findMany).not.toHaveBeenCalled();
  });
});

describe("POST /org/territories/assign", () => {
  it("maps a batch onto an area, scoped to the tenant", async () => {
    prismaMock.orgUnit.findFirst.mockResolvedValue({ id: "a1" });
    prismaMock.territory.updateMany.mockResolvedValue({ count: 2 });

    const res = await (await buildApp()).inject({
      method: "POST",
      url: "/org/territories/assign",
      payload: { territoryIds: ["t-a", "t-b"], orgUnitId: "a1" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ updated: 2, requested: 2 });
    // The tenant clause is in the write, not merely checked beforehand, so a
    // list carrying somebody else's id changes nothing.
    expect(prismaMock.territory.updateMany).toHaveBeenCalledWith({
      where: { tenantId: "t1", id: { in: ["t-a", "t-b"] } },
      data: { orgUnitId: "a1" },
    });
  });

  it("refuses anything that is not an area", async () => {
    // A region here would put a territory at a depth the rollup walks past.
    prismaMock.orgUnit.findFirst.mockResolvedValue(null);

    const res = await (await buildApp()).inject({
      method: "POST",
      url: "/org/territories/assign",
      payload: { territoryIds: ["t-a"], orgUnitId: "r1" },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("not_an_area");
    expect(prismaMock.territory.updateMany).not.toHaveBeenCalled();
  });

  it("allows unmapping, which is how a wrong link is corrected", async () => {
    prismaMock.territory.updateMany.mockResolvedValue({ count: 1 });

    const res = await (await buildApp()).inject({
      method: "POST",
      url: "/org/territories/assign",
      payload: { territoryIds: ["t-a"], orgUnitId: null },
    });

    expect(res.statusCode).toBe(200);
    // No area lookup needed to detach.
    expect(prismaMock.orgUnit.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.territory.updateMany).toHaveBeenCalledWith({
      where: { tenantId: "t1", id: { in: ["t-a"] } },
      data: { orgUnitId: null },
    });
  });

  it("rejects an empty list instead of writing to everything", async () => {
    const res = await (await buildApp()).inject({
      method: "POST",
      url: "/org/territories/assign",
      payload: { territoryIds: [], orgUnitId: "a1" },
    });
    expect(res.statusCode).toBe(400);
    expect(prismaMock.territory.updateMany).not.toHaveBeenCalled();
  });
});

describe("DELETE /org/:id", () => {
  it("refuses a Route whose fares past claims depend on", async () => {
    prismaMock.orgUnit.findFirst.mockResolvedValue({ id: "z1", _count: { children: 0, members: 0, territories: 0, routeFares: 2 } });
    const res = await (await buildApp()).inject({ method: "DELETE", url: "/org/z1" });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("route_has_fares");
    expect(prismaMock.orgUnit.delete).not.toHaveBeenCalled();
  });

  it("refuses to delete an area that still holds territories", async () => {
    // Previously allowed: the FK is ON DELETE SET NULL, so this silently
    // unmapped every territory under the area with no error and no audit of
    // which ones they were.
    prismaMock.orgUnit.findFirst.mockResolvedValue({
      id: "a1", _count: { children: 0, members: 0, territories: 3 },
    });

    const res = await (await buildApp()).inject({ method: "DELETE", url: "/org/a1" });

    expect(res.statusCode).toBe(409);
    expect(res.json().message).toContain("3 Headquarter");
    expect(prismaMock.orgUnit.delete).not.toHaveBeenCalled();
  });

  it("still refuses for children and members", async () => {
    prismaMock.orgUnit.findFirst.mockResolvedValue({
      id: "r1", _count: { children: 2, members: 0, territories: 0 },
    });
    const res = await (await buildApp()).inject({ method: "DELETE", url: "/org/r1" });
    expect(res.statusCode).toBe(409);
    expect(prismaMock.orgUnit.delete).not.toHaveBeenCalled();
  });

  it("deletes an empty unit", async () => {
    prismaMock.orgUnit.findFirst.mockResolvedValue({
      id: "a2", _count: { children: 0, members: 0, territories: 0 },
    });
    prismaMock.orgUnit.delete.mockResolvedValue({});
    const res = await (await buildApp()).inject({ method: "DELETE", url: "/org/a2" });
    expect(res.statusCode).toBe(200);
    expect(prismaMock.orgUnit.delete).toHaveBeenCalled();
  });
});

describe("the tree's shape is enforced on the server", () => {
  it("accepts an area directly under a Route", async () => {
    prismaMock.orgUnit.findFirst.mockResolvedValue({ type: "zone" });
    prismaMock.orgUnit.create.mockResolvedValue({ id: "a1" });

    const res = await (await buildApp()).inject({
      method: "POST",
      url: "/org",
      payload: { name: "Stray Area", type: "area", parentId: "z1" },
    });

    expect(res.statusCode).toBe(201);
    expect(prismaMock.orgUnit.create).toHaveBeenCalled();
  });

  it("refuses a zone with no parent now that HQ exists", async () => {
    const res = await (await buildApp()).inject({
      method: "POST",
      url: "/org",
      payload: { name: "Rootless Zone", type: "zone", parentId: null },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain("must sit under a hq");
  });

  it("refuses to give the head office a parent", async () => {
    const res = await (await buildApp()).inject({
      method: "POST",
      url: "/org",
      payload: { name: "Second HQ", type: "hq", parentId: "z1" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("headquarters_created_elsewhere");
    expect(prismaMock.orgUnit.create).not.toHaveBeenCalled();
  });

  it("accepts a correctly placed unit", async () => {
    prismaMock.orgUnit.findFirst.mockResolvedValue({ type: "hq" });
    prismaMock.orgUnit.create.mockResolvedValue({ id: "z9" });

    const res = await (await buildApp()).inject({
      method: "POST",
      url: "/org",
      payload: { name: "Chennai West Route", type: "zone", parentId: "hq1" },
    });

    expect(res.statusCode).toBe(201);
    expect(prismaMock.orgUnit.create).toHaveBeenCalled();
  });

  it("checks a patch against the state it would produce, not the body alone", async () => {
    // Moving an Area directly under a Headquarter is invalid, but the body
    // carries only `parentId` — the type has to come from the existing row.
    prismaMock.orgUnit.findFirst
      .mockResolvedValueOnce({ id: "a1", type: "area", parentId: "z1" })
      .mockResolvedValueOnce({ type: "hq" });

    const res = await (await buildApp()).inject({
      method: "PATCH",
      url: "/org/a1",
      payload: { parentId: "hq1" },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("bad_level");
    expect(prismaMock.orgUnit.update).not.toHaveBeenCalled();
  });

  it("does not reparent a Route that already holds clients", async () => {
    prismaMock.orgUnit.findFirst.mockResolvedValueOnce({
      id: "z1",
      type: "zone",
      parentId: "hq1",
      source: "manual",
      _count: {
        children: 0, members: 0, territories: 0,
        doctorPlacements: 2, chemistPlacements: 0,
        stockistPlacements: 0, farmPlacements: 0,
      },
    });

    const res = await (await buildApp()).inject({
      method: "PATCH",
      url: "/org/z1",
      payload: { parentId: "hq2" },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("unit_in_use");
    expect(res.json().message).toContain("2 doctor");
    expect(prismaMock.orgUnit.update).not.toHaveBeenCalled();
  });
});
