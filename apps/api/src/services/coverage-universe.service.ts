import { prisma } from "../db.js";

/**
 * Who a rep is *supposed* to call on.
 *
 * Coverage used to answer this with "everyone I have visited in the last 90
 * days", which is circular: an entity never visited was not in the universe, so
 * it could never show as uncovered, and a rep who visited fewer entities shrank
 * their own denominator and scored *higher*. The metric rewarded the behaviour
 * it exists to detect.
 *
 * The assignment already existed in the schema and coverage simply never read
 * it — `RepTerritoryAssignment`, `User.territoryId` and `Territory`.
 */

export type CoverageEntityKind = "doctor" | "chemist" | "farm" | "stockist";

export const COVERAGE_ENTITIES: readonly CoverageEntityKind[] = [
  "doctor",
  "chemist",
  "farm",
  "stockist",
] as const;

/** The `Visit` column holding this entity's id. */
export const VISIT_FK: Record<CoverageEntityKind, "doctorId" | "chemistId" | "farmId" | "stockistId"> = {
  doctor: "doctorId",
  chemist: "chemistId",
  farm: "farmId",
  stockist: "stockistId",
};

export interface RepTerritories {
  /** Master territory ids — the whole answer, and what matching now uses. */
  ids: string[];
  /**
   * The names and cities of those territories, kept for display.
   *
   * They were once part of the matching rule, back when `Doctor.territory` and
   * its siblings were free text. They are not any more — see the note on
   * `territoryMatchWhere` — so nothing here decides who owns a record.
   */
  names: string[];
  cities: string[];
  count: number;
}

/**
 * Every territory a rep works, from both places the schema records one.
 *
 * `RepTerritoryAssignment` is the many-to-many (a rep can hold several);
 * `User.territoryId` is the single-territory shorthand older records use. Reps
 * exist with one, the other, or both, so ignoring either loses real assignments.
 */
export async function repTerritories(tenantId: string, repId: string): Promise<RepTerritories> {
  const [assignments, user] = await Promise.all([
    prisma.repTerritoryAssignment.findMany({
      where: { tenantId, repId },
      select: { territory: { select: { id: true, name: true, city: true } } },
    }),
    prisma.user.findFirst({
      where: { id: repId, tenantId },
      select: { territory: { select: { id: true, name: true, city: true } } },
    }),
  ]);

  const byId = new Map<string, { name: string; city: string }>();
  for (const a of assignments) {
    if (a.territory) byId.set(a.territory.id, { name: a.territory.name, city: a.territory.city });
  }
  if (user?.territory) {
    byId.set(user.territory.id, { name: user.territory.name, city: user.territory.city });
  }

  const names = [...new Set([...byId.values()].map((t) => t.name))];
  const cities = [...new Set([...byId.values()].map((t) => t.city))];
  return { ids: [...byId.keys()], names, cities, count: byId.size };
}

/** One of a rep's territories, with the id `repTerritories` discards. */
export interface RepTerritoryRef {
  id: string;
  name: string;
  city: string;
  isPrimary: boolean;
}

/**
 * The same set as [repTerritories], but keeping the ids.
 *
 * `repTerritories` builds an id-keyed map internally and then returns only the
 * names and cities, because coverage matches clients by name. Sample stock
 * needs the ids — a shelf belongs to a `Territory.id` — and it needs to know
 * which is primary, so a rep holding several has a defensible default.
 *
 * `isPrimary` comes from `RepTerritoryAssignment`; the legacy
 * `User.territoryId` has no such flag, so it is primary only when nothing else
 * claims to be.
 */
export async function repTerritoryIds(tenantId: string, repId: string): Promise<RepTerritoryRef[]> {
  const [assignments, user] = await Promise.all([
    prisma.repTerritoryAssignment.findMany({
      where: { tenantId, repId },
      select: { isPrimary: true, territory: { select: { id: true, name: true, city: true } } },
      orderBy: { createdAt: "asc" },
    }),
    prisma.user.findFirst({
      where: { id: repId, tenantId },
      select: { territory: { select: { id: true, name: true, city: true } } },
    }),
  ]);

  const byId = new Map<string, RepTerritoryRef>();
  for (const a of assignments) {
    if (!a.territory) continue;
    byId.set(a.territory.id, { ...a.territory, isPrimary: a.isPrimary });
  }
  if (user?.territory && !byId.has(user.territory.id)) {
    byId.set(user.territory.id, {
      ...user.territory,
      // Only primary if no assignment already claims that, so the legacy column
      // never silently outranks an explicit choice.
      isPrimary: !assignments.some((a) => a.isPrimary),
    });
  }
  return [...byId.values()];
}

/**
 * The Prisma `where` that decides whether an entity belongs to these territories.
 *
 * The rule is now the reference and nothing else: an entity belongs to these
 * territories when its `territoryId` is one of them.
 *
 * It used to also match the legacy free-text `territory` string, and fall back
 * to `city` where that was blank. Both are gone. A typed string is not an
 * identity — two spellings of one territory read as two, one spelling shared by
 * two territories reads as one — and the city fallback pulled a neighbouring
 * rep's clients into this rep's denominator wherever two territories share a
 * city, which in practice is most of them.
 *
 * The cost is that a pre-master row the backfill could not match belongs to
 * nobody until an admin gives it a territory. That is the right cost: it shows
 * up as a record missing from a list, which someone reports, rather than as a
 * coverage percentage that is quietly wrong.
 */
export function territoryMatchWhere(t: RepTerritories): Record<string, unknown> {
  const clauses: Record<string, unknown>[] = [];

  // The exact clause, and the only one that can be right. Every record created
  // or edited since the territory master became mandatory carries this.
  if (t.ids.length) clauses.push({ territoryId: { in: t.ids } });

  // Deliberately the only clause. See the note above: the legacy `territory`
  // and `city` matches were removed rather than narrowed, and a row the
  // backfill could not match waits for an admin to give it a territory.

  // `{ id: { in: [] } }` rather than `{}`: a rep with no territory has an empty
  // universe, and an empty `where` would hand them the whole tenant instead.
  return clauses.length ? { OR: clauses } : { id: { in: [] } };
}

/**
 * Active-only, where the model can say.
 *
 * `Doctor` has no `isActive` column — unlike the other three — so a doctor is
 * either present or deleted. Returning `{}` here states that rather than
 * pretending the filter applied.
 */
export function activeWhere(kind: CoverageEntityKind): Record<string, unknown> {
  return kind === "doctor" ? {} : { isActive: true };
}

export interface AssignedUniverse {
  ids: string[];
  /**
   * `territory` when the rep has an assignment; `visit_history` when they do
   * not and the old 90-day behaviour was used instead.
   *
   * Surfaced to the client so a figure derived from a fallback is never
   * presented as though it came from an assignment.
   */
  source: "territory" | "visit_history";
  territoryCount: number;
}

/** Entities of one kind, scoped to the rep's territories. */
export async function assignedUniverse(
  tenantId: string,
  repId: string,
  kind: CoverageEntityKind,
  /** Window end, used only by the no-assignment fallback. */
  fallback: { start: Date; end: Date },
  /** The rep's territories when the caller already has them (one lookup per rep, not per kind). */
  known?: RepTerritories,
): Promise<AssignedUniverse> {
  const territories = known ?? await repTerritories(tenantId, repId);

  if (territories.count === 0) {
    // No assignment on record. Reporting an empty universe would read as "this
    // rep has nobody to call on", which is a data-entry gap, not a fact about
    // the rep — so fall back to what they have actually been working and say so.
    const ninetyAgo = new Date(fallback.start.getTime() - 90 * 86_400_000);
    const fk = VISIT_FK[kind];
    const rows = await prisma.visit.findMany({
      where: { tenantId, repId, [fk]: { not: null }, scheduledAt: { gte: ninetyAgo, lt: fallback.end } },
      select: { [fk]: true },
      distinct: [fk],
    });
    const ids = rows
      .map((r) => (r as unknown as Record<string, string | null>)[fk])
      .filter((id): id is string => typeof id === "string");
    return { ids, source: "visit_history", territoryCount: 0 };
  }

  const where = {
    tenantId,
    ...activeWhere(kind),
    ...territoryMatchWhere(territories),
  };

  const rows = await entityDelegate(kind).findMany({ where, select: { id: true } });
  return {
    ids: rows.map((r: { id: string }) => r.id),
    source: "territory",
    territoryCount: territories.count,
  };
}

/**
 * Entities in the tenant that no territory would ever pick up.
 *
 * A data-quality signal, reported beside the metrics rather than silently
 * dropped: an entity whose `territory` matches no territory name is invisible to
 * every rep's coverage, and without this count that looks like good coverage
 * instead of missing master data.
 */
export async function unassignedCount(tenantId: string, kind: CoverageEntityKind): Promise<number> {
  const territories = await prisma.territory.findMany({
    where: { tenantId },
    select: { id: true, name: true, city: true },
  });
  const ids = territories.map((t) => t.id);
  const names = [...new Set(territories.map((t) => t.name))];
  const cities = [...new Set(territories.map((t) => t.city))];

  return entityDelegate(kind).count({
    where: {
      tenantId,
      ...activeWhere(kind),
      NOT: territoryMatchWhere({ ids, names, cities, count: territories.length }),
    },
  });
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * The four models share the columns coverage reads (`id`, `territory`, `city`,
 * `tenantId`) but are distinct Prisma types, so the delegate is picked here once
 * rather than branching at every call site.
 */
function entityDelegate(kind: CoverageEntityKind): any {
  switch (kind) {
    case "doctor":
      return prisma.doctor;
    case "chemist":
      return prisma.chemist;
    case "farm":
      return prisma.farm;
    case "stockist":
      return prisma.stockist;
  }
}
