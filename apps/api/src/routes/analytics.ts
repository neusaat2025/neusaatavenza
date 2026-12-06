import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { visibleRepIds } from "../lib/access-control.js";
import { redis } from "../queues.js";
import { quantityBreakdown, type UnitMetadata } from '../services/product-units.js';

const CACHE_TTL = 300;

async function cacheGet<T>(key: string): Promise<T | null> {
  try {
    const raw = await redis.get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch { return null; }
}

async function cacheSet(key: string, value: unknown): Promise<void> {
  try { await redis.setex(key, CACHE_TTL, JSON.stringify(value)); } catch { /* best-effort */ }
}

const AnalyticsQuery = z.object({
  from: z.string().optional(),
  to:   z.string().optional(),
});

/**
 * The scope key is part of every cache key below.
 *
 * Without it the first manager to ask warms a cache the next manager reads, and
 * scoping the queries would buy nothing — the second manager would be served the
 * first one's team. `dashboard.ts` already carries this lesson in a comment; the
 * routes here were written without it.
 */
function scopeKey(ids: string[] | null): string {
  if (ids === null) return "tenant";
  if (ids.length === 0) return "none";
  return [...ids].sort().join(",");
}

/**
 * Reps this caller may see, and the filters that follow from that.
 *
 * `requireRole(["manager", "admin", "super_admin"])` decides who may open these
 * routes; it says nothing about *whose* numbers they then get. Every query in
 * `/overview` and `/territory` filtered on `tenantId` alone, so a manager
 * received the whole company's rep leaderboard — names and DCR approval rates —
 * its top doctors, and its total visit trend. `/dashboard/stats` and
 * `/dashboard/upcoming` were both corrected for exactly this; these two were
 * missed.
 *
 * A tenant admin still gets no filter, which is correct: company-wide *is* their
 * scope. `/rep-roi`, `/executive-summary` and `/competitor-summary` are admin
 * only and are deliberately left tenant-wide for the same reason.
 */
async function analyticsScope(user: Parameters<typeof visibleRepIds>[0]) {
  const visibleIds = await visibleRepIds(user);
  const ids = (await prisma.user.findMany({
    where: {
      tenantId: user.tenantId,
      accountStatus: "ACTIVE",
      role: "mr",
      ...(visibleIds === null ? {} : { id: { in: visibleIds } }),
    },
    select: { id: true },
  })).map((row) => row.id);
  return {
    ids,
    unrestricted: visibleIds === null,
    key: scopeKey(ids),
    /** Spread into a `where` on any model with a `repId`. */
    repWhere: { repId: { in: ids } },
    /** Spread into a `where` on `User` when listing reps. */
    userWhere: { id: { in: ids }, accountStatus: "ACTIVE" as const },
  };
}

export const analyticsRoutes: FastifyPluginAsync = async (app) => {
  app.get("/overview", { preHandler: app.requireRole(["manager", "admin", "super_admin"]) }, async (req) => {
    const { tenantId } = req.user;
    const q = AnalyticsQuery.parse(req.query);
    const now = new Date();
    const from = q.from ? new Date(q.from) : new Date(now.getFullYear(), now.getMonth(), 1);
    const to   = q.to   ? new Date(q.to)   : now;

    const scope = await analyticsScope(req.user);
    const cacheKey = `analytics:overview:${tenantId}:${scope.key}:${from.toISOString().slice(0, 10)}:${to.toISOString().slice(0, 10)}:units-v1`;
    const cached = await cacheGet<unknown>(cacheKey);
    if (cached) return cached;

    // 7 equal-interval trend points within the selected period
    const weeks: Array<{ weekStart: string; visits: number }> = [];
    const totalMs    = Math.max(to.getTime() - from.getTime(), 86_400_000);
    const intervalMs = totalMs / 7;
    for (let i = 0; i < 7; i++) {
      const wStart = new Date(from.getTime() + i * intervalMs);
      const wEnd   = new Date(from.getTime() + (i + 1) * intervalMs);
      const v = await prisma.visit.count({ where: { tenantId, ...scope.repWhere, scheduledAt: { gte: wStart, lt: wEnd } } });
      weeks.push({ weekStart: wStart.toISOString().slice(0, 10), visits: v });
    }

    // Top 5 doctors this period
    const topDoctorsAgg = await prisma.visit.groupBy({
      by: ["doctorId"],
      where: { tenantId, ...scope.repWhere, scheduledAt: { gte: from, lt: to } },
      _count: { _all: true },
      orderBy: { _count: { doctorId: "desc" } },
      take: 5,
    });
    const topDoctorIds     = topDoctorsAgg.map((d) => d.doctorId).filter((id): id is string => id !== null);
    const topDoctorDetails = topDoctorIds.length
      ? await prisma.doctor.findMany({ where: { id: { in: topDoctorIds }, tenantId } })
      : [];
    const topDoctors = topDoctorsAgg.map((d) => {
      const doc = topDoctorDetails.find((x) => x.id === d.doctorId);
      return { id: d.doctorId, name: doc?.name ?? "Unknown", specialty: doc?.specialty ?? "", visits: d._count._all };
    });

    // Rep leaderboard: visits + DCR approval rate
    const reps = await prisma.user.findMany({
      where: { tenantId, ...scope.userWhere },
      include: {
        _count: { select: { visits: { where: { scheduledAt: { gte: from, lt: to } } } } },
        dcrs:   { where: { date: { gte: from, lt: to } }, select: { status: true } },
      },
    });
    const leaderboard = reps.map((r) => {
      const total    = r.dcrs.length;
      const approved = r.dcrs.filter((d) => d.status === "approved").length;
      return {
        id: r.id, name: r.name,
        visits:       r._count.visits,
        dcrTotal:     total,
        approvalRate: total ? Math.round((approved / total) * 100) : 0,
      };
    });

    // Retain old numeric totals, but expose physical units and comparable issue counts.
    const productSamples = await prisma.sample.groupBy({
      by: ["productId", "unitSnapshot"],
      // `Sample` carries no `repId` of its own — it reaches one through its visit.
      where: {
        tenantId,
        createdAt: { gte: from, lt: to },
        ...(scope.ids === null ? {} : { visit: { repId: { in: scope.ids } } }),
      },
      _sum: { quantity: true },
      _count: { _all: true },
    });
    const productIds     = [...new Set(productSamples.map((p) => p.productId))];
    const productDetails = productIds.length
      ? await prisma.product.findMany({ where: { id: { in: productIds }, tenantId } })
      : [];
    const productCoverage = productIds.map((id) => {
      const prod = productDetails.find((x) => x.id === id);
      const rows = productSamples.filter(p => p.productId === id);
      return { id, name: prod?.name ?? "Unknown", category: prod?.category ?? "",
        samplesGiven: rows.reduce((sum,p) => sum + (p._sum.quantity ?? 0),0),
        issueCount: rows.reduce((sum,p) => sum + (p._count?._all ?? 0),0),
        unitBreakdown: quantityBreakdown(rows.map(p => ({quantity:p._sum.quantity ?? 0,product:p.unitSnapshot as UnitMetadata | undefined}))),
      };
    });

    const overview = { weeks, topDoctors, leaderboard, productCoverage };
    void cacheSet(cacheKey, overview);
    return overview;
  });

  app.get("/territory", { preHandler: app.requireRole(["manager", "admin", "super_admin"]) }, async (req) => {
    const { tenantId } = req.user;
    const q = AnalyticsQuery.parse(req.query);
    const now = new Date();
    const from = q.from ? new Date(q.from) : new Date(now.getFullYear(), now.getMonth(), 1);
    const to   = q.to   ? new Date(q.to)   : now;
    const eightHoursAgo = new Date(now.getTime() - 8 * 3_600_000);

    const scope = await analyticsScope(req.user);
    const cacheKey = `analytics:territory:${tenantId}:${scope.key}:${from.toISOString().slice(0, 10)}:${to.toISOString().slice(0, 10)}`;
    const cached = await cacheGet<unknown>(cacheKey);
    if (cached) return cached;

    const territories = await prisma.territory.findMany({ where: { tenantId } });

    // Build rep-per-territory map from BOTH direct FK and RepTerritoryAssignment
    // so that secondary-assignment reps are included (mirrors leaderboard + tracking routes)
    const [allAssignments, allMrs] = await Promise.all([
      prisma.repTerritoryAssignment.findMany({
        where: { tenantId, ...scope.repWhere },
        select: { repId: true, territoryId: true },
      }),
      prisma.user.findMany({
        where: { tenantId, ...scope.userWhere },
        select: { id: true, territoryId: true, lastCheckInAt: true },
      }),
    ]);

    const repsByTerr = new Map<string, Set<string>>();
    for (const a of allAssignments) {
      if (!repsByTerr.has(a.territoryId)) repsByTerr.set(a.territoryId, new Set());
      repsByTerr.get(a.territoryId)!.add(a.repId);
    }
    for (const mr of allMrs) {
      if (mr.territoryId) {
        if (!repsByTerr.has(mr.territoryId)) repsByTerr.set(mr.territoryId, new Set());
        repsByTerr.get(mr.territoryId)!.add(mr.id);
      }
    }
    const repCheckIn = new Map(allMrs.map((r) => [r.id, r.lastCheckInAt]));

    // A manager sees the territories their own reps work. Listing every
    // territory in the company with its numbers zeroed would still disclose the
    // shape of the organisation, which is not theirs to read.
    const visible = scope.unrestricted
      ? territories
      : territories.filter((t) => (repsByTerr.get(t.id)?.size ?? 0) > 0);

    const stats = await Promise.all(
      visible.map(async (t) => {
        const repIds = [...(repsByTerr.get(t.id) ?? new Set<string>())];
        if (!repIds.length) {
          return { id: t.id, name: t.name, city: t.city, visits: 0, dcrs: 0, expenses: 0, activeReps: 0 };
        }
        const [visits, dcrs, expensesAgg] = await Promise.all([
          prisma.visit.count({ where: { tenantId, repId: { in: repIds }, scheduledAt: { gte: from, lt: to } } }),
          prisma.dcr.count({ where: { tenantId, repId: { in: repIds }, date: { gte: from, lt: to } } }),
          prisma.expense.aggregate({ where: { tenantId, repId: { in: repIds }, date: { gte: from, lt: to } }, _sum: { amount: true } }),
        ]);
        const activeReps = repIds.filter((id) => { const c = repCheckIn.get(id); return c && c > eightHoursAgo; }).length;
        return { id: t.id, name: t.name, city: t.city, visits, dcrs, expenses: Number(expensesAgg._sum.amount ?? 0), activeReps };
      }),
    );

    void cacheSet(cacheKey, stats);
    return stats;
  });

  // Rep ROI: tier-A/B/C visit breakdown per rep over the last 30 days.
  app.get("/rep-roi", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req) => {
    const { tenantId } = req.user;
    const thirtyDaysAgo = new Date(Date.now() - 30 * 86_400_000);
    const reps = await prisma.user.findMany({
      where: { tenantId, role: "mr", accountStatus: "ACTIVE" },
      select: {
        id: true, name: true,
        visits: { where: { scheduledAt: { gte: thirtyDaysAgo } }, select: { doctor: { select: { tier: true } } } },
      },
    });
    const out = reps.map((r) => {
      let a = 0, b = 0, c = 0;
      for (const v of r.visits) {
        const t = (v.doctor?.tier ?? "C").toString().toUpperCase();
        if (t === "A") a++; else if (t === "B") b++; else c++;
      }
      return { userId: r.id, name: r.name, tierAVisits: a, tierBVisits: b, tierCVisits: c };
    });
    return { reps: out };
  });

  // Executive summary: 5-bullet snapshot of the last 7 days.
  app.get("/executive-summary", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req) => {
    const { tenantId } = req.user;
    const now    = new Date();
    const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
    const [visits, dcrApproved, dcrTotal, expenseAgg, pendingExpenses] = await Promise.all([
      prisma.visit.count({ where: { tenantId, scheduledAt: { gte: weekAgo } } }),
      prisma.dcr.count({ where: { tenantId, status: "approved", date: { gte: weekAgo } } }),
      prisma.dcr.count({ where: { tenantId, date: { gte: weekAgo } } }),
      prisma.expense.aggregate({ where: { tenantId, date: { gte: weekAgo } }, _sum: { amount: true } }),
      prisma.expense.count({ where: { tenantId, status: "pending" } }),
    ]);
    const approvalRate = dcrTotal ? Math.round((dcrApproved / dcrTotal) * 100) : 0;
    const spend        = Number(expenseAgg._sum.amount ?? 0);
    const bullets = [
      `${visits} visits logged in the past 7 days.`,
      `${dcrTotal - dcrApproved} DCR${dcrTotal - dcrApproved === 1 ? "" : "s"} pending approval (${approvalRate}% approved).`,
      approvalRate >= 85 ? `DCR approval rate is strong at ${approvalRate}%.` : `DCR approval rate is ${approvalRate}% — target is 85%.`,
      `Weekly field spend is ₹${spend.toLocaleString("en-IN")}.`,
      pendingExpenses > 0
        ? `${pendingExpenses} expense claim${pendingExpenses === 1 ? "" : "s"} awaiting approval.`
        : `All expense claims are up to date.`,
    ];
    return { bullets, generatedAt: now.toISOString() };
  });

  /**
   * Competitor share of voice by specialty, from the tenant's own RCPA entries.
   *
   * This route previously returned a **hardcoded literal** — Cipla 0.32, Sun
   * Pharma 0.28, Lupin 0.18 — identical for every tenant, while its comment
   * claimed it came from RCPA aggregation. Two screens present it as competitive
   * intelligence: the owner's Competitor Radar on mobile and the web analytics
   * page. Fabricated market share shown to a pharma customer as real data is a
   * compliance problem, not a placeholder.
   *
   * It is now computed from `RcpaEntry`, which is exactly the data RCPA exists to
   * collect: a rep asks a chemist which brands a doctor's prescriptions name, and
   * records the monthly quantity per brand and company.
   *
   * **This is share of *audited* prescriptions, not market share.** The
   * denominator is what these RCPA entries happened to record — a sample of one
   * territory's chemists, not the market. The field name stays `shareOfVoice`
   * because two clients already read it, but it means share of what was audited.
   */
  app.get("/competitor-summary", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req) => {
    const { tenantId } = req.user;
    const cacheKey = `analytics:competitor:${tenantId}`;
    const cached = await cacheGet<{ specialties: unknown[] }>(cacheKey);
    if (cached) return cached;

    // Last 90 days: an RCPA entry is a snapshot of a doctor's current
    // prescribing, so a wider window mixes prescribing that has since changed.
    const since = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);

    const entries = await prisma.rcpaEntry.findMany({
      where: { tenantId, createdAt: { gte: since } },
      select: {
        source: true,
        company: true,
        qtyPerMonth: true,
        doctor: { select: { specialty: true } },
      },
    });

    // specialty -> company -> units
    const bySpecialty = new Map<string, Map<string, number>>();
    for (const e of entries) {
      const specialty = e.doctor?.specialty?.trim() || "Not recorded";
      // Our own brands are aggregated under one label rather than split by the
      // principal's name: the question this answers is "us versus them".
      const company = e.source === "own" ? "Our brands" : e.company.trim() || "Unattributed";

      const companies = bySpecialty.get(specialty) ?? new Map<string, number>();
      companies.set(company, (companies.get(company) ?? 0) + e.qtyPerMonth);
      bySpecialty.set(specialty, companies);
    }

    const specialties = [...bySpecialty.entries()]
      .map(([specialty, companies]) => {
        const total = [...companies.values()].reduce((sum, units) => sum + units, 0);
        return {
          specialty,
          // Carried so a reader can judge how much the percentages are worth: a
          // 60% share of four audited scripts is not a finding.
          auditedUnits: total,
          metrics: [...companies.entries()]
            .map(([competitor, units]) => ({
              competitor,
              shareOfVoice: total > 0 ? units / total : 0,
              units,
            }))
            .sort((a, b) => b.shareOfVoice - a.shareOfVoice),
        };
      })
      .sort((a, b) => b.auditedUnits - a.auditedUnits);

    // An empty array where there is no RCPA data. A tenant that has recorded
    // nothing should see "no data", not somebody else's numbers.
    const result = { specialties, basis: "rcpa", windowDays: 90 };
    await cacheSet(cacheKey, result);
    return result;
  });
};
