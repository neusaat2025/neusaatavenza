import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { doctorInventoryRoutes } from "./doctor-inventory.js";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    doctor: {
      findFirst: vi.fn(),
    },
    product: {
      findFirst: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

vi.mock("../db.js", () => ({
  prisma: prismaMock,
}));

describe("doctor inventory guards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  async function buildApp() {
    const app = Fastify();

    app.decorate("authenticate", async (req) => {
      req.user = { tenantId: "tenant-1", sub: "rep-1", role: "manager" };
    });
    app.decorate("requireRole", () => async (req) => {
      req.user = { tenantId: "tenant-1", sub: "rep-1", role: "manager" };
    });

    await app.register(doctorInventoryRoutes, { prefix: "/doctor-inventory" });
    return app;
  }

  it("returns 400 when issue would underflow warehouse stock", async () => {
    prismaMock.doctor.findFirst.mockResolvedValue({ id: "d-1" });
    prismaMock.product.findFirst.mockResolvedValue({ id: "p-1" });
    prismaMock.$transaction.mockImplementation(async (cb: (tx: any) => Promise<unknown>) => {
      const tx = {
        tenant: { findUnique: vi.fn().mockResolvedValue({ timezone: "Asia/Kolkata" }) },
        inventoryBatchMovement: {
          findFirst: vi.fn().mockResolvedValue(null),
          findMany: vi.fn().mockResolvedValue([]),
        },
        productBatch: {
          findMany: vi.fn().mockResolvedValue([{
            id: "batch-1", batchNo: "B1", expiryDate: new Date("2030-12-31"),
            firstReceivedAt: new Date("2026-01-01"), availableQty: 4,
          }]),
        },
        product: {
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          findUnique: vi.fn().mockResolvedValue({ stock: 4 }),
        },
        doctorInventoryBalance: {
          upsert: vi.fn(),
        },
        doctorInventoryTxn: {
          create: vi.fn(),
        },
      };
      return cb(tx);
    });

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/doctor-inventory/issue",
      payload: {
        doctorId: "d-1",
        productId: "p-1",
        quantity: 10,
      },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("insufficient_usable_stock");
    await app.close();
  });

  it("returns 400 when return exceeds doctor balance", async () => {
    prismaMock.$transaction.mockImplementation(async (cb: (tx: any) => Promise<unknown>) => {
      const tx = {
        inventoryBatchMovement: { findUnique: vi.fn().mockResolvedValue(null) },
        doctorInventoryBalance: {
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          findFirst: vi.fn().mockResolvedValue({ id: "b-1", quantity: 0 }),
        },
        product: {
          update: vi.fn().mockResolvedValue({ stock: 14 }),
        },
        doctorInventoryTxn: {
          aggregate: vi.fn()
            .mockResolvedValueOnce({ _sum: { quantity: 10 } })
            .mockResolvedValueOnce({ _sum: { quantity: 0 } }),
          create: vi.fn(),
        },
      };
      return cb(tx);
    });

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/doctor-inventory/return",
      payload: {
        doctorId: "d-1",
        productId: "p-1",
        batchId: "batch-1",
        quantity: 5,
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("Return quantity exceeds doctor balance");
    await app.close();
  });
});
