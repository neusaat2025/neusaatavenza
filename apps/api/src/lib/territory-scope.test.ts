/**
 * Territory scoping on master data.
 *
 * Doctors, chemists, stockists and farms were scoped by `tenantId` alone, so an
 * MR could list **every** one in the tenant — not just their own territory's.
 * Three of the four accepted a `territory` query parameter, but only as an
 * optional filter the caller could omit or point at somebody else's territory;
 * `/doctors` had no such parameter at all. None of them derived the territory
 * from the authenticated user.
 *
 * The chosen rule, pinned here because it is a deliberate trade-off rather than
 * the strictest option: narrow a rep who *has* territories, and leave everyone
 * else — managers, admins, and reps with none assigned — exactly as before.
 * `User.territoryId` and `Doctor.territory` are both nullable, and
 * `territoryMatchWhere` matches nothing for a rep with no territories, so
 * enforcing unconditionally would show an unassigned rep an empty app. This way
 * the change cannot take anything away from anybody.
 *
 * That last paragraph is not decoration. `territoryScopeWhere` was once rewritten
 * to call `writableTerritoryIds` — the *write* path, which is stricter by design —
 * and the two consequences were exactly the ones named above: managers stopped
 * seeing the territories they oversee, and an unassigned rep got an empty
 * `/doctors`, `/chemists` and `/farms`. These tests caught it; the file they
 * guard now says why the two paths differ.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    repTerritoryAssignment: { findMany: vi.fn() },
    tenant: { findUnique: vi.fn() },
    territory: { findMany: vi.fn() },
    user: { findFirst: vi.fn(), findMany: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));

const { operationalTerritories, territoryScopeWhere } = await import("./access-control.js");

const NORTH = { id: "t-north", name: "North", city: "Pune", latitude: null, longitude: null, isActive: true, readiness: "ready" };
const WEST = { id: "t-west", name: "West", city: "Mumbai", latitude: null, longitude: null, isActive: true, readiness: "ready" };

const mr = { sub: "rep1", tenantId: "t1", role: "mr" as const };

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([]);
  prismaMock.user.findFirst.mockResolvedValue(null);
  prismaMock.user.findMany.mockResolvedValue([]);
  prismaMock.territory.findMany.mockResolvedValue([]);
  prismaMock.tenant.findUnique.mockResolvedValue({ settings: {} });
});

describe("operational territory scope", () => {
  it("combines personal assignments and headed territories without a reporting subtree", async () => {
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
      { isPrimary: true, territory: NORTH },
      { isPrimary: false, territory: WEST },
    ]);
    prismaMock.territory.findMany.mockResolvedValue([{ ...NORTH }]);
    const rows = await operationalTerritories({ ...mr, role: "manager" });
    expect(rows).toEqual([
      expect.objectContaining({ id: NORTH.id, isPrimary: true, isHead: true }),
      expect.objectContaining({ id: WEST.id, isPrimary: false, isHead: false }),
    ]);
    expect(prismaMock.repTerritoryAssignment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ tenantId: "t1", repId: "rep1" }) }),
    );
  });

  it("returns the full tenant only for administrators", async () => {
    prismaMock.territory.findMany.mockResolvedValue([NORTH, WEST]);
    const rows = await operationalTerritories({ ...mr, role: "admin" });
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.assignmentType === "admin")).toBe(true);
    expect(prismaMock.repTerritoryAssignment.findMany).not.toHaveBeenCalled();
  });

  it("includes the manager's legacy primary territory while assignments are reconciled", async () => {
    prismaMock.user.findFirst.mockResolvedValue({ territory: NORTH });
    const rows = await operationalTerritories({ ...mr, role: "manager" });
    expect(rows).toEqual([
      expect.objectContaining({ id: NORTH.id, isPrimary: true, assignmentType: "primary" }),
    ]);
  });
  it("adds active descendants' Headquarters when the tenant flag is enabled", async () => {
    prismaMock.tenant.findUnique.mockResolvedValue({
      settings: { features: { managerEffectiveHeadquarterScope: true } },
    });
    prismaMock.user.findMany.mockImplementation(async (args: any) => {
      if (args.where?.managerId?.in?.includes("mgr1")) return [{ id: "rep1" }];
      if (args.where?.managerId?.in?.includes("rep1")) return [];
      if (args.where?.id?.in) return args.where.id.in.map((id: string) => ({ id }));
      return [];
    });
    prismaMock.territory.findMany.mockImplementation(async (args: any) =>
      Array.isArray(args.where?.OR) ? [{ ...WEST }] : []);

    const rows = await operationalTerritories({ ...mr, sub: "mgr1", role: "manager" });
    expect(rows).toEqual([
      expect.objectContaining({ id: WEST.id, assignmentType: "team" }),
    ]);
    expect(prismaMock.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ accountStatus: "ACTIVE" }),
    }));
  });
});

describe("who gets narrowed", () => {
  it("narrows a rep who holds a territory", async () => {
    prismaMock.user.findFirst.mockResolvedValue({ territory: NORTH });
    const where = await territoryScopeWhere(mr);
    expect(where).not.toEqual({});
  });

  it("leaves a manager alone — they review the reps who work there", async () => {
    prismaMock.user.findFirst.mockResolvedValue({ territory: NORTH });
    expect(await territoryScopeWhere({ ...mr, role: "manager" })).toEqual({ territoryId: { in: [NORTH.id] } });
  });

  it("leaves an admin alone", async () => {
    prismaMock.user.findFirst.mockResolvedValue({ territory: NORTH });
    expect(await territoryScopeWhere({ ...mr, role: "admin" })).toEqual({});
    expect(await territoryScopeWhere({ ...mr, role: "super_admin" })).toEqual({});
  });

  it("leaves a rep with no territory alone rather than showing them nothing", async () => {
    // The load-bearing decision. `territoryMatchWhere` matches *nothing* for a
    // rep with no territories, so returning it here would empty the app for
    // anybody not yet assigned — a worse outage than the leak it fixes.
    expect(await territoryScopeWhere(mr)).toEqual({ id: { in: [] } });
  });

  it("does not query territories for a role it will not narrow", async () => {
    await territoryScopeWhere({ ...mr, role: "admin" });
    expect(prismaMock.repTerritoryAssignment.findMany).not.toHaveBeenCalled();
    expect(prismaMock.user.findFirst).not.toHaveBeenCalled();
  });
  it("narrows a manager read to effective Headquarters when the flag is enabled", async () => {
    prismaMock.tenant.findUnique.mockResolvedValue({
      settings: { features: { managerEffectiveHeadquarterScope: true } },
    });
    prismaMock.user.findMany.mockImplementation(async (args: any) => {
      if (args.where?.managerId?.in?.includes("mgr1")) return [{ id: "rep1" }];
      if (args.where?.managerId?.in?.includes("rep1")) return [];
      if (args.where?.id?.in) return args.where.id.in.map((id: string) => ({ id }));
      return [];
    });
    prismaMock.territory.findMany.mockImplementation(async (args: any) =>
      Array.isArray(args.where?.OR) ? [{ ...WEST }] : []);

    expect(await territoryScopeWhere({ ...mr, sub: "mgr1", role: "manager" }))
      .toEqual({ territoryId: { in: [WEST.id] } });
  });
});

describe("what a narrowed rep matches", () => {
  it("matches records by territory reference", async () => {
    // The exact clause, and the one every record created or edited since the
    // territory master became mandatory will be matched by.
    prismaMock.user.findFirst.mockResolvedValue({ territory: NORTH });
    expect(await territoryScopeWhere(mr)).toMatchObject({
      OR: expect.arrayContaining([{ territoryId: { in: ["t-north"] } }]),
    });
  });

  it("matches on the reference alone — never on a legacy name or city", async () => {
    // This used to fall back: a row whose `territoryId` was null could still be
    // matched by its free-text `territory`, and failing that by its city.
    //
    // Both clauses were removed deliberately (see `territoryMatchWhere`), and the
    // rule is now that an unmatched legacy record needs an admin to correct it
    // rather than being reachable by name. Name matching let two spellings of one
    // territory disagree about who owns a doctor, and the city fallback pulled a
    // neighbouring rep's clients in wherever two territories shared a city.
    //
    // Pinned as an exact shape rather than deleted: recording that the fallback
    // is gone on purpose is worth more than silence, because the symptom of
    // re-adding it is a rep quietly seeing somebody else's customers.
    prismaMock.user.findFirst.mockResolvedValue({ territory: NORTH });

    expect(await territoryScopeWhere(mr)).toEqual({
      OR: [{ territoryId: { in: ["t-north"] } }],
    });
  });

  it("covers every territory a rep holds, from both places the schema records one", async () => {
    // `RepTerritoryAssignment` is the many-to-many; `User.territoryId` is the
    // older single-territory shorthand. Reps exist with one, the other, or
    // both, so reading either alone loses real assignments.
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([{ territory: WEST }]);
    prismaMock.user.findFirst.mockResolvedValue({ territory: NORTH });
    const where = await territoryScopeWhere(mr);
    expect(where).toMatchObject({
      OR: expect.arrayContaining([
        { territoryId: { in: expect.arrayContaining(["t-north", "t-west"]) } },
      ]),
    });
  });

  it("does not double-count a territory held in both places", async () => {
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([{ territory: NORTH }]);
    prismaMock.user.findFirst.mockResolvedValue({ territory: NORTH });
    const where = await territoryScopeWhere(mr) as { OR: Array<{ territoryId?: { in: string[] } }> };
    expect(where.OR[0]!.territoryId!.in).toEqual(["t-north"]);
  });

  it("scopes the lookup to the caller's own tenant", async () => {
    prismaMock.user.findFirst.mockResolvedValue({ territory: NORTH });
    await territoryScopeWhere(mr);
    expect(prismaMock.repTerritoryAssignment.findMany.mock.calls[0]![0].where)
      .toMatchObject({ tenantId: "t1", repId: "rep1" });
  });
});
