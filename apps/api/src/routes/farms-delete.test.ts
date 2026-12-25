// Deleting a farm, and the list agreeing that it is gone.
//
// Reported from mobile: the app said "farm deleted" and the farm stayed in the
// list. Both halves were behaving as written — `DELETE /farms/:id` is a soft
// delete that sets `isActive: false`, and the list's `isActive` filter was
// `.optional()` with no default, applied only when supplied:
//
//     ...(isActive === undefined ? {} : { isActive })
//
// No client sends it. Mobile requests `/farms?limit=200` and web `/farms?limit=50`,
// so in practice the filter never applied and the list returned deactivated
// farms alongside active ones. The chemist list has defaulted to active all
// along, which is why the same flow works there.
import { readFileSync } from "node:fs";

import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    // `registerClientWrites` adds a plugin-scope `preHandler` that enforces the
    // tenant RBAC matrix on every route it covers — reads included — so these
    // requests consult `permissionFor`. No rows means "no tenant overrides", and
    // the built-in defaults apply.
    rbacPermission: { findMany: vi.fn().mockResolvedValue([]) },
    farm: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn(), findUnique: vi.fn(), update: vi.fn(), create: vi.fn() },
    user: { findUnique: vi.fn() },
    repTerritoryAssignment: { findMany: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn().mockResolvedValue(undefined) }));

const { farmRoutes } = await import("./farms.js");

let caller: { tenantId: string; sub: string; role: string };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", (roles: string[]) => async (req: any, reply: any) => {
    req.user = caller;
    if (!roles.includes(caller.role)) return reply.code(403).send({ error: "Forbidden" });
  });
  app.decorate("requirePermission", ((_module: string, _level?: string) => async (req: any) => {
    req.user = caller;
  }) as never);
  await app.register(farmRoutes, { prefix: "/farms" });
  return app;
}

/** The `where` the list handler built for the most recent request. */
function listWhere(): Record<string, unknown> {
  return prismaMock.farm.findMany.mock.calls[0]![0].where;
}

beforeEach(() => {
  vi.clearAllMocks();
  // `registerClientWrites`'s preHandler re-reads the record by id, scoped to
  // the caller's territories, on reads as well as writes — so this has to
  // resolve or every `/:id` request 404s.
  prismaMock.farm.findFirst.mockResolvedValue({ id: 'x' });
  prismaMock.rbacPermission.findMany.mockResolvedValue([]);
  caller = { tenantId: "t1", sub: "admin-1", role: "admin" };
  prismaMock.farm.findMany.mockResolvedValue([]);
  prismaMock.farm.count.mockResolvedValue(0);
  prismaMock.farm.findUnique.mockResolvedValue({ id: "fm-1", tenantId: "t1", name: "Green Acres" });
  prismaMock.farm.update.mockResolvedValue({ id: "fm-1", isActive: false });
  prismaMock.user.findUnique.mockResolvedValue({ id: "admin-1", role: "admin", territoryId: null });
  prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([]);
});

describe("the list hides what delete removed", () => {
  it("returns only active farms when nothing is asked for", async () => {
    // The case every client actually hits.
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/farms?limit=200" });

    expect(listWhere().isActive).toBe(true);
  });

  it("holds even with no query string at all", async () => {
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/farms" });

    expect(listWhere().isActive).toBe(true);
  });

  it("the closed ones can still be asked for explicitly", async () => {
    // Defaulting must not make them unreachable — that would trade one missing
    // list for another.
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/farms?isActive=false" });

    expect(listWhere().isActive).toBe(false);
  });

  it('"false" is read as false, not coerced to true', async () => {
    // `z.coerce.boolean()` would make `Boolean("false")` true and silently
    // return the active rows. The enum-plus-transform is deliberate.
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/farms?isActive=false" });
    expect(listWhere().isActive).not.toBe(true);
  });

  it("other filters still work alongside it", async () => {
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/farms?city=Pune&tier=A" });

    const where = listWhere();
    expect(where.isActive).toBe(true);
    expect(where.city).toBe("Pune");
    expect(where.tier).toBe("A");
  });
});

describe("delete is soft", () => {
  it("flips the flag rather than removing the row", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/farms/fm-1" });

    expect(res.statusCode).toBe(200);
    expect(prismaMock.farm.update).toHaveBeenCalledWith({
      where: { id: "fm-1" },
      data: { isActive: false },
    });
  });

  it("another tenant's farm is not found", async () => {
    prismaMock.farm.findUnique.mockResolvedValue({ id: "fm-1", tenantId: "other", name: "Green Acres" });

    const app = await buildApp();
    expect((await app.inject({ method: "DELETE", url: "/farms/fm-1" })).statusCode).toBe(404);
    expect(prismaMock.farm.update).not.toHaveBeenCalled();
  });
});

describe("the create contract the web form has to match", () => {
  it("address and city are optional, but checked when supplied", () => {
    // Version 1.3.22 made both optional (API, importer and both forms
    // together). Read from the schema rather than round-tripped, so this fails
    // when the contract changes rather than when a mock drifts.
    const source = readFileSync("src/routes/farms.ts", "utf8");
    const create = source.slice(
      source.indexOf("const CreateFarm"),
      source.indexOf("// `isActive` is update-only"),
    );
    // `.trim()` ahead of `.min(2)` is the part worth pinning: without it a
    // field holding two spaces passes a length check and reaches the column
    // looking like a value somebody entered.
    expect(create).toContain('address: z.string().trim().min(2).optional().or(z.literal("")');
    expect(create).toContain('city: z.string().trim().min(2).optional().or(z.literal("")');
  });

  it("the web form does not mark them required, matching the API", () => {
    // A form that marks a field the API accepts blank blocks a save the
    // server would have taken.
    const form = readFileSync("../web/app/(app)/farms/page.tsx", "utf8");
    for (const id of ["f-addr", "f-city"]) {
      const start = form.indexOf(`htmlFor="${id}"`);
      const label = form.slice(form.lastIndexOf("<Field", start), form.indexOf(">", start));
      expect(label, `${id} is marked required`).not.toContain("required");
    }
  });
});
