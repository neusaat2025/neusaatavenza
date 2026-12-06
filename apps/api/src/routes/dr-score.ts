// Phase 7 — DR Score read API and recompute trigger.
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { prisma } from '../db.js';
import { visibleRepIds } from '../lib/access-control.js';
import { DrScoreService } from '../services/dr-score.service.js';

const RecomputeBody = z.object({ doctorId: z.string() });

export const drScoreRoutes: FastifyPluginAsync = async (app) => {
  // List my scored doctors (mr view).
  app.get('/me', { preHandler: app.authenticate }, async (req) => {
    const { sub, tenantId } = req.user;
    return prisma.doctorRelationshipScore.findMany({
      where: { tenantId, mrId: sub },
      orderBy: { score: 'desc' },
    });
  });

  // Score for a specific doctor (recomputes on demand).
  app.get('/doctor/:doctorId', { preHandler: app.authenticate }, async (req, reply) => {
    const { doctorId } = req.params as { doctorId: string };
    const { sub, tenantId } = req.user;
    const score = await DrScoreService.computeForPair(tenantId, sub, doctorId);
    if (!score) return reply.code(404).send({ error: 'Doctor not found' });
    return score;
  });

  // Manager/admin: list scores across team or tenant.
  app.get(
    '/team',
    { preHandler: app.requireRole(['manager', 'admin', 'super_admin']) },
    async (req) => {
      const { tenantId } = req.user;
      // `visibleRepIds` returns null for an admin, which is what "no narrowing"
      // means here. The local copy this replaces walked one level, so a
      // manager-of-managers saw an empty board.
      const repIds = (await visibleRepIds(req.user, { includeSelf: true })) ?? undefined;
      return prisma.doctorRelationshipScore.findMany({
        where: { tenantId, ...(repIds ? { mrId: { in: repIds } } : {}) },
        orderBy: [{ band: 'asc' }, { score: 'desc' }],
        take: 500,
      });
    },
  );

  // Admin: recompute for a doctor (debug).
  app.post(
    '/recompute',
    { preHandler: app.requireRole(['admin', 'super_admin']) },
    async (req, reply) => {
      const parsed = RecomputeBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { tenantId, sub } = req.user;
      return DrScoreService.computeForPair(tenantId, sub, parsed.data.doctorId);
    },
  );
};
