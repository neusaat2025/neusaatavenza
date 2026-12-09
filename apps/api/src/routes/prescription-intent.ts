import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { prisma } from '../db.js';

export const prescriptionIntentRoutes: FastifyPluginAsync = async (app) => {
  // Record intent for a visit.
  app.post('/', { preHandler: app.authenticate }, async (req, reply) => {
    const Body = z.object({
      visitId: z.string(),
      productId: z.string(),
      intent: z.enum(['YES', 'MAYBE', 'NO']),
      confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']),
      followUpDate: z.string().datetime().optional(),
    });
    const parsed = Body.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid', detail: parsed.error.flatten() });
    const { tenantId } = req.user;
    const visit = await prisma.visit.findFirst({
      where: { id: parsed.data.visitId, tenantId },
      select: { id: true },
    });
    if (!visit) return reply.code(404).send({ error: 'visit not found' });
    const product = await prisma.product.findFirst({
      where: { id: parsed.data.productId, tenantId },
      select: { id: true },
    });
    if (!product) return reply.code(404).send({ error: 'product not found' });

    return prisma.prescriptionIntent.create({
      data: {
        tenantId,
        visitId: parsed.data.visitId,
        productId: parsed.data.productId,
        intent: parsed.data.intent,
        confidence: parsed.data.confidence,
        followUpDate: parsed.data.followUpDate ? new Date(parsed.data.followUpDate) : null,
      },
    });
  });

  // Confirm an intent (later, when prescription is verified).
  app.post('/:id/confirm', { preHandler: app.authenticate }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const { tenantId } = req.user;
    const existing = await prisma.prescriptionIntent.findFirst({ where: { id, tenantId } });
    if (!existing) return reply.code(404).send({ error: 'not found' });
    return prisma.prescriptionIntent.update({
      where: { id },
      data: { confirmed: true, confirmedAt: new Date() },
    });
  });

  // Funnel summary for current rep: counts by intent + conversion rate.
  app.get('/funnel/me', { preHandler: app.authenticate }, async (req) => {
    const { sub, tenantId } = req.user;
    const intents = await prisma.prescriptionIntent.findMany({
      where: { tenantId, visit: { repId: sub } },
      select: { intent: true, confirmed: true },
    });
    const total = intents.length;
    const yes = intents.filter((i) => i.intent === 'YES').length;
    const maybe = intents.filter((i) => i.intent === 'MAYBE').length;
    const no = intents.filter((i) => i.intent === 'NO').length;
    const confirmed = intents.filter((i) => i.confirmed).length;
    return {
      total,
      yes,
      maybe,
      no,
      confirmed,
      conversionRate: total === 0 ? 0 : Math.round((confirmed / total) * 100),
    };
  });
};
