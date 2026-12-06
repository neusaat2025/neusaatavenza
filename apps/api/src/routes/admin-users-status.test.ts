import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findMany: vi.fn() }));

vi.mock("../db.js", () => ({
  prisma: {
    user: { findMany: mocks.findMany },
  },
}));
vi.mock("../queues.js", () => ({
  enqueueAudit: vi.fn(),
  notificationsQueue: {},
  reportsQueue: {},
}));
vi.mock("./integrations.js", () => ({ deactivateHrmsEmployee: vi.fn() }));

import { adminRoutes } from "./admin.js";

async function appFor(role = "admin") {
  const app = Fastify();
  app.decorate("requireRole", (roles: string[]) => async (req: any, reply: any) => {
    req.user = { tenantId: "tenant-one", sub: "admin-one", role };
    if (!roles.includes(role)) return reply.code(403).send({ error: "Forbidden" });
  });
  app.decorate("authenticate", async () => {});
  await app.register(adminRoutes, { prefix: "/admin" });
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findMany.mockResolvedValue([]);
});

describe("admin user directory lifecycle", () => {
  it("returns lifecycle fields so archived HRMS users are distinguishable", async () => {
    const app = await appFor();
    const response = await app.inject("/admin/users");

    expect(response.statusCode).toBe(200);
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      // Wage workers are managed in HR and never sign in, so they are not listed here.
      where: { tenantId: "tenant-one", accountStatus: { not: "NO_SIGN_IN" } },
      select: expect.objectContaining({
        accountStatus: true,
        hrmsEmployeeId: true,
        hrmsStatus: true,
        hrmsSyncedAt: true,
      }),
    }));
    await app.close();
  });

  it("excludes locked historical users from assignment controls", async () => {
    const app = await appFor("manager");
    const response = await app.inject("/admin/assignable-users");

    expect(response.statusCode).toBe(200);
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: "tenant-one", accountStatus: "ACTIVE" },
    }));
    await app.close();
  });
});
