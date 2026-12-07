// Setting up or using an external HRMS needs the add-on the platform switches
// on for that company; the URL it calls must be on the public internet.
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ allowed: vi.fn(), guard: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() }));
vi.mock("../services/hrms-bridge.js", () => ({ externalHrmsAllowed: m.allowed, hrmsFetch: vi.fn() }));
vi.mock("../lib/public-url.js", async (orig) => ({ ...(await orig<object>()), assertPublicUrl: m.guard }));
vi.mock("../db.js", () => ({ prisma: { hrmsIntegration: { findUnique: m.findUnique, upsert: m.upsert }, $transaction: (fn: any) => fn({}) } }));
vi.mock("../services/inventory-custody.service.js", () => ({ invalidateCustodyCache: vi.fn() }));

const { integrationsRoutes } = await import("./integrations.js");

async function app() {
  const a = Fastify();
  a.decorate("requireRole", () => async (req: any) => { req.user = { tenantId: "tenant-one", sub: "admin-one", role: "admin" }; });
  await a.register(integrationsRoutes, { prefix: "/integrations" });
  return a;
}
const config = { providerName: "HR", baseUrl: "https://hr.example.org", apiKey: "secret-key", fieldMappings: {}, onboardDepartmentIds: [], onboardDivisionIds: [], custodyDepartmentIds: [], roleExceptions: {}, isEnabled: true, syncIntervalHours: 24 };

beforeEach(() => { vi.clearAllMocks(); m.findUnique.mockResolvedValue(null); });

describe("without the add-on", () => {
  beforeEach(() => m.allowed.mockResolvedValue(false));

  it("refuses set-up, test, sync and the HRMS org lists", async () => {
    const a = await app();
    for (const [method, url, payload] of [["PUT", "/integrations/hrms", config], ["POST", "/integrations/hrms/test", { baseUrl: config.baseUrl, apiKey: "k" }], ["POST", "/integrations/hrms/sync", {}], ["GET", "/integrations/hrms/org", undefined], ["GET", "/integrations/hrms/access-exceptions", undefined]] as const) {
      const res = await a.inject({ method, url, payload });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
      expect(res.json().code).toBe("NOT_IN_PLAN");
    }
    expect(m.upsert).not.toHaveBeenCalled();
    expect(m.allowed).toHaveBeenCalledWith("tenant-one");
  });

  it("still answers the status read, so the Users and Admin pages work", async () => {
    const res = await (await app()).inject({ method: "GET", url: "/integrations/hrms" });
    expect(res.statusCode).toBe(404); // no connection configured
  });
});

describe("with the add-on", () => {
  beforeEach(() => m.allowed.mockResolvedValue(true));

  it("refuses an HRMS address inside the server's network", async () => {
    const { UnsafeUrlError } = await import("../lib/public-url.js");
    m.guard.mockRejectedValue(new UnsafeUrlError("The address must be on the public internet."));
    const res = await (await app()).inject({ method: "PUT", url: "/integrations/hrms", payload: { ...config, baseUrl: "http://minio:9000" } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "URL_NOT_ALLOWED" });
    expect(m.upsert).not.toHaveBeenCalled();
  });
});
