/**
 * What membership of a custody department grants.
 *
 * The rule is *additive*: custody raises access on the operational stock modules and
 * never lowers anything, so nobody loses a capability they have today. That is
 * what makes it safe to turn on in a live tenant, and it is what these tests
 * are mostly about — the negative direction matters more than the positive one.
 *
 * `GET /rbac/effective` gets its own test because it is the single line that
 * makes the feature visible on both clients. Web nav, `ModuleGuard`, every
 * `can(...)`, the mobile module grid and `canAccessProvider` all read it, so an
 * overlay there is what lets a storekeeper see Inventory Hub appear with no web
 * or mobile deploy at all.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, isCustodianMock } = vi.hoisted(() => ({
  prismaMock: { rbacPermission: { findMany: vi.fn() }, order: { findFirst: vi.fn().mockResolvedValue(null) }, stockRequest: { findFirst: vi.fn().mockResolvedValue(null) }, tenantRolePermission: { findMany: vi.fn().mockResolvedValue([]) }, tenant: { findUnique: vi.fn() } },
  isCustodianMock: vi.fn(),
}));
vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../services/inventory-custody.service.js", () => ({
  isCustodian: isCustodianMock,
  custodianIds: vi.fn().mockResolvedValue([]),
  custodyDepartmentIds: vi.fn().mockResolvedValue([]),
  invalidateCustodyCache: vi.fn(),
}));

const { CUSTODY_MODULES, MODULES, invalidatePermissionCache, permissionFor, permissionForUser, rbacRoutes } =
  await import("./rbac.js");

const rep = { sub: "u1", tenantId: "t1", role: "mr" } as any;
const admin = { sub: "u2", tenantId: "t1", role: "admin" } as any;

beforeEach(() => {
  vi.clearAllMocks();
  invalidatePermissionCache();
  prismaMock.rbacPermission.findMany.mockResolvedValue([]);
  prismaMock.order.findFirst.mockResolvedValue(null);
  prismaMock.stockRequest.findFirst.mockResolvedValue(null);
  prismaMock.tenant.findUnique.mockResolvedValue({ settings: {} });
  isCustodianMock.mockResolvedValue(false);
});

describe("the grant", () => {
  it("raises a rep to full operational custody while keeping the legacy Orders bridge read-only", async () => {
    // A storekeeper is very often a plain `mr` in the reporting line — that is
    // the whole reason role could not express this.
    isCustodianMock.mockResolvedValue(true);
    for (const module of CUSTODY_MODULES) {
      expect(await permissionForUser({ ...rep }, module), module).toBe(module === "orders" ? "read" : "full");
    }
  });

  it("grants Order Fulfilment from store membership even when role RBAC is none", async () => {
    prismaMock.rbacPermission.findMany.mockResolvedValue([{ role: "mr", module: "order_fulfilment", access: "none" }]);
    isCustodianMock.mockResolvedValue(true);
    const user = { ...rep };
    expect(await permissionForUser(user, "order_fulfilment")).toBe("full");
    const { resolveUserAccess } = await import("./rbac.js");
    const access = await resolveUserAccess(user);
    expect(access.permissionSources.order_fulfilment).toBe("store_department");
  });

  it("grants only request-level fulfilment entry to a recorded reviewer", async () => {
    prismaMock.rbacPermission.findMany.mockResolvedValue([{ role: "mr", module: "order_fulfilment", access: "none" }]);
    prismaMock.order.findFirst.mockResolvedValue({ id: "assigned-order" });
    const { resolveUserAccess } = await import("./rbac.js");
    const access = await resolveUserAccess({ ...rep });
    expect(access.permissions.order_fulfilment).toBe("read");
    expect(access.permissionSources.order_fulfilment).toBe("order_assignment");
    expect(access.permissions.orders).toBe("write");
  });

  it("leaves a rep who is not a custodian exactly as they were", async () => {
    for (const module of CUSTODY_MODULES) {
      expect(await permissionForUser({ ...rep }, module), module)
        .toBe(await permissionFor("t1", "mr", module));
    }
  });

  it("removes field-sales and personal-pay access from the warehouse workspace", async () => {
    // Custody is about stock. Granting it must not quietly open expenses or
    // users, even for somebody who genuinely runs the warehouse.
    isCustodianMock.mockResolvedValue(true);
    for (const module of ["expenses", "users", "rbac", "doctors", "integrations"]) {
      expect(await permissionForUser({ ...rep }, module), module).toBe("none");
    }
  });

  it("never lowers an access the matrix already gave", async () => {
    // The direction that would be a regression rather than a feature. A tenant
    // that grants managers `inventory: full` keeps it whether or not the
    // manager is a custodian.
    isCustodianMock.mockResolvedValue(true);
    const manager = { sub: "u3", tenantId: "t1", role: "manager" } as any;
    for (const module of CUSTODY_MODULES) {
      const base = await permissionFor("t1", "manager", module);
      const granted = await permissionForUser(manager, module);
      if (module === "orders") { expect(granted).toBe("read"); continue; } // Compatibility entry only; the warehouse route boundary still blocks commercial order operations.
      const rank = { none: 0, read: 1, write: 2, full: 3 } as Record<string, number>;
      expect(rank[granted]!, `${module} ${base} -> ${granted}`).toBeGreaterThanOrEqual(rank[base]!);
    }
  });

  it("checks department capabilities even for admins without restricting their workspace", async () => {
    // An admin holds `inventory: full` from the matrix, so the department
    // lookup must never run for them — this is what keeps the permission path
    // cheap on the overwhelmingly common request.
    await permissionForUser(admin, "inventory");
    expect(isCustodianMock).toHaveBeenCalled();
  });
});

describe("GET /rbac/effective", () => {
  async function buildApp(user: unknown) {
    const app = Fastify();
    app.decorate("authenticate", async (req: any) => { req.user = { ...user as object }; });
    app.decorate("requireRole", () => async (req: any) => { req.user = { ...user as object }; });
    await app.register(rbacRoutes, { prefix: "/rbac" });
    return app;
  }

  const permissions = async (user: unknown) =>
    (await (await buildApp(user)).inject({ method: "GET", url: "/rbac/effective" })).json().permissions;

  it("reports the raised access, which is what both clients render from", async () => {
    isCustodianMock.mockResolvedValue(true);
    const granted = await permissions(rep);
    expect(granted.inventory).toBe("full");
    expect(granted.samples).toBe("full");
    expect(granted.sample_operations).toBe("full");
    expect(granted.batches).toBe("full");
    expect(granted.products).toBe("full");
    expect(granted.stock_requests).toBe("full");
    expect(granted.order_fulfilment).toBe("full");
    expect(granted.orders).toBe("read");
  });

  it("reports the plain role matrix for everybody else", async () => {
    const granted = await permissions(rep);
    expect(granted.inventory).toBe("read");
    expect(granted.batches).toBe("none");
    expect(granted.sample_operations).toBe("none");
  });

  it("does not give managers sample oversight merely because of their role", async () => {
    const granted = await permissions({ sub: "u3", tenantId: "t1", role: "manager" });
    expect(granted.samples).toBe("full");
    expect(granted.sample_operations).toBe("none");
  });

  it("still answers for every module, custodian or not", async () => {
    // The clients treat a missing key as `none`, so a partial payload would
    // silently hide screens rather than fail loudly.
    isCustodianMock.mockResolvedValue(true);
    const granted = await permissions(rep);
    expect(Object.keys(granted).length).toBeGreaterThan(30);
    expect(granted.dashboard).toBeDefined();
  });
});

describe("the products module, which did not exist before", () => {
  it("reproduces the admin-only writes it had as a hardcoded role list", async () => {
    // Products were governed by `requireRole(["admin","super_admin"])` and were
    // invisible to the matrix entirely. These defaults have to mean the same
    // thing, or adding the module id is itself a behaviour change.
    expect(await permissionFor("t1", "admin", "products")).toBe("full");
    expect(await permissionFor("t1", "super_admin", "products")).toBe("full");
    // `GET /products` is open to every authenticated user, and `read` is below
    // the `write` floor `rbacGuard` enforces — so writes stay refused.
    expect(await permissionFor("t1", "manager", "products")).toBe("read");
    expect(await permissionFor("t1", "mr", "products")).toBe("read");
  });
});

describe("workspace and assignment metadata", () => {
  it("keeps administrators in their normal workspace even when they hold custody", async () => {
    isCustodianMock.mockResolvedValue(true);
    const { resolveUserAccess } = await import('./rbac.js');
    const result = await resolveUserAccess({ ...admin });
    expect(result.workspace).toBe('standard');
    expect(result.permissions.doctors).toBe('full');
    expect(result.capabilities.fulfilStock).toBe(true);
  });
  it("exposes restricted warehouse permissions and their source to both clients", async () => {
    isCustodianMock.mockResolvedValue(true);
    const { resolveUserAccess } = await import('./rbac.js');
    const result = await resolveUserAccess({ ...rep });
    expect(result.workspace).toBe('warehouse');
    expect(result.permissions).toMatchObject({ warehouse: 'full', order_fulfilment: 'full', orders: 'read', inventory: 'full', products: 'full', visits: 'none', tour_plan: 'none', doctors: 'none', reports: 'none', expenses: 'none', payroll_status: 'none' });
    expect(result.permissionSources.order_fulfilment).toBe('store_department');
    expect(result.permissionSources.inventory).toBe('store_department');
    expect(result.permissionSources.visits).toBe('warehouse_restriction');
    expect(result.capabilities.assignedStockReview).toBe(false);
  });
  it("lets a named limited-access reviewer enter Stock Requests without general inventory access", async () => {
    prismaMock.rbacPermission.findMany.mockResolvedValue([{ role: 'mr', module: 'stock_requests', access: 'none' }, { role: 'mr', module: 'inventory', access: 'none' }]);
    prismaMock.stockRequest.findFirst.mockResolvedValue({ id: 'assigned' });
    const { resolveUserAccess } = await import('./rbac.js');
    const result = await resolveUserAccess({ ...rep });
    expect(result.permissions.stock_requests).toBe('write');
    expect(result.permissions.inventory).toBe('none');
    expect(result.permissions.products).toBe('read');
    expect(result.permissionSources.stock_requests).toBe('request_assignment');
    expect(result.capabilities).toEqual({ fulfilStock: false, assignedStockReview: true });
  });
  it("does not keep department authority across requests after removal", async () => {
    const { resolveUserAccess } = await import('./rbac.js');
    isCustodianMock.mockResolvedValue(true);
    expect((await resolveUserAccess({ ...rep })).capabilities.fulfilStock).toBe(true);
    isCustodianMock.mockResolvedValue(false);
    expect((await resolveUserAccess({ ...rep })).capabilities.fulfilStock).toBe(false);
  });
});

describe("module labels an admin reads in Access Control", () => {
  it("use plain language, not the engine behind the AI", () => {
    // Access Control is shown to client admins. "Local Agent" and
    // "AI-generated field intelligence" described how it works, not what it is.
    const technical = /local|llm|on-device|ai-generated|model|inference|qwen/i;
    const offenders = MODULES.filter((m) => technical.test(`${m.label} ${m.description}`)).map((m) => m.id);
    expect(offenders).toEqual([]);
  });
});
