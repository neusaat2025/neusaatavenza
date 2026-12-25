/**
 * Territory is a reference to the master now, and the API is what enforces it.
 *
 * `Doctor.territory` and its three siblings were free text. Anything typed into
 * the form was stored, so two records in the same territory could disagree on
 * its spelling, "is this doctor mine?" had to be answered by comparing strings
 * and then cities, and a rep could file a record under a territory that existed
 * nowhere and belonged to nobody.
 *
 * The column is `territoryId`, and it is nullable in the database on purpose:
 * rows predating the master can hold a free-text value matching no master row,
 * and NOT NULL would mean deleting them or inventing territories to satisfy the
 * constraint. Inventing them is exactly what this change exists to stop. So the
 * requirement lives here instead, which is what these tests cover.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    territory: { findFirst: vi.fn(), findMany: vi.fn() },
    tenant: { findUnique: vi.fn() },
    repTerritoryAssignment: { findMany: vi.fn() },
    // `findMany` is the reporting-line walk: a manager's write scope comes from
    // their subtree now, not from a blanket "managers are unlimited".
    user: { findFirst: vi.fn(), findMany: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));

const {
  checkTerritoryWritable,
  resolveTerritoryForWrite,
  resolveTerritoryForUpdate,
  territoryColumns,
  writableTerritoryIds,
} = await import("./access-control.js");

const NORTH = { id: "ter-north", name: "North", city: "Pune" };
const WEST = { id: "ter-west", name: "West", city: "Mumbai" };

const mr = { sub: "rep1", tenantId: "t1", role: "mr" as const };
const admin = { sub: "adm1", tenantId: "t1", role: "admin" as const };

/** The rep holds `held`; the tenant contains whatever `findFirst` is told to find. */
function given(held: Array<{ id: string; name: string; city: string }>) {
  prismaMock.repTerritoryAssignment.findMany.mockResolvedValue(
    held.map((t) => ({ isPrimary: false, territory: t })),
  );
  prismaMock.user.findFirst.mockResolvedValue(null);
}

/** The manager's reporting line: who answers to whom, one level at a time. */
function reports(byManager: Record<string, string[]>) {
  prismaMock.user.findMany.mockImplementation(async (args: any) => {
    // The second query keeps only the active people of the walked line; every
    // one of them is active here.
    if (args?.where?.id?.in) return (args.where.id.in as string[]).map((id) => ({ id }));
    const frontier: string[] = args?.where?.managerId?.in ?? [];
    return frontier.flatMap((id) => (byManager[id] ?? []).map((r) => ({ id: r })));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  given([]);
  reports({});
  prismaMock.territory.findFirst.mockResolvedValue(null);
  prismaMock.territory.findMany.mockResolvedValue([]);
  prismaMock.tenant.findUnique.mockResolvedValue({ settings: {} });
});

describe("who may file under which territory", () => {
  it("refuses a territory that is not in the tenant", async () => {
    prismaMock.territory.findFirst.mockResolvedValue(null);
    const result = await checkTerritoryWritable(admin, "ter-other-tenant");
    expect(result).toMatchObject({ ok: false, status: 400, error: "unknown_territory" });
  });

  it("lets an admin use any territory in their tenant", async () => {
    prismaMock.territory.findFirst.mockResolvedValue(NORTH);
    expect(await checkTerritoryWritable(admin, NORTH.id)).toMatchObject({ ok: true });
    // An admin owns the tenant, so their own assignments are irrelevant and
    // must not even be looked up.
    expect(prismaMock.repTerritoryAssignment.findMany).not.toHaveBeenCalled();
  });

  it("lets a rep use a territory they hold", async () => {
    prismaMock.territory.findFirst.mockResolvedValue(NORTH);
    given([NORTH]);
    expect(await checkTerritoryWritable(mr, NORTH.id)).toMatchObject({ ok: true });
  });

  it("refuses a rep a territory they do not hold", async () => {
    // The point of the whole change: a rep filing a doctor under a colleague's
    // territory puts that doctor in the colleague's list and draws its samples
    // off a shelf this rep never stocked.
    prismaMock.territory.findFirst.mockResolvedValue(WEST);
    given([NORTH]);
    expect(await checkTerritoryWritable(mr, WEST.id)).toMatchObject({
      ok: false,
      status: 403,
      error: "territory_not_assigned",
    });
  });

  it("refuses a rep with no assignment at all, rather than waving them through", async () => {
    // Deliberately the opposite of the read path, which leaves an unassigned rep
    // unscoped so the app is not empty for them. An unscoped read is untidy; an
    // unscoped write files a record under a territory nobody owns.
    prismaMock.territory.findFirst.mockResolvedValue(NORTH);
    given([]);
    expect(await checkTerritoryWritable(mr, NORTH.id)).toMatchObject({
      ok: false,
      status: 403,
      error: "no_territory_assigned",
    });
  });

  // These three replace a single "does not narrow a manager", which was true
  // when `writableTerritoryIds` returned `null` for everyone above a rep. It
  // does not any more, and the old assertion would have kept the loophole it
  // described: a manager could file a record into a territory belonging to a
  // manager they have nothing to do with.
  it("narrows a manager to the territories their line owns", async () => {
    const manager = { ...mr, sub: "mgr1", role: "manager" as const };
    reports({ mgr1: ["rep1"] });
    prismaMock.territory.findMany.mockResolvedValue([{ id: WEST.id }]);

    expect(await writableTerritoryIds(manager)).toEqual([WEST.id]);

    prismaMock.territory.findFirst.mockResolvedValue(WEST);
    expect(await checkTerritoryWritable(manager, WEST.id)).toMatchObject({ ok: true });

    prismaMock.territory.findFirst.mockResolvedValue(NORTH);
    expect(await checkTerritoryWritable(manager, NORTH.id)).toMatchObject({
      ok: false,
      status: 403,
      error: "territory_not_assigned",
    });
  });

  it("asks about the whole subtree, not only the direct reports, when inherited scope is on", async () => {
    // A manager-of-managers is the case that breaks if the walk stops at one
    // level: their juniors' territories disappear from their own write scope,
    // and they can no longer fix a record two levels down. Since 1.3.11 the
    // line's Headquarters are inherited only where the company switches on
    // `managerEffectiveHeadquarterScope`.
    const manager = { ...mr, sub: "mgr1", role: "manager" as const };
    prismaMock.tenant.findUnique.mockResolvedValue({ settings: { features: { managerEffectiveHeadquarterScope: true } } });
    prismaMock.territory.findMany.mockResolvedValue([]);
    reports({ mgr1: ["mgr2"], mgr2: ["rep1"] });

    await writableTerritoryIds(manager);

    const lineQuery = prismaMock.territory.findMany.mock.calls
      .map((call: any[]) => call[0].where)
      .find((where: any) => where.OR);
    const asked: string[] = lineQuery.OR[0].managerId.in;
    // Themselves included — a manager who personally owns a territory must keep
    // it even with no reports at all.
    expect([...asked].sort()).toEqual(["mgr1", "mgr2", "rep1"]);
  });

  it("keeps a manager to their own Headquarters when inherited scope is off, the default", async () => {
    const manager = { ...mr, sub: "mgr1", role: "manager" as const };
    prismaMock.tenant.findUnique.mockResolvedValue({ settings: {} });
    prismaMock.territory.findMany.mockResolvedValue([]);
    reports({ mgr1: ["mgr2"], mgr2: ["rep1"] });

    await writableTerritoryIds(manager);

    const lineQuery = prismaMock.territory.findMany.mock.calls
      .map((call: any[]) => call[0].where)
      .find((where: any) => where.OR);
    expect(lineQuery).toBeUndefined();
  });

  it("refuses a manager whose line owns no territory, rather than opening it up", async () => {
    // The dangerous direction: an empty allow-list is an empty JS array, which
    // is truthy, so the mistake that turns this into "may write anywhere" is
    // one character wide and invisible on the page.
    const manager = { ...mr, sub: "mgr1", role: "manager" as const };
    prismaMock.territory.findMany.mockResolvedValue([]);
    prismaMock.territory.findFirst.mockResolvedValue(WEST);

    expect(await writableTerritoryIds(manager)).toEqual([]);
    expect(await checkTerritoryWritable(manager, WEST.id)).toMatchObject({
      ok: false,
      status: 403,
      error: "no_territory_assigned",
    });
  });
});

describe("resolving from a spreadsheet, which carries a name not an id", () => {
  it("accepts an exact name, case and spacing aside", async () => {
    prismaMock.territory.findMany.mockResolvedValue([{ id: NORTH.id }]);
    prismaMock.territory.findFirst.mockResolvedValue(NORTH);
    const result = await resolveTerritoryForWrite(admin, { territory: "  north " });
    expect(result).toMatchObject({ ok: true, territory: { id: NORTH.id } });
  });

  it("refuses a name that matches no master row rather than guessing", async () => {
    // A fuzzy match would be deciding which territory "Chennai Sth" meant, and a
    // wrong guess silently moves the record into another rep's list.
    prismaMock.territory.findMany.mockResolvedValue([]);
    expect(await resolveTerritoryForWrite(admin, { territory: "Chennai Sth" })).toMatchObject({
      ok: false,
      status: 400,
      error: "unknown_territory",
    });
  });

  it("refuses an ambiguous name rather than picking one", async () => {
    prismaMock.territory.findMany.mockResolvedValue([{ id: "a" }, { id: "b" }]);
    expect(await resolveTerritoryForWrite(admin, { territory: "North" })).toMatchObject({
      ok: false,
      error: "ambiguous_territory",
    });
  });

  it("refuses a write that names no territory at all", async () => {
    expect(await resolveTerritoryForWrite(admin, {})).toMatchObject({
      ok: false,
      status: 400,
      error: "territory_required",
    });
  });

  it("prefers the id when both are supplied, because the form sends the id", async () => {
    prismaMock.territory.findFirst.mockResolvedValue(NORTH);
    await resolveTerritoryForWrite(admin, { territoryId: NORTH.id, territory: "stale name" });
    expect(prismaMock.territory.findMany).not.toHaveBeenCalled();
    expect(prismaMock.territory.findFirst.mock.calls[0]![0].where).toMatchObject({ id: NORTH.id });
  });
});

describe("updates", () => {
  it("leaves territory alone when the edit says nothing about it", async () => {
    const result = await resolveTerritoryForUpdate(admin, {}, { territoryId: NORTH.id });
    expect(result).toEqual({ ok: true, territory: null });
    expect(territoryColumns(result as { territory: null })).toEqual({});
  });

  it("demands one when the record still has no reference", async () => {
    // How the rows the backfill could not match get fixed: the next person to
    // edit the record is asked, once, and from the master list.
    expect(await resolveTerritoryForUpdate(admin, {}, { territoryId: null })).toMatchObject({
      ok: false,
      status: 400,
      error: "territory_required",
    });
  });

  it("re-checks permission when the edit moves the record", async () => {
    prismaMock.territory.findFirst.mockResolvedValue(WEST);
    given([NORTH]);
    expect(
      await resolveTerritoryForUpdate(mr, { territoryId: WEST.id }, { territoryId: NORTH.id }),
    ).toMatchObject({ ok: false, error: "territory_not_assigned" });
  });
});

describe("what gets written", () => {
  it("writes the master's spelling into the legacy column, not the caller's", async () => {
    // The free-text column is kept in step rather than dropped, so exports and
    // reports still reading it stay correct through the transition — and it is
    // the master's name that goes in, whatever the caller typed.
    prismaMock.territory.findFirst.mockResolvedValue(NORTH);
    const result = await resolveTerritoryForWrite(admin, { territoryId: NORTH.id });
    expect(result.ok).toBe(true);
    expect(territoryColumns(result as { territory: { id: string; name: string } })).toEqual({
      territoryId: "ter-north",
      territory: "North",
    });
  });
});
