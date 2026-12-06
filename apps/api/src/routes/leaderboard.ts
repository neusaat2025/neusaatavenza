import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";

const Query = z.object({
  period:      z.enum(["week", "month", "quarter", "custom"]).default("month"),
  metric:      z.enum(["visits", "dcr_approval", "samples", "expenses"]).default("visits"),
  from:        z.string().optional(),
  to:          z.string().optional(),
  territoryId: z.string().optional(),
  compare:     z.coerce.boolean().default(false),
});

function periodRange(
  period: "week" | "month" | "quarter" | "custom",
  from?: string,
  to?: string,
): { from: Date; to: Date } {
  const now = new Date();

  if (period === "custom" && from && to) {
    return { from: new Date(from), to: new Date(to) };
  }
  if (period === "week") {
    const start = new Date(now);
    // ISO Monday start: Sun=0 → subtract 6, Mon=1 → subtract 0, …
    const day = now.getDay();
    start.setDate(now.getDate() - (day === 0 ? 6 : day - 1));
    start.setHours(0, 0, 0, 0);
    return { from: start, to: now };
  }
  if (period === "quarter") {
    const q = Math.floor(now.getMonth() / 3) * 3;
    return { from: new Date(now.getFullYear(), q, 1), to: now };
  }
  // month (default)
  return { from: new Date(now.getFullYear(), now.getMonth(), 1), to: now };
}

async function computeScores(
  metric: string,
  repIds: string[],
  tenantId: string,
  range: { from: Date; to: Date },
): Promise<Map<string, number>> {
  const scoreById = new Map<string, number>();
  if (!repIds.length) return scoreById;

  if (metric === "visits") {
    const agg = await prisma.visit.groupBy({
      by: ["repId"],
      where: { tenantId, repId: { in: repIds }, scheduledAt: { gte: range.from, lt: range.to } },
      _count: { _all: true },
    });
    for (const a of agg) scoreById.set(a.repId, a._count._all);

  } else if (metric === "dcr_approval") {
    const dcrs = await prisma.dcr.findMany({
      where: { tenantId, repId: { in: repIds }, date: { gte: range.from, lt: range.to } },
      select: { repId: true, status: true },
    });
    const totals = new Map<string, { all: number; approved: number }>();
    for (const d of dcrs) {
      const t = totals.get(d.repId) ?? { all: 0, approved: 0 };
      t.all += 1;
      if (d.status === "approved") t.approved += 1;
      totals.set(d.repId, t);
    }
    for (const [id, v] of totals) {
      scoreById.set(id, v.all ? Math.round((v.approved / v.all) * 100) : 0);
    }

  } else if (metric === "samples") {
    const agg = await prisma.sample.groupBy({
      by: ["visitId"],
      where: { tenantId, createdAt: { gte: range.from, lt: range.to } },
      _sum: { quantity: true },
    });
    const visitIds = agg.map((a) => a.visitId);
    const visits = visitIds.length
      ? await prisma.visit.findMany({
          where: { id: { in: visitIds }, repId: { in: repIds } },
          select: { id: true, repId: true },
        })
      : [];
    const visitMap = new Map(visits.map((v) => [v.id, v.repId]));
    for (const a of agg) {
      const repId = visitMap.get(a.visitId);
      if (!repId) continue;
      scoreById.set(repId, (scoreById.get(repId) ?? 0) + (a._sum.quantity ?? 0));
    }

  } else if (metric === "expenses") {
    const agg = await prisma.expense.groupBy({
      by: ["repId"],
      where: { tenantId, repId: { in: repIds }, date: { gte: range.from, lt: range.to } },
      _sum: { amount: true },
    });
    for (const a of agg) scoreById.set(a.repId, Number(a._sum.amount ?? 0));
  }

  return scoreById;
}

export const leaderboardRoutes: FastifyPluginAsync = async (app) => {
  app.get("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = Query.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const { tenantId } = req.user;
    const { period, metric, from, to, territoryId, compare } = parsed.data;
    const range = periodRange(period, from, to);

    // Two-step territory filter (mirrors tracking.ts pattern):
    // fetch repIds from RepTerritoryAssignment first, then pass as id-in list.
    // This avoids Prisma nested-relation filter quirks and covers tenants where
    // User.territoryId may not be synced (admin UI only writes RepTerritoryAssignment).
    let allowedRepIds: string[] | null = null;
    if (territoryId) {
      const assignments = await prisma.repTerritoryAssignment.findMany({
        where: { tenantId, territoryId },
        select: { repId: true },
      });
      // Also include any MR whose User.territoryId is set directly
      const directReps = await prisma.user.findMany({
        where: { tenantId, role: "mr", territoryId, accountStatus: "ACTIVE" },
        select: { id: true },
      });
      const ids = new Set([
        ...assignments.map((a) => a.repId),
        ...directReps.map((r) => r.id),
      ]);
      allowedRepIds = [...ids];
    }

    const reps = await prisma.user.findMany({
      where: {
        tenantId,
        role: "mr",
        accountStatus: "ACTIVE",
        ...(allowedRepIds !== null ? { id: { in: allowedRepIds } } : {}),
      },
      include: { territory: { select: { name: true } } },
    });

    const repIds = reps.map((r) => r.id);
    const scoreById = await computeScores(metric, repIds, tenantId, range);

    // Expenses: lower = better (efficiency), so sort ascending
    const ascending = metric === "expenses";

    const ranked = reps
      .map((r) => ({
        id: r.id,
        name: r.name,
        territory: r.territory?.name ?? null,
        score: scoreById.get(r.id) ?? 0,
      }))
      .sort((a, b) => (ascending ? a.score - b.score : b.score - a.score))
      .map((r, idx) => ({ ...r, rank: idx + 1 }));

    const badges = await prisma.badge.findMany({
      where: { tenantId, userId: { in: repIds } },
      select: { userId: true, type: true, earnedAt: true },
    });
    const badgeMap = new Map<string, Array<{ type: string; earnedAt: string }>>();
    for (const b of badges) {
      const list = badgeMap.get(b.userId) ?? [];
      list.push({ type: b.type, earnedAt: b.earnedAt.toISOString() });
      badgeMap.set(b.userId, list);
    }

    const rankings = ranked.map((r) => ({ ...r, badges: badgeMap.get(r.id) ?? [] }));

    // Previous period for rank-delta comparison
    let previousRankings: Array<{ id: string; rank: number; score: number }> | undefined;
    if (compare && period !== "custom") {
      const dur = range.to.getTime() - range.from.getTime();
      const prevRange = { from: new Date(range.from.getTime() - dur), to: range.from };
      const prevScores = await computeScores(metric, repIds, tenantId, prevRange);
      previousRankings = reps
        .map((r) => ({ id: r.id, score: prevScores.get(r.id) ?? 0 }))
        .sort((a, b) => (ascending ? a.score - b.score : b.score - a.score))
        .map((r, idx) => ({ ...r, rank: idx + 1 }));
    }

    return {
      period,
      metric,
      from: range.from.toISOString(),
      to: range.to.toISOString(),
      rankings,
      ...(previousRankings ? { previousRankings } : {}),
    };
  });
};
