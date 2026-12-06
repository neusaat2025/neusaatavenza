/**
 * Building the operational organisation tree and retaining the legacy
 * Territory-to-Area fallback during the migration window.
 *
 * New Headquarters own an `hq` root through `headquarterOrgUnitId`; Routes and
 * Areas sit below it. `Territory.orgUnitId` is read only for old tenants until
 * their Headquarters reconciliation is complete.
 *
 * Everything here is pure: plain rows in, plain shapes out, no Prisma. The
 * routes do the reading and writing.
 */

export type OrgUnitKind = "hq" | "zone" | "region" | "area";

/** The order the levels nest in. Index is depth: `hq` is 0. */
export const ORG_LEVELS: readonly OrgUnitKind[] = ["hq", "zone", "area"] as const;

/**
 * The level a unit of this type must sit under.
 *
 * Enforced on the server now. Both clients already encode it -- the web page as
 * `TYPE_META` and the mobile screen as its own copy -- and neither could stop a
 * tree being bent by a direct API call, so the rule lived only where it could
 * not be relied on.
 */
export const PARENT_LEVEL: Record<OrgUnitKind, OrgUnitKind | null> = {
  hq: null,
  zone: "hq",
  // Reserved for reading/migrating old rows; public writes reject Region.
  region: "zone",
  area: "zone",
};

export interface UnitRow {
  id: string;
  name: string;
  type: OrgUnitKind;
  parentId: string | null;
  headUserId?: string | null;
  headName?: string | null;
  memberCount?: number;
}

export interface TerritoryRow {
  id: string;
  name: string;
  city: string;
  orgUnitId: string | null;
  managerId?: string | null;
  managerName?: string | null;
  repCount?: number;
}

export interface TreeNode extends UnitRow {
  depth: number;
  children: TreeNode[];
  /** Legacy Headquarters linked directly to this unit during migration. */
  territories: TerritoryRow[];
  /** Territories on this unit and everything beneath it. */
  territoryCount: number;
}

export interface OrgTree {
  roots: TreeNode[];
  /** Territories with no `orgUnitId`, which no branch of the tree can reach. */
  unmapped: TerritoryRow[];
  totals: {
    units: number;
    territories: number;
    mapped: number;
    unmapped: number;
    /** Areas holding no territory at all — the other half of an incomplete map. */
    emptyAreas: number;
  };
  integrityWarnings: string[];
}

/**
 * Assemble the tree, with territories hanging off it and the strays kept aside.
 *
 * The unmapped list is a first-class part of the return rather than something a
 * caller computes afterwards, because the whole failure mode this addresses is a
 * territory being *absent* from the structure. A tree that renders only what is
 * connected cannot show what is not.
 *
 * A unit whose parent is missing or forms a cycle is surfaced as a root rather
 * than dropped. Losing a branch would hide territories again, which is the exact
 * outcome this is meant to prevent.
 */
export function buildOrgTree(units: UnitRow[], territories: TerritoryRow[]): OrgTree {
  const byUnit = new Map<string, TerritoryRow[]>();
  const unmapped: TerritoryRow[] = [];
  for (const t of territories) {
    if (t.orgUnitId === null) {
      unmapped.push(t);
      continue;
    }
    const list = byUnit.get(t.orgUnitId);
    if (list) list.push(t);
    else byUnit.set(t.orgUnitId, [t]);
  }

  const nodes = new Map<string, TreeNode>();
  for (const u of units) {
    nodes.set(u.id, {
      ...u,
      depth: 0,
      children: [],
      territories: byUnit.get(u.id) ?? [],
      territoryCount: 0,
    });
  }

  // A territory can point at a unit that no longer exists only if the foreign
  // key was bypassed, but a row pointing at another tenant's unit would read as
  // mapped while being unreachable here -- so anything whose unit is not in this
  // set is treated as unmapped rather than silently lost.
  for (const [unitId, list] of byUnit) {
    if (!nodes.has(unitId)) unmapped.push(...list);
  }

  const roots: TreeNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId === null ? undefined : nodes.get(node.parentId);
    if (parent && !descendsFrom(parent, node.id, nodes)) parent.children.push(node);
    else roots.push(node);
  }

  let emptyAreas = 0;
  const integrityWarnings: string[] = [];
  const settled = new Set<string>();
  const settle = (node: TreeNode, depth: number, path: Set<string>): number => {
    if (depth > 64 || path.has(node.id)) {
      integrityWarnings.push(`Hierarchy branch at ${node.name} was truncated because it is cyclic or excessively deep.`);
      return 0;
    }
    if (settled.has(node.id)) return node.territoryCount;
    const nextPath = new Set(path);
    nextPath.add(node.id);
    node.depth = depth;
    node.children.sort(compareNodes);
    node.territories.sort((a, b) => a.name.localeCompare(b.name));
    if (node.type === "area" && node.territories.length === 0) emptyAreas++;
    node.territoryCount =
      node.territories.length +
      node.children.reduce((sum, child) => sum + settle(child, depth + 1, nextPath), 0);
    settled.add(node.id);
    return node.territoryCount;
  };
  roots.sort(compareNodes);
  for (const root of roots) settle(root, 0, new Set());

  return {
    roots,
    unmapped: unmapped.sort((a, b) => a.name.localeCompare(b.name)),
    totals: {
      units: units.length,
      territories: territories.length,
      mapped: territories.length - unmapped.length,
      unmapped: unmapped.length,
      emptyAreas,
    },
    integrityWarnings,
  };
}

/** Shallower levels first, then alphabetical, so the tree reads top-down. */
function compareNodes(a: TreeNode, b: TreeNode): number {
  const byLevel = ORG_LEVELS.indexOf(a.type) - ORG_LEVELS.indexOf(b.type);
  return byLevel !== 0 ? byLevel : a.name.localeCompare(b.name);
}

/** Whether `candidate` is already somewhere above `node`, which would be a cycle. */
function descendsFrom(node: TreeNode, candidateId: string, nodes: Map<string, TreeNode>): boolean {
  const seen = new Set<string>();
  let current: TreeNode | undefined = node;
  while (current && !seen.has(current.id)) {
    if (current.id === candidateId) return true;
    seen.add(current.id);
    current = current.parentId === null ? undefined : nodes.get(current.parentId);
  }
  return false;
}

/* ── Suggesting where an unmapped territory belongs ───────────────────────── */

export interface AreaOption {
  id: string;
  name: string;
}

export interface TerritoryFacts {
  id: string;
  name: string;
  city: string;
  /**
   * The area-type org units the reps working this territory already sit in.
   *
   * The strongest signal available, and it costs nothing: `User.orgUnitId` and
   * `User.territoryId` are set independently today, so in practice the pairing
   * has already been recorded on the people and simply never written to the
   * territory itself.
   */
  repAreaIds: string[];
}

export type SuggestionBasis = "reps" | "name" | "city";

export interface AreaSuggestion {
  areaId: string;
  basis: SuggestionBasis;
  /** Shown to whoever confirms it, so a wrong guess is obvious before it is saved. */
  reason: string;
}

/** Compare unit and territory names without punctuation, case, or a trailing "Area". */
export function normaliseName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s+area$/, "");
}

/**
 * The area this territory most likely belongs to, or null when it is not obvious.
 *
 * Returns a suggestion, never a decision: every caller presents it for
 * confirmation. Guessing wrong here would put a territory's reps, samples and
 * reports under the wrong region, and the cost of being wrong is much higher
 * than the cost of a person clicking.
 *
 * Ambiguity is null, not a coin flip. Two areas matching a name equally well
 * means the answer is genuinely unknown, and offering one of them with the same
 * confidence as a unique match is how a plausible-looking mismapping gets
 * confirmed without being read.
 */
export function suggestArea(
  territory: TerritoryFacts,
  areas: AreaOption[],
): AreaSuggestion | null {
  if (areas.length === 0) return null;
  const known = new Set(areas.map((a) => a.id));
  const nameOf = (id: string) => areas.find((a) => a.id === id)?.name ?? id;

  // 1. The people already agree. Only when they agree unanimously: reps split
  //    across two areas is a question about the org, not an answer about it.
  const repAreas = [...new Set(territory.repAreaIds.filter((id) => known.has(id)))];
  if (repAreas.length === 1) {
    const count = territory.repAreaIds.filter((id) => id === repAreas[0]).length;
    return {
      areaId: repAreas[0]!,
      basis: "reps",
      reason: `${count} rep${count === 1 ? "" : "s"} working this territory already sit${count === 1 ? "s" : ""} in ${nameOf(repAreas[0]!)}`,
    };
  }

  // 2. The names line up. "Bangalore East" against "Bangalore East Area".
  const wanted = normaliseName(territory.name);
  const byName = areas.filter((a) => normaliseName(a.name) === wanted);
  if (byName.length === 1) {
    return {
      areaId: byName[0]!.id,
      basis: "name",
      reason: `Name matches the area "${byName[0]!.name}"`,
    };
  }

  // 3. Failing that, the city — weakest, and only when exactly one area claims it.
  const city = normaliseName(territory.city);
  if (city !== "") {
    const byCity = areas.filter((a) => {
      const area = normaliseName(a.name);
      return area === city || area.startsWith(`${city} `) || area.endsWith(` ${city}`);
    });
    if (byCity.length === 1) {
      return {
        areaId: byCity[0]!.id,
        basis: "city",
        reason: `Only area covering ${territory.city}`,
      };
    }
  }

  return null;
}

/**
 * The headquarters each territory rolls up to, by walking the tree upward.
 *
 * `Doctor.headquarter` was a free-text box on the doctor form, and it was the
 * only HQ the schema recorded. That made it a second, unreconciled answer to a
 * question the org tree already answers: a territory hangs off an area, an area
 * off a region, a region off a zone, a zone off the HQ. Two answers eventually
 * disagree, and the typed one always loses — it is spelt three ways, it is
 * blank on most rows, and nothing updates it when a territory is re-hung.
 *
 * So the box is gone and this is where HQ comes from. Derived rather than
 * stored, because a derived value cannot go stale: re-parent an area and every
 * doctor under it reports against the new HQ on the next run.
 *
 * Returns territory id → HQ name, omitting any territory whose chain does not
 * reach an `hq` unit. A caller renders those as "Not mapped" — which is a true
 * statement about the org tree and a fixable one, unlike the old "Not recorded",
 * which only meant somebody had left a text box empty.
 *
 * Cycle-guarded: the tree comes from user edits, and a walk that cannot
 * terminate is worse than a missing row.
 */
export function headquartersByTerritory(
  units: UnitRow[],
  territories: TerritoryRow[],
): Map<string, string> {
  const byId = new Map(units.map((u) => [u.id, u]));

  /** The `hq` ancestor of a unit, memoised — many territories share a chain. */
  const hqCache = new Map<string, string | null>();
  function hqFor(unitId: string): string | null {
    const cached = hqCache.get(unitId);
    if (cached !== undefined) return cached;

    const seen = new Set<string>();
    const walked: string[] = [];
    let cursor: string | null = unitId;
    let found: string | null = null;

    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      walked.push(cursor);
      const unit: UnitRow | undefined = byId.get(cursor);
      if (!unit) break;
      if (unit.type === "hq") {
        found = unit.name;
        break;
      }
      cursor = unit.parentId;
    }

    // Memoise the whole chain, not just the starting unit: every unit on it has
    // the same answer, and the next territory very likely starts partway along.
    for (const id of walked) hqCache.set(id, found);
    return found;
  }

  const out = new Map<string, string>();
  for (const t of territories) {
    if (!t.orgUnitId) continue;
    const hq = hqFor(t.orgUnitId);
    if (hq) out.set(t.id, hq);
  }
  return out;
}
