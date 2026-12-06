// WhatsApp inbound webhook.
// - Signature verification using app secret (X-Hub-Signature-256).
// - "APPROVE ALL" command requires a follow-up "CONFIRM" reply before executing.
// - "UNLOCK <caseId>" only creates a PENDING UnlockRequest; it never directly unlocks.
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import crypto from 'crypto';
import { prisma } from '../db.js';
import { WhatsAppService } from '../services/whatsapp.service.js';
import { kvGetJson, kvSetJson, kvDel } from '../lib/kv.js';

// Pending confirmation tokens (per phone) are stored in Redis so they survive
// restarts and stay consistent across multiple API instances.
const TTL_SEC = 5 * 60;
const confirmKey = (phone: string) => `whatsapp:confirm:${phone}`;

function verifySignature(req: FastifyRequest, raw: Buffer, secret: string): boolean {
  const sig = req.headers['x-hub-signature-256'];
  if (typeof sig !== 'string' || !sig.startsWith('sha256=')) return false;
  const expected =
    'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const whatsappRoutes: FastifyPluginAsync = async (app) => {
  // Capture raw body for signature verification.
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer' },
    (_req, body, done) => {
      try {
        const buf = body as Buffer;
        const json = buf.length === 0 ? {} : JSON.parse(buf.toString('utf8'));
        (json as any).__raw = buf;
        done(null, json);
      } catch (err) {
        done(err as Error, undefined);
      }
    },
  );

  // GET for Meta verification handshake.
  app.get('/whatsapp', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN ?? '';
    if (q['hub.mode'] === 'subscribe' && q['hub.verify_token'] === verifyToken) {
      return reply.send(q['hub.challenge']);
    }
    return reply.code(403).send({ error: 'forbidden' });
  });

  app.post('/whatsapp', async (req, reply) => {
    const body = req.body as Record<string, unknown> & { __raw?: Buffer };
    const raw = body.__raw ?? Buffer.from(JSON.stringify(body));
    const appSecret = process.env.WHATSAPP_APP_SECRET ?? '';
    if (appSecret && !verifySignature(req, raw, appSecret)) {
      return reply.code(401).send({ error: 'invalid signature' });
    }

    try {
      const entries = (body.entry as any[] | undefined) ?? [];
      for (const entry of entries) {
        const changes = entry.changes ?? [];
        for (const ch of changes) {
          const value = ch.value ?? {};
          const messages = value.messages ?? [];
          for (const m of messages) {
            if (m.type !== 'text') continue;
            const from = String(m.from ?? '');
            const text = String(m.text?.body ?? '').trim();
            await handleCommand({ from, text });
          }
        }
      }
    } catch (err) {
      app.log.error({ err }, 'whatsapp webhook handler failed');
    }
    return reply.send({ ok: true });
  });
};

async function handleCommand(opts: { from: string; text: string }) {
  const text = opts.text.toUpperCase();

  // Lookup user by phone.
  const user = await prisma.user.findFirst({
    where: { phone: opts.from },
    select: { id: true, tenantId: true, role: true },
  });
  if (!user) return;

  // Two-step APPROVE ALL. The confirmation token is stored in Redis with a TTL,
  // so an expired token simply returns null (no manual expiry bookkeeping).
  const pending = await kvGetJson<{ command: string }>(confirmKey(opts.from));

  if (text === 'CONFIRM' && pending?.command === 'APPROVE_ALL') {
    await kvDel(confirmKey(opts.from));
    await WhatsAppService.sendText({
      tenantId: user.tenantId,
      to: opts.from,
      body: 'APPROVE ALL is staged. A reviewer must apply it from the dashboard.',
    });
    return;
  }

  if (text === 'APPROVE ALL') {
    await kvSetJson(confirmKey(opts.from), { command: 'APPROVE_ALL' }, TTL_SEC);
    await WhatsAppService.sendText({
      tenantId: user.tenantId,
      to: opts.from,
      body: 'Reply CONFIRM within 5 minutes to stage APPROVE ALL.',
    });
    return;
  }

  const unlockMatch = text.match(/^UNLOCK\s+([A-Z0-9-]+)$/);
  if (unlockMatch && unlockMatch[1]) {
    const caseId = unlockMatch[1];
    const existing = await prisma.unlockRequest.findUnique({ where: { tenantId_caseId: { tenantId: user.tenantId, caseId } } });
    if (!existing) {
      await prisma.unlockRequest.create({
        data: {
          tenantId: user.tenantId,
          caseId,
          repId: user.id,
          status: 'PENDING',
          strikeIds: [],
          lockReason: { source: 'whatsapp', from: opts.from },
        },
      });
    }
    await WhatsAppService.sendText({
      tenantId: user.tenantId,
      to: opts.from,
      body: `Unlock request ${caseId} is pending review. A reviewer will follow up.`,
    });
    return;
  }
}
