import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { prisma } from '../db.js';
import { assertRepVisible, visibleRepIds } from '../lib/access-control.js';
import { TargetService } from '../services/target.service.js';

export const targetRoutes: FastifyPluginAsync = async (app) => {
  app.get('/me', { preHandler: app.authenticate }, async (req) => {
    const { sub, tenantId } = req.user;
    const monthStr = (req.query as { month?: string }).month;
    let when = new Date();
    if (monthStr && /^\d{4}-\d{2}$/.test(monthStr)) {
      const parts = monthStr.split('-');
      const y = Number(parts[0]);
      const m = Number(parts[1]);
      when = new Date(Date.UTC(y, m - 1, 15));
    }
    return TargetService.getMyTarget(tenantId, sub, when);
  });

  app.post(
    '/',
    { preHandler: app.requireRole(['admin', 'manager', 'super_admin']) },
    async (req, reply) => {
      const Body = z.object({
        mrId: z.string(),
        month: z.string().regex(/^\d{4}-\d{2}$/),
        visitTarget: z.number().int().min(0),
        tierATarget: z.number().int().min(0),
        dcrTarget: z.number().int().min(0),
        expenseBudget: z.number().int().min(0),
      });
      const parsed = Body.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid', detail: parsed.error.flatten() });
      const { sub, tenantId } = req.user;

      const activeRep = await prisma.user.findFirst({
        where: { id: parsed.data.mrId, tenantId, role: 'mr', accountStatus: 'ACTIVE' },
        select: { id: true },
      });
      if (!activeRep) {
        return reply.code(404).send({
          error: 'active_rep_not_found',
          message: 'Targets can only be assigned to an active representative.',
        });
      }

      // `mrId` came straight from the body with nothing checking it, so any
      // manager could set any rep's targets anywhere in the tenant -- three
      // lines below a `GET /team` that scoped correctly. Targets drive
      // incentives and appraisal, so this is somebody's pay.
      if (!(await assertRepVisible(req.user, parsed.data.mrId))) {
        return reply.code(403).send({
          error: 'Forbidden',
          message: 'You can only set targets for reps who report to you.',
        });
      }

      const t = await TargetService.upsertTarget({
        tenantId,
        setBy: sub,
        ...parsed.data,
      });
      return t;
    },
  );

  app.get(
    '/team',
    { preHandler: app.requireRole(['manager', 'admin', 'super_admin']) },
    async (req) => {
      const { sub, tenantId } = req.user;
      // List direct reports' targets for current month.
      const monthStr = (req.query as { month?: string }).month;
      const when = monthStr && /^\d{4}-\d{2}$/.test(monthStr)
        ? new Date(Date.UTC(Number(monthStr.slice(0, 4)), Number(monthStr.slice(5, 7)) - 1, 15))
        : new Date();
      // The whole sub-tree, not one level, and not filtered to `role: 'mr'` --
      // that filter dropped junior managers and every rep beneath them, so a
      // zonal head's target board was empty.
      const scopedIds = await visibleRepIds(req.user);
      const reps = await prisma.user.findMany({
        where: { tenantId, accountStatus: 'ACTIVE', ...(scopedIds ? { id: { in: scopedIds } } : { role: 'mr' }) },
        select: { id: true, name: true },
      });
      const out = [];
      for (const r of reps) {
        const t = await TargetService.getMyTarget(tenantId, r.id, when);
        out.push({ repId: r.id, repName: r.name, ...t });
      }
      return out;
    },
  );
};
