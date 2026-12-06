import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import IORedis from "ioredis";

/**
 * Centralized per-route rate-limit overrides. Routes opt in by spreading
 * `withRateLimit(app, "loginIP")` into their route config:
 *
 *   app.post("/login", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, handler);
 *
 * Heavy endpoints (login, refresh, AI generation, report generation) are
 * tightened beyond the global default of 100 req/min/IP.
 */
export const rateLimitPresets = {
  login: { max: 5, timeWindow: "1 minute" } as const,
  // A tab reload drops the in-memory access token, so one refresh per reload is
  // normal. 10 was survivable only because callers are now deduped into a
  // single in-flight request; before that, one reload spent five of these.
  refresh: { max: 20, timeWindow: "1 minute" } as const,
  // Public, unauthenticated, and read on every login-page render. It shares the
  // per-IP bucket with everything else unauthenticated, so a busy moment made
  // the *login screen itself* fail with 429. Its own generous bucket keeps the
  // way back in available even when other traffic is being throttled.
  publicBranding: { max: 120, timeWindow: "1 minute" } as const,
  aiGenerate: { max: 3, timeWindow: "1 minute" } as const,
  reportsGenerate: { max: 5, timeWindow: "1 minute" } as const,
  signup: { max: 3, timeWindow: "1 hour" } as const,
  // Field-day evidence batches carry up to 100 points and flush every minute,
  // so a healthy device sends well under one per minute. A generous ceiling
  // still leaves the bucket far below what a runaway client or a replay loop
  // would need to overwhelm the ingest path, which previously sat in the shared
  // 100 req/min bucket alongside every other call the app makes.
  locationIngest: { max: 30, timeWindow: "1 minute" } as const,
  // Every one of these is a paid SMS to a real customer's phone, so the ceiling
  // protects the bill and the customer as much as the server. The per-challenge
  // resend cooldown is the real control; this is the backstop for a caller
  // looping over orders.
  otpSend: { max: 10, timeWindow: "10 minutes" } as const,
  // A six-digit code is one in a million, and the per-challenge attempt ceiling
  // is five. This bucket is what stops the same caller working through many
  // orders' codes in parallel, which the per-challenge counter cannot see.
  otpVerify: { max: 20, timeWindow: "10 minutes" } as const,
  // File uploads (receipts, documents, images, training media). Each can be up
  // to 200 MB and lands in storage, so one caller looping over them fills the
  // disk and the bill long before the shared 100 req/min bucket notices.
  uploads: { max: 20, timeWindow: "1 minute" } as const,
};

/**
 * Every route that accepts a file, as mounted under /api/v1. Kept as a list so
 * a new upload route is a visible addition; index.test checks each pattern
 * still matches a registered route.
 */
export const UPLOAD_ROUTES: RegExp[] = [
  /\/admin\/order-document\/logo$/,
  /\/admin\/branding\/icon$/,
  /\/announcements\/attachments\/upload$/,
  /\/detailing\/upload$/,
  /\/elearning\/upload$/,
  /\/expenses\/receipt-upload$/,
  /\/products\/:id\/image$/,
  /\/users\/me\/avatar$/,
  /\/documents$/, // HR documents: a person's own, and HR's for an employee
  /\/sales-targets\/bulk-upload$/,
];

export type RateLimitPresetKey = keyof typeof rateLimitPresets;

/** Helper for declaring per-route rate-limit configs in a typesafe way. */
export function rl(preset: RateLimitPresetKey) {
  return { rateLimit: { ...rateLimitPresets[preset] } };
}

/**
 * Build a shared ioredis client for the rate-limit plugin (best-effort).
 * Returns undefined (→ in-memory fallback) when Redis is not reachable.
 */
export async function buildRateLimitRedis(): Promise<IORedis | undefined> {
  const url = process.env.REDIS_URL;
  if (!url) return undefined;
  let client: IORedis | undefined;
  try {
    client = new IORedis(url, {
      // Connect explicitly: with the offline queue off, a command sent before
      // the connection is open fails at once, which made a healthy Redis look
      // unreachable on start-up.
      lazyConnect: true,
      enableOfflineQueue: false,
      connectTimeout: 1000,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null, // don't auto-reconnect on failure
    });
    await client.connect();
    await client.ping();
    // Suppress future connection errors so a Redis blip doesn't crash the server.
    let logged = false;
    client.on("error", (err) => {
      if (logged) return;
      logged = true;
      console.warn("[redis] connection error (rate-limit store degraded to in-memory):", err.message || err.name);
    });
    return client;
  } catch {
    client?.disconnect();
    console.warn("[redis] unreachable — rate-limit will use in-memory store");
    return undefined;
  }
}

/**
 * Per-caller bucket key.
 *
 * `req.user` is only populated by the `authenticate` preHandler, but
 * @fastify/rate-limit runs its key generator on `onRequest` — earlier in the
 * lifecycle — so `req.user` is always undefined here and every authenticated
 * request fell through to the IP bucket. Behind a reverse proxy without
 * `trustProxy` that IP is the proxy's, so the entire user base shared one
 * 100/minute allowance.
 *
 * The bearer token is hashed rather than decoded: it identifies the caller
 * without needing verification at this stage, and it cannot be forged into
 * someone else's bucket the way a decoded `sub` claim could. Tokens rotate
 * every 15 minutes, which starts a fresh bucket — acceptable, since the point
 * is isolating callers from each other rather than strict quota accounting.
 */
export function rateLimitKeyGenerator(req: FastifyRequest): string {
  const auth = (req as unknown as { user?: { sub?: string } }).user;
  if (auth?.sub) return `u:${auth.sub}`;

  const header = req.headers.authorization;
  if (header && header.startsWith("Bearer ")) {
    const token = header.slice(7).trim();
    if (token) return `t:${createHash("sha256").update(token).digest("hex").slice(0, 32)}`;
  }

  return `ip:${req.ip}`;
}

/** Optional: wire up an after-startup audit log for ban events. */
export function logRateLimitEvents(app: FastifyInstance) {
  app.addHook("onResponse", async (req, reply) => {
    if (reply.statusCode === 429) {
      app.log.warn({ url: req.url, ip: req.ip, user: rateLimitKeyGenerator(req) }, "rate_limit_hit");
    }
  });
}
