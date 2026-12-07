// Admin CRUD for webhook subscriptions + manual test delivery.
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import crypto from 'crypto';
import { prisma } from '../db.js';
import { UnsafeUrlError, assertPublicUrl } from '../lib/public-url.js';
import {
  enqueueWebhookDeliveries,
  processPendingDeliveries,
} from '../services/webhook-delivery.service.js';

const ALLOWED_EVENTS = [
  'visit.completed',
  'expense.approved',
  'expense.rejected',
  'order.placed',
  'dcr.submitted',
  'account.locked',
  'unlock.requested',
] as const;

/** Webhooks are called by this server: public https addresses only (lib/public-url.ts). */
async function refuseUnsafeUrl(url: string): Promise<{ error: string; message: string } | null> {
  try {
    await assertPublicUrl(url);
    return null;
  } catch (err) {
    if (err instanceof UnsafeUrlError) return { error: err.code, message: err.message };
    throw err;
  }
}

export const webhookConfigRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', app.requireRole(['admin', 'super_admin']));

  app.get('/', async (req) => {
    return prisma.webhookConfig.findMany({
      where: { tenantId: req.user.tenantId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        url: true,
        events: true,
        isActive: true,
        createdAt: true,
      },
    });
  });

  app.post('/', async (req, reply) => {
    const Body = z.object({
      url: z.string().url(),
      events: z.array(z.enum(ALLOWED_EVENTS)).min(1),
    });
    const parsed = Body.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid' });
    const refused = await refuseUnsafeUrl(parsed.data.url);
    if (refused) return reply.code(400).send(refused);
    const secret = crypto.randomBytes(32).toString('base64url');
    const config = await prisma.webhookConfig.create({
      data: {
        tenantId: req.user.tenantId,
        url: parsed.data.url,
        events: parsed.data.events as string[],
        secret,
      },
    });
    // Returned ONCE so the operator can configure their receiver.
    return { id: config.id, url: config.url, events: config.events, secret };
  });

  app.patch('/:id', async (req, reply) => {
    const Params = z.object({ id: z.string() });
    const Body = z.object({
      url: z.string().url().optional(),
      events: z.array(z.enum(ALLOWED_EVENTS)).optional(),
      isActive: z.boolean().optional(),
    });
    const pp = Params.safeParse(req.params);
    const pb = Body.safeParse(req.body);
    if (!pp.success || !pb.success) return reply.code(400).send({ error: 'invalid' });
    if (pb.data.url !== undefined) {
      const refused = await refuseUnsafeUrl(pb.data.url);
      if (refused) return reply.code(400).send(refused);
    }
    const existing = await prisma.webhookConfig.findFirst({
      where: { id: pp.data.id, tenantId: req.user.tenantId },
    });
    if (!existing) return reply.code(404).send({ error: 'not found' });
    return prisma.webhookConfig.update({
      where: { id: existing.id },
      data: {
        ...(pb.data.url !== undefined && { url: pb.data.url }),
        ...(pb.data.events !== undefined && { events: pb.data.events as string[] }),
        ...(pb.data.isActive !== undefined && { isActive: pb.data.isActive }),
      },
      select: { id: true, url: true, events: true, isActive: true },
    });
  });

  app.delete('/:id', async (req, reply) => {
    const Params = z.object({ id: z.string() });
    const parsed = Params.safeParse(req.params);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid' });
    const existing = await prisma.webhookConfig.findFirst({
      where: { id: parsed.data.id, tenantId: req.user.tenantId },
    });
    if (!existing) return reply.code(404).send({ error: 'not found' });
    await prisma.webhookConfig.delete({ where: { id: existing.id } });
    return { ok: true };
  });

  // Recent deliveries (read-only, for ops UI).
  app.get('/deliveries', async (req) => {
    return prisma.webhookDelivery.findMany({
      where: { tenantId: req.user.tenantId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        event: true,
        status: true,
        statusCode: true,
        attempts: true,
        lastError: true,
        createdAt: true,
        deliveredAt: true,
      },
    });
  });

  // Manual "send test event" for a configured webhook.
  app.post('/:id/test', async (req, reply) => {
    const Params = z.object({ id: z.string() });
    const parsed = Params.safeParse(req.params);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid' });
    const config = await prisma.webhookConfig.findFirst({
      where: { id: parsed.data.id, tenantId: req.user.tenantId, isActive: true },
    });
    if (!config) return reply.code(404).send({ error: 'not found' });
    const event = config.events[0] ?? 'visit.completed';
    await enqueueWebhookDeliveries({
      tenantId: req.user.tenantId,
      event,
      payload: { test: true, at: new Date().toISOString() },
    });
    const res = await processPendingDeliveries(5);
    return { ok: true, ...res };
  });
};
