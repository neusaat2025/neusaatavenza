// Principals (multi-pharma support).
// Each rep sees only their own principals' data (filtered by user.principals or visit.principalId).
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { prisma } from '../db.js';

export const principalRoutes: FastifyPluginAsync = async (app) => {
  // List principals for the tenant. Reps see only the principals tied to their visits.
  app.get('/', { preHandler: app.authenticate }, async (req) => {
    const { sub, tenantId, role } = req.user;
    if (role === 'admin' || role === 'super_admin' || role === 'manager') {
      return prisma.principal.findMany({ where: { tenantId }, orderBy: { name: 'asc' } });
    }
    // Rep: scope to principals they have visits with.
    const visits = await prisma.visit.findMany({
      where: { tenantId, repId: sub, principalId: { not: null } },
      select: { principalId: true },
      distinct: ['principalId'],
    });
    const ids = visits.map((v) => v.principalId!).filter(Boolean);
    if (ids.length === 0) return [];
    return prisma.principal.findMany({
      where: { tenantId, id: { in: ids } },
      orderBy: { name: 'asc' },
    });
  });

  app.post(
    '/',
    { preHandler: app.requireRole(['admin', 'super_admin']) },
    async (req, reply) => {
      const Body = z.object({
        name: z.string().min(1).max(120),
        primaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#3B5BDB'),
        logoUrl: z.string().url().optional(),
      });
      const parsed = Body.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid', detail: parsed.error.flatten() });
      const { tenantId } = req.user;
      return prisma.principal.create({
        data: {
          tenantId,
          name: parsed.data.name,
          primaryColor: parsed.data.primaryColor,
          logoUrl: parsed.data.logoUrl ?? null,
        },
      });
    },
  );
};
