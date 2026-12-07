// Only the company owner may change who can do what. Admins can still read
// the matrix. A module that does not exist is refused, and one company's
// change is written for that company only.
import Fastify from "fastify";
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ upsert: vi.fn(), findMany: vi.fn() }));
vi.mock("../db.js", () => ({ prisma: { rbacPermission: { upsert: m.upsert, findMany: m.findMany } } }));
vi.mock("../services/inventory-custody.service.js", () => ({ isCustodian: vi.fn(async () => false) }));
vi.mock("../services/entitlements/entitlements.service.js", () => ({ getTenantEntitlements: vi.fn(async () => null) }));

const { rbacRoutes } = await import("./rbac.js");

async function as(role: string) {
  const app = Fastify();
  const user = { tenantId: "t1", sub: "u1", role };
  app.decorate("requireRole", (roles: string[]) => async (req: any, reply: any) => { req.user = user; if (!roles.includes(role)) return reply.code(403).send({ error: "Forbidden" }); });
  app.decorate("authenticate", async (req: any) => { req.user = user; });
  await app.register(rbacRoutes, { prefix: "/rbac" });
  return app;
}
const change = { permissions: [{ module: "hr_payroll", role: "mr", access: "full" }] };

beforeEach(() => { vi.clearAllMocks(); m.findMany.mockResolvedValue([]); m.upsert.mockResolvedValue({}); });

it("refuses a change from an admin, who can still read the matrix", async () => {
  const app = await as("admin");
  expect((await app.inject({ method: "PUT", url: "/rbac/matrix", payload: change })).statusCode).toBe(403);
  expect(m.upsert).not.toHaveBeenCalled();
  expect((await app.inject({ method: "GET", url: "/rbac/matrix" })).statusCode).toBe(200);
});

it("lets the owner change it, for their own company only", async () => {
  const res = await (await as("super_admin")).inject({ method: "PUT", url: "/rbac/matrix", payload: change });
  expect(res.statusCode).toBe(200);
  expect(m.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId_module_role: { tenantId: "t1", module: "hr_payroll", role: "mr" } } }));
});

it("refuses a module that does not exist", async () => {
  const res = await (await as("super_admin")).inject({ method: "PUT", url: "/rbac/matrix", payload: { permissions: [{ module: "no_such_module", role: "mr", access: "full" }] } });
  expect(res.statusCode).toBe(400);
  expect(m.upsert).not.toHaveBeenCalled();
});
