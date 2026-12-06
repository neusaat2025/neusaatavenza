/**
 * `GET /stockists/:id` — the payload behind the mobile "View details" sheet.
 *
 * Tester finding TC15: stock held and recent orders are not displayed on a
 * stockist. Recent orders were already returned; **stock held was not returned
 * at all**. A client wanting it had to know to call `/inventory?stockistId=`
 * separately, even though `GET /chemists/:id` has always included the
 * equivalent under `inventory`.
 *
 * The two endpoints now agree on that key and shape, so one client model reads
 * both — which is the point, since the mobile detail sheet is generic.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { stockistRoutes } from "./stockists.js";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    // `registerClientWrites` adds a plugin-scope `preHandler` that enforces the
    // tenant RBAC matrix on every route it covers — reads included — so these
    // requests consult `permissionFor`. No rows means "no tenant overrides", and
    // the built-in defaults apply.
    rbacPermission: { findMany: vi.fn().mockResolvedValue([]) },
    stockist: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(), create: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn(), redis: { get: vi.fn(), setex: vi.fn(), incr: vi.fn() } }));
vi.mock("../services/code-sequence.service.js", () => ({ allocateCode: vi.fn().mockResolvedValue("STK001") }));

const caller = { tenantId: "t1", sub: "u1", role: "admin" };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", () => async (req: any) => { req.user = caller; });
  // `registerClientWrites` asks for this decorator when the plugin is
  // registered, so it has to exist even for tests that only read.
  app.decorate("requirePermission", () => async () => {});
  await app.register(stockistRoutes, { prefix: "/stockists" });
  return app;
}

const stockist = (over: Record<string, unknown> = {}) => ({
  id: "s1", code: "STK001", name: "Metro Distributors", ownerName: "Ravi",
  contactName: "Ravi", contactPerson: null, phone: "9876543210", phone2: null,
  email: null, gstNo: null, dlNo: null, foodLicenseNo: null,
  address: "12 MG Road", city: "Pune", territory: "Pune West",
  isActive: true, latitude: null, longitude: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  creditLimit: 500000, creditDays: 30, outstandingBalance: 120000,
  tenantId: "t1",
  _count: { orders: 4 },
  orders: [],
  inventory: [],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  // `registerClientWrites`'s preHandler re-reads the record by id, scoped to
  // the caller's territories, on reads as well as writes — so this has to
  // resolve or every `/:id` request 404s.
  prismaMock.stockist.findFirst.mockResolvedValue({ id: 'x' });
  prismaMock.rbacPermission.findMany.mockResolvedValue([]);
  prismaMock.stockist.findUnique.mockResolvedValue(stockist());
});

const detail = async () => {
  const app = await buildApp();
  return (await app.inject({ method: "GET", url: "/stockists/s1" })).json();
};

describe("stock held", () => {
  it("is returned under the same key the chemist endpoint uses", async () => {
    // `inventory`, not `stockOnHand` — the mobile model reads one key for both
    // record types, so a divergence here silently empties one of them.
    prismaMock.stockist.findUnique.mockResolvedValue(stockist({
      inventory: [
        { productId: "p1", quantity: 40, updatedAt: new Date("2026-08-01T00:00:00.000Z"),
          product: { name: "Amoxycillin 500mg", category: "Antibiotic" } },
      ],
    }));

    const body = await detail();

    expect(body.inventory).toHaveLength(1);
    expect(body.inventory[0]).toMatchObject({
      productId: "p1",
      productName: "Amoxycillin 500mg",
      category: "Antibiotic",
      quantity: 40,
    });
  });

  it("is an empty array, not absent, when the stockist holds nothing", async () => {
    // A missing key and an empty list read the same on a screen but not in a
    // client that distinguishes "no data" from "not loaded yet".
    const body = await detail();
    expect(body.inventory).toEqual([]);
  });

  it("is requested from the database, not left to a second round trip", async () => {
    await detail();
    expect(prismaMock.stockist.findUnique.mock.calls[0]![0].include).toHaveProperty("inventory");
  });
});

describe("recent orders", () => {
  it("still carries the fields the detail sheet shows", async () => {
    prismaMock.stockist.findUnique.mockResolvedValue(stockist({
      orders: [
        { id: "o1", orderDate: new Date("2026-08-02T00:00:00.000Z"), status: "delivered",
          totalValue: 98000, rep: { name: "Anita Sharma" }, items: [{ product: { name: "X" } }, { product: { name: "Y" } }] },
      ],
    }));

    const body = await detail();

    expect(body.recentOrders[0]).toMatchObject({
      id: "o1", status: "delivered", totalValue: 98000, repName: "Anita Sharma", itemCount: 2,
    });
  });
});

describe("tenant isolation", () => {
  it("refuses another tenant's stockist", async () => {
    prismaMock.stockist.findUnique.mockResolvedValue(stockist({ tenantId: "other" }));
    const app = await buildApp();
    expect((await app.inject({ method: "GET", url: "/stockists/s1" })).statusCode).toBe(404);
  });
});
