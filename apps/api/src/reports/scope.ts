import { prisma } from "../db.js";
import type { AuthContext } from "../lib/access-control.js";
import { isTenantAdmin } from "../lib/access-control.js";
import { repTerritories } from "../services/coverage-universe.service.js";

/**
 * Who may see which rows in a report.
 *
 * Three tiers:
 *
 * | role                     | sees                                                      |
 * |--------------------------|-----------------------------------------------------------|
 * | `mr`                     | only their own rows                                       |
 * | `manager` / territory head | everything in the territories they head, whoever did it, plus their own direct reports |
 * | `admin` / `super_admin`  | the whole tenant                                          |
 *
 * ## Why this is not `visibleRepIds()`
 *
 * `visibleRepIds` (`lib/access-control.ts`) resolves `User.managerId` and filters
 * to `role: "mr"`. That answers "who reports to me", which is a *different and
 * usually smaller* set than "what do I run". A territory head needs the second.
 * `visibleRepIds` is still used here — it contributes the direct-reports arm —
 * but on its own it would quietly under-report a manager's own territories.
 *
 * ## The three ways scope is owned
 *
 * Unioned, because the schema records ownership in three independent places and
 * a real manager usually has more than one of them:
 *
 * 1. `Territory.managerId` — territories headed directly.
 * 2. `OrgUnit.headUserId` plus the `OrgUnit.parentId` tree — an area, region or
 *    zone, walked down to every `Territory.orgUnitId` beneath it. This is what
 *    makes manager-of-managers roll-up work, and it is why this does not chase
 *    `User.managerId` chains: the org tree already expresses the hierarchy, and
 *    walking it is one query per level rather than one per manager.
 * 3. `User.managerId` — direct line reports, wherever they happen to work.
 *
 * `User.managerId` and the `OrgUnit` tree are independent, with no constraint
 * keeping them consistent, so they can disagree. The rule adopted here:
 * **`OrgUnit` is the authority for geographic roll-up, and `managerId` only adds
 * a manager's own direct reports on top.** Neither is allowed to shrink the other.
 */
export interface ReportScope {
  /** Tenant-wide. `repIds`/`territoryIds` are empty and must not be consulted. */
  unrestricted: boolean;
  /**
   * This user may only ever see their own rows — an MR.
   *
   * Carried explicitly rather than inferred from `repIds.length === 1`, because a
   * manager can legitimately have exactly one rep, and inferring would silently
   * strip their territory scope.
   */
  selfOnly: boolean;
  /** Reps whose rows are visible: direct reports plus everyone working my territories. */
  repIds: string[];
  /** Territories whose rows are visible: headed directly, or via the OrgUnit subtree. */
  territoryIds: string[];
}

/** How a report's rows are keyed, and therefore how scope is applied to them. */
export type ScopeBy =
  /** Rows carry a rep: DCR, expense, attendance, visit-activity. */
  | "rep"
  /** Rows carry a territory but no rep: stock, coverage universe, master data. */
  | "territory"
  /** Rows carry both: visits and sales. Admitted by either. */
  | "both"
  /**
   * Tenant-wide by nature: rate cards, policy tables, product price lists.
   *
   * Not a way to opt out of scoping. It says the rows belong to the company
   * rather than to a rep or a territory, so there is no narrower answer — the
   * tenant clause is the whole of the boundary.
   */
  | "tenant";

/** Every territory under these org units, walked down the `parentId` tree. */
async function territoriesUnderOrgUnits(
  tenantId: string,
  headUserId: string,
): Promise<string[]> {
  const headed = await prisma.orgUnit.findMany({
    where: { tenantId, headUserId },
    select: { id: true },
  });
  if (headed.length === 0) return [];

  const allUnits = await prisma.orgUnit.findMany({
    where: { tenantId },
    select: { id: true, parentId: true, type: true },
  });
  const unitById = new Map(allUnits.map((unit) => [unit.id, unit]));

  // Breadth-first down the tree. Bounded by `seen` so a cycle introduced by bad
  // data cannot spin here — `parentId` has no constraint preventing one.
  const seen = new Set<string>(headed.map((u) => u.id));
  let frontier = [...seen];
  while (frontier.length) {
    const children = await prisma.orgUnit.findMany({
      where: { tenantId, parentId: { in: frontier } },
      select: { id: true },
    });
    frontier = children.map((c) => c.id).filter((id) => !seen.has(id));
    for (const id of frontier) seen.add(id);
  }

  // New Headquarters link to the root HQ. A head of a Route, Region or Area
  // therefore needs the ancestor root as well as the descendant units used by
  // the legacy Area mapping.
  const rootIds = new Set<string>();
  for (const headedUnit of headed) {
    let cursor = unitById.get(headedUnit.id);
    const visited = new Set<string>();
    while (cursor && !visited.has(cursor.id)) {
      visited.add(cursor.id);
      if (cursor.type === "hq") {
        rootIds.add(cursor.id);
        break;
      }
      cursor = cursor.parentId ? unitById.get(cursor.parentId) : undefined;
    }
  }

  const territories = await prisma.territory.findMany({
    where: {
      tenantId,
      OR: [
        // New model: the operational Headquarter owns the root HQ unit.
        { headquarterOrgUnitId: { in: [...rootIds] } },
        // Compatibility fallback while existing Area mappings are reconciled.
        { orgUnitId: { in: [...seen] } },
      ],
    },
    select: { id: true },
  });
  return territories.map((t) => t.id);
}

/** Everyone working any of these territories, from both places an assignment lives. */
async function repsInTerritories(
  tenantId: string,
  territoryIds: string[],
): Promise<string[]> {
  if (territoryIds.length === 0) return [];

  // Both, for the same reason `repTerritories` reads both: a rep may hold the
  // many-to-many assignment, the legacy single column, or both.
  const [assigned, legacy] = await Promise.all([
    prisma.repTerritoryAssignment.findMany({
      where: { tenantId, territoryId: { in: territoryIds } },
      select: { repId: true },
    }),
    prisma.user.findMany({
      where: { tenantId, territoryId: { in: territoryIds } },
      select: { id: true },
    }),
  ]);

  return [...new Set([...assigned.map((a) => a.repId), ...legacy.map((u) => u.id)])];
}

/**
 * Resolve what this user is allowed to see.
 *
 * One call per report run, in the runner — never in a report body.
 */
export async function resolveReportScope(user: AuthContext): Promise<ReportScope> {
  if (isTenantAdmin(user)) {
    return { unrestricted: true, selfOnly: false, repIds: [], territoryIds: [] };
  }

  if (user.role === "mr") {
    // Their territories are still resolved: a territory-grain report (the sample
    // shelf, the doctor master) has no rep column to filter on, and a rep is
    // entitled to see the territory they work.
    const own = await repTerritories(user.tenantId, user.sub);
    return {
      unrestricted: false,
      selfOnly: true,
      repIds: [user.sub],
      territoryIds: own.ids,
    };
  }

  // Manager / territory head.
  const [headedDirectly, viaOrgUnits, directReports] = await Promise.all([
    prisma.territory.findMany({
      where: { tenantId: user.tenantId, managerId: user.sub },
      select: { id: true },
    }),
    territoriesUnderOrgUnits(user.tenantId, user.sub),
    // Deliberately not `visibleRepIds`: that filters to `role: "mr"`, which would
    // drop a junior manager reporting to this one.
    prisma.user.findMany({
      where: { tenantId: user.tenantId, managerId: user.sub },
      select: { id: true },
    }),
  ]);

  const territoryIds = [
    ...new Set([...headedDirectly.map((t) => t.id), ...viaOrgUnits]),
  ];
  const repIds = [
    ...new Set([
      ...directReports.map((u) => u.id),
      ...(await repsInTerritories(user.tenantId, territoryIds)),
    ]),
  ];

  return { unrestricted: false, selfOnly: false, repIds, territoryIds };
}

/** Which column on this model carries the rep and the territory. */
export interface ScopeColumns {
  /** Default `repId`. Some models use `mrId`. */
  rep?: string;
  /** Default `territoryId`. */
  territory?: string;
}

/**
 * The Prisma `where` fragment that narrows a report's rows to this scope.
 *
 * Spread into the report's own `where`. Returns `{}` only when the caller is
 * genuinely unrestricted.
 *
 * **An empty allow-list must match nothing, not everything.** A manager who heads
 * no territory and has no reports gets `{ repId: { in: [] } }`, which Prisma
 * resolves to zero rows. Returning `{}` there — the shape of this bug in most
 * codebases — would hand them the entire tenant.
 *
 * **An MR is rep-scoped even on a `"both"` report.** Visits and sales carry a
 * territory as well as a rep, and admitting either would show a rep their
 * colleagues' work merely because it happened in a shared territory. `"both"` is
 * there to *widen* a manager's view, not a rep's.
 */
export function scopeWhere(
  scope: ReportScope,
  scopeBy: ScopeBy,
  columns: ScopeColumns = {},
): Record<string, unknown> {
  if (scope.unrestricted) return {};

  const repCol = columns.rep ?? "repId";
  const territoryCol = columns.territory ?? "territoryId";
  const byRep = { [repCol]: { in: scope.repIds } };
  const byTerritory = { [territoryCol]: { in: scope.territoryIds } };

  switch (scopeBy) {
    case "tenant":
      // Rows belonging to the company rather than to a rep or a territory —
      // rate cards, price lists. The tenant clause is the whole boundary.
      return {};
    case "rep":
      return byRep;
    case "territory":
      return byTerritory;
    case "both":
      return scope.selfOnly ? byRep : { OR: [byRep, byTerritory] };
  }
}
