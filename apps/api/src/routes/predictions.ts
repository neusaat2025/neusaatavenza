import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { visibleRepIds as sharedVisibleRepIds } from "../lib/access-control.js";
import { getTenantAiPolicy } from "../services/ai-policy.service.js";

/**
 * Phase 7 — Predictive insights (read-only).
 *
 * Surfaces the output of the visit-prediction, churn-prediction and coaching
 * workers to managers and admins.
 *
 * Role rules (mirrors fraud routes):
 *   - Manager:    sees their own direct reports + themselves.
 *   - Admin:      sees the entire tenant.
 *   - SuperAdmin: sees the entire tenant scope.
 *
 * MRs cannot reach these routes.
 */

async function visibleRepIds(req: FastifyRequest): Promise<{
  scope: "team" | "tenant";
  tenantId: string;
  repIds?: string[];
}> {
  const { tenantId, role } = req.user;
  const visible = role === "admin" || role === "super_admin"
    ? null
    : (await sharedVisibleRepIds(req.user, { includeSelf: true })) ?? [];
  const active = await prisma.user.findMany({
    where: {
      tenantId,
      role: "mr",
      accountStatus: "ACTIVE",
      ...(visible === null ? {} : { id: { in: visible } }),
    },
    select: { id: true },
  });
  if (role === "admin" || role === "super_admin") {
    return { scope: "tenant", tenantId, repIds: active.map((row) => row.id) };
  }
  // The shared walk, which reaches the whole sub-tree. The local copy this
  // replaces went one level, so a manager-of-managers saw no predictions at all.
  return { scope: "team", tenantId, repIds: active.map((row) => row.id) };
}

/** Resolve rep + doctor ids to display names in one batched pass. */
async function nameMaps(
  tenantId: string,
  repIds: string[],
  doctorIds: string[],
): Promise<{ reps: Map<string, string>; doctors: Map<string, string> }> {
  const [reps, doctors] = await Promise.all([
    repIds.length
      ? prisma.user.findMany({
          where: { tenantId, id: { in: Array.from(new Set(repIds)) }, accountStatus: "ACTIVE" },
          select: { id: true, name: true },
        })
      : Promise.resolve([]),
    doctorIds.length
      ? prisma.doctor.findMany({
          where: { tenantId, id: { in: Array.from(new Set(doctorIds)) } },
          select: { id: true, name: true },
        })
      : Promise.resolve([]),
  ]);
  return {
    reps: new Map(reps.map((r) => [r.id, r.name])),
    doctors: new Map(doctors.map((d) => [d.id, d.name])),
  };
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

const VisitQuery = z.object({
  weekOf: z.string().optional(),
  minScore: z.coerce.number().int().min(0).max(100).default(0),
  page:  z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

const ChurnQuery = z.object({
  band: z.enum(["HIGH", "MEDIUM", "LOW"]).optional(),
  page:  z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

const CoachingQuery = z.object({
  month: z.string().optional(),
  mrId: z.string().optional(),
  page:  z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(12),
});

export const predictionRoutes: FastifyPluginAsync = async (app) => {
  // Predictions are AI features, so they follow the AI switch like /ai/insights.
  const aiOn = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!(await getTenantAiPolicy(req.user.tenantId)).enabled) return reply.code(403).send({ error: "AI is disabled for this tenant." });
  };
  const guard = { preHandler: [app.requireRole(["manager", "admin", "super_admin"]), aiOn] };

  // -------- VISIT PREDICTIONS --------
  app.get("/visits", guard, async (req, reply) => {
    const parsed = VisitQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { weekOf, minScore, page, limit } = parsed.data;
    const scope = await visibleRepIds(req);

    const where: Record<string, unknown> = {
      tenantId: scope.tenantId,
      score: { gte: minScore },
    };
    if (weekOf) where.weekOf = weekOf;
    if (scope.repIds) where.mrId = { in: scope.repIds };

    const [rows, total] = await Promise.all([
      prisma.visitPrediction.findMany({
        where,
        orderBy: [{ score: "desc" }, { computedAt: "desc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.visitPrediction.count({ where }),
    ]);

    const { reps, doctors } = await nameMaps(
      scope.tenantId,
      rows.map((r) => r.mrId),
      rows.map((r) => r.doctorId),
    );

    return {
      items: rows.map((r) => ({
        id: r.id,
        mrId: r.mrId,
        mrName: reps.get(r.mrId) || "—",
        doctorId: r.doctorId,
        doctorName: doctors.get(r.doctorId) || "—",
        score: r.score,
        reason: r.reason,
        bestTime: r.bestTime,
        weekOf: r.weekOf,
        computedAt: r.computedAt,
      })),
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  });

  // -------- CHURN PREDICTIONS --------
  app.get("/churn", guard, async (req, reply) => {
    const parsed = ChurnQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { band, page, limit } = parsed.data;
    const scope = await visibleRepIds(req);

    const where: Record<string, unknown> = { tenantId: scope.tenantId };
    if (band) where.band = band;
    if (scope.repIds) where.mrId = { in: scope.repIds };

    const [rows, total] = await Promise.all([
      prisma.churnPrediction.findMany({
        where,
        orderBy: [{ score: "desc" }, { computedAt: "desc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.churnPrediction.count({ where }),
    ]);

    const { reps, doctors } = await nameMaps(
      scope.tenantId,
      rows.map((r) => r.mrId),
      rows.map((r) => r.doctorId),
    );

    return {
      items: rows.map((r) => ({
        id: r.id,
        mrId: r.mrId,
        mrName: reps.get(r.mrId) || "—",
        doctorId: r.doctorId,
        doctorName: doctors.get(r.doctorId) || "—",
        band: r.band,
        score: r.score,
        signals: asStringArray(r.signals),
        computedAt: r.computedAt,
      })),
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  });

  // -------- COACHING CARDS --------
  app.get("/coaching", guard, async (req, reply) => {
    const parsed = CoachingQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { month, mrId, page, limit } = parsed.data;
    const scope = await visibleRepIds(req);

    const where: Record<string, unknown> = { tenantId: scope.tenantId };
    if (month) where.month = month;
    if (mrId) {
      // Honour scope: managers may only target their own reports.
      if (scope.repIds && !scope.repIds.includes(mrId)) return { items: [], total: 0, page: 1, totalPages: 0 };
      where.mrId = mrId;
    } else if (scope.repIds) {
      where.mrId = { in: scope.repIds };
    }

    const [rows, total] = await Promise.all([
      prisma.repCoachingCard.findMany({
        where,
        orderBy: [{ month: "desc" }, { computedAt: "desc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.repCoachingCard.count({ where }),
    ]);

    const { reps } = await nameMaps(scope.tenantId, rows.map((r) => r.mrId), []);

    return {
      items: rows.map((r) => ({
        id: r.id,
        mrId: r.mrId,
        mrName: reps.get(r.mrId) || "—",
        month: r.month,
        strengths: asStringArray(r.strengths),
        gaps: asStringArray(r.gaps),
        actions: asStringArray(r.actions),
        computedAt: r.computedAt,
      })),
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  });
};
