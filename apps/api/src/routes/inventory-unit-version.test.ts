import Fastify from 'fastify';
import { beforeEach, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  product: { findFirst: vi.fn() },
  productBatch: { findFirst: vi.fn() },
  chemist: { findFirst: vi.fn() },
  stockist: { findFirst: vi.fn() },
  chemistInventory: { upsert: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock('../db.js', () => ({ prisma: db }));
const { inventoryRoutes } = await import('./inventory.js');

beforeEach(() => {
  vi.clearAllMocks();
  db.product.findFirst.mockResolvedValue({ id: 'p', tenantId: 't', unitVersion: 2 });
  db.chemist.findFirst.mockResolvedValue({ id: 'c', tenantId: 't' });
  db.stockist.findFirst.mockResolvedValue({ id: 's', tenantId: 't' });
});

it.each([
  { method: 'POST' as const, url: '/inventory/company/adjust', body: { productId: 'p', batchId: 'b', delta: 3, reason: 'Stock count' } },
  { method: 'POST' as const, url: '/inventory/stockist/receive', body: { stockistId: 's', productId: 'p', quantity: 3 } },
  { method: 'PATCH' as const, url: '/inventory/chemist/c/product/p', body: { quantity: 3 } },
])('rejects stale quantities at $url before writing inventory', async ({ method, url, body }) => {
  const app = Fastify();
  const auth = async (req: any) => { req.user = { sub: 'u', tenantId: 't', role: 'admin' }; };
  app.decorate('authenticate', auth);
  app.decorate('requireRole', () => auth);
  app.decorate('requireRoleOrCustody', () => auth);
  await app.register(inventoryRoutes, { prefix: '/inventory' });
  try {
    const response = await app.inject({ method, url, payload: { ...body, unitVersion: 1 } });
    expect(response.statusCode).toBe(409);
    expect(response.json().message).toMatch(/Refresh/);
    expect(db.chemistInventory.upsert).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
