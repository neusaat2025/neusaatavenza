/**
 * The territory scope reaching the actual queries.
 *
 * A helper that returns the right `where` is worth nothing if a route forgets
 * to apply it, and three of these four routes already had a `territory`
 * parameter that looked like scoping while being an optional filter the caller
 * could simply omit. These pin that the *derived* scope lands in the query, and
 * that it lands under `AND` — every one of these routes builds an `OR` for its
 * search, and a second `OR` key would silently overwrite the first.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    doctor: { findMany: vi.fn(), count: vi.fn() },
    chemist: { findMany: vi.fn(), count: vi.fn() },
    stockist: { findMany: vi.fn(), count: vi.fn() },
    farm: { findMany: vi.fn(), count: vi.fn() },
    repTerritoryAssignment: { findMany: vi.fn() },
    user: { findFirst: vi.fn(), findMany: vi.fn() },
    visit: { findMany: vi.fn(), groupBy: vi.fn() },
    // `registerClientWrites` adds a plugin-scope `preHandler` that enforces the
    // tenant RBAC matrix on every route it covers — reads included — so listing
    // doctors now consults `permissionFor`. No rows means "no tenant overrides",
    // and the defaults apply.
    rbacPermission: { findMany: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn(), redis: {} }));

const { doctorRoutes } = await import("./doctors.js");
const { chemistRoutes } = await import("./chemists.js");
const { stockistRoutes } = await import("./stockists.js");
const { farmRoutes } = await import("./farms.js");

let caller = { tenantId: "t1", sub: "rep1", role: "mr" as string };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", () => async (req: any) => { req.user = caller; });
  app.decorate("requirePermission", () => async (req: any) => { req.user = caller; });
  await app.register(doctorRoutes, { prefix: "/doctors" });
  await app.register(chemistRoutes, { prefix: "/chemists" });
  await app.register(stockistRoutes, { prefix: "/stockists" });
  await app.register(farmRoutes, { prefix: "/farms" });
  return app;
}

/// Every `AND` clause a route pushed, flattened, so a test can look for the
/// territory scope without caring what else is in there.
function andClauses(model: { findMany: { mock: { calls: any[][] } } }): any[] {
  const where = model.findMany.mock.calls[0]?.[0]?.where ?? {};
  return (where.AND ?? []) as any[];
}

// The scope is an OR of three shapes now: the exact `territoryId` clause, and
// two legacy clauses for rows the backfill could not match, each wrapped in an
// `AND` that pins `territoryId: null`. Recognising only a bare `territory` key
// stopped matching any of them the moment the reference became the first
// clause, which made this helper — and the eight tests using it — silently
// pass nothing.
const hasTerritoryScope = (clauses: any[]) =>
  clauses.some(
    (c) =>
      Array.isArray(c.OR) &&
      c.OR.some(
        (o: any) =>
          o.territoryId != null ||
          (Array.isArray(o.AND) &&
            o.AND.some((a: any) => "territoryId" in a || "territory" in a)),
      ),
  );

beforeEach(() => {
  vi.clearAllMocks();
  caller = { tenantId: "t1", sub: "rep1", role: "mr" };
  for (const model of [prismaMock.doctor, prismaMock.chemist, prismaMock.stockist, prismaMock.farm]) {
    model.findMany.mockResolvedValue([]);
    model.count.mockResolvedValue(0);
  }
  prismaMock.visit.findMany.mockResolvedValue([]);
  prismaMock.visit.groupBy.mockResolvedValue([]);
  prismaMock.user.findMany.mockResolvedValue([]);
  prismaMock.rbacPermission.findMany.mockResolvedValue([]);
  // The rep works North.
  prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([]);
  prismaMock.user.findFirst.mockResolvedValue({
    territory: { id: "t-north", name: "North", city: "Pune" },
  });
});

const LISTS = [
  { path: "/doctors", model: () => prismaMock.doctor },
  { path: "/chemists", model: () => prismaMock.chemist },
  { path: "/stockists", model: () => prismaMock.stockist },
  { path: "/farms", model: () => prismaMock.farm },
] as const;

describe("a rep only lists their own territories", () => {
  for (const { path, model } of LISTS) {
    it(`${path} is narrowed`, async () => {
      const app = await buildApp();
      await app.inject({ method: "GET", url: path });
      expect(hasTerritoryScope(andClauses(model())), `${path} was not scoped`).toBe(true);
    });

    it(`${path} keeps the scope when a search is also running`, async () => {
      // The failure this guards: both the search and the scope want an `OR`,
      // and setting `where.OR` twice keeps only the last one — which would drop
      // the scope precisely when a rep searches. Where each clause *lives*
      // differs by route (doctors puts both under `AND`; the others leave the
      // search on `where.OR` and add the scope under `AND`) and both shapes are
      // correct, since Prisma ANDs the top-level keys. What matters is that
      // both survive.
      const app = await buildApp();
      await app.inject({ method: "GET", url: `${path}?${path === "/doctors" ? "search" : "q"}=apollo` });
      const where = model().findMany.mock.calls[0]![0].where;
      expect(hasTerritoryScope(andClauses(model())), `${path} lost its scope under search`).toBe(true);

      const searchSurvives = JSON.stringify(where).includes("apollo");
      expect(searchSurvives, `${path} lost its search`).toBe(true);
    });
  }
});

describe("everyone else is unaffected", () => {
  for (const { path, model } of LISTS) {
    it(`${path} is not narrowed for a manager`, async () => {
      caller = { tenantId: "t1", sub: "mgr1", role: "manager" };
      const app = await buildApp();
      await app.inject({ method: "GET", url: path });
      expect(hasTerritoryScope(andClauses(model()))).toBe(false);
    });

    it(`${path} is not narrowed for a rep with no territory`, async () => {
      // Both `User.territoryId` and the entity `territory` are nullable, so
      // enforcing here would show an unassigned rep an empty app.
      prismaMock.user.findFirst.mockResolvedValue(null);
      const app = await buildApp();
      await app.inject({ method: "GET", url: path });
      expect(hasTerritoryScope(andClauses(model()))).toBe(false);
    });
  }

  it("an admin still sees the whole tenant", async () => {
    caller = { tenantId: "t1", sub: "admin", role: "admin" };
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/doctors" });
    expect(hasTerritoryScope(andClauses(prismaMock.doctor))).toBe(false);
  });
});

describe("the count matches the list", () => {
  for (const { path, model } of LISTS) {
    it(`${path} counts the same set it returns`, async () => {
      // A total computed from a wider query tells a rep there are more records
      // than the list can ever show them.
      const app = await buildApp();
      await app.inject({ method: "GET", url: path });
      const listWhere = model().findMany.mock.calls[0]![0].where;
      const countWhere = model().count.mock.calls[0]![0].where;
      expect(countWhere).toEqual(listWhere);
    });
  }
});

describe("search reaches the query on every list", () => {
  // Reported from the field: "Doctor search displays all doctors instead of
  // matching results." `/doctors` declared its parameter as `search` while
  // `/chemists`, `/stockists` and `/farms` all take `q` — and every client
  // sends `q` to all four. Zod is not strict here, so `q` arrived as an unknown
  // key, was dropped without complaint, and the route returned everything.
  // Nothing failed; the filter simply was not there.
  for (const { path, model } of LISTS) {
    it(`${path} honours q`, async () => {
      caller = { tenantId: "t1", sub: "admin", role: "admin" };
      const app = await buildApp();
      await app.inject({ method: "GET", url: `${path}?q=sharma` });
      const where = model().findMany.mock.calls[0]![0].where;
      expect(JSON.stringify(where), `${path} ignored q`).toContain("sharma");
    });
  }

  it("doctors still honours the older `search` spelling", async () => {
    // Kept as an alias so a caller written against the old name is not broken
    // by the rename.
    caller = { tenantId: "t1", sub: "admin", role: "admin" };
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/doctors?search=sharma" });
    expect(JSON.stringify(prismaMock.doctor.findMany.mock.calls[0]![0].where))
      .toContain("sharma");
  });

  it("searches the fields a rep would actually type", async () => {
    caller = { tenantId: "t1", sub: "admin", role: "admin" };
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/doctors?q=sharma" });
    const clause = andClauses(prismaMock.doctor).find((c) => Array.isArray(c.OR));
    const fields = clause.OR.map((o: any) => Object.keys(o)[0]);
    expect(fields).toEqual(expect.arrayContaining(["name", "hospital", "city"]));
  });
});

describe("doctors gained the territory filter it never had", () => {
  it("accepts and applies an explicit territory", async () => {
    // The other three lists already took this parameter; `/doctors` did not,
    // so even an admin could not narrow to one territory.
    caller = { tenantId: "t1", sub: "admin", role: "admin" };
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/doctors?territory=West" });
    expect(andClauses(prismaMock.doctor)).toContainEqual({ territory: "West" });
  });
});
