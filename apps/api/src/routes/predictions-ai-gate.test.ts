// Predictions are AI features: while AI is switched off for the product
// (2026-12-06) every predictions endpoint refuses, like /ai/insights.
import Fastify from "fastify";
import { expect, it, vi } from "vitest";

const findMany = vi.fn(async () => []);
vi.mock("../db.js", () => ({ prisma: new Proxy({}, { get: () => new Proxy({}, { get: () => findMany }) }) }));
vi.mock("../services/ai-policy.service.js", () => ({ getTenantAiPolicy: vi.fn(async () => ({ enabled: false, policyVersion: 0 })) }));

const { predictionRoutes } = await import("./predictions.js");

it.each(["/predictions/visits", "/predictions/churn", "/predictions/coaching"])("%s refuses while AI is off", async (url) => {
  const app = Fastify();
  app.decorate("requireRole", () => async (req: any) => { req.user = { tenantId: "t1", sub: "m1", role: "manager" }; });
  app.decorate("authenticate", async (req: any) => { req.user = { tenantId: "t1", sub: "m1", role: "manager" }; });
  await app.register(predictionRoutes, { prefix: "/predictions" });
  const res = await app.inject({ method: "GET", url });
  expect(res.statusCode).toBe(403);
  expect(findMany).not.toHaveBeenCalled();
});
