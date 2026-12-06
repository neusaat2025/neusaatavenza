import { prisma } from "../db.js";
import { repTerritories, territoryMatchWhere } from "../services/coverage-universe.service.js";
import { subtreeUserIds } from "./hierarchy.js";
import { isWarehouseUser } from "../services/inventory-custody.service.js";

type Role = "super_admin" | "admin" | "manager" | "mr" | "employee";

export interface AuthContext {
  sub: string;
  tenantId: string;
  role: Role;
}

/**
 * Sub-tree results, for the life of one request.
 *
 * `assertRepVisible` is called inside loops — `field-days.ts` calls it once per
 * row — and a transitive walk costs one query per level of the org, so without
 * this a twenty-row list would issue eighty queries where it used to issue
 * twenty.
 *
 * Keyed on the request's own `req.user` object rather than on the user id, which
 * is what makes it safe: the object lives exactly as long as the request, so
 * there is no TTL to tune, nothing to invalidate when an HRMS sync relinks
 * somebody, and no possibility of one request reading another's answer. A
 * `WeakMap` lets it be collected with the request.
 */
const subtreeMemo = new WeakMap<AuthContext, Map<boolean, Promise<string[]>>>();

export function isTenantAdmin(user: AuthContext): boolean {
  return user.role === "admin" || user.role === "super_admin";
}

export interface OperationalTerritoryRef {
  id: string;
  name: string;
  city: string;
  latitude: number | null;
  longitude: number | null;
  isPrimary: boolean;
  isHead: boolean;
  assignmentType: "primary" | "secondary" | "head" | "team" | "admin";
}

async function managerEffectiveScopeEnabled(tenantId: string): Promise<boolean> {
  const settings = (await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { settings: true },
  }))?.settings;
  return (settings as { features?: { managerEffectiveHeadquarterScope?: unknown } } | null)
    ?.features?.managerEffectiveHeadquarterScope === true;
}

/**
 * Headquarters in which the caller may operate.
 *
 * Managers inherit every active, ready Headquarter held by an active person in
 * their reporting subtree. This is an operating scope, not impersonation: work
 * the manager creates is still attributed to the manager. Direct assignments
 * win when the same Headquarter is also inherited from the team.
 */
export async function operationalTerritories(user: AuthContext, previewEffectiveScope?: boolean): Promise<OperationalTerritoryRef[]> {
  if (isTenantAdmin(user)) {
    const rows = await prisma.territory.findMany({
      where: { tenantId: user.tenantId, isActive: true, readiness: "ready" },
      select: { id: true, name: true, city: true, latitude: true, longitude: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    return rows.map((row) => ({
      ...row,
      isPrimary: false,
      isHead: false,
      assignmentType: "admin" as const,
    }));
  }

  const effectiveScopeEnabled = user.role === "manager"
    && (previewEffectiveScope ?? await managerEffectiveScopeEnabled(user.tenantId));
  const subtreeIds = user.role === "manager" && effectiveScopeEnabled
    ? await subtreeUserIds(user.tenantId, user.sub)
    : [user.sub];
  const activeSubtree = user.role === "manager" && effectiveScopeEnabled
    ? await prisma.user.findMany({
        where: {
          tenantId: user.tenantId,
          id: { in: subtreeIds },
          accountStatus: "ACTIVE",
          OR: [{ hrmsEmployeeId: null }, { hrmsStatus: "active" }],
        },
        select: { id: true },
      })
    : [{ id: user.sub }];
  const activeSubtreeIds = activeSubtree.map((row) => row.id);

  const [assignments, headed, legacyUser, teamTerritories] = await Promise.all([
    prisma.repTerritoryAssignment.findMany({
      where: {
        tenantId: user.tenantId,
        repId: user.sub,
        territory: { is: { isActive: true, readiness: "ready" } },
      },
      select: {
        isPrimary: true,
        territory: { select: { id: true, name: true, city: true, latitude: true, longitude: true } },
      },
      orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
    }),
    prisma.territory.findMany({
      where: { tenantId: user.tenantId, managerId: user.sub, isActive: true, readiness: "ready" },
      select: { id: true, name: true, city: true, latitude: true, longitude: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
    prisma.user.findFirst({
      where: { id: user.sub, tenantId: user.tenantId },
      select: {
        territory: {
          select: {
            id: true, name: true, city: true, latitude: true, longitude: true,
            isActive: true, readiness: true,
          },
        },
      },
    }),
    user.role === "manager" && effectiveScopeEnabled && activeSubtreeIds.length
      ? prisma.territory.findMany({
          where: {
            tenantId: user.tenantId,
            isActive: true,
            readiness: "ready",
            OR: [
              { managerId: { in: activeSubtreeIds } },
              { reps: { some: { id: { in: activeSubtreeIds } } } },
              { assignments: { some: { repId: { in: activeSubtreeIds } } } },
            ],
          },
          select: { id: true, name: true, city: true, latitude: true, longitude: true },
          orderBy: [{ name: "asc" }, { id: "asc" }],
        })
      : Promise.resolve([]),
  ]);

  const byId = new Map<string, OperationalTerritoryRef>();
  for (const assignment of assignments) {
    const territory = assignment.territory;
    byId.set(territory.id, {
      ...territory,
      isPrimary: assignment.isPrimary,
      isHead: false,
      assignmentType: assignment.isPrimary ? "primary" : "secondary",
    });
  }
  if (legacyUser?.territory?.isActive && legacyUser.territory.readiness === "ready") {
    const territory = legacyUser.territory;
    const existing = byId.get(territory.id);
    byId.set(territory.id, existing
      ? { ...existing, isPrimary: true, assignmentType: "primary" }
      : {
          id: territory.id,
          name: territory.name,
          city: territory.city,
          latitude: territory.latitude,
          longitude: territory.longitude,
          isPrimary: true,
          isHead: false,
          assignmentType: "primary",
        });
  }
  for (const territory of headed) {
    const existing = byId.get(territory.id);
    byId.set(territory.id, existing
      ? { ...existing, isHead: true }
      : { ...territory, isPrimary: false, isHead: true, assignmentType: "head" });
  }
  for (const territory of teamTerritories) {
    if (!byId.has(territory.id)) {
      byId.set(territory.id, {
        ...territory,
        isPrimary: false,
        isHead: false,
        assignmentType: "team",
      });
    }
  }

  return [...byId.values()].sort((a, b) =>
    Number(b.isPrimary) - Number(a.isPrimary) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export async function operationalTerritoryIds(user: AuthContext): Promise<string[] | null> {
  if (isTenantAdmin(user)) return null;
  return (await operationalTerritories(user)).map((territory) => territory.id);
}

export type OperationalRepScope =
  | { ok: true; repIds: string[] | null; territoryIds: string[] | null }
  | { ok: false; status: 403; error: "territory_not_authorized"; message: string };

/**
 * Reporting visibility intersected with the caller's geographic operating
 * scope. Live Tracking and Field Days are the two places where both rules must
 * apply at once: being in a manager's reporting tree is not enough when the
 * employee belongs to a territory that manager does not operate.
 *
 * Both the current assignment table and the legacy User.territoryId are read
 * while older tenants are being reconciled. Tenant administrators remain
 * unrestricted unless they explicitly select a territory.
 */
export async function operationalVisibleRepScope(
  user: AuthContext,
  requestedTerritoryId?: string,
): Promise<OperationalRepScope> {
  const availableTerritories = await operationalTerritories(user);
  const availableIds = availableTerritories.map((territory) => territory.id);
  if (requestedTerritoryId && !availableIds.includes(requestedTerritoryId)) {
    return {
      ok: false,
      status: 403,
      error: "territory_not_authorized",
      message: "That territory is outside your operational scope.",
    };
  }

  const reportingIds = await visibleRepIds(user);
  if (isTenantAdmin(user) && !requestedTerritoryId) {
    return { ok: true, repIds: null, territoryIds: null };
  }

  const territoryIds = requestedTerritoryId ? [requestedTerritoryId] : availableIds;
  if (territoryIds.length === 0 || (reportingIds !== null && reportingIds.length === 0)) {
    return { ok: true, repIds: [], territoryIds };
  }

  const rows = await prisma.user.findMany({
    where: {
      tenantId: user.tenantId,
      accountStatus: "ACTIVE",
      ...(reportingIds === null ? {} : { id: { in: reportingIds } }),
      OR: [
        { territoryId: { in: territoryIds } },
        { territoryAssignments: { some: { tenantId: user.tenantId, territoryId: { in: territoryIds } } } },
      ],
    },
    select: { id: true },
  });
  return { ok: true, repIds: rows.map((row) => row.id), territoryIds };
}

export async function assertOperationalRepVisible(user: AuthContext, repId: string): Promise<boolean> {
  const scope = await operationalVisibleRepScope(user);
  return scope.ok && (scope.repIds === null || scope.repIds.includes(repId));
}

/**
 * Whose work this user may look at. `null` means no restriction.
 *
 * This is the **visibility** question and it reaches the whole sub-tree. It is
 * not the authority question: seeing a rep's expense claim is not the same as
 * being the person who may approve it, and `hierarchy.ts:isDirectApprover`
 * answers that one.
 *
 * Two things changed here, and both were bugs rather than policy:
 *
 *  - **It walked one level.** A manager-of-managers got only their direct
 *    reports, so a three-tier org rolled up to nothing.
 *  - **It filtered to `role: "mr"`.** That dropped junior managers from the
 *    list, and every rep beneath them with it — so a zonal head saw an empty
 *    app. `reports/scope.ts:161-162` documented working around this rather than
 *    fixing it.
 *
 * A manager is still **not** in their own list by default. That is a separate
 * question from these two — "my team" genuinely means other people on the team
 * screens and the tracking map — and changing it silently here would alter what
 * a team headcount means. The five routes that hand-roll this query do include
 * self; they pass `includeSelf` and say so, rather than the meaning shifting
 * underneath every caller at once.
 */
export async function visibleRepIds(
  user: AuthContext,
  options: { includeSelf?: boolean } = {},
): Promise<string[] | null> {
  if (isTenantAdmin(user)) return null;
  if (await isWarehouseUser(user)) return [user.sub];
  if (user.role === "mr") return [user.sub];
  const includeSelf = options.includeSelf ?? false;
  let perUser = subtreeMemo.get(user);
  if (!perUser) {
    perUser = new Map();
    subtreeMemo.set(user, perUser);
  }
  // Memoised on the promise, not the result, so concurrent callers within a
  // request share one walk rather than racing to do the same one.
  let pending = perUser.get(includeSelf);
  if (!pending) {
    pending = subtreeUserIds(user.tenantId, user.sub, { includeSelf });
    perUser.set(includeSelf, pending);
  }
  return pending;
}

export async function assertRepVisible(user: AuthContext, repId: string): Promise<boolean> {
  const ids = await visibleRepIds(user);
  return ids === null || ids.includes(repId);
}

export async function repScopeWhere(
  user: AuthContext,
  requestedRepId?: string,
): Promise<{ ok: true; where: Record<string, unknown> } | { ok: false }> {
  const ids = await visibleRepIds(user);
  if (ids === null) {
    return { ok: true, where: requestedRepId ? { repId: requestedRepId } : {} };
  }
  if (requestedRepId) {
    return ids.includes(requestedRepId)
      ? { ok: true, where: { repId: requestedRepId } }
      : { ok: false };
  }
  return { ok: true, where: { repId: { in: ids } } };
}

/**
 * Narrow a master-data list to the territories a rep actually works.
 *
 * Doctors, chemists, stockists and farms were scoped by `tenantId` alone, so an
 * MR saw every one in the tenant. Each list *accepted* a `territory` query
 * parameter, but as an optional caller-supplied filter the rep could simply
 * omit — and on `/doctors` the parameter was declared and then never applied to
 * the query at all.
 *
 * Reuses `repTerritories` and `territoryMatchWhere` rather than re-deriving the
 * rule: Coverage already settled how a rep maps to territories (both
 * `RepTerritoryAssignment` and the legacy `User.territoryId`) and how an entity
 * matches one (its `territory`, falling back to `city` only where that is
 * blank). Two answers to "is this doctor mine?" would eventually disagree.
 *
 * **Only MRs are narrowed.** A manager reviewing their reports' work needs the
 * same master data those reps do, and admins own the whole tenant.
 *
 * **A rep with no territory assigned is not narrowed either.** Both
 * `User.territoryId` and `Doctor.territory` are nullable, and
 * `territoryMatchWhere` matches *nothing* for a rep with no territories — so
 * enforcing unconditionally would show an unassigned rep an empty app. This is
 * therefore a strict improvement: assigned reps get correctly scoped, and
 * unassigned reps are no worse off than before. Tighten it to a hard refusal
 * once every rep genuinely has a territory.
 *
 * Returns `{}` when no narrowing applies, so a caller can spread it or test it
 * for emptiness.
 */
/**
 * The territory ids a user may attach a record to, or `null` for no limit.
 *
 * `null` only for tenant admins, who own the whole tenant. Everyone else is
 * narrowed, including managers — this used to return `null` for them too, on
 * the reasoning that a manager has to be able to fix any of their reps' records.
 * The reasoning holds; the conclusion did not, because "any of their reps"
 * became "any record in the tenant" and a manager could file a doctor into
 * another manager's territory.
 *
 * So a manager is narrowed to the territories their *line* owns: walk the
 * reporting subtree (`subtreeUserIds`, which includes the manager themselves)
 * and take every territory any of those people manages, sits on, or is assigned
 * to. The subtree, not the direct reports, or a manager-of-managers would lose
 * their juniors' territories.
 *
 * A manager whose line owns nothing gets `[]`, which `checkTerritoryWritable`
 * reads as "no territory assigned" and refuses — the same answer a rep with no
 * assignment gets, and for the same reason. An empty allow-list must match
 * nothing, never everything.
 */
export async function writableTerritoryIds(user: AuthContext): Promise<string[] | null> {
  if (isTenantAdmin(user)) return null;
  return (await operationalTerritories(user)).map((territory) => territory.id);
}

export type TerritoryCheck =
  /**
   * Carries the master row, because every caller needs its name as well as its
   * id: the legacy `territory` string is still written alongside the reference
   * so anything still reading it sees the master spelling rather than whatever
   * was typed. Returning it here keeps that to one lookup and one place.
   */
  | { ok: true; territory: { id: string; name: string } }
  | { ok: false; status: 400 | 403; error: string; message: string };

/**
 * Whether this user may file a record under this territory.
 *
 * Two separate failures, kept apart because they need different fixes:
 * a territory that is not in the tenant is bad input, while a territory the rep
 * does not hold is a permission problem the rep cannot resolve themselves.
 *
 * A rep holding no territory at all is refused rather than waved through. This
 * is the opposite of the read path in `territoryScopeWhere`, deliberately: an
 * unscoped *read* shows a rep more than they should see, which is untidy, while
 * an unscoped *write* files a doctor under a territory nobody owns and then
 * draws that doctor's samples off a shelf nobody stocked. Refusing says plainly
 * that the assignment is missing.
 */
export async function checkTerritoryWritable(
  user: AuthContext,
  territoryId: string,
): Promise<TerritoryCheck> {
  const territory = await prisma.territory.findFirst({
    where: { id: territoryId, tenantId: user.tenantId },
    select: { id: true, name: true },
  });
  if (!territory) {
    return {
      ok: false,
      status: 400,
      error: "unknown_territory",
      message: "That territory does not exist. Pick one from the list.",
    };
  }

  const allowed = await writableTerritoryIds(user);
  if (allowed === null) return { ok: true, territory };

  if (allowed.length === 0) {
    return {
      ok: false,
      status: 403,
      error: "no_territory_assigned",
      message: "You have no territory assigned yet. Ask your manager to assign one.",
    };
  }
  if (!allowed.includes(territoryId)) {
    return {
      ok: false,
      status: 403,
      error: "territory_not_assigned",
      message: "You can only file records under a territory assigned to you.",
    };
  }
  return { ok: true, territory };
}

/**
 * Narrow a master-data *read* to the caller's own territories.
 *
 * Deliberately **not** `writableTerritoryIds`, which is the write path and is
 * stricter on purpose — see `checkTerritoryWritable` above for why the two
 * differ. Routing reads through the write rule once collapsed that distinction
 * and cost two things:
 *
 *  - **A manager saw only their subtree's territories.** Managers review the
 *    reps who work a territory; narrowing their doctor and chemist lists hid
 *    records they are meant to oversee.
 *  - **A rep with no territory assigned saw nothing at all.** An empty allow-list
 *    matches nothing, so `/doctors`, `/chemists` and `/farms` all came back
 *    empty — the whole app blank for anyone not yet assigned. That is a worse
 *    outage than the over-sharing it was tightening, which is exactly what the
 *    original note here warned about.
 *
 * So: reps with territories are narrowed, and everybody else is left alone. An
 * unassigned rep seeing too much is a data-entry gap to close in the admin
 * console, not a reason to hand them an empty app.
 */
export async function territoryScopeWhere(
  user: AuthContext,
): Promise<Record<string, unknown>> {
  if (isTenantAdmin(user)) return {};

  if (user.role === "manager") {
    const ids = await operationalTerritoryIds(user);
    return ids?.length ? { territoryId: { in: ids } } : { id: { in: [] } };
  }

  const territories = await repTerritories(user.tenantId, user.sub);
  if (territories.count === 0) return { id: { in: [] } };

  return territoryMatchWhere(territories);
}

/**
 * The two territory columns to persist, given a validated check.
 *
 * `territory` is the legacy free-text column. It is kept in step with the
 * master rather than dropped, so reports and exports still reading it stay
 * correct through the transition, and so a record whose territory is later
 * deleted still says which one it was.
 */
export function territoryColumns(check: { territory: { id: string; name: string } | null }) {
  if (!check.territory) return {};
  return { territoryId: check.territory.id, territory: check.territory.name };
}

/**
 * Resolve and authorise the territory for a write, from whichever form the
 * caller supplied it in.
 *
 * Forms send `territoryId` — they pick from the master list. Spreadsheet bulk
 * uploads send `territory`, a name typed into a column, because a person
 * preparing a sheet has no ids. Both routes end at the same place: a row in
 * `Territory`, or a refusal.
 *
 * The name lookup is exact, case- and whitespace-insensitive. Nothing fuzzier:
 * guessing which territory "Chennai Sth" meant is how the free-text column
 * produced records that matched no rep and drew samples off the wrong shelf.
 */
export async function resolveTerritoryForWrite(
  user: AuthContext,
  input: { territoryId?: string | null; territory?: string | null },
): Promise<TerritoryCheck> {
  if (input.territoryId) return checkTerritoryWritable(user, input.territoryId);

  const name = input.territory?.trim();
  if (!name) {
    return {
      ok: false,
      status: 400,
      error: "territory_required",
      message: "Headquarter is required. Pick one from the list.",
    };
  }

  const matches = await prisma.territory.findMany({
    where: { tenantId: user.tenantId, name: { equals: name, mode: "insensitive" } },
    select: { id: true },
  });
  // Two territories sharing a name is a master-data problem, and picking one
  // would file the record under a coin toss.
  if (matches.length !== 1) {
    return {
      ok: false,
      status: 400,
      error: matches.length === 0 ? "unknown_territory" : "ambiguous_territory",
      message:
        matches.length === 0
          ? `No territory named "${name}". It has to exist in the territory master first.`
          : `More than one territory is named "${name}". Fix the duplicate before importing.`,
    };
  }
  return checkTerritoryWritable(user, matches[0]!.id);
}

/**
 * The territory to write on an update, or "leave it alone".
 *
 * An edit that says nothing about territory should not have to repeat it — but
 * an edit to a record that has no territory *reference* must supply one. That
 * is how the rows the backfill could not match get fixed: the next person to
 * touch the record is asked for the territory, once, and from the master list.
 *
 * Returning `territory: null` means no change, which `territoryColumns` renders
 * as no columns.
 */
export async function resolveTerritoryForUpdate(
  user: AuthContext,
  patch: { territoryId?: string | null; territory?: string | null },
  existing: { territoryId: string | null },
): Promise<TerritoryCheck | { ok: true; territory: null }> {
  if (patch.territoryId || patch.territory) {
    return resolveTerritoryForWrite(user, patch);
  }
  if (!existing.territoryId) {
    return {
      ok: false,
      status: 400,
      error: "territory_required",
      message:
        "This record has no territory yet. Pick one from the list to save your changes.",
    };
  }
  return { ok: true, territory: null };
}
