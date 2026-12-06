import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  Counter,
  Gauge,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from "prom-client";
import {
  aiInsightsQueue,
  auditQueue,
  churnPredictionQueue,
  coachingQueue,
  deadLetterQueue,
  notificationsQueue,
  redis,
  reportsQueue,
  visitPredictionQueue,
} from "../queues.js";

export const WORKER_NAMES = [
  "ai-insights",
  "notifications",
  "audit",
  "reports",
  "visit-prediction",
  "churn-prediction",
  "coaching",
  "cleanup-cron",
  "hrms-payroll",
] as const;

const registry = new Registry();
collectDefaultMetrics({ register: registry, prefix: "mgsales_api_" });

const httpRequests = new Counter({
  name: "mgsales_http_requests_total",
  help: "Completed HTTP requests.",
  labelNames: ["method", "route", "status_code", "client"],
  registers: [registry],
});

const httpDuration = new Histogram({
  name: "mgsales_http_request_duration_seconds",
  help: "HTTP request duration in seconds.",
  labelNames: ["method", "route", "status_code", "client"],
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
  registers: [registry],
});

const httpInFlight = new Gauge({
  name: "mgsales_http_requests_in_flight",
  help: "HTTP requests currently being processed.",
  registers: [registry],
});

const dependencyUp = new Gauge({
  name: "mgsales_dependency_up",
  help: "Whether an API dependency is reachable (1) or degraded (0).",
  labelNames: ["dependency"],
  registers: [registry],
});

const queueJobs = new Gauge({
  name: "mgsales_bullmq_jobs",
  help: "Current BullMQ job count by queue and state.",
  labelNames: ["queue", "state"],
  registers: [registry],
});

const workerHeartbeatAge = new Gauge({
  name: "mgsales_worker_heartbeat_age_seconds",
  help: "Age in seconds of the most recent worker heartbeat.",
  labelNames: ["worker"],
  registers: [registry],
});

const workerUp = new Gauge({
  name: "mgsales_worker_up",
  help: "Whether a worker heartbeat is fresh (1) or degraded (0).",
  labelNames: ["worker"],
  registers: [registry],
});

const queues = [
  aiInsightsQueue,
  notificationsQueue,
  auditQueue,
  reportsQueue,
  visitPredictionQueue,
  churnPredictionQueue,
  coachingQueue,
  deadLetterQueue,
];

export function metricsEnabled(): boolean {
  return process.env.METRICS_ENABLED === "true" && Boolean(process.env.METRICS_TOKEN);
}

export function requestedMetricsWithoutToken(): boolean {
  return process.env.METRICS_ENABLED === "true" && !process.env.METRICS_TOKEN;
}

export function recordHttpStart(): void {
  if (metricsEnabled()) httpInFlight.inc();
}

export function recordHttpComplete(input: {
  method: string;
  route: string;
  statusCode: number;
  client: string;
  durationMs: number;
}): void {
  if (!metricsEnabled()) return;
  httpInFlight.dec();
  const labels = {
    method: input.method,
    route: input.route,
    status_code: String(input.statusCode),
    client: input.client,
  };
  httpRequests.inc(labels);
  httpDuration.observe(labels, input.durationMs / 1000);
}

export function setDependencyState(dependency: "postgres" | "redis", up: boolean): void {
  if (metricsEnabled()) dependencyUp.set({ dependency }, up ? 1 : 0);
}

function bearerToken(req: FastifyRequest): string | null {
  const value = req.headers.authorization;
  if (!value?.startsWith("Bearer ")) return null;
  const token = value.slice(7).trim();
  return token || null;
}

function tokenMatches(actual: string | null, expected: string): boolean {
  if (!actual) return false;
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
}

async function refreshQueueMetrics(): Promise<void> {
  const results = await Promise.allSettled(
    queues.map(async (queue) => ({
      name: queue.name,
      counts: await queue.getJobCounts("waiting", "active", "delayed", "failed"),
    })),
  );

  let redisHealthy = true;
  for (const result of results) {
    if (result.status === "rejected") {
      redisHealthy = false;
      continue;
    }
    for (const state of ["waiting", "active", "delayed", "failed"] as const) {
      queueJobs.set({ queue: result.value.name, state }, result.value.counts[state] ?? 0);
    }
  }
  dependencyUp.set({ dependency: "redis" }, redisHealthy ? 1 : 0);
}

type WorkerHeartbeat = { ts?: number; state?: string };

async function refreshWorkerMetrics(): Promise<void> {
  try {
    const values = await redis.mget(...WORKER_NAMES.map((name) => `health:worker:${name}`));
    const now = Date.now();
    WORKER_NAMES.forEach((name, index) => {
      let heartbeat: WorkerHeartbeat | null = null;
      try {
        heartbeat = values[index] ? JSON.parse(values[index]!) as WorkerHeartbeat : null;
      } catch {
        heartbeat = null;
      }
      const age = heartbeat?.ts ? Math.max(0, (now - heartbeat.ts) / 1000) : 90;
      const up = Boolean(heartbeat?.ts && age < 90 && heartbeat.state !== "error");
      workerHeartbeatAge.set({ worker: name }, age);
      workerUp.set({ worker: name }, up ? 1 : 0);
    });
  } catch {
    for (const name of WORKER_NAMES) {
      workerHeartbeatAge.set({ worker: name }, 90);
      workerUp.set({ worker: name }, 0);
    }
    dependencyUp.set({ dependency: "redis" }, 0);
  }
}

export async function workerHealthSnapshot(): Promise<Record<string, { state: "up" | "degraded"; ageSeconds: number | null }>> {
  const values = await redis.mget(...WORKER_NAMES.map((name) => `health:worker:${name}`));
  const now = Date.now();
  return Object.fromEntries(WORKER_NAMES.map((name, index) => {
    let heartbeat: WorkerHeartbeat | null = null;
    try {
      heartbeat = values[index] ? JSON.parse(values[index]!) as WorkerHeartbeat : null;
    } catch {
      heartbeat = null;
    }
    const ageSeconds = heartbeat?.ts ? Math.max(0, Math.round((now - heartbeat.ts) / 1000)) : null;
    const up = ageSeconds !== null && ageSeconds < 90 && heartbeat?.state !== "error";
    return [name, { state: up ? "up" : "degraded", ageSeconds }];
  }));
}

export function registerMetricsRoute(app: FastifyInstance): void {
  app.get("/internal/metrics", async (req, reply) => {
    if (!metricsEnabled()) return reply.code(404).send({ error: "Not Found" });
    if (!tokenMatches(bearerToken(req), process.env.METRICS_TOKEN!)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    await Promise.all([refreshQueueMetrics(), refreshWorkerMetrics()]);
    reply.header("content-type", registry.contentType);
    return reply.send(await registry.metrics());
  });
}

export { registry as apiMetricsRegistry };
