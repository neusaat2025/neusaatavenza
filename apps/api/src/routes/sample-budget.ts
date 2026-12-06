import type { FastifyPluginAsync } from 'fastify';
import { SampleBudgetService } from '../services/sample-budget.service.js';
import { operationalTerritoryIds } from '../lib/access-control.js';
import { z } from 'zod';

export const sampleBudgetRoutes: FastifyPluginAsync = async (app) => {
  app.get('/plan-usage', { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional() }).safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    return SampleBudgetService.getPlanUsageForRep(req.user.tenantId, req.user.sub, parsed.data.month);
  });

  app.get('/me', { preHandler: app.authenticate }, async (req) => {
    const { sub, tenantId } = req.user;
    return SampleBudgetService.getBudgetForRep(tenantId, sub);
  });

  app.get('/territories', { preHandler: app.requirePermission('sample_operations', 'read') }, async (req, reply) => {
    const parsed = z.object({ territoryId: z.string().optional() }).safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const allowed = await operationalTerritoryIds(req.user);
    if (allowed !== null && parsed.data.territoryId && !allowed.includes(parsed.data.territoryId)) {
      return reply.code(403).send({ error: 'territory_out_of_scope' });
    }
    return SampleBudgetService.getBudgetForTerritories(
      req.user.tenantId,
      parsed.data.territoryId ? [parsed.data.territoryId] : allowed,
    );
  });

  app.post(
    '/allocate',
    { preHandler: app.requireRole(['admin', 'super_admin']) },
    async (req) => {
      const { tenantId } = req.user;
      const now = new Date();
      const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
      const written = await SampleBudgetService.allocateForTenant(tenantId, month);
      return { ok: true, allocations: written, month };
    },
  );
};
