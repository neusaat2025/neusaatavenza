import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./inventory-batches.service.js', () => ({
  usableExpiryFloor: vi.fn().mockResolvedValue(new Date('2026-09-22T00:00:00.000Z')),
}));
vi.mock('./sample-stock.service.js', () => ({
  todayStart: () => new Date('2026-09-22T00:00:00.000Z'),
  reservePlanCapacity: vi.fn().mockResolvedValue([]),
}));

const { reconcileTourPlanSamples } = await import('./tour-plan-samples.service.js');

const batch = (batchId: string, batchNo: string, expiry: string, onHand: number) => ({
  batchId,
  onHand,
  batch: {
    batchNo,
    expiryDate: new Date(`${expiry}T00:00:00.000Z`),
    firstReceivedAt: new Date('2026-09-01T00:00:00.000Z'),
    status: 'active',
    stockClass: 'free_sample',
  },
});

function fakeTx(shelf: ReturnType<typeof batch>[], existing: any[] = []) {
  return {
    $queryRaw: vi.fn().mockResolvedValue([]),
    territorySampleStock: { findMany: vi.fn().mockResolvedValue(shelf) },
    product:{findMany:vi.fn().mockResolvedValue([{id:'product',quantityUnit:'bottle',contentQuantity:100,contentUnit:'ml',unitVersion:1}])},
    samplePlan: {
      findMany: vi.fn().mockResolvedValue(existing),
      groupBy: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn().mockResolvedValue({ count: existing.length }),
      createMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  };
}

const selection = (quantity: number, extra: Record<string, unknown> = {}) => ({
  doctorId: 'doctor', productId: 'product', quantity,
  allocationMode: 'automatic_fefo' as const,
  replaceBlockedAllocation: false,
  ...extra,
});
const run = (tx: ReturnType<typeof fakeTx>, sample: ReturnType<typeof selection>, overrideAuthorized = false) =>
  reconcileTourPlanSamples(tx as any, {
    tenantId: 'tenant', repId: 'rep', tourPlanId: 'plan', overrideAuthorized,
    days: [{
      date: new Date('2026-10-01T00:00:00.000Z'), territoryId: 'territory',
      doctorIds: ['doctor'], sampleSelections: [sample as any],
    }],
  });

describe('atomic Tour Plan sample allocation', () => {
  beforeEach(() => vi.clearAllMocks());

  it('splits a product quantity across territory batches in FEFO order', async () => {
    const tx = fakeTx([batch('early', 'B100', '2026-10-10', 5), batch('later', 'B200', '2026-11-10', 10)]);
    await run(tx, selection(8));
    expect(tx.samplePlan.createMany).toHaveBeenCalledWith({ data: [
      expect.objectContaining({ batchId: 'early', plannedQty: 5,unitSnapshot:expect.objectContaining({quantityUnit:'bottle',contentQuantity:100}) }),
      expect.objectContaining({ batchId: 'later', plannedQty: 3 }),
    ] });
  });

  it('keeps an unchanged valid reservation even when an earlier batch later arrives', async () => {
    const existing = [{
      repId: 'rep', plannedDate: new Date('2026-10-01T00:00:00.000Z'),
      doctorId: 'doctor', productId: 'product', batchId: 'later', plannedQty: 4,
      batch: { status: 'active', expiryDate: new Date('2026-11-10'), firstReceivedAt: new Date('2026-09-01'), batchNo: 'B200' },
    }];
    const tx = fakeTx([batch('early', 'B100', '2026-10-10', 5), batch('later', 'B200', '2026-11-10', 10)], existing);
    await run(tx, selection(4));
    expect(tx.samplePlan.createMany.mock.calls[0]![0].data).toEqual([
      expect.objectContaining({ batchId: 'later', plannedQty: 4 }),
    ]);
  });

  it('never reserves a batch that expires before the planned visit date', async () => {
    const tx = fakeTx([batch('expired-by-visit', 'B050', '2026-09-30', 20), batch('valid', 'B100', '2026-10-10', 20)]);
    await run(tx, selection(3));
    expect(tx.samplePlan.createMany.mock.calls[0]![0].data).toEqual([
      expect.objectContaining({ batchId: 'valid', plannedQty: 3 }),
    ]);
  });

  it('writes nothing when the complete requested quantity cannot be reserved', async () => {
    const tx = fakeTx([batch('only', 'B100', '2026-10-10', 2)]);
    await expect(run(tx, selection(3))).rejects.toMatchObject({ code: 'insufficient_sample_stock' });
    expect(tx.samplePlan.deleteMany).not.toHaveBeenCalled();
    expect(tx.samplePlan.createMany).not.toHaveBeenCalled();
  });

  it('releases future reservations when the modern plan snapshot has no days', async () => {
    const existing = [{
      id: 'old-reservation', repId: 'rep', doctorId: 'doctor', productId: 'product',
      batchId: 'batch', plannedQty: 1,
      plannedDate: new Date('2026-10-01T00:00:00.000Z'),
      batch: { status: 'active', expiryDate: new Date('2026-11-01'), firstReceivedAt: new Date('2026-09-01'), batchNo: 'B1' },
    }];
    const tx = fakeTx([], existing);
    const result = await reconcileTourPlanSamples(tx as any, {
      tenantId: 'tenant', repId: 'rep', tourPlanId: 'plan',
      overrideAuthorized: false, days: [],
    });
    expect(result.allocations).toEqual([]);
    expect(tx.samplePlan.deleteMany).toHaveBeenCalledOnce();
    expect(tx.samplePlan.createMany).not.toHaveBeenCalled();
  });

  it('requires effective authority and a reason for a non-FEFO allocation', async () => {
    const tx = fakeTx([batch('early', 'B100', '2026-10-10', 5), batch('later', 'B200', '2026-11-10', 5)]);
    const override = selection(2, {
      allocationMode: 'audited_override', overrideReason: 'Use opened carton first',
      allocations: [{ batchId: 'later', quantity: 2 }],
    });
    await expect(run(tx, override)).rejects.toMatchObject({ code: 'fefo_override_forbidden' });
    const result = await run(tx, override, true);
    expect(result.overrideAudits).toHaveLength(1);
    expect(tx.samplePlan.createMany.mock.calls.at(-1)![0].data).toEqual([
      expect.objectContaining({ batchId: 'later', plannedQty: 2 }),
    ]);
  });
});
