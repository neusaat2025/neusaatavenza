// The tree has to show what is *missing* from it, not only what is in it.
//
// A territory with no `orgUnitId` is unreachable from every branch -- and, in
// `reports/scope.ts`, unreachable from every org-unit-scoped report, which comes
// back empty rather than failing. So the interesting assertions here are mostly
// about strays: territories that point nowhere, point at a deleted unit, or sit
// under an area whose parent chain is broken.
import { describe, expect, it } from "vitest";
import {
  buildOrgTree,
  normaliseName,
  suggestArea,
  type TerritoryRow,
  type UnitRow,
} from "./org-mapping.js";

const unit = (id: string, type: UnitRow["type"], parentId: string | null, name = id): UnitRow => ({
  id,
  name,
  type,
  parentId,
});

const territory = (id: string, orgUnitId: string | null, name = id, city = "Chennai"): TerritoryRow => ({
  id,
  name,
  city,
  orgUnitId,
});

/** HQ → zone → 2 regions → 2 areas each. */
const TREE: UnitRow[] = [
  unit("hq", "hq", null, "Head Office"),
  unit("z1", "zone", "hq", "South Zone"),
  unit("r1", "region", "z1", "Bangalore Region"),
  unit("r2", "region", "z1", "Chennai Region"),
  unit("a1", "area", "r1", "Bangalore East Area"),
  unit("a2", "area", "r1", "Bangalore West Area"),
  unit("a3", "area", "r2", "Chennai North Area"),
  unit("a4", "area", "r2", "Chennai South Area"),
];

/** Walk to a node by id. */
function find(tree: ReturnType<typeof buildOrgTree>, id: string) {
  const stack = [...tree.roots];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.id === id) return node;
    stack.push(...node.children);
  }
  throw new Error(`no node ${id}`);
}

describe("buildOrgTree", () => {
  it("nests the levels and hangs territories off their area", () => {
    const tree = buildOrgTree(TREE, [
      territory("t1", "a1", "Bangalore East"),
      territory("t2", "a3", "Chennai North"),
    ]);

    expect(tree.roots).toHaveLength(1);
    expect(tree.roots[0]!.id).toBe("hq");
    expect(find(tree, "a1").territories.map((t) => t.id)).toEqual(["t1"]);
    expect(find(tree, "a2").territories).toEqual([]);
    expect(tree.unmapped).toEqual([]);
  });

  it("rolls the territory count up every level", () => {
    const tree = buildOrgTree(TREE, [
      territory("t1", "a1"),
      territory("t2", "a2"),
      territory("t3", "a3"),
    ]);

    expect(find(tree, "a1").territoryCount).toBe(1);
    expect(find(tree, "r1").territoryCount).toBe(2);
    expect(find(tree, "r2").territoryCount).toBe(1);
    expect(find(tree, "z1").territoryCount).toBe(3);
    expect(find(tree, "hq").territoryCount).toBe(3);
  });

  it("keeps an unmapped territory where it can be seen", () => {
    // The failure this whole module exists for. It must not simply be absent.
    const tree = buildOrgTree(TREE, [territory("t1", "a1"), territory("t2", null, "Erode")]);

    expect(tree.unmapped.map((t) => t.id)).toEqual(["t2"]);
    expect(tree.totals).toMatchObject({ territories: 2, mapped: 1, unmapped: 1 });
    // And it is nowhere in the tree, which is the point of listing it separately.
    expect(find(tree, "hq").territoryCount).toBe(1);
  });

  it("treats a territory pointing at an unknown unit as unmapped", () => {
    // Cross-tenant or deleted: it claims to be mapped, but no branch reaches it,
    // so reporting will lose it exactly as if it were null.
    const tree = buildOrgTree(TREE, [territory("t1", "gone")]);

    expect(tree.unmapped.map((t) => t.id)).toEqual(["t1"]);
    expect(tree.totals.unmapped).toBe(1);
  });

  it("counts areas holding nothing", () => {
    const tree = buildOrgTree(TREE, [territory("t1", "a1")]);
    expect(tree.totals.emptyAreas).toBe(3);
  });

  it("surfaces an orphaned branch as a root rather than dropping it", () => {
    // Losing the branch would hide its territories again — the very thing this
    // view exists to prevent.
    const tree = buildOrgTree(
      [...TREE, unit("a9", "area", "missing-region", "Orphan Area")],
      [territory("t9", "a9")],
    );

    expect(tree.roots.map((r) => r.id)).toContain("a9");
    expect(find(tree, "a9").territories.map((t) => t.id)).toEqual(["t9"]);
    expect(tree.unmapped).toEqual([]);
  });

  it("terminates on a cycle instead of recursing forever", () => {
    const cyclic: UnitRow[] = [
      unit("x", "zone", "y"),
      unit("y", "region", "x"),
      unit("a", "area", "y"),
    ];
    const tree = buildOrgTree(cyclic, [territory("t1", "a")]);

    // One of the two is broken out as a root; both remain reachable, and the
    // territory is not lost.
    const ids: string[] = [];
    const walk = (n: (typeof tree.roots)[number]) => {
      ids.push(n.id);
      n.children.forEach(walk);
    };
    tree.roots.forEach(walk);
    expect(new Set(ids)).toEqual(new Set(["x", "y", "a"]));
    expect(tree.unmapped).toEqual([]);
  });

  it("orders levels top-down and names alphabetically", () => {
    const tree = buildOrgTree(TREE, []);
    expect(find(tree, "z1").children.map((c) => c.name)).toEqual([
      "Bangalore Region",
      "Chennai Region",
    ]);
  });

  it("reports totals for a tenant with no tree at all", () => {
    const tree = buildOrgTree([], [territory("t1", null), territory("t2", null)]);
    expect(tree.roots).toEqual([]);
    expect(tree.totals).toMatchObject({ units: 0, territories: 2, mapped: 0, unmapped: 2 });
  });
});

describe("suggestArea", () => {
  const AREAS = [
    { id: "a1", name: "Bangalore East Area" },
    { id: "a2", name: "Bangalore West Area" },
    { id: "a3", name: "Chennai North Area" },
  ];

  it("follows the reps, who already carry the answer", () => {
    const s = suggestArea(
      { id: "t1", name: "Something Else", city: "Nowhere", repAreaIds: ["a2", "a2", "a2"] },
      AREAS,
    );
    expect(s?.areaId).toBe("a2");
    expect(s?.basis).toBe("reps");
    expect(s?.reason).toContain("3 reps");
    expect(s?.reason).toContain("Bangalore West Area");
  });

  it("refuses to guess when the reps disagree", () => {
    // Split reps are a question about the org, not an answer about it.
    const s = suggestArea(
      { id: "t1", name: "Unmatchable", city: "Nowhere", repAreaIds: ["a1", "a2"] },
      AREAS,
    );
    expect(s).toBeNull();
  });

  it("matches the name, ignoring the trailing 'Area'", () => {
    const s = suggestArea(
      { id: "t1", name: "Bangalore East", city: "Bangalore", repAreaIds: [] },
      AREAS,
    );
    expect(s?.areaId).toBe("a1");
    expect(s?.basis).toBe("name");
  });

  it("prefers the reps over a name that says otherwise", () => {
    const s = suggestArea(
      { id: "t1", name: "Bangalore East", city: "Bangalore", repAreaIds: ["a3"] },
      AREAS,
    );
    expect(s?.areaId).toBe("a3");
    expect(s?.basis).toBe("reps");
  });

  it("falls back to the city only when exactly one area claims it", () => {
    const one = suggestArea(
      { id: "t1", name: "Zone 7", city: "Chennai", repAreaIds: [] },
      AREAS,
    );
    expect(one?.areaId).toBe("a3");
    expect(one?.basis).toBe("city");

    // Two Bangalore areas: genuinely unknown.
    const ambiguous = suggestArea(
      { id: "t2", name: "Zone 8", city: "Bangalore", repAreaIds: [] },
      AREAS,
    );
    expect(ambiguous).toBeNull();
  });

  it("returns nothing rather than something plausible", () => {
    expect(
      suggestArea({ id: "t1", name: "Kochi Central", city: "Kochi", repAreaIds: [] }, AREAS),
    ).toBeNull();
    expect(suggestArea({ id: "t1", name: "Anything", city: "Any", repAreaIds: [] }, [])).toBeNull();
  });

  it("ignores a rep sitting in a unit that is not on offer", () => {
    // A rep in another tenant's area, or in a unit since deleted.
    const s = suggestArea(
      { id: "t1", name: "Bangalore East", city: "Bangalore", repAreaIds: ["ghost"] },
      AREAS,
    );
    expect(s?.basis).toBe("name");
  });
});

describe("normaliseName", () => {
  it("ignores case, punctuation and a trailing Area", () => {
    expect(normaliseName("Bangalore East Area")).toBe("bangalore east");
    expect(normaliseName("  BANGALORE-EAST  ")).toBe("bangalore east");
    expect(normaliseName("Bangalore East")).toBe("bangalore east");
  });

  it("does not eat 'Area' when it is the whole name", () => {
    // "Area" alone normalises to "area", not to nothing — an empty key would
    // match every other blank and mismap them together.
    expect(normaliseName("Area")).toBe("area");
  });
});
