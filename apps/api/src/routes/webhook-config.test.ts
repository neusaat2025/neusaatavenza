// Webhook URLs are entered by company admins and called by this server, so
// only public https addresses are accepted, when saved and when delivered.
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, guard } = vi.hoisted(() => ({
  prismaMock: { webhookConfig: { create: vi.fn(), findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findMany: vi.fn() } },
  guard: vi.fn(),
}));
vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../lib/public-url.js", async (orig) => ({ ...(await orig<object>()), assertPublicUrl: guard }));

const { webhookConfigRoutes } = await import("./webhook-config.js");

async function build() {
  const app = Fastify();
  const as = async (req: any) => { req.user = { tenantId: "t1", sub: "a1", role: "admin" }; };
  app.decorate("requireRole", () => as);
  app.decorate("authenticate", as);
  await app.register(webhookConfigRoutes, { prefix: "/webhooks" });
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.webhookConfig.create.mockImplementation(async ({ data }: any) => ({ id: "w1", ...data }));
});

describe("saving a webhook", () => {
  it("refuses an address the URL guard rejects, with its reason", async () => {
    const { UnsafeUrlError } = await import("../lib/public-url.js");
    guard.mockRejectedValue(new UnsafeUrlError("The address must be on the public internet."));
    const res = await (await build()).inject({ method: "POST", url: "/webhooks", payload: { url: "https://minio:9000/", events: ["visit.completed"] } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "URL_NOT_ALLOWED", message: "The address must be on the public internet." });
    expect(prismaMock.webhookConfig.create).not.toHaveBeenCalled();
  });

  it("saves a public https address", async () => {
    guard.mockResolvedValue(new URL("https://hooks.example.org/x"));
    const res = await (await build()).inject({ method: "POST", url: "/webhooks", payload: { url: "https://hooks.example.org/x", events: ["visit.completed"] } });
    expect(res.statusCode).toBe(200);
    expect(guard).toHaveBeenCalledWith("https://hooks.example.org/x");
  });

  it("checks a changed address too", async () => {
    const { UnsafeUrlError } = await import("../lib/public-url.js");
    guard.mockRejectedValue(new UnsafeUrlError("Use an https:// address."));
    const res = await (await build()).inject({ method: "PATCH", url: "/webhooks/w1", payload: { url: "http://hooks.example.org/x" } });
    expect(res.statusCode).toBe(400);
    expect(prismaMock.webhookConfig.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.webhookConfig.update).not.toHaveBeenCalled();
  });
});
