// Where a doctor's headquarters comes from, now that nobody types it.
//
// `Doctor.headquarter` was a free-text box on the doctor form and the only HQ
// the schema recorded — which made it a second answer to a question the org tree
// already answers: territory → area → region → zone → HQ. Two answers to one
// question eventually disagree, and the typed one always lost. It was spelt
// three ways, blank on most rows, and nothing updated it when a territory was
// re-hung under a different area.
//
// The box is gone and this is the replacement. It is pure — plain rows in, a map
// out — so the cases worth worrying about can be written down rather than
// reasoned about: a chain that stops short of an HQ, a tree someone has bent
// into a cycle, and the ordinary four-level walk.
import { describe, expect, it } from "vitest";
import { headquartersByTerritory, type TerritoryRow, type UnitRow } from "./org-mapping.js";

const unit = (id: string, type: UnitRow["type"], parentId: string | null, name = id): UnitRow =>
  ({ id, name, type, parentId });

const territory = (id: string, orgUnitId: string | null): TerritoryRow =>
  ({ id, name: id, city: "Pune", orgUnitId });

/** A complete four-level tree: one HQ, two zones, a region and two areas. */
const TREE: UnitRow[] = [
  unit("hq1", "hq", null, "Mumbai HQ"),
  unit("z1", "zone", "hq1", "West Zone"),
  unit("r1", "region", "z1", "Maharashtra"),
  unit("a1", "area", "r1", "Pune City"),
  unit("a2", "area", "r1", "Pune Rural"),
];

describe("walking up to the headquarters", () => {
  it("resolves a territory through the full four levels", () => {
    const hq = headquartersByTerritory(TREE, [territory("t1", "a1")]);
    expect(hq.get("t1")).toBe("Mumbai HQ");
  });

  it("gives two territories under one region the same HQ", () => {
    // The point of deriving it: they cannot disagree, whereas two typed boxes
    // routinely did — "Mumbai", "Mumbai HQ", "mumbai hq".
    const hq = headquartersByTerritory(TREE, [territory("t1", "a1"), territory("t2", "a2")]);
    expect(hq.get("t1")).toBe("Mumbai HQ");
    expect(hq.get("t2")).toBe("Mumbai HQ");
  });

  it("follows a second HQ's branch to that HQ, not the first one found", () => {
    const twoHqs = [
      ...TREE,
      unit("hq2", "hq", null, "Chennai HQ"),
      unit("z2", "zone", "hq2", "South Zone"),
      unit("a3", "area", "z2", "Coimbatore"),
    ];
    const hq = headquartersByTerritory(twoHqs, [territory("t1", "a1"), territory("t3", "a3")]);
    expect(hq.get("t1")).toBe("Mumbai HQ");
    expect(hq.get("t3")).toBe("Chennai HQ");
  });

  it("resolves a territory hung straight onto the HQ", () => {
    // Legal, if unusual — a small company with no zones at all.
    const hq = headquartersByTerritory(TREE, [territory("t9", "hq1")]);
    expect(hq.get("t9")).toBe("Mumbai HQ");
  });
});

describe("the territories that do not resolve", () => {
  it("omits one with no org unit at all", () => {
    // The unmapped-territory case `buildOrgTree` exists to surface. Omitted
    // rather than given a placeholder, so the caller decides what to show.
    const hq = headquartersByTerritory(TREE, [territory("t1", null)]);
    expect(hq.has("t1")).toBe(false);
  });

  it("omits one whose chain never reaches an HQ", () => {
    // A zone with no parent is a half-built tree, not an HQ. Inventing one here
    // would report doctors against a headquarters that does not exist.
    const orphaned = [unit("z9", "zone", null, "Orphan Zone"), unit("a9", "area", "z9")];
    const hq = headquartersByTerritory(orphaned, [territory("t1", "a9")]);
    expect(hq.has("t1")).toBe(false);
  });

  it("omits one pointing at a unit that is not there", () => {
    const hq = headquartersByTerritory(TREE, [territory("t1", "deleted-unit")]);
    expect(hq.has("t1")).toBe(false);
  });

  it("terminates on a cycle instead of hanging", () => {
    // The tree comes from user edits through the org screens. A walk that
    // cannot terminate takes the report worker down, which is worse than a
    // missing row — and much harder to attribute to a bad parent link.
    const cyclic = [
      unit("a1", "area", "r1"),
      unit("r1", "region", "z1"),
      unit("z1", "zone", "a1"),
    ];
    const hq = headquartersByTerritory(cyclic, [territory("t1", "a1")]);
    expect(hq.has("t1")).toBe(false);
  });

  it("does not let one broken chain poison a good one that shares it", () => {
    // The walk memoises whole chains, so a wrong answer cached from a cycle
    // would spread to every territory hanging off any unit on it.
    const mixed = [...TREE, unit("z9", "zone", null, "Orphan Zone"), unit("a9", "area", "z9")];
    const hq = headquartersByTerritory(mixed, [territory("t1", "a1"), territory("t9", "a9")]);
    expect(hq.get("t1")).toBe("Mumbai HQ");
    expect(hq.has("t9")).toBe(false);
  });
});
