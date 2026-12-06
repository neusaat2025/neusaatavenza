import http, { type Server } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { Job, Worker } from "bullmq";
import {
  Counter,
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

type ObservableWorker = Pick<Worker, "name" | "close"> & Partial<Pick<Worker, "on" | "isRunning">>;

type WorkerState = {
  state: "up" | "error";
  lastCompletedAt?: number;
  lastFailedAt?: number;
};

const registry = new Registry();
collectDefaultMetrics({ register: registry, prefix: "mgsales_worker_" });

const jobsTotal = new Counter({
  name: "mgsales_worker_jobs_total",
  help: "Worker jobs by queue and outcome.",
  labelNames: ["queue", "outcome"],
  registers: [registry],
});

const jobDuration = new Histogram({
  name: "mgsales_worker_job_duration_seconds",
  help: "Worker job processing duration in seconds.",
  labelNames: ["queue"],
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 300],
  registers: [registry],
});

const observedQueues = [
  aiInsightsQueue,
  notificationsQueue,
  auditQueue,
  reportsQueue,
  visitPredictionQueue,
  churnPredictionQueue,
  coachingQueue,
  deadLetterQueue,
];

function configuredNumber(name: string, fallback: number, minimum: number, maximum = Number.MAX_SAFE_INTEGER): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.round(value)));
}

function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "Unknown worker error");
  return message
    .replace(/Bearer\s+[^\s]+/gi, "Bearer [redacted]")
    .replace(/([?&](?:token|key|secret|password)=)[^&\s]+/gi, "$1[redacted]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email-redacted]")
    .slice(0, 500);
}

export function workerLog(level: "info" | "warn" | "error", event: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({
    level: level === "error" ? 50 : level === "warn" ? 40 : 30,
    time: Date.now(),
    service: "worker",
    event,
    ...fields,
  });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}

function durationMs(job: Job | undefined): number | null {
  if (!job?.processedOn) return null;
  return Math.max(0, (job.finishedOn ?? Date.now()) - job.processedOn);
}

function metricsRequested(): boolean {
  return process.env.METRICS_ENABLED === "true" && Boolean(process.env.METRICS_TOKEN);
}

function authorized(header: string | undefined): boolean {
  const expected = process.env.METRICS_TOKEN;
  if (!expected || !header?.startsWith("Bearer ")) return false;
  const actualBuffer = Buffer.from(header.slice(7).trim());
  const expectedBuffer = Buffer.from(expected);
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
}

function startMetricsServer(): Server | null {
  if (!metricsRequested()) {
    if (process.env.METRICS_ENABLED === "true" && !process.env.METRICS_TOKEN) {
      workerLog("error", "metrics_configuration_invalid", {
        reason: "METRICS_ENABLED requires METRICS_TOKEN",
      });
    }
    return null;
  }
  const port = configuredNumber("WORKER_METRICS_PORT", 9091, 1, 65_535);
  const server = http.createServer(async (req, res) => {
    if (req.method !== "GET" || req.url !== "/internal/metrics") {
      res.writeHead(404).end("Not Found");
      return;
    }
    if (!authorized(req.headers.authorization)) {
      res.writeHead(401).end("Unauthorized");
      return;
    }
    try {
      const body = await registry.metrics();
      res.writeHead(200, { "content-type": registry.contentType });
      res.end(body);
    } catch {
      res.writeHead(500).end("Metrics unavailable");
    }
  });
  server.listen(port, "0.0.0.0", () => workerLog("info", "worker_metrics_started", { port }));
  server.on("error", (error) => workerLog("error", "worker_metrics_error", { error: error.message }));
  return server;
}

export function observeWorkers(workers: ObservableWorker[]) {
  const states = new Map<string, WorkerState>();
  for (const worker of workers) {
    states.set(worker.name, { state: "up" });
    if (typeof worker.on !== "function") continue;
    worker.on("completed", (job: Job) => {
      const ms = durationMs(job);
      states.set(worker.name, { ...states.get(worker.name), state: "up", lastCompletedAt: Date.now() });
      jobsTotal.inc({ queue: worker.name, outcome: "completed" });
      if (ms !== null) jobDuration.observe({ queue: worker.name }, ms / 1000);
      if (ms !== null && ms >= configuredNumber("SLOW_JOB_MS", 30_000, 1_000)) {
        workerLog("warn", "worker_job_slow", { queue: worker.name, jobId: job.id, durationMs: ms, attemptsMade: job.attemptsMade });
      }
    });
    worker.on("failed", (job: Job | undefined, error: Error) => {
      states.set(worker.name, { ...states.get(worker.name), state: "up", lastFailedAt: Date.now() });
      jobsTotal.inc({ queue: worker.name, outcome: "failed" });
      workerLog("warn", "worker_job_failed", {
        queue: worker.name,
        jobId: job?.id ?? null,
        attemptsMade: job?.attemptsMade ?? null,
        error: safeErrorMessage(error),
      });
    });
    worker.on("stalled", (jobId: string) => {
      jobsTotal.inc({ queue: worker.name, outcome: "stalled" });
      workerLog("warn", "worker_job_stalled", { queue: worker.name, jobId });
    });
    worker.on("error", (error: Error) => {
      states.set(worker.name, { ...states.get(worker.name), state: "error" });
      workerLog("error", "worker_error", { queue: worker.name, error: safeErrorMessage(error) });
    });
    worker.on("ready", () => {
      states.set(worker.name, { ...states.get(worker.name), state: "up" });
    });
  }

  let heartbeatFailureLogged = false;
  const heartbeat = async () => {
    try {
      const now = Date.now();
      const pipeline = redis.multi();
      for (const worker of workers) {
        const current = states.get(worker.name) ?? { state: "up" as const };
        const running = typeof worker.isRunning === "function" ? worker.isRunning() : true;
        const state = running && current.state !== "error" ? "up" : "error";
        pipeline.set(
          `health:worker:${worker.name}`,
          JSON.stringify({ ts: now, state, lastCompletedAt: current.lastCompletedAt, lastFailedAt: current.lastFailedAt }),
          "PX",
          90_000,
        );
        if (worker.name === "notifications") {
          pipeline.set("health:notifications-worker", String(now), "PX", 90_000);
        }
      }
      await pipeline.exec();
      heartbeatFailureLogged = false;
    } catch (error) {
      if (!heartbeatFailureLogged) {
        heartbeatFailureLogged = true;
        workerLog("warn", "worker_heartbeat_failed", { error: safeErrorMessage(error) });
      }
    }
  };

  void heartbeat();
  // Keep at least one retry opportunity inside the fixed 90-second TTL.
  const heartbeatEvery = configuredNumber("WORKER_HEARTBEAT_INTERVAL_MS", 30_000, 5_000, 60_000);
  const heartbeatTimer = setInterval(() => void heartbeat(), heartbeatEvery);
  heartbeatTimer.unref();

  const summaryEvery = configuredNumber("QUEUE_SUMMARY_INTERVAL_MS", 300_000, 60_000);
  const summaryTimer = setInterval(() => {
    void Promise.allSettled(observedQueues.map(async (queue) => ({
      queue: queue.name,
      counts: await queue.getJobCounts("waiting", "active", "delayed", "failed"),
    }))).then((results) => {
      const queues = results.map((result, index) => result.status === "fulfilled"
        ? result.value
        : { queue: observedQueues[index]!.name, error: "unavailable" });
      workerLog("info", "worker_summary", {
        workers: Object.fromEntries([...states.entries()].map(([name, state]) => [name, state.state])),
        queues,
      });
    });
  }, summaryEvery);
  summaryTimer.unref();

  const metricsServer = startMetricsServer();
  workerLog("info", "workers_started", { workers: workers.map((worker) => worker.name) });

  return {
    async close(): Promise<void> {
      clearInterval(heartbeatTimer);
      clearInterval(summaryTimer);
      if (metricsServer) await new Promise<void>((resolve) => metricsServer.close(() => resolve()));
    },
  };
}
