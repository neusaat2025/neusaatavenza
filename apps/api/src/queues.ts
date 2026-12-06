import { randomUUID } from "node:crypto";
import IORedis from "ioredis";
import { Queue } from "bullmq";
import { addJob } from "./lib/queue-add.js";

function parseRedisUrl(url: string) {
  const u = new URL(url);
  const db = u.pathname.length > 1 ? parseInt(u.pathname.slice(1), 10) : 0;
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    ...(u.password ? { password: decodeURIComponent(u.password) } : {}),
    ...(db > 0 ? { db } : {}),
  };
}

const parsed = parseRedisUrl(process.env.REDIS_URL ?? "redis://localhost:6379");

// Plain options object — assignable to BullMQ's ConnectionOptions without the
// dual-ioredis type conflict that occurs when passing a Redis class instance.
export const redisConnection = {
  ...parsed,
  maxRetriesPerRequest: null as null,
  connectTimeout: 1000,
  enableOfflineQueue: false,
  enableReadyCheck: false,
};

// IORedis instance kept for direct Redis commands (cache get/set in tracking.ts).
// lazyConnect: API boots even when Redis is unavailable.
export const redis = new IORedis({
  ...redisConnection,
  commandTimeout: 500,
  retryStrategy: () => null,
  reconnectOnError: () => false,
  lazyConnect: true,
});

let redisErrorLogged = false;
redis.on("error", (err) => {
  if (!redisErrorLogged) {
    redisErrorLogged = true;
    // eslint-disable-next-line no-console
    console.warn("[redis] unavailable - background queues disabled:", err.message || err.name);
  }
});

/**
 * Phase 6 — default job options applied to all production queues.
 * Each job retries up to 3 times with exponential backoff (5s, 10s, 20s)
 * and is kept on success/failure long enough for dashboard inspection.
 */
const defaultJobOptions = {
  attempts: 3,
  backoff: { type: "exponential" as const, delay: 5000 },
  removeOnComplete: { age: 60 * 60 * 24, count: 1000 }, // 1d / 1k
  removeOnFail: { age: 60 * 60 * 24 * 7, count: 5000 }, // 7d / 5k
};

export const aiInsightsQueue = new Queue("ai-insights", { connection: redisConnection, defaultJobOptions });
export const notificationsQueue = new Queue("notifications", { connection: redisConnection, defaultJobOptions });
export const auditQueue = new Queue("audit", { connection: redisConnection, defaultJobOptions });
export const reportsQueue = new Queue("reports", { connection: redisConnection, defaultJobOptions });
export const visitPredictionQueue = new Queue("visit-prediction", { connection: redisConnection, defaultJobOptions });
export const churnPredictionQueue = new Queue("churn-prediction", { connection: redisConnection, defaultJobOptions });
export const coachingQueue = new Queue("coaching", { connection: redisConnection, defaultJobOptions });

/** Phase 6 — dead-letter queue receives jobs that exhaust all retries. */
export const deadLetterQueue = new Queue("dead-letter", { connection: redisConnection });

export type AuditPayload = {
  tenantId: string;
  userId?: string;
  action: string;
  entityType: string;
  entityId: string;
  diff?: Record<string, unknown>;
  ip?: string;
};

/** After a failed add, write straight to the database for this long before trying the queue again. */
const AUDIT_QUEUE_COOLDOWN_MS = 15_000;
let auditQueueRetryAt = 0;

/**
 * Best-effort audit: queued, or written directly when Redis is unavailable.
 * Never throws, and never waits on Redis for longer than `addJob`'s timeout.
 *
 * The id is chosen here, before either route, so a record that reaches the
 * database both ways is stored once (see `writeAudit`). The cooldown keeps an
 * outage from adding the timeout to every request.
 */
export async function enqueueAudit(payload: AuditPayload): Promise<void> {
  const record = { ...payload, id: randomUUID() };
  if (Date.now() >= auditQueueRetryAt) {
    try {
      await addJob(auditQueue, "write", record, { removeOnComplete: 500, removeOnFail: 100 });
      return;
    } catch {
      auditQueueRetryAt = Date.now() + AUDIT_QUEUE_COOLDOWN_MS;
    }
  }
  try {
    const { writeAudit } = await import("./lib/audit-write.js");
    await writeAudit(record);
  } catch (fallbackErr) {
    // eslint-disable-next-line no-console
    console.warn("[queues] enqueueAudit direct fallback failed:", (fallbackErr as Error).message);
  }
}

/**
 * Phase 6 - send a failed job to the dead-letter queue for forensic review
 * and surface a UI Alert so managers can see worker failures without log access.
 * Call from a worker's 'failed' event when attemptsMade >= attempts.
 */
export async function moveToDeadLetter(
  sourceQueue: string,
  jobName: string,
  data: unknown,
  failedReason: string,
): Promise<void> {
  try {
    await addJob(deadLetterQueue, `${sourceQueue}:${jobName}`, {
      sourceQueue,
      jobName,
      data,
      failedReason,
      failedAt: new Date().toISOString(),
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn("[queues] moveToDeadLetter failed:", (err as Error).message);
  }

  // Surface a visible Alert so ops can act without needing log access.
  // Best-effort — never throws.
  try {
    const { prisma } = await import("./db.js");
    // Write a system-level alert (no tenantId scoping — use first tenant or all).
    const tenants = await prisma.tenant.findMany({ select: { id: true } });
    await Promise.all(
      tenants.map((t) =>
        prisma.alert.create({
          data: {
            tenantId: t.id,
            type: "worker_failure",
            severity: "critical",
            title: `Worker failure: ${sourceQueue}`,
            body: `Job "${jobName}" failed after all retries. Reason: ${failedReason.slice(0, 200)}`,
          },
        }).catch(() => {}),
      ),
    );
  } catch {
    /* best-effort */
  }
}

