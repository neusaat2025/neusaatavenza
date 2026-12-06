import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { enqueueAudit } from "../queues.js";
import { assertRepVisible, visibleRepIds } from "../lib/access-control.js";
import {
  assignedUniverse,
  unassignedCount,
  COVERAGE_ENTITIES,
  VISIT_FK,
  type CoverageEntityKind,
} from "../services/coverage-universe.service.js";

const MonthRe = /^\d{4}-\d{2}$/;
const DateRe = /^\d{4}-\d{2}-\d{2}$/;

/**
 * UTC, matching `daily-dcr.service.ts` and `daily-plan.ts`.
 *
 * This was `new Date(y, m, 1)` — server-local. Identical on a UTC host, but the
 * same latent bug has now been fixed twice elsewhere in this codebase, and a
 * month boundary that moves with the host's timezone is not something to leave
 * in a metric people are measured on.
 */
function monthRange(month?: string): { start: Date; end: Date; month: string } {
  const now = new Date();
  let y = now.getUTCFullYear();
  let m = now.getUTCMonth();
  if (month && MonthRe.test(month)) {
    const [ys, ms] = month.split("-");
    y = Number(ys);
    m = Number(ms) - 1;
  }
  return {
    start: new Date(Date.UTC(y, m, 1)),
    end: new Date(Date.UTC(y, m + 1, 1)),
    month: `${y}-${String(m + 1).padStart(2, "0")}`,
  };
}

/**
 * A month, or an explicit day/range.
 *
 * Coverage only ever accepted `?month=`, so "how did today go" and "how did this
 * week go" could not be asked at all. `from`/`to` are inclusive dates; `to`
 * alone or `from` alone is treated as a single day.
 */
function resolveWindow(q: { month?: string; from?: string; to?: string }) {
  const from = q.from && DateRe.test(q.from) ? q.from : undefined;
  const to = q.to && DateRe.test(q.to) ? q.to : undefined;
  if (from || to) {
    const startKey = from ?? to!;
    const endKey = to ?? from!;
    const start = new Date(`${startKey}T00:00:00.000Z`);
    const end = new Date(new Date(`${endKey}T00:00:00.000Z`).getTime() + 86_400_000);
    return { start, end, month: startKey.slice(0, 7), from: startKey, to: endKey };
  }
  const r = monthRange(q.month);
  return { ...r, from: undefined as string | undefined, to: undefined as string | undefined };
}

const DEFAULT_PLAN = { tierAFreq: 2, tierBFreq: 1, tierCFreq: 1, coverageTargetPct: 80 };

type Tier = "A" | "B" | "C";

/** A missing or unrecognised tier reads as B, which is the schema default. */
function tierOf(raw: string | null | undefined): Tier {
  return raw === "A" ? "A" : raw === "C" ? "C" : "B";
}

/**
 * Completed inside the window.
 *
 * Anchored on `completedAt`, not `scheduledAt`: a visit scheduled on the 31st
 * and completed on the 1st belongs to the month it was *done* in, which is what
 * "visits completed this month" means to everyone reading the number. Rows whose
 * `completedAt` was never written fall back to `scheduledAt` so historical data
 * does not silently vanish from the count.
 */
function completedInWindow(start: Date, end: Date) {
  return {
    status: "completed" as const,
    OR: [
      { completedAt: { gte: start, lt: end } },
      { AND: [{ completedAt: null }, { scheduledAt: { gte: start, lt: end } }] },
    ],
  };
}

/** Ids planned for this rep in this month's tour plan, per entity kind. */
async function plannedIds(
  tenantId: string,
  repId: string,
  month: string,
  kind: CoverageEntityKind,
): Promise<Set<string>> {
  const plan = await prisma.tourPlan.findFirst({
    where: { tenantId, repId, month },
    select: {
      days: {
        select: { doctorIds: true, chemistIds: true, stockistIds: true, farmIds: true },
      },
    },
  });
  const out = new Set<string>();
  for (const d of plan?.days ?? []) {
    const arr =
      kind === "doctor" ? d.doctorIds
      : kind === "chemist" ? d.chemistIds
      : kind === "farm" ? d.farmIds
      : d.stockistIds;
    for (const id of arr) out.add(id);
  }
  return out;
}

export interface EntityCoverage {
  entity: CoverageEntityKind;
  month: string;
  from?: string;
  to?: string;
  universe: number;
  universeSource: "territory" | "visit_history";
  territoryCount: number;
  unassignedCount: number;
  activeUniverse: number;
  visited: number;
  covered: number;
  remaining: number;
  coveragePct: number;
  totalCalls: number;
  callAverage: number;
  missedCount: number;
  plannedUniverse: number;
  plannedCovered: number;
  additionalVisits: number;
  overdueCount: number;
}

/**
 * Coverage for one rep and one entity kind.
 *
 * Replaces the split doctor/chemist-farm implementations, which had drifted:
 * only doctors had a missed count, and it used a different filter
 * (`visitType: "doctor"`) from the one the universe and visited counts used
 * (`doctorId: { not: null }`), so a row where the two disagreed was counted
 * inconsistently against itself.
 */
async function computeEntityCoverage(
  tenantId: string,
  repId: string,
  kind: CoverageEntityKind,
  win: { start: Date; end: Date; month: string; from?: string; to?: string },
): Promise<EntityCoverage & { visitedIds: Set<string>; universeIds: string[] }> {
  const fk = VISIT_FK[kind];
  const ninetyAgo = new Date(win.start.getTime() - 90 * 86_400_000);

  const [universeRes, unassigned, activeRows, monthRows, missedCount, planned] = await Promise.all([
    assignedUniverse(tenantId, repId, kind, { start: win.start, end: win.end }),
    unassignedCount(tenantId, kind),
    // The old universe, kept as a secondary "what this rep is actually working"
    // figure rather than as the denominator.
    prisma.visit.findMany({
      where: { tenantId, repId, [fk]: { not: null }, scheduledAt: { gte: ninetyAgo, lt: win.end } },
      select: { [fk]: true },
      distinct: [fk],
    }),
    prisma.visit.groupBy({
      by: [fk],
      where: { tenantId, repId, [fk]: { not: null }, ...completedInWindow(win.start, win.end) },
      _count: { _all: true },
    }),
    prisma.visit.count({
      where: {
        tenantId,
        repId,
        [fk]: { not: null },
        status: "missed",
        scheduledAt: { gte: win.start, lt: win.end },
      },
    }),
    plannedIds(tenantId, repId, win.month, kind),
  ]);

  const universeIds = universeRes.ids;
  const universeSet = new Set(universeIds);

  const visitedIds = new Set<string>();
  let totalCalls = 0;
  for (const row of monthRows as unknown as Array<Record<string, unknown>>) {
    const id = row[fk];
    if (typeof id === "string") visitedIds.add(id);
    totalCalls += ((row._count as { _all: number } | undefined)?._all ?? 0);
  }

  // Covered counts only entities that are *in* the universe. A call on someone
  // outside it is real work but cannot raise coverage of the assigned list —
  // otherwise coverage could exceed 100%.
  const coveredIds = [...visitedIds].filter((id) => universeSet.has(id));
  const universe = universeIds.length;
  const covered = coveredIds.length;
  const coveragePct = universe ? Math.round((covered / universe) * 100) : 0;
  const callAverage = covered ? Math.round((totalCalls / covered) * 10) / 10 : 0;

  const plannedUniverse = planned.size;
  let plannedCovered = 0;
  for (const id of visitedIds) if (planned.has(id)) plannedCovered++;

  return {
    entity: kind,
    month: win.month,
    from: win.from,
    to: win.to,
    universe,
    universeSource: universeRes.source,
    territoryCount: universeRes.territoryCount,
    unassignedCount: unassigned,
    activeUniverse: activeRows.length,
    // `visited` retained under its original name so existing clients keep
    // rendering; `covered` is the same figure named for what it measures.
    visited: covered,
    covered,
    remaining: Math.max(universe - covered, 0),
    coveragePct,
    totalCalls,
    callAverage,
    missedCount,
    plannedUniverse,
    plannedCovered,
    additionalVisits: Math.max(visitedIds.size - plannedCovered, 0),
    overdueCount: Math.max(universe - covered, 0),
    visitedIds,
    universeIds,
  };
}

export interface TargetEvaluation {
  coverageTargetPct: number;
  coverageActualPct: number;
  coverageMet: boolean;
  tiers: Record<Tier, { target: number; actual: number; met: boolean; universe: number; visited: number }>;
}

/**
 * Target vs actual, decided here rather than in each client.
 *
 * `CoveragePlan` was written by `PUT /plan` and then never read by any
 * calculation — both web and mobile derived "On track / Below target"
 * themselves, in two languages, from raw counts. That is the one place the two
 * platforms could legitimately disagree, and it is why this now ships as a
 * server-computed verdict.
 */
function evaluateTargets(
  plan: { tierAFreq: number; tierBFreq: number; tierCFreq: number; coverageTargetPct: number },
  byTier: Record<Tier, { universe: number; visited: number; totalCalls: number }>,
  coveragePct: number,
): TargetEvaluation {
  const freq: Record<Tier, number> = {
    A: plan.tierAFreq,
    B: plan.tierBFreq,
    C: plan.tierCFreq,
  };
  const tiers = {} as TargetEvaluation["tiers"];
  for (const t of ["A", "B", "C"] as Tier[]) {
    const b = byTier[t];
    const actual = b.visited ? Math.round((b.totalCalls / b.visited) * 10) / 10 : 0;
    tiers[t] = {
      target: freq[t],
      actual,
      // A tier with nobody visited is not "met" — it has no evidence either way,
      // and reporting it as met would mark an untouched tier as on track.
      met: b.visited > 0 && actual >= freq[t],
      universe: b.universe,
      visited: b.visited,
    };
  }
  return {
    coverageTargetPct: plan.coverageTargetPct,
    coverageActualPct: coveragePct,
    coverageMet: coveragePct >= plan.coverageTargetPct,
    tiers,
  };
}

/** Doctor coverage, which additionally carries the A/B/C breakdown and targets. */
async function computeForRep(
  tenantId: string,
  repId: string,
  win: ReturnType<typeof resolveWindow>,
) {
  const base = await computeEntityCoverage(tenantId, repId, "doctor", win);

  const byTier: Record<Tier, { universe: number; visited: number; totalCalls: number }> = {
    A: { universe: 0, visited: 0, totalCalls: 0 },
    B: { universe: 0, visited: 0, totalCalls: 0 },
    C: { universe: 0, visited: 0, totalCalls: 0 },
  };

  if (base.universeIds.length) {
    const docs = await prisma.doctor.findMany({
      where: { tenantId, id: { in: base.universeIds } },
      select: { id: true, tier: true },
    });
    const tierById = new Map(docs.map((d) => [d.id, tierOf(d.tier)]));
    for (const id of base.universeIds) {
      const key = tierById.get(id) ?? "B";
      byTier[key].universe++;
      if (base.visitedIds.has(id)) byTier[key].visited++;
    }
    const callRows = await prisma.visit.groupBy({
      by: ["doctorId"],
      where: {
        tenantId,
        repId,
        doctorId: { in: base.universeIds },
        ...completedInWindow(win.start, win.end),
      },
      _count: { _all: true },
    });
    for (const row of callRows) {
      if (!row.doctorId) continue;
      byTier[tierById.get(row.doctorId) ?? "B"].totalCalls += row._count._all;
    }
  }

  const plan =
    (await prisma.coveragePlan.findFirst({ where: { tenantId, repId } })) ?? {
      repId,
      ...DEFAULT_PLAN,
    };

  const { visitedIds: _v, universeIds: _u, ...metrics } = base;
  return { ...metrics, byTier, target: evaluateTargets(plan, byTier, base.coveragePct) };
}

/** Non-doctor coverage. Same computation, no tier breakdown. */
async function computeForRepEntity(
  tenantId: string,
  repId: string,
  kind: CoverageEntityKind,
  win: ReturnType<typeof resolveWindow>,
) {
  const { visitedIds: _v, universeIds: _u, ...metrics } = await computeEntityCoverage(
    tenantId,
    repId,
    kind,
    win,
  );
  return metrics;
}

/**
 * The uncovered list — assigned but not reached in the window.
 *
 * Generalised from doctors to all four kinds: "who have I not covered" was
 * previously unanswerable for chemists, farms and stockists, which is most of
 * the question.
 */
async function computeGapsForRep(
  tenantId: string,
  repId: string,
  kind: CoverageEntityKind,
  win: ReturnType<typeof resolveWindow>,
) {
  const fk = VISIT_FK[kind];
  const universeRes = await assignedUniverse(tenantId, repId, kind, {
    start: win.start,
    end: win.end,
  });

  const visitedRows = await prisma.visit.findMany({
    where: { tenantId, repId, [fk]: { not: null }, ...completedInWindow(win.start, win.end) },
    select: { [fk]: true },
    distinct: [fk],
  });
  const visited = new Set(
    (visitedRows as unknown as Array<Record<string, string | null>>)
      .map((r) => r[fk])
      .filter((id): id is string => typeof id === "string"),
  );

  const gapIds = universeRes.ids.filter((id) => !visited.has(id));
  if (!gapIds.length) return { items: [], universeSource: universeRes.source };

  const nowDate = new Date();
  const [entities, last, overduePlannedRows] = await Promise.all([
    entityDetails(kind, tenantId, gapIds),
    // Last *completed* visit. This had no status filter, so a doctor whose only
    // history was a missed visit reported a gap of "days since we failed to see
    // them" while the UI captioned it "days since their last completed visit".
    prisma.visit.groupBy({
      by: [fk],
      where: { tenantId, repId, [fk]: { in: gapIds }, status: "completed" },
      _max: { completedAt: true, scheduledAt: true },
    }),
    prisma.visit.findMany({
      where: {
        tenantId,
        repId,
        [fk]: { in: gapIds },
        status: "planned",
        scheduledAt: { gte: win.start, lt: nowDate },
      },
      select: { [fk]: true },
      distinct: [fk],
    }),
  ]);

  const lastMap = new Map<string, Date | null>();
  for (const row of last as unknown as Array<Record<string, unknown>>) {
    const id = row[fk];
    if (typeof id !== "string") continue;
    const max = row._max as { completedAt: Date | null; scheduledAt: Date | null };
    lastMap.set(id, max.completedAt ?? max.scheduledAt);
  }
  const overdueSet = new Set(
    (overduePlannedRows as unknown as Array<Record<string, string | null>>)
      .map((r) => r[fk])
      .filter((id): id is string => typeof id === "string"),
  );

  const nowMs = nowDate.getTime();
  return {
    universeSource: universeRes.source,
    items: entities
      .map((e) => {
        const lv = lastMap.get(e.id) ?? null;
        return {
          entity: kind,
          // `doctorId` retained so the existing doctor UI keeps working.
          doctorId: e.id,
          id: e.id,
          name: e.name,
          specialty: e.specialty ?? null,
          city: e.city,
          tier: e.tier ?? null,
          lastVisitAt: lv,
          gapDays: lv ? Math.floor((nowMs - new Date(lv).getTime()) / 86_400_000) : null,
          neverVisited: lv === null,
          hasOverduePlan: overdueSet.has(e.id),
        };
      })
      // Never-visited first: they are the entities coverage previously could not
      // show at all, and they are the ones most in need of a call.
      .sort((a, b) => (b.gapDays ?? 99999) - (a.gapDays ?? 99999)),
  };
}

/** Display fields for the gap list, per kind. Doctors alone carry a specialty. */
async function entityDetails(
  kind: CoverageEntityKind,
  tenantId: string,
  ids: string[],
): Promise<Array<{ id: string; name: string; city: string; tier?: string; specialty?: string }>> {
  if (kind === "doctor") {
    const rows = await prisma.doctor.findMany({
      where: { tenantId, id: { in: ids } },
      select: { id: true, name: true, city: true, tier: true, specialty: true },
    });
    return rows.map((row) => ({ ...row, city: row.city ?? "", specialty: row.specialty ?? undefined }));
  }
  if (kind === "chemist") {
    const rows = await prisma.chemist.findMany({
      where: { tenantId, id: { in: ids } },
      select: { id: true, name: true, city: true, tier: true },
    });
    return rows.map((r) => ({ ...r, city: r.city ?? "", tier: String(r.tier) }));
  }
  if (kind === "farm") {
    const rows = await prisma.farm.findMany({
      where: { tenantId, id: { in: ids } },
      select: { id: true, name: true, city: true, tier: true },
    });
    return rows.map((row) => ({ ...row, city: row.city ?? "" }));
  }
  const rows = await prisma.stockist.findMany({
    where: { tenantId, id: { in: ids } },
    select: { id: true, name: true, city: true },
  });
  return rows.map((row) => ({ ...row, city: row.city ?? "" }));
}

/** `chemists` → `chemist`. Returns null for anything not a coverage entity. */
function parseEntity(raw: string): CoverageEntityKind | null {
  const singular = raw.endsWith("s") ? raw.slice(0, -1) : raw;
  return (COVERAGE_ENTITIES as readonly string[]).includes(singular)
    ? (singular as CoverageEntityKind)
    : null;
}

type WindowQuery = { month?: string; from?: string; to?: string };

export const coverageRoutes: FastifyPluginAsync = async (app) => {
  // Calling rep's coverage scorecard + their plan targets.
  app.get("/me", { preHandler: app.authenticate }, async (req) => {
    const { tenantId, sub } = req.user;
    const win = resolveWindow(req.query as WindowQuery);
    const [plan, metrics] = await Promise.all([
      prisma.coveragePlan.findFirst({ where: { tenantId, repId: sub } }),
      computeForRep(tenantId, sub, win),
    ]);
    return { plan: plan ?? { repId: sub, ...DEFAULT_PLAN }, metrics };
  });

  // Uncovered list for the calling rep. Doctors by default, any entity via
  // `/me/gaps/:entity` — the doctor-only path is kept for existing clients.
  app.get("/me/gaps", { preHandler: app.authenticate }, async (req) => {
    const { tenantId, sub } = req.user;
    return computeGapsForRep(tenantId, sub, "doctor", resolveWindow(req.query as WindowQuery));
  });

  app.get("/me/gaps/:entity", { preHandler: app.authenticate }, async (req, reply) => {
    const kind = parseEntity((req.params as { entity: string }).entity);
    if (!kind) return reply.code(400).send({ error: "Unknown entity" });
    const { tenantId, sub } = req.user;
    return computeGapsForRep(tenantId, sub, kind, resolveWindow(req.query as WindowQuery));
  });

  // Per-entity coverage for the calling rep, including stockists — which the
  // schema has always supported (`Visit.stockistId`) and coverage never read.
  app.get("/me/:entity", { preHandler: app.authenticate }, async (req, reply) => {
    const kind = parseEntity((req.params as { entity: string }).entity);
    if (!kind) return reply.code(400).send({ error: "Unknown entity" });
    const { tenantId, sub } = req.user;
    const win = resolveWindow(req.query as WindowQuery);
    if (kind === "doctor") return { metrics: await computeForRep(tenantId, sub, win) };
    return { metrics: await computeForRepEntity(tenantId, sub, kind, win) };
  });

  // Manager: single rep's scorecard (same shape as /me).
  app.get("/rep/:id", { preHandler: app.requireRole(["manager", "admin", "super_admin"]) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId } = req.user;
    if (!(await assertRepVisible(req.user, id))) return reply.code(403).send({ error: "Forbidden" });
    const win = resolveWindow(req.query as WindowQuery);
    const [rep, plan, metrics] = await Promise.all([
      prisma.user.findFirst({ where: { id, tenantId }, select: { id: true, name: true, email: true } }),
      prisma.coveragePlan.findFirst({ where: { tenantId, repId: id } }),
      computeForRep(tenantId, id, win),
    ]);
    if (!rep) return reply.code(404).send({ error: "Rep not found" });
    return { rep, plan: plan ?? { repId: id, ...DEFAULT_PLAN }, metrics };
  });

  app.get("/rep/:id/gaps", { preHandler: app.requireRole(["manager", "admin", "super_admin"]) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId } = req.user;
    if (!(await assertRepVisible(req.user, id))) return reply.code(403).send({ error: "Forbidden" });
    return computeGapsForRep(tenantId, id, "doctor", resolveWindow(req.query as WindowQuery));
  });

  app.get("/rep/:id/gaps/:entity", { preHandler: app.requireRole(["manager", "admin", "super_admin"]) }, async (req, reply) => {
    const { id, entity } = req.params as { id: string; entity: string };
    const kind = parseEntity(entity);
    if (!kind) return reply.code(400).send({ error: "Unknown entity" });
    const { tenantId } = req.user;
    if (!(await assertRepVisible(req.user, id))) return reply.code(403).send({ error: "Forbidden" });
    return computeGapsForRep(tenantId, id, kind, resolveWindow(req.query as WindowQuery));
  });

  // Upsert coverage-plan targets (own, or a team rep for managers).
  app.put("/plan", { preHandler: app.authenticate }, async (req, reply) => {
    const Body = z.object({
      repId: z.string().optional(),
      tierAFreq: z.number().int().min(0).max(31),
      tierBFreq: z.number().int().min(0).max(31),
      tierCFreq: z.number().int().min(0).max(31),
      coverageTargetPct: z.number().int().min(0).max(100),
    });
    const parsed = Body.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;
    const repId = parsed.data.repId ?? sub;
    if (repId !== sub && !(await assertRepVisible(req.user, repId))) {
      return reply.code(403).send({ error: "Forbidden" });
    }
    const { tierAFreq, tierBFreq, tierCFreq, coverageTargetPct } = parsed.data;
    const plan = await prisma.coveragePlan.upsert({
      where: { repId },
      create: { tenantId, repId, tierAFreq, tierBFreq, tierCFreq, coverageTargetPct },
      update: { tierAFreq, tierBFreq, tierCFreq, coverageTargetPct },
    });
    void enqueueAudit({ tenantId, userId: sub, action: "upsert", entityType: "coverage_plan", entityId: plan.id, ip: req.ip });
    return plan;
  });

  /** Reps this caller may see, optionally narrowed to one territory. */
  async function teamReps(user: { tenantId: string; sub: string; role: string }, territoryId?: string) {
    const ids = await visibleRepIds(user as never);
    const where: Record<string, unknown> =
      ids === null
        ? { tenantId: user.tenantId, role: "mr", accountStatus: "ACTIVE" }
        : { tenantId: user.tenantId, id: { in: ids }, accountStatus: "ACTIVE" };
    if (territoryId) {
      // Either kind of assignment counts, matching `repTerritories`.
      where.OR = [
        { territoryId },
        { territoryAssignments: { some: { territoryId } } },
      ];
    }
    return prisma.user.findMany({ where, select: { id: true, name: true } });
  }

  app.get("/team", { preHandler: app.requireRole(["manager", "admin", "super_admin"]) }, async (req) => {
    const { tenantId } = req.user;
    const q = req.query as WindowQuery & { territoryId?: string };
    const win = resolveWindow(q);
    const reps = await teamReps(req.user, q.territoryId);
    const rows = await Promise.all(
      reps.map(async (r) => ({ repId: r.id, repName: r.name, ...(await computeForRep(tenantId, r.id, win)) })),
    );
    rows.sort((a, b) => b.coveragePct - a.coveragePct);
    return { items: rows };
  });

  app.get("/team/:entity", { preHandler: app.requireRole(["manager", "admin", "super_admin"]) }, async (req, reply) => {
    const kind = parseEntity((req.params as { entity: string }).entity);
    if (!kind) return reply.code(400).send({ error: "Unknown entity" });
    const { tenantId } = req.user;
    const q = req.query as WindowQuery & { territoryId?: string };
    const win = resolveWindow(q);
    const reps = await teamReps(req.user, q.territoryId);
    const rows = await Promise.all(
      reps.map(async (r) => ({
        repId: r.id,
        repName: r.name,
        ...(kind === "doctor"
          ? await computeForRep(tenantId, r.id, win)
          : await computeForRepEntity(tenantId, r.id, kind, win)),
      })),
    );
    rows.sort((a, b) => b.coveragePct - a.coveragePct);
    return { items: rows };
  });
};
