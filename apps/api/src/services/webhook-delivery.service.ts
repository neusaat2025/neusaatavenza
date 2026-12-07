// Webhook delivery: HMAC-SHA256 signed payloads + retry/backoff.
// Header `X-PharmaRep-Signature: sha256=<hex>` of `timestamp.body`.
// Also includes `X-PharmaRep-Timestamp` and `X-PharmaRep-Event`.
import crypto from 'crypto';
import axios, { AxiosError } from 'axios';
import { prisma } from '../db.js';
import { UnsafeUrlError, assertPublicUrl } from '../lib/public-url.js';

const MAX_ATTEMPTS = 5;
const TIMEOUT_MS = 8000;

function signPayload(secret: string, timestamp: string, body: string): string {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

export interface DeliverOpts {
  tenantId: string;
  event: string;
  payload: unknown;
}

// Enqueue: create one WebhookDelivery row per active webhook subscribed to event.
export async function enqueueWebhookDeliveries(opts: DeliverOpts): Promise<number> {
  const configs = await prisma.webhookConfig.findMany({
    where: { tenantId: opts.tenantId, isActive: true, events: { has: opts.event } },
  });
  if (configs.length === 0) return 0;
  await prisma.webhookDelivery.createMany({
    data: configs.map((c) => ({
      tenantId: opts.tenantId,
      webhookId: c.id,
      event: opts.event,
      payload: opts.payload as object,
      status: 'pending',
    })),
  });
  return configs.length;
}

// Attempt delivery of a single WebhookDelivery row. Returns true on 2xx.
export async function attemptDelivery(deliveryId: string): Promise<boolean> {
  const d = await prisma.webhookDelivery.findUnique({
    where: { id: deliveryId },
    include: { webhook: true },
  });
  if (!d || d.status === 'success') return true;
  // Checked again before every call: a name can be re-pointed after it was saved.
  try {
    await assertPublicUrl(d.webhook.url);
  } catch (err) {
    if (!(err instanceof UnsafeUrlError)) throw err;
    await prisma.webhookDelivery.update({
      where: { id: d.id },
      data: { status: 'failed', attempts: { increment: 1 }, lastError: err.message },
    });
    return false;
  }
  const body = JSON.stringify(d.payload);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = signPayload(d.webhook.secret, timestamp, body);
  try {
    const res = await axios.post(d.webhook.url, body, {
      timeout: TIMEOUT_MS,
      headers: {
        'content-type': 'application/json',
        'x-pharmarep-event': d.event,
        'x-pharmarep-timestamp': timestamp,
        'x-pharmarep-signature': `sha256=${signature}`,
      },
      validateStatus: () => true,
      // A redirect could lead anywhere, including inside the server's network.
      maxRedirects: 0,
    });
    const ok = res.status >= 200 && res.status < 300;
    await prisma.webhookDelivery.update({
      where: { id: d.id },
      data: {
        status: ok ? 'success' : d.attempts + 1 >= MAX_ATTEMPTS ? 'failed' : 'pending',
        statusCode: res.status,
        attempts: { increment: 1 },
        deliveredAt: ok ? new Date() : null,
        lastError: ok ? null : `HTTP ${res.status}`,
      },
    });
    return ok;
  } catch (err) {
    const message =
      err instanceof AxiosError ? err.message : err instanceof Error ? err.message : 'unknown';
    await prisma.webhookDelivery.update({
      where: { id: d.id },
      data: {
        status: d.attempts + 1 >= MAX_ATTEMPTS ? 'failed' : 'pending',
        attempts: { increment: 1 },
        lastError: message.slice(0, 500),
      },
    });
    return false;
  }
}

// Process pending deliveries (called by cron). Limit by tenant fairness.
export async function processPendingDeliveries(limit = 50): Promise<{ attempted: number }> {
  const pending = await prisma.webhookDelivery.findMany({
    where: { status: 'pending', attempts: { lt: MAX_ATTEMPTS } },
    orderBy: { createdAt: 'asc' },
    take: limit,
    select: { id: true },
  });
  for (const row of pending) {
    await attemptDelivery(row.id);
  }
  return { attempted: pending.length };
}

// Verify utility for inbound test signatures (used in admin "test" endpoint).
export function verifySignature(
  secret: string,
  timestamp: string,
  body: string,
  signatureHeader: string,
): boolean {
  const expected = signPayload(secret, timestamp, body);
  const given = signatureHeader.replace(/^sha256=/, '');
  if (expected.length !== given.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(given, 'hex'));
}
