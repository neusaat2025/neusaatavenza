import type { FastifyPluginAsync } from "fastify";
import { prisma } from "../db.js";
import { aiInsightsQueue } from "../queues.js";
import { assertTenantAiEnabled, getTenantAiPolicy } from "../services/ai-policy.service.js";
import { addJob } from "../lib/queue-add.js";
import { accessAtLeast, resolveUserAccess } from "./rbac.js";

function normalizeInsights(value: unknown): Array<{ type: string; title: string; body: string }> {
  let raw = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (raw && typeof raw === "object" && "insights" in raw) {
    raw = (raw as { insights?: unknown }).insights;
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => item !== null && typeof item === "object")
    .map((item) => ({
      type: typeof item.type === "string" ? item.type : "info",
      title: typeof item.title === "string" ? item.title : "Insight",
      body: typeof item.body === "string" ? item.body : "",
    }))
    .filter((item) => item.title.trim() || item.body.trim());
}

export const aiRoutes: FastifyPluginAsync = async (app) => {
  app.get("/insights", { preHandler: app.authenticate }, async (req, reply) => {
    const { tenantId } = req.user;
    if (!(await getTenantAiPolicy(tenantId)).enabled) return reply.code(403).send({ error: "AI is disabled for this tenant." });
    if (!accessAtLeast((await resolveUserAccess(req.user)).permissions.ai_agent, "read")) {
      return reply.code(403).send({ error: "My Agent access is required." });
    }
    // Returns last 50 briefings — the Insights page consumes the full list,
    // and the dashboard helper picks the most recent client-side.
    const briefings = await prisma.aiInsight.findMany({
      where: { tenantId },
      orderBy: { generatedAt: "desc" },
      take: 50,
    });
    return briefings.map((b) => ({
      id: b.id,
      generatedAt: b.generatedAt.toISOString(),
      insights: normalizeInsights(b.insights),
    }));
  });

  app.post(
    "/generate",
    { preHandler: app.requireRole(["manager", "admin", "super_admin"]) },
    async (req, reply) => {
      const { tenantId } = req.user;
      try {
        await assertTenantAiEnabled(tenantId);
        if (!accessAtLeast((await resolveUserAccess(req.user)).permissions.ai_agent, "write")) {
          return reply.code(403).send({ error: "My Agent write access is required." });
        }
        const job = await addJob(
          aiInsightsQueue,
          "generate",
          { tenantId, triggeredBy: req.user.sub },
          { removeOnComplete: 100, removeOnFail: 50 },
        );
        return { queued: true, jobId: job.id };
      } catch (err) {
        if ((err as { code?: string }).code === "AI_DISABLED") {
          return reply.code(403).send({ error: "AI is disabled for this tenant." });
        }
        // The raw error names internals (queue, connection) a user cannot act
        // on; it goes to the log, and the client gets a sentence.
        req.log.warn({ err }, "insight briefing could not be queued");
        return reply.code(503).send({
          queued: false,
          error: "The briefing couldn't be started. Please try again.",
        });
      }
    },
  );
};
