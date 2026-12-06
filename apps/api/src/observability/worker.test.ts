import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { heartbeatSets, redisMock, queueMock } = vi.hoisted(() => {
  const heartbeatSets: unknown[][] = [];
  return {
    heartbeatSets,
    redisMock: {
      multi: vi.fn(() => ({
        set: (...args: unknown[]) => { heartbeatSets.push(args); },
        exec: vi.fn().mockResolvedValue([]),
      })),
    },
    queueMock: (name: string) => ({
      name,
      getJobCounts: vi.fn().mockResolvedValue({ waiting: 0, active: 0, delayed: 0, failed: 0 }),
    }),
  };
});

vi.mock("../queues.js", () => ({
  aiInsightsQueue: queueMock("ai-insights"),
  auditQueue: queueMock("audit"),
  churnPredictionQueue: queueMock("churn-prediction"),
  coachingQueue: queueMock("coaching"),
  deadLetterQueue: queueMock("dead-letter"),
  notificationsQueue: queueMock("notifications"),
  reportsQueue: queueMock("reports"),
  visitPredictionQueue: queueMock("visit-prediction"),
  redis: redisMock,
}));

import { observeWorkers } from "./worker.js";

class FakeWorker extends EventEmitter {
  name = "notifications";
  close = vi.fn().mockResolvedValue(undefined);
  isRunning = vi.fn(() => true);
}

const savedEnv = {
  METRICS_ENABLED: process.env.METRICS_ENABLED,
  METRICS_TOKEN: process.env.METRICS_TOKEN,
  SLOW_JOB_MS: process.env.SLOW_JOB_MS,
};

beforeEach(() => {
  process.env.METRICS_ENABLED = "false";
  delete process.env.METRICS_TOKEN;
  process.env.SLOW_JOB_MS = "1";
  heartbeatSets.length = 0;
  vi.clearAllMocks();
});

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.restoreAllMocks();
});

describe("worker observer", () => {
  it("writes expiring per-worker and compatibility heartbeats", async () => {
    const worker = new FakeWorker();
    const observer = observeWorkers([worker as never]);

    await vi.waitFor(() => expect(redisMock.multi).toHaveBeenCalled());
    expect(heartbeatSets).toEqual(expect.arrayContaining([
      expect.arrayContaining(["health:worker:notifications", expect.any(String), "PX", 90_000]),
      expect.arrayContaining(["health:notifications-worker", expect.any(String), "PX", 90_000]),
    ]));
    await observer.close();
  });

  it("logs slow, failed and stalled events without serializing job payloads", async () => {
    const output: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((line) => output.push(String(line)));
    const worker = new FakeWorker();
    const observer = observeWorkers([worker as never]);
    const job = {
      id: "job-1",
      attemptsMade: 2,
      processedOn: Date.now() - 2_000,
      finishedOn: Date.now(),
      data: { token: "must-never-appear" },
    };

    worker.emit("completed", job);
    worker.emit("failed", job, new Error("failed for private@example.com?token=must-never-appear"));
    worker.emit("stalled", "job-1");

    expect(output.some((line) => line.includes("worker_job_slow"))).toBe(true);
    expect(output.some((line) => line.includes("worker_job_failed"))).toBe(true);
    expect(output.some((line) => line.includes("worker_job_stalled"))).toBe(true);
    expect(output.join("\n")).not.toContain("must-never-appear");
    expect(output.join("\n")).not.toContain("private@example.com");
    await observer.close();
  });
});
