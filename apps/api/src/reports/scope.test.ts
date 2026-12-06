/**
 * Who can see whose rows.
 *
 * This is the security boundary of the whole reports module, so it is pinned
 * before anything is built on it.
 *
 * The bug it exists to prevent is already in the codebase: `/reports/download`
 * guards on role and then filters on `tenantId` alone, so a manager who omits
 * `mrIds` is served every rep in the tenant — including other managers' teams.
 *
 * The subtle case, and the reason scope is applied per *row* rather than per
 * rep: a rep can report to manager B while working a territory headed by manager
 * A. A must see that rep's activity in A's territory and nothing of theirs
 * elsewhere; B must see all of it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
  [k: string]: unknown;
}

const { db, prismaMock } = vi.hoisted(() => {
  const db = {
    territories: [] as Row[],
    orgUnits: [] as Row[],
    users: [] as Row[],
    assignments: [] as Row[],
  };

  /** Enough `where` support for the shapes this module actually issues. */
  const matches = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([key, cond]) => {
      if (key === "OR" && Array.isArray(cond)) {
        return cond.some((branch) => matches(row, branch as Row));
      }
      if (cond && typeof cond === "object" && "in" in (cond as Row)) {
        return (cond as { in: unknown[] }).in.includes(row[key]);
      }
      return row[key] === cond;
    });

  const table = (rows: () => Row[]) => ({
    findMany: vi.fn(async ({ where }: { where: Row }) => rows().filter((r) => matches(r, where))),
    findFirst: vi.fn(async ({ where }: { where: Row }) => rows().find((r) => matches(r, where)) ?? null),
  });

  return {
    db,
    prismaMock: {
      territory: table(() => db.territories),
      orgUnit: table(() => db.orgUnits),
      user: table(() => db.users),
      repTerritoryAssignment: table(() => db.assignments),
    },
  };
});

vi.mock("../db.js", () => ({ prisma: prismaMock }));

const { resolveReportScope, scopeWhere } = await import("./scope.js");

const TENANT = "t1";
const admin = { sub: "admin-1", tenantId: TENANT, role: "admin" as const };
const manager = { sub: "mgr-a", tenantId: TENANT, role: "manager" as const };
const rep = { sub: "rep-1", tenantId: TENANT, role: "mr" as const };

beforeEach(() => {
  db.territories = [];
  db.orgUnits = [];
  db.users = [];
  db.assignments = [];
  vi.clearAllMocks();
});

/** `repTerritories` reads a nested relation, so an MR's territories go in shaped that way. */
function giveRepTerritory(repId: string, territoryId: string) {
  db.assignments.push({
    tenantId: TENANT,
    repId,
    territoryId,
    territory: { id: territoryId, name: "Chennai South", city: "Chennai" },
    isPrimary: true,
  });
  db.users.push({ id: repId, tenantId: TENANT, role: "mr", territory: null });
}

describe("resolving scope", () => {
  it("gives an admin the whole tenant", async () => {
    const scope = await resolveReportScope(admin);

    expect(scope.unrestricted).toBe(true);
    expect(scope.selfOnly).toBe(false);
  });

  it("gives an MR only themselves", async () => {
    giveRepTerritory("rep-1", "ter-1");

    const scope = await resolveReportScope(rep);

    expect(scope.unrestricted).toBe(false);
    expect(scope.selfOnly).toBe(true);
    expect(scope.repIds).toEqual(["rep-1"]);
  });

  it("still resolves an MR's territories", async () => {
    // A territory-grain report — the sample shelf, the doctor master — has no rep
    // column to filter on, and a rep is entitled to see the territory they work.
    giveRepTerritory("rep-1", "ter-1");

    const scope = await resolveReportScope(rep);

    expect(scope.territoryIds).toEqual(["ter-1"]);
  });

  describe("a manager", () => {
    it("gets the territories they head directly", async () => {
      db.territories.push({ id: "ter-1", tenantId: TENANT, managerId: "mgr-a", orgUnitId: null });

      const scope = await resolveReportScope(manager);

      expect(scope.territoryIds).toEqual(["ter-1"]);
    });

    it("gets every territory under an org unit they head", async () => {
      db.orgUnits.push({ id: "area-1", tenantId: TENANT, headUserId: "mgr-a", parentId: null });
      db.territories.push({ id: "ter-1", tenantId: TENANT, managerId: null, orgUnitId: "area-1" });

      const scope = await resolveReportScope(manager);

      expect(scope.territoryIds).toContain("ter-1");
    });

    it("walks the org tree down, so a manager of managers rolls up", async () => {
      // The whole reason scope uses OrgUnit rather than chasing managerId chains.
      db.orgUnits.push(
        { id: "zone-1", tenantId: TENANT, headUserId: "mgr-a", parentId: null },
        { id: "region-1", tenantId: TENANT, headUserId: "mgr-b", parentId: "zone-1" },
        { id: "area-1", tenantId: TENANT, headUserId: "mgr-c", parentId: "region-1" },
      );
      db.territories.push({
        id: "ter-deep",
        tenantId: TENANT,
        managerId: null,
        orgUnitId: "area-1",
      });

      const scope = await resolveReportScope(manager);

      expect(scope.territoryIds).toContain("ter-deep");
    });

    it("resolves a Route head through the linked Headquarter root", async () => {
      db.orgUnits.push(
        { id: "hq-1", tenantId: TENANT, headUserId: null, parentId: null, type: "hq" },
        { id: "route-1", tenantId: TENANT, headUserId: "mgr-a", parentId: "hq-1", type: "zone" },
      );
      db.territories.push({
        id: "hq-operational",
        tenantId: TENANT,
        managerId: null,
        orgUnitId: null,
        headquarterOrgUnitId: "hq-1",
      });

      const scope = await resolveReportScope(manager);

      expect(scope.territoryIds).toContain("hq-operational");
    });

    it("terminates on a cycle in the org tree", async () => {
      // `parentId` has no constraint preventing one, and a hang here would take
      // the API down rather than merely fail a report.
      db.orgUnits.push(
        { id: "a", tenantId: TENANT, headUserId: "mgr-a", parentId: "b" },
        { id: "b", tenantId: TENANT, headUserId: null, parentId: "a" },
      );

      const scope = await resolveReportScope(manager);

      expect(scope.territoryIds).toEqual([]);
    });

    it("sees everyone working their territories, not just their own reports", async () => {
      // The distinction this module exists for. `visibleRepIds` returns only
      // direct reports; a territory head is entitled to the territory's activity.
      db.territories.push({ id: "ter-1", tenantId: TENANT, managerId: "mgr-a", orgUnitId: null });
      db.assignments.push({ tenantId: TENANT, repId: "rep-elsewhere", territoryId: "ter-1" });

      const scope = await resolveReportScope(manager);

      expect(scope.repIds).toContain("rep-elsewhere");
    });

    it("also picks up reps assigned by the legacy single territory column", async () => {
      db.territories.push({ id: "ter-1", tenantId: TENANT, managerId: "mgr-a", orgUnitId: null });
      db.users.push({ id: "rep-legacy", tenantId: TENANT, territoryId: "ter-1", managerId: null });

      const scope = await resolveReportScope(manager);

      expect(scope.repIds).toContain("rep-legacy");
    });

    it("keeps their direct reports even where those reps work elsewhere", async () => {
      db.users.push({ id: "rep-own", tenantId: TENANT, managerId: "mgr-a", territoryId: null });

      const scope = await resolveReportScope(manager);

      expect(scope.repIds).toContain("rep-own");
    });

    it("includes a junior manager who reports to them", async () => {
      // `visibleRepIds` filters to `role: "mr"` and would drop this person, which
      // is why it is not used here.
      db.users.push({ id: "mgr-junior", tenantId: TENANT, managerId: "mgr-a", role: "manager" });

      const scope = await resolveReportScope(manager);

      expect(scope.repIds).toContain("mgr-junior");
    });

    it("resolves to nothing when they head nothing", async () => {
      const scope = await resolveReportScope(manager);

      expect(scope.unrestricted).toBe(false);
      expect(scope.repIds).toEqual([]);
      expect(scope.territoryIds).toEqual([]);
    });
  });
});

describe("turning scope into a query", () => {
  const unrestricted = { unrestricted: true, selfOnly: false, repIds: [], territoryIds: [] };
  const mgr = {
    unrestricted: false,
    selfOnly: false,
    repIds: ["rep-1"],
    territoryIds: ["ter-1"],
  };
  const self = {
    unrestricted: false,
    selfOnly: true,
    repIds: ["rep-1"],
    territoryIds: ["ter-1"],
  };

  it("does not filter an admin", () => {
    expect(scopeWhere(unrestricted, "rep")).toEqual({});
  });

  it("filters rep-grain rows by rep", () => {
    expect(scopeWhere(mgr, "rep")).toEqual({ repId: { in: ["rep-1"] } });
  });

  it("filters territory-grain rows by territory", () => {
    expect(scopeWhere(mgr, "territory")).toEqual({ territoryId: { in: ["ter-1"] } });
  });

  it("admits a manager by either where a row carries both", () => {
    expect(scopeWhere(mgr, "both")).toEqual({
      OR: [{ repId: { in: ["rep-1"] } }, { territoryId: { in: ["ter-1"] } }],
    });
  });

  it("keeps an MR to their own rows even where a row carries both", () => {
    // Visits and sales carry a territory as well as a rep. Admitting either
    // would show a rep their colleagues' work merely because it happened in a
    // territory they share. `both` widens a manager's view, never a rep's.
    expect(scopeWhere(self, "both")).toEqual({ repId: { in: ["rep-1"] } });
  });

  it("matches nothing — not everything — when the allow-list is empty", () => {
    // The classic form of this bug: an empty list is treated as "no filter" and
    // the caller is handed the entire tenant. Prisma resolves `in: []` to zero
    // rows, which is the safe direction.
    const nothing = { unrestricted: false, selfOnly: false, repIds: [], territoryIds: [] };

    expect(scopeWhere(nothing, "rep")).toEqual({ repId: { in: [] } });
    expect(scopeWhere(nothing, "territory")).toEqual({ territoryId: { in: [] } });
    expect(scopeWhere(nothing, "both")).toEqual({
      OR: [{ repId: { in: [] } }, { territoryId: { in: [] } }],
    });
  });

  it("takes the column names the model actually uses", () => {
    // Field-day and location models key on `mrId`, not `repId`.
    expect(scopeWhere(mgr, "rep", { rep: "mrId" })).toEqual({ mrId: { in: ["rep-1"] } });
  });
});
