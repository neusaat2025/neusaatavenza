import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const { db } = vi.hoisted(() => ({ db: {
  visit: { findFirst: vi.fn() }, product: { findFirst: vi.fn() },
  prescriptionIntent: { create: vi.fn() },
} }));
vi.mock('../db.js', () => ({ prisma: db }));
const { prescriptionIntentRoutes } = await import('./prescription-intent.js');

async function post(body: object) {
  const app = Fastify();
  app.decorate('authenticate', async (req: any) => { req.user = { tenantId: 'tenant', sub: 'rep', role: 'mr' }; });
  await app.register(prescriptionIntentRoutes);
  return app.inject({ method: 'POST', url: '/', payload: body });
}
const body = { visitId: 'v1', productId: 'p1', intent: 'YES', confidence: 'HIGH' };

describe('POST /prescription-intent', () => {
  beforeEach(() => { vi.resetAllMocks(); db.visit.findFirst.mockResolvedValue({ id: 'v1' }); db.prescriptionIntent.create.mockResolvedValue({ id: 'i1' }); });

  it('refuses a product from another company', async () => {
    db.product.findFirst.mockResolvedValue(null);
    const res = await post(body);
    expect(res.statusCode).toBe(404);
    expect(db.product.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'p1', tenantId: 'tenant' } }));
    expect(db.prescriptionIntent.create).not.toHaveBeenCalled();
  });

  it('records intent for an own product', async () => {
    db.product.findFirst.mockResolvedValue({ id: 'p1' });
    const res = await post(body);
    expect(res.statusCode).toBe(200);
    expect(db.prescriptionIntent.create).toHaveBeenCalled();
  });
});
