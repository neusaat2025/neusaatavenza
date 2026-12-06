import type { AuthContext } from "../lib/access-control.js";
import { prisma } from "../db.js";
import { canRun } from "./registry.js";
import type { ReportScope, ScopeColumns } from "./scope.js";
import { resolveReportScope } from "./scope.js";
import type { ReportContext, ReportDefinition, ReportFilters, ReportRow } from "./types.js";
import { accessAtLeast, permissionForUser } from "../routes/rbac.js";
import { getTenantEntitlements } from "../services/entitlements/entitlements.service.js";
import { reportInPlan } from "./entitlement.js";

/**
 * Running a report: resolve who may see what, fold that into the query, execute.
 *
 * The whole point of doing this here rather than in each report is that a report
 * body **cannot** forget it. `ctx.where()` already carries the tenant and the
 * caller's scope; a report that builds a bare `where` object instead is caught
 * by the registry test.
 */

/**
 * An allow-list per axis, where `null` means "no limit on this axis".
 *
 * The tri-state matters. An empty array and "unrestricted" are opposites —
 * `[]` must match no rows — and collapsing them is the single most common way a
 * scoping layer leaks. An admin who filters by territory alone still has no
 * limit on reps, which a plain `string[]` could not express.
 */
export interface EffectiveScope {
  repIds: string[] | null;
  territoryIds: string[] | null;
}

function intersect(a: string[] | null, b: string[] | null): string[] | null {
  if (a === null) return b;
  if (b === null) return a;
  const inB = new Set(b);
  return a.filter((id) => inB.has(id));
}

/** Everyone working any of these territories — both places an assignment lives. */
async function repsInTerritories(tenantId: string, territoryIds: string[]): Promise<string[]> {
  if (territoryIds.length === 0) return [];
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
 * Combine what the caller is *allowed* to see with what they *asked* for.
 *
 * The order matters and is one-directional: a requested filter can only ever
 * narrow. A manager passing another manager's rep id gets the intersection —
 * which is empty — rather than that rep's rows.
 *
 * A territory filter on a **rep-keyed** report is resolved to the reps working
 * those territories, because such a report has no territory column to filter on.
 * Without this, asking a DCR report for "Chennai South" would silently ignore
 * the filter and return every rep the caller can see.
 */
export async function effectiveScopeFor(
  user: AuthContext,
  scope: ReportScope,
  definition: ReportDefinition,
  filters: ReportFilters,
): Promise<EffectiveScope> {
  const allowedReps = scope.unrestricted ? null : scope.repIds;
  const allowedTerritories = scope.unrestricted ? null : scope.territoryIds;

  const requestedReps = filters.repIds?.length ? filters.repIds : null;
  const requestedTerritories = filters.territoryIds?.length ? filters.territoryIds : null;

  let repRequest = requestedReps;
  if (definition.scopeBy === "rep" && requestedTerritories) {
    const viaTerritory = await repsInTerritories(user.tenantId, requestedTerritories);
    repRequest = intersect(repRequest, viaTerritory);
  }

  return {
    repIds: intersect(allowedReps, repRequest),
    territoryIds: intersect(allowedTerritories, requestedTerritories),
  };
}

/** The scope clause for a report, given its keying and the effective allow-lists. */
export function buildScopeWhere(
  definition: ReportDefinition,
  effective: EffectiveScope,
  selfOnly: boolean,
  columns?: ScopeColumns,
): Record<string, unknown> {
  const repCol = columns?.rep ?? definition.scopeColumns?.rep ?? "repId";
  const territoryCol = columns?.territory ?? definition.scopeColumns?.territory ?? "territoryId";

  const byRep =
    effective.repIds === null ? null : { [repCol]: { in: effective.repIds } };
  const byTerritory =
    effective.territoryIds === null ? null : { [territoryCol]: { in: effective.territoryIds } };

  const clause = ((): Record<string, unknown> => {
    switch (definition.scopeBy) {
      case "tenant":
        return {};
      case "rep":
        return byRep ?? {};
      case "territory":
        return byTerritory ?? {};
      case "both": {
        // An MR stays rep-scoped even here: visits and sales carry a territory
        // as well as a rep, and admitting either would show a rep their
        // colleagues' work merely because it happened in a territory they share.
        if (selfOnly) return byRep ?? {};
        if (byRep && byTerritory) return { OR: [byRep, byTerritory] };
        return byRep ?? byTerritory ?? {};
      }
    }
  })();

  // An empty clause must stay empty rather than becoming `{ visit: {} }`, which
  // Prisma reads as "has a related visit" — a filter, and on a nullable relation
  // a row-dropping one.
  if (!definition.scopePath || Object.keys(clause).length === 0) return clause;
  return { [definition.scopePath]: clause };
}

export class ReportAccessError extends Error {
  readonly status = 403;
  constructor(message: string) {
    super(message);
    this.name = "ReportAccessError";
  }
}

/** Build the context a report body receives. Exported for tests. */
export function buildContext(
  user: AuthContext,
  scope: ReportScope,
  definition: ReportDefinition,
  filters: ReportFilters,
  effective: EffectiveScope,
): ReportContext {
  const scopeClause = buildScopeWhere(definition, effective, scope.selfOnly);

  return {
    user,
    scope,
    filters,
    where<W extends object>(extra: W = {} as W): W {
      // Composed with AND rather than spread. Spreading looks tidier and is
      // wrong twice over: a report's own `repId` would overwrite the scope
      // clause, and — less obviously — a scope clause of `{ OR: [...] }` would
      // silently replace a report's own `OR`, changing what it means. AND cannot
      // collide, and the tenant sits outside it so nothing can widen past it.
      return { tenantId: user.tenantId, AND: [scopeClause, extra] } as unknown as W;
    },
    scopeFragment(columns?: ScopeColumns) {
      return buildScopeWhere(definition, effective, scope.selfOnly, columns);
    },
  };
}

/**
 * Resolve scope, build the context, run the report.
 *
 * The only supported way to execute a definition.
 */
export async function runReport(
  user: AuthContext,
  definition: ReportDefinition,
  filters: ReportFilters,
  workspace: "standard" | "warehouse" = "standard",
): Promise<ReportRow[]> {
  if (!canRun(user, definition, workspace)) {
    throw new ReportAccessError(`You do not have access to "${definition.name}".`);
  }
  // Checked where reports execute, so the stream, the legacy download and the
  // queue worker all obey it, including a job queued before a plan change.
  const entitlements = await getTenantEntitlements(user.tenantId);
  if (entitlements && !reportInPlan(definition.id, entitlements.blockedModules)) {
    throw new ReportAccessError(`"${definition.name}" is not included in your plan.`);
  }
  if (workspace === "warehouse" && !accessAtLeast(await permissionForUser(user, "warehouse_reports"), "read")) {
    throw new ReportAccessError("Warehouse Reports access is required.");
  }

  const scope = workspace === "warehouse"
    ? { unrestricted: true, selfOnly: false, repIds: [], territoryIds: [] }
    : await resolveReportScope(user);
  const effective = await effectiveScopeFor(user, scope, definition, filters);
  const ctx = buildContext(user, scope, definition, filters, effective);

  return definition.run(ctx);
}
