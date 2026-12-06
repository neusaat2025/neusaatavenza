import { beforeEach, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  samplePlan: { findMany: vi.fn(), groupBy: vi.fn() },
  sample: { groupBy: vi.fn() },
  territorySampleStock: { groupBy: vi.fn() },
  product: { findMany: vi.fn() },
}));
vi.mock('../db.js', () => ({ prisma: db }));
vi.mock('./coverage-universe.service.js', () => ({
  repTerritoryIds: async () => [{ id: 'hq', name: 'HQ', city: 'City', isPrimary: true }],
}));
const { SampleBudgetService } = await import('./sample-budget.service.js');
const bottle = { quantityUnit: 'bottle', contentQuantity: 100, contentUnit: 'ml', unitVersion: 1 };

beforeEach(() => {
  vi.clearAllMocks();
  db.product.findMany.mockResolvedValue([{ id: 'p', name: 'Syrup', ...bottle }]);
  db.samplePlan.findMany.mockResolvedValue([
    { productId: 'p', product: { name: 'Syrup' }, plannedQty: 2, plannedDate: new Date('2099-01-01'), fulfilledAt: null, unitSnapshot: null },
    { productId: 'p', product: { name: 'Syrup' }, plannedQty: 3, plannedDate: new Date('2099-01-01'), fulfilledAt: null, unitSnapshot: bottle },
  ]);
  db.sample.groupBy.mockResolvedValue([
    { productId: 'p', unitSnapshot: null, _sum: { quantity: 1 } },
    { productId: 'p', unitSnapshot: bottle, _sum: { quantity: 2 } },
  ]);
  db.territorySampleStock.groupBy.mockResolvedValue([{ productId: 'p', _sum: { onHand: 20 } }]);
  db.samplePlan.groupBy.mockResolvedValue([{ productId: 'p', _sum: { plannedQty: 5 } }]);
});

it('preserves legacy totals while returning frozen unit breakdowns and current shelf units', async () => {
  const result = await SampleBudgetService.getPlanUsageForRep('t', 'rep', '2099-01');
  expect(result.items[0]).toMatchObject({
    approvedPlanned: 5, samplesGiven: 3, usableTerritoryBalance: 15, quantityUnit: 'bottle',
    approvedBreakdown: [{ quantity: 2, label: '2 units' }, { quantity: 3, label: '3 bottles' }],
    givenBreakdown: [{ quantity: 1, label: '1 unit' }, { quantity: 2, label: '2 bottles' }],
  });
  expect(db.sample.groupBy).toHaveBeenCalledWith(expect.objectContaining({
    by: ['productId', 'unitSnapshot'], where: expect.objectContaining({ tenantId: 't', visit: { repId: 'rep' } }),
  }));
});
