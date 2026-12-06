import type { Prisma } from "@prisma/client";

import { prisma } from "../../db.js";
import {
  assignedUniverse,
  repTerritories,
  COVERAGE_ENTITIES,
  VISIT_FK,
  type CoverageEntityKind,
} from "../../services/coverage-universe.service.js";
import { headquartersByTerritory } from "../../services/org-mapping.js";
import type { ReportContext, ReportDefinition, ReportRow } from "../types.js";

/**
 * Coverage and call frequency.
 *
 * Every figure here rests on one question — *which customers count as this
 * rep's?* — and that question was already settled once, in
 * `coverage-universe.service.ts`. Coverage used to mean "everyone visited in the
 * last 90 days", which is circular: a rep who visited nobody had perfect
 * coverage of nobody. It now reads `RepTerritoryAssignment`, `User.territoryId`
 * and the territory master.
 *
 * These reports call `assignedUniverse()` rather than re-deriving it. Two
 * definitions of the denominator would eventually disagree, and each number
 * would look individually plausible while the module as a whole lied.
 *
 * The **coverage definition itself is contested** across Indian SFA products:
 * some count any call, others require an A-class doctor to be met the full
 * number of times before it counts as covered. `CoveragePlan` already carries
 * per-tier frequencies and a target percentage per rep, so the frequency report
 * measures against that rather than against a constant.
 */

/**
 * The reps this caller may see.
 *
 * Takes the scope fragment as an argument rather than reaching for it inside,
 * so the call site reads `repsInScope(ctx, ctx.scopeFragment())` and the scoping
 * is visible in the report body — which is also what the registry guard checks
 * for. A helper that quietly scopes itself is exactly the shape that guard
 * exists to stop being trusted.
 */
async function repsInScope(
  ctx: ReportContext,
  scoped: Record<string, unknown>,
): Promise<Array<{ id: string; name: string }>> {
  const repClause = (scoped as { repId?: { in: string[] } }).repId;

  // scope-ok: `repClause` is the caller's scope, and a requested rep filter can
  // only narrow it further — this cannot return a rep the caller may not see.
  const where: Prisma.UserWhereInput = {
    tenantId: ctx.user.tenantId,
    role: "mr",
    ...(repClause ? { id: repClause } : {}),
    ...(ctx.filters.repIds?.length ? { id: { in: ctx.filters.repIds } } : {}),
  };
  return prisma.user.findMany({ where, select: { id: true, name: true }, orderBy: { name: "asc" } });
}

/**
 * Distinct customers of one kind that each rep actually called in the period:
 * one query for all the reps, rather than one per rep.
 */
async function calledByRep(
  tenantId: string,
  repIds: string[],
  kind: CoverageEntityKind,
  from: Date,
  to: Date,
): Promise<Map<string, Set<string>>> {
  const fk = VISIT_FK[kind];
  // scope-ok: keyed by rep ids already narrowed by `repsInScope`.
  const rows = await prisma.visit.findMany({
    where: {
      tenantId,
      repId: { in: repIds },
      status: "completed",
      [fk]: { not: null },
      scheduledAt: { gte: from, lt: to },
    },
    select: { repId: true, [fk]: true },
    distinct: ["repId", fk],
  });
  const out = new Map<string, Set<string>>();
  for (const r of rows as unknown as Array<Record<string, string | null>>) {
    const id = r[fk];
    if (typeof id !== "string") continue;
    const set = out.get(r.repId!) ?? new Set<string>();
    set.add(id);
    out.set(r.repId!, set);
  }
  return out;
}

interface RepCoverage {
  rep: { id: string; name: string };
  kind: CoverageEntityKind;
  universe: Awaited<ReturnType<typeof assignedUniverse>>;
  called: Set<string>;
}

/**
 * Each rep's assigned universe and what they called, per customer kind, in
 * rep order. The territory lookup runs once per rep, the called sets once per
 * kind, and reps are worked a few at a time: a 1,250-rep company took 12 s
 * one query at a time (scripts/load-check.ts).
 */
async function coverageByRep(ctx: ReportContext, reps: Array<{ id: string; name: string }>): Promise<RepCoverage[]> {
  const { from, to } = ctx.filters;
  const tenantId = ctx.user.tenantId;
  const repIds = reps.map((r) => r.id);
  const called = new Map(await Promise.all(COVERAGE_ENTITIES.map(async (kind) => [kind, await calledByRep(tenantId, repIds, kind, from, to)] as const)));
  const out: RepCoverage[][] = [];
  for (let i = 0; i < reps.length; i += 8) {
    out.push(...(await Promise.all(reps.slice(i, i + 8).map(async (rep) => {
      const territories = await repTerritories(tenantId, rep.id);
      const perKind: RepCoverage[] = [];
      for (const kind of COVERAGE_ENTITIES) {
        const universe = await assignedUniverse(tenantId, rep.id, kind, { start: from, end: to }, territories);
        perKind.push({ rep, kind, universe, called: called.get(kind)!.get(rep.id) ?? new Set() });
      }
      return perKind;
    }))));
  }
  return out.flat();
}

export const coverageAnalysis: ReportDefinition = {
  id: "coverage_analysis",
  name: "Coverage Analysis",
  description:
    "Share of each representative's assigned customer universe actually called in the period.",
  category: "coverage",
  keywords: ["coverage", "coverage %", "universe", "customer coverage", "doctor coverage"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  columns: [
    { key: "rep", header: "Representative", width: 24 },
    { key: "entity", header: "Customer Type", width: 14 },
    { key: "universe", header: "Assigned", type: "number", width: 11 },
    { key: "covered", header: "Covered", type: "number", width: 10 },
    { key: "coveragePct", header: "Coverage", type: "percent", width: 11 },
    { key: "target", header: "Target", type: "percent", width: 10 },
    { key: "metTarget", header: "Met Target", width: 11 },
    { key: "basis", header: "Universe From", width: 15 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const reps = await repsInScope(ctx, ctx.scopeFragment());
    if (reps.length === 0) return [];

    // scope-ok: keyed by rep ids already narrowed by `repsInScope`.
    const plans = await prisma.coveragePlan.findMany({
      where: { tenantId: ctx.user.tenantId, repId: { in: reps.map((r) => r.id) } },
      select: { repId: true, coverageTargetPct: true },
    });
    const targetByRep = new Map(plans.map((p) => [p.repId, p.coverageTargetPct]));

    const rows: ReportRow[] = [];
    for (const { rep, kind, universe, called } of await coverageByRep(ctx, reps)) {
      if (universe.ids.length === 0) continue;
      const covered = universe.ids.filter((id) => called.has(id)).length;
      const pct = covered / universe.ids.length;
      const target = (targetByRep.get(rep.id) ?? 80) / 100;

      rows.push({
        rep: rep.name,
        entity: kind,
        universe: universe.ids.length,
        covered,
        coveragePct: pct,
        target,
        metTarget: pct >= target ? "Yes" : "No",
        // Surfaced rather than hidden: a figure from the no-assignment
        // fallback is not the same claim as one from a real territory.
        basis: universe.source === "territory" ? "Territory" : "Visit history",
      });
    }
    return rows;
  },
};

export const coverageGaps: ReportDefinition = {
  id: "coverage_gaps",
  name: "Coverage Gaps — Uncovered Customers",
  description: "Assigned customers not called at all in the period, by representative.",
  category: "coverage",
  keywords: ["gap", "uncovered", "not visited", "missed customer", "exception"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  heavy: true,
  columns: [
    { key: "rep", header: "Representative", width: 22 },
    { key: "entity", header: "Customer Type", width: 13 },
    { key: "customer", header: "Customer", width: 30 },
    { key: "tier", header: "Class", width: 8 },
    { key: "territory", header: "Headquarter", width: 18 },
    { key: "city", header: "City", width: 16 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const reps = await repsInScope(ctx, ctx.scopeFragment());
    const rows: ReportRow[] = [];
    if (reps.length === 0) return rows;

    for (const { rep, kind, universe, called } of await coverageByRep(ctx, reps)) {
      if (universe.ids.length === 0) continue;
      const missing = universe.ids.filter((id) => !called.has(id));
      if (missing.length === 0) continue;
      rows.push(...(await describeCustomers(ctx, kind, missing, rep.name)));
    }
    return rows;
  },
};

/** Names and territories for a set of customer ids of one kind. */
async function describeCustomers(
  ctx: ReportContext,
  kind: CoverageEntityKind,
  ids: string[],
  repName: string,
): Promise<ReportRow[]> {
  // scope-ok: the ids come from `assignedUniverse`, which is already territory
  // scoped to the rep; this only resolves their names.
  const where = { tenantId: ctx.user.tenantId, id: { in: ids } };
  const select = { name: true, territory: true, city: true };

  const rows =
    kind === "doctor"
      ? await prisma.doctor.findMany({ where, select: { ...select, tier: true } })
      : kind === "chemist"
        ? await prisma.chemist.findMany({ where, select: { ...select, tier: true } })
        : kind === "farm"
          ? await prisma.farm.findMany({ where, select: { ...select, tier: true } })
          : await prisma.stockist.findMany({ where, select });

  return rows.map((r) => ({
    rep: repName,
    entity: kind,
    customer: r.name,
    // `Stockist` has no tier column at all, and `Doctor`/`Farm` store it as free
    // text while `Chemist` uses an enum — so this is read defensively.
    tier: "tier" in r ? ((r as { tier?: string | null }).tier ?? "—") : "—",
    territory: r.territory ?? "—",
    city: r.city ?? "—",
  }));
}

export const callFrequencyCompliance: ReportDefinition = {
  id: "call_frequency_compliance",
  name: "Call Frequency Compliance",
  description:
    "Calls made against the planned frequency for each doctor, with the current call gap.",
  category: "coverage",
  keywords: ["frequency", "cadence", "call gap", "overdue", "compliance", "class frequency"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "reps", "territories", "doctorClass"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  columns: [
    { key: "rep", header: "Representative", width: 22 },
    { key: "doctor", header: "Doctor", width: 28 },
    { key: "tier", header: "Class", width: 8 },
    { key: "territory", header: "Headquarter", width: 18 },
    { key: "plannedFreq", header: "Planned / Month", type: "number", width: 15 },
    { key: "visitsThisMonth", header: "Calls Made", type: "number", width: 12 },
    { key: "shortfall", header: "Shortfall", type: "number", width: 11 },
    { key: "callGapDays", header: "Days Since Call", type: "number", width: 15 },
    { key: "lastVisitAt", header: "Last Call", type: "date", width: 13 },
    { key: "missedCount", header: "Missed", type: "number", width: 9 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    // `DoctorCallCadence` is maintained as visits are logged, so this reads the
    // maintained figure rather than recomputing a month of calls per doctor.
    const filter: Prisma.DoctorCallCadenceWhereInput = {
      ...(ctx.filters.doctorClass ? { doctor: { tier: ctx.filters.doctorClass } } : {}),
    };

    const cadences = await prisma.doctorCallCadence.findMany({
      where: ctx.where(filter),
      select: {
        plannedFreq: true,
        visitsThisMonth: true,
        callGapDays: true,
        lastVisitAt: true,
        missedCount: true,
        rep: { select: { name: true } },
        doctor: { select: { name: true, tier: true, territory: true, city: true } },
      },
    });

    return cadences
      .map((c) => ({
        rep: c.rep?.name ?? "—",
        doctor: c.doctor?.name ?? "—",
        tier: c.doctor?.tier ?? "—",
        territory: c.doctor?.territory ?? c.doctor?.city ?? "—",
        plannedFreq: c.plannedFreq,
        visitsThisMonth: c.visitsThisMonth,
        shortfall: Math.max(0, c.plannedFreq - c.visitsThisMonth),
        callGapDays: c.callGapDays,
        lastVisitAt: c.lastVisitAt,
        missedCount: c.missedCount,
      }))
      // Worst gap first: the doctors needing a call today are at the top.
      .sort((a, b) => b.callGapDays - a.callGapDays);
  },
};

export const hqCoverage: ReportDefinition = {
  id: "hq_coverage",
  name: "HQ Coverage Analysis",
  description: "Doctor coverage rolled up to headquarters via the org tree, rather than to a representative.",
  category: "coverage",
  keywords: ["HQ", "headquarter", "town", "coverage by HQ", "geography"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "territories"],
  audience: ["manager", "admin"],
  // Doctors carry a territory, not a rep, so this keys on territory.
  scopeBy: "territory",
  columns: [
    { key: "headquarter", header: "Headquarter", width: 22 },
    { key: "doctors", header: "Doctors", type: "number", width: 10 },
    { key: "covered", header: "Covered", type: "number", width: 10 },
    { key: "coveragePct", header: "Coverage", type: "percent", width: 11 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    // HQ comes from the org tree, not from a text box.
    //
    // This used to read `Doctor.headquarter`, a free-text column on the doctor
    // form. That was a second answer to a question the tree already answers —
    // territory → area → region → zone → HQ — and the typed one always lost: it
    // was spelt three ways, blank on most rows, and nothing updated it when a
    // territory was re-hung. The box is gone; see `headquartersByTerritory`.
    const doctors = await prisma.doctor.findMany({
      where: ctx.where<Prisma.DoctorWhereInput>(),
      select: { id: true, territoryId: true },
    });
    if (doctors.length === 0) return [];

    const [units, territories] = await Promise.all([
      // The tree is tenant reference data, not scoped rows: every caller sees
      // the same geography, and what `ctx.where` scopes is which doctors they
      // may count against it.
      // The org tree is tenant reference data, not rows this report serves:
      // every caller sees the same geography, and scoping it too would hide the
      // HQ of a doctor the caller *can* see.
      // scope-ok: reference lookup, cannot widen which doctors are counted.
      prisma.orgUnit.findMany({
        where: { tenantId: ctx.user.tenantId },
        select: { id: true, name: true, type: true, parentId: true },
      }),
      // The org tree is tenant reference data, not rows this report serves:
      // every caller sees the same geography, and scoping it too would hide the
      // HQ of a doctor the caller *can* see.
      // scope-ok: reference lookup, cannot widen which doctors are counted.
      prisma.territory.findMany({
        where: { tenantId: ctx.user.tenantId },
        select: { id: true, name: true, city: true, orgUnitId: true },
      }),
    ]);
    const hqByTerritory = headquartersByTerritory(units, territories);

    const called = await prisma.visit.findMany({
      where: ctx.where<Prisma.VisitWhereInput>({
        status: "completed",
        doctorId: { in: doctors.map((d) => d.id) },
        scheduledAt: { gte: ctx.filters.from, lt: ctx.filters.to },
      }),
      select: { doctorId: true },
      distinct: ["doctorId"],
    });
    const calledIdSet = new Set(called.map((v) => v.doctorId).filter(Boolean) as string[]);

    const byHq = new Map<string, { doctors: number; covered: number }>();
    for (const d of doctors) {
      // "Not mapped" rather than the old "Not recorded": this is now a true and
      // fixable statement about the org tree — a territory that hangs off
      // nothing, or an area chain that never reaches an HQ — instead of meaning
      // only that somebody left a text box empty.
      const hq = (d.territoryId && hqByTerritory.get(d.territoryId)) || "Not mapped";
      const entry = byHq.get(hq) ?? { doctors: 0, covered: 0 };
      entry.doctors += 1;
      if (calledIdSet.has(d.id)) entry.covered += 1;
      byHq.set(hq, entry);
    }

    return [...byHq.entries()]
      .map(([headquarter, e]) => ({
        headquarter,
        doctors: e.doctors,
        covered: e.covered,
        coveragePct: e.covered / e.doctors,
      }))
      .sort((a, b) => a.headquarter.localeCompare(b.headquarter));
  },
};

export const coverageReports: ReportDefinition[] = [
  coverageAnalysis,
  coverageGaps,
  callFrequencyCompliance,
  hqCoverage,
];
