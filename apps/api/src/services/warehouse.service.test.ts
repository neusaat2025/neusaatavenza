import { beforeEach, describe, expect, it, vi } from 'vitest';
const { db, permission } = vi.hoisted(() => ({ permission: vi.fn(), db: {
  $transaction: vi.fn(), tenant: { findUnique: vi.fn() },
  order: { groupBy: vi.fn(async () => [{ fulfilmentStatus: 'allocated', _count: 3 }]) },
  stockRequest: { count: vi.fn(), findMany: vi.fn() }, product: { count: vi.fn(), findMany: vi.fn(), fields: { reorderThreshold: 'threshold_field' } }, productBatch: { count: vi.fn(), groupBy: vi.fn(), findMany: vi.fn() }, stockRequestMovement: { findMany: vi.fn(), groupBy: vi.fn() },
  inventoryException: { count: vi.fn(), findMany: vi.fn() }, inventoryBatchMovement: { findMany: vi.fn() },
  orderAllocation: { groupBy: vi.fn(), findMany: vi.fn() }, orderShipment: { findMany: vi.fn() }, orderItem: { findMany: vi.fn() },
} }));
vi.mock('../db.js', () => ({ prisma: db }));
vi.mock('../routes/rbac.js', () => ({ permissionForUser: permission, accessAtLeast: () => true }));
vi.mock('./stock-requests.service.js', () => ({ fail: (statusCode: number, message: string) => { throw Object.assign(new Error(message), { statusCode }); } }));
import { warehouseDashboard } from './warehouse.service.js';
const actor = { sub: 'store', tenantId: 'tenant', role: 'mr' as const };
beforeEach(() => {
  vi.clearAllMocks(); permission.mockResolvedValue('full');
  db.$transaction.mockImplementation(async (fn: (client: unknown) => unknown) => fn(db));
  db.tenant.findUnique.mockResolvedValue({ settings: { timezone: 'Asia/Kolkata' } });
  db.stockRequest.count.mockResolvedValue(2); db.product.count.mockResolvedValue(3); db.productBatch.count.mockResolvedValue(4); db.stockRequestMovement.findMany.mockResolvedValue([]);
  db.productBatch.groupBy.mockResolvedValue([]); db.orderItem.findMany.mockResolvedValue([]);
  db.stockRequest.findMany.mockResolvedValue([]); db.product.findMany.mockResolvedValue([]); db.productBatch.findMany.mockResolvedValue([]);
  db.stockRequestMovement.groupBy.mockResolvedValue([]); db.inventoryException.findMany.mockResolvedValue([]);
  db.inventoryBatchMovement.findMany.mockResolvedValue([]); db.orderAllocation.groupBy.mockResolvedValue([]);
  db.orderAllocation.findMany.mockResolvedValue([]); db.orderShipment.findMany.mockResolvedValue([]);
  db.inventoryException.count.mockResolvedValue(1);
});
describe('warehouse operational dashboard', () => {
  it('keeps mixed stock units separate and movement history frozen', async () => {
    db.productBatch.groupBy.mockResolvedValueOnce([{productId:'bottle',_sum:{availableQty:20}},{productId:'strip',_sum:{availableQty:30}}]);
    db.product.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{id:'bottle',quantityUnit:'bottle'},{id:'strip',quantityUnit:'strip'}]);
    db.inventoryBatchMovement.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{id:'history',batchId:'batch',type:'receipt',quantityDelta:3,occurredAt:new Date(),batch:{batchNo:'B1'},product:{name:'Legacy'},unitSnapshot:null}]);
    const result = await warehouseDashboard(actor);
    expect(result.summary.usableStock).toBe(50); // Older clients keep the additive contract.
    expect(result.summary.usableBreakdown.map(row=>row.label)).toEqual(['20 bottles','30 strips']);
    expect(result.recentActivity[0]?.detail).toContain('3 units');
    expect(result.throughput.every(row=>row.receiptCount === 0)).toBe(true);
  });
  it('scopes every count and movement to the tenant and provides filtered destinations', async () => {
    const result = await warehouseDashboard(actor);
    for (const fn of [db.stockRequest.count, db.product.count, db.productBatch.count, db.stockRequestMovement.findMany]) for (const [q] of fn.mock.calls) expect(q.where.tenantId).toBe('tenant');
    expect(result.cards.find(c => c.key === 'ready')).toMatchObject({ count: 2, href: '/stock-requests?view=fulfilment&status=allocated' });
    expect(result.cards.find(c => c.key === 'orders_allocated')).toMatchObject({ count: 3, href: '/order-fulfilment?view=fulfilment&state=allocated' });
    expect(permission).toHaveBeenCalledWith(actor, 'order_fulfilment');
    expect(result.cards.find(c => c.key === 'reviews')?.href).toContain('status=pending');
    expect(db.stockRequest.count).toHaveBeenCalledWith({ where: expect.objectContaining({ currentApproverId: 'store', status: 'pending' }) });
  });
  it('does not display a shared approval queue for store membership', async () => {
    db.stockRequest.count.mockImplementation(async q => q.where.currentApproverId ? 0 : 2);
    expect((await warehouseDashboard(actor)).cards.some(c => c.key === 'reviews')).toBe(false);
  });
  it('denies callers without warehouse access before querying data', async () => {
    permission.mockResolvedValue('none');
    await expect(warehouseDashboard(actor)).rejects.toMatchObject({ statusCode: 403 });
    expect(db.stockRequest.count).not.toHaveBeenCalled();
  });
});
