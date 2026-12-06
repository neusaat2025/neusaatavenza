/**
 * Combining what a caller may see with what they asked for.
 *
 * Scope alone is not enough: reports take filters, and a filter must only ever
 * be able to *narrow*. The failure this pins is a manager passing another
 * manager's rep id and being served that rep's rows — which is what happens if
 * the requested filter is merged over the scope clause rather than intersected
 * with it.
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

  const matches = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([key, cond]) => {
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

const { entitlementsMock } = vi.hoisted(() => ({ entitlementsMock: vi.fn().mockResolvedValue(null) }));
vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../services/entitlements/entitlements.service.js", () => ({ getTenantEntitlements: entitlementsMock }));

const { buildContext, buildScopeWhere, effectiveScopeFor, runReport, ReportAccessError } =
  await import("./runner.js");
const { register, resetRegistry } = await import("./registry.js");
type Def = import("./types.js").ReportDefinition;

const TENANT = "t1";
const admin = { sub: "admin-1", tenantId: TENANT, role: "admin" as const };
const manager = { sub: "mgr-a", tenantId: TENANT, role: "manager" as const };
const rep = { sub: "rep-1", tenantId: TENANT, role: "mr" as const };

const RANGE = { from: new Date("2026-08-01"), to: new Date("2026-09-01") };

function def(over: Partial<Def> = {}): Def {
  return {
    id: "test_report",
    name: "Test Report",
    description: "",
    category: "activity",
    keywords: [],
    formats: ["xlsx"],
    defaultFormat: "xlsx",
    filters: ["month"],
    audience: ["manager", "admin"],
    scopeBy: "rep",
    columns: [],
    run: async () => [],
    ...over,
  };
}

const MGR_SCOPE = {
  unrestricted: false,
  selfOnly: false,
  repIds: ["rep-1", "rep-2"],
  territoryIds: ["ter-1"],
};
const ADMIN_SCOPE = { unrestricted: true, selfOnly: false, repIds: [], territoryIds: [] };
const SELF_SCOPE = {
  unrestricted: false,
  selfOnly: true,
  repIds: ["rep-1"],
  territoryIds: ["ter-1"],
};

beforeEach(() => {
  db.territories = [];
  db.orgUnits = [];
  db.users = [];
  db.assignments = [];
  resetRegistry();
  vi.clearAllMocks();
});

describe("a requested filter can only narrow", () => {
  it("intersects a requested rep list with what the caller may see", async () => {
    const eff = await effectiveScopeFor(manager, MGR_SCOPE, def(), {
      ...RANGE,
      repIds: ["rep-1"],
    });

    expect(eff.repIds).toEqual(["rep-1"]);
  });

  it("yields nothing when a manager asks for someone else's rep", async () => {
    // The attack this whole layer exists to stop. Not an error — an empty
    // result, which is what "you cannot see this" looks like in a report.
    const eff = await effectiveScopeFor(manager, MGR_SCOPE, def(), {
      ...RANGE,
      repIds: ["rep-of-another-manager"],
    });

    expect(eff.repIds).toEqual([]);
  });

  it("leaves an admin unrestricted when they filter nothing", async () => {
    const eff = await effectiveScopeFor(admin, ADMIN_SCOPE, def(), RANGE);

    expect(eff.repIds).toBeNull();
    expect(eff.territoryIds).toBeNull();
  });

  it("keeps an admin's rep axis open when they filter only by territory", async () => {
    // The tri-state earns its keep here: an empty array would mean "no reps",
    // and a territory-only filter would return nothing at all.
    const eff = await effectiveScopeFor(admin, ADMIN_SCOPE, def({ scopeBy: "territory" }), {
      ...RANGE,
      territoryIds: ["ter-9"],
    });

    expect(eff.repIds).toBeNull();
    expect(eff.territoryIds).toEqual(["ter-9"]);
  });
});

describe("a territory filter on a rep-keyed report", () => {
  it("resolves to the reps working those territories", async () => {
    // A DCR report has no territory column. Ignoring the filter — the obvious
    // bug — would quietly return every rep the caller can see.
    db.assignments.push({ tenantId: TENANT, repId: "rep-2", territoryId: "ter-1" });

    const eff = await effectiveScopeFor(manager, MGR_SCOPE, def({ scopeBy: "rep" }), {
      ...RANGE,
      territoryIds: ["ter-1"],
    });

    expect(eff.repIds).toEqual(["rep-2"]);
  });

  it("still cannot widen past the caller's scope", async () => {
    db.assignments.push({ tenantId: TENANT, repId: "rep-outside", territoryId: "ter-1" });

    const eff = await effectiveScopeFor(manager, MGR_SCOPE, def({ scopeBy: "rep" }), {
      ...RANGE,
      territoryIds: ["ter-1"],
    });

    expect(eff.repIds).not.toContain("rep-outside");
  });
});

describe("the scope clause", () => {
  it("filters a rep-keyed report by rep", () => {
    const where = buildScopeWhere(def(), { repIds: ["rep-1"], territoryIds: null }, false);

    expect(where).toEqual({ repId: { in: ["rep-1"] } });
  });

  it("omits the clause entirely on an unrestricted axis", () => {
    expect(buildScopeWhere(def(), { repIds: null, territoryIds: null }, false)).toEqual({});
  });

  it("uses the column names the model actually has", () => {
    const d = def({ scopeColumns: { rep: "mrId" } });

    expect(buildScopeWhere(d, { repIds: ["rep-1"], territoryIds: null }, false)).toEqual({
      mrId: { in: ["rep-1"] },
    });
  });

  it("admits a manager by either rep or territory where a row carries both", () => {
    const d = def({ scopeBy: "both" });

    expect(buildScopeWhere(d, { repIds: ["rep-1"], territoryIds: ["ter-1"] }, false)).toEqual({
      OR: [{ repId: { in: ["rep-1"] } }, { territoryId: { in: ["ter-1"] } }],
    });
  });

  it("keeps an MR to their own rows on a both-keyed report", () => {
    const d = def({ scopeBy: "both" });

    expect(buildScopeWhere(d, { repIds: ["rep-1"], territoryIds: ["ter-1"] }, true)).toEqual({
      repId: { in: ["rep-1"] },
    });
  });
});

describe("the where a report body is handed", () => {
  it("carries the tenant without the report asking", () => {
    const ctx = buildContext(manager, MGR_SCOPE, def(), RANGE, {
      repIds: ["rep-1"],
      territoryIds: null,
    });

    expect(ctx.where()).toMatchObject({ tenantId: TENANT });
  });

  it("composes with AND so a report cannot overwrite its own scope", () => {
    // Spreading would let a report's own `repId` replace the scope clause.
    const ctx = buildContext(manager, MGR_SCOPE, def(), RANGE, {
      repIds: ["rep-1"],
      territoryIds: null,
    });

    // Cast because `where()` deliberately returns the caller's own filter type;
    // the tenant and scope keys it adds are a runtime superset.
    const where = ctx.where({ repId: "rep-999" }) as unknown as { AND: unknown[] };

    expect(where.AND).toEqual([{ repId: { in: ["rep-1"] } }, { repId: "rep-999" }]);
  });

  it("does not let a report's own OR replace the scope's OR", () => {
    // The subtle half of the same bug: both clauses are named `OR`, so a spread
    // silently drops one and changes what the report means.
    const ctx = buildContext(manager, MGR_SCOPE, def({ scopeBy: "both" }), RANGE, {
      repIds: ["rep-1"],
      territoryIds: ["ter-1"],
    });

    const where = ctx.where({ OR: [{ status: "approved" }] }) as unknown as { AND: unknown[] };

    expect(where.AND).toEqual([
      { OR: [{ repId: { in: ["rep-1"] } }, { territoryId: { in: ["ter-1"] } }] },
      { OR: [{ status: "approved" }] },
    ]);
  });
});

describe("running a report", () => {
  it("refuses a report the caller's role cannot run", async () => {
    const d = def({ audience: ["admin"] });
    register(d);

    await expect(runReport(manager, d, RANGE)).rejects.toBeInstanceOf(ReportAccessError);
  });

  it("refuses an MR a report that is not self-scoped", async () => {
    // Scope would already pin them to their own rows, so this is not a leak —
    // but it would hand them a near-empty sheet built for a manager's question.
    const d = def({ audience: ["mr", "manager"], selfScoped: false });
    register(d);

    await expect(runReport(rep, d, RANGE)).rejects.toBeInstanceOf(ReportAccessError);
  });

  it("refuses a report whose data is outside the tenant's plan, before running it", async () => {
    const run = vi.fn();
    const d = def({ id: "primary_sales_register", run });
    entitlementsMock.mockResolvedValueOnce({ blockedModules: new Set(["orders"]) });

    await expect(runReport(manager, d, RANGE)).rejects.toThrow(/not included in your plan/);
    expect(run).not.toHaveBeenCalled();
  });

  it("passes a scoped context to the report body", async () => {
    db.users.push({ id: "rep-own", tenantId: TENANT, managerId: "mgr-a" });
    let seen: Record<string, unknown> | null = null;
    const d = def({
      run: async (ctx) => {
        seen = ctx.where({ status: "approved" });
        return [{ ok: true }];
      },
    });
    register(d);

    const rows = await runReport(manager, d, RANGE);

    expect(rows).toEqual([{ ok: true }]);
    expect(seen).toMatchObject({ tenantId: TENANT });
    expect((seen as unknown as { AND: unknown[] }).AND[0]).toEqual({
      repId: { in: ["rep-own"] },
    });
  });
});

describe("SELF_SCOPE fixture is used", () => {
  it("keeps an MR rep-scoped through the runner", async () => {
    const eff = await effectiveScopeFor(rep, SELF_SCOPE, def({ scopeBy: "both" }), RANGE);

    expect(eff.repIds).toEqual(["rep-1"]);
  });
});

describe("scope behind a relation", () => {
  it("nests the clause under the declared path", () => {
    // `Sample` has no `repId` — the rep is a property of the visit the sample
    // was handed over on.
    const d = def({ scopePath: "visit" });

    expect(buildScopeWhere(d, { repIds: ["rep-1"], territoryIds: null }, false)).toEqual({
      visit: { repId: { in: ["rep-1"] } },
    });
  });

  it("stays empty for an unrestricted caller rather than nesting an empty object", () => {
    // `{ visit: {} }` is not "no filter" to Prisma — it means "has a related
    // visit", which on a nullable relation silently drops rows.
    const d = def({ scopePath: "visit" });

    expect(buildScopeWhere(d, { repIds: null, territoryIds: null }, false)).toEqual({});
  });
});
