import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { queue, redisMock } = vi.hoisted(() => ({
  queue: (name: string) => ({
    name,
    getJobCounts: vi.fn().mockResolvedValue({ waiting: 0, active: 0, delayed: 0, failed: 0 }),
  }),
  redisMock: {
    mget: vi.fn().mockResolvedValue(Array(9).fill(null)),
  },
}));

vi.mock("../queues.js", () => ({
  aiInsightsQueue: queue("ai-insights"),
  auditQueue: queue("audit"),
  churnPredictionQueue: queue("churn-prediction"),
  coachingQueue: queue("coaching"),
  deadLetterQueue: queue("dead-letter"),
  notificationsQueue: queue("notifications"),
  reportsQueue: queue("reports"),
  visitPredictionQueue: queue("visit-prediction"),
  redis: redisMock,
}));

import {
  accessLogsEnabled,
  normalizedRoute,
  registerHttpObservability,
  requestClientCategory,
  slowRequestThresholdMs,
} from "./http.js";
import { registerMetricsRoute } from "./metrics.js";

const savedEnv = {
  HTTP_ACCESS_LOG_MODE: process.env.HTTP_ACCESS_LOG_MODE,
  SLOW_REQUEST_MS: process.env.SLOW_REQUEST_MS,
  METRICS_ENABLED: process.env.METRICS_ENABLED,
  METRICS_TOKEN: process.env.METRICS_TOKEN,
};

beforeEach(() => {
  process.env.HTTP_ACCESS_LOG_MODE = "completion";
  process.env.SLOW_REQUEST_MS = "1000";
  process.env.METRICS_ENABLED = "false";
  delete process.env.METRICS_TOKEN;
  vi.clearAllMocks();
});

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("HTTP observability", () => {
  it("normalizes route templates without query values", () => {
    expect(normalizedRoute({ routeOptions: { url: "/api/v1/users/:id" }, url: "/api/v1/users/u1?token=secret" } as never))
      .toBe("/api/v1/users/:id");
    expect(normalizedRoute({ routeOptions: undefined, url: "/users/private-id?probe=secret" } as never))
      .toBe("/unmatched");
  });

  it("bounds client categories and validates logging controls", () => {
    expect(requestClientCategory({ "x-client-platform": "ios" } as never)).toBe("ios");
    expect(requestClientCategory({ "x-client-platform": "tenant-123", "user-agent": "custom" } as never)).toBe("unknown");
    process.env.SLOW_REQUEST_MS = "invalid";
    expect(slowRequestThresholdMs()).toBe(1000);
    process.env.HTTP_ACCESS_LOG_MODE = "off";
    expect(accessLogsEnabled()).toBe(false);
  });

  it("returns a request ID and emits one redacted completion event", async () => {
    const lines: string[] = [];
    const app = Fastify({
      disableRequestLogging: true,
      logger: { level: "debug", stream: { write: (line: string) => lines.push(line) } },
    });
    registerHttpObservability(app);
    app.post("/items/:id", async () => ({ ok: true }));

    const response = await app.inject({
      method: "POST",
      url: "/items/item-123?accessToken=do-not-log",
      payload: { password: "do-not-log", latitude: 12.3, name: "Private Person" },
      headers: { "x-client-platform": "android" },
    });
    expect(response.headers["x-request-id"]).toBeTruthy();

    const completion = lines.map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((line) => line.event === "http_request");
    expect(completion).toHaveLength(1);
    expect(completion[0]).toMatchObject({
      method: "POST",
      route: "/items/:id",
      statusCode: 200,
      client: "android",
    });
    const serialized = JSON.stringify(completion[0]);
    expect(serialized).not.toContain("item-123");
    expect(serialized).not.toContain("do-not-log");
    expect(serialized).not.toContain("Private Person");
    expect(serialized).not.toContain("latitude");
    await app.close();
  });
});

describe("metrics endpoint", () => {
  it("is not discoverable while disabled", async () => {
    const app = Fastify();
    registerMetricsRoute(app);
    const response = await app.inject("/internal/metrics");
    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it("rejects an invalid token before collecting dependency metrics", async () => {
    process.env.METRICS_ENABLED = "true";
    process.env.METRICS_TOKEN = "expected-token";
    const app = Fastify();
    registerMetricsRoute(app);
    const response = await app.inject({
      url: "/internal/metrics",
      headers: { authorization: "Bearer wrong-token" },
    });
    expect(response.statusCode).toBe(401);
    expect(redisMock.mget).not.toHaveBeenCalled();
    await app.close();
  });

  it("exports bounded metrics to an authorized caller", async () => {
    process.env.METRICS_ENABLED = "true";
    process.env.METRICS_TOKEN = "expected-token";
    const app = Fastify();
    registerMetricsRoute(app);
    const response = await app.inject({
      url: "/internal/metrics",
      headers: { authorization: "Bearer expected-token" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("mgsales_bullmq_jobs");
    expect(response.body).toContain("mgsales_worker_up");
    expect(response.body).not.toContain("tenantId");
    expect(response.body).not.toContain("userId");
    expect(response.body).not.toContain("requestId");
    await app.close();
  });
});
