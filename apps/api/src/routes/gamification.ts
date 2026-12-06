import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";

/**
 * Gamification — points + leaderboard. The full implementation persists rows
 * in PointsLedger / Streak tables; until that schema lands we compute the
 * leaderboard from the visits table and accept points writes for audit only.
 */
const PointsBody = z.object({
  action: z.string(),
  entityId: z.string().optional(),
});

export const gamificationRoutes: FastifyPluginAsync = async (app) => {
  app.post(
    "/points",
    { preHandler: app.authenticate },
    async (req, reply) => {
      const parsed = PointsBody.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      // No-op for now — points are computed server-side via the leaderboard
      // aggregate. The mobile client logs to its own SQLite ledger and replays
      // on reconciliation.
      return { ok: true };
    },
  );

  app.get(
    "/leaderboard",
    { preHandler: app.authenticate },
    async (req, reply) => {
      const Query = z.object({
        period: z.enum(["week", "month", "quarter"]).default("week"),
      });
      const q = Query.safeParse(req.query ?? {});
      if (!q.success) return reply.code(400).send({ error: q.error.flatten() });

      const { tenantId, sub } = req.user;
      const now = new Date();
      const start = (() => {
        switch (q.data.period) {
          case "week":
            return new Date(now.getTime() - 7 * 86_400_000);
          case "month":
            return new Date(now.getTime() - 30 * 86_400_000);
          case "quarter":
            return new Date(now.getTime() - 90 * 86_400_000);
        }
      })();

      const users = await prisma.user.findMany({
        where: { tenantId, role: "mr", accountStatus: "ACTIVE" },
        select: {
          id: true,
          name: true,
          visits: {
            where: { scheduledAt: { gte: start } },
            include: { doctor: { select: { tier: true } } },
          },
        },
      });

      const scored = users.map((u) => {
        let points = 0;
        for (const v of u.visits) {
          const t = (v.doctor?.tier ?? "C").toString().toUpperCase();
          points += t === "A" ? 50 : t === "B" ? 30 : 15;
        }
        return { userId: u.id, name: u.name, points };
      });

      scored.sort((a, b) => b.points - a.points);
      const entries = scored.map((s, i) => ({
        ...s,
        rank: i + 1,
        previousRank: i + 1, // no history yet
        isCurrentUser: s.userId === sub,
      }));
      return { entries };
    },
  );
};
