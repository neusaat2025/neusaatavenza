import { describe, expect, it, vi } from 'vitest';

import { reconcileTourPlanDetailing } from './tour-plan-detailing.service.js';

function transaction() {
  return {
    detailingPlan: {
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      createMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    detailingAsset: { findMany: vi.fn().mockResolvedValue([{ id: 'asset-1', title: 'Cardio deck', version: 4, product: { name: 'CardioMax' } }]) },
    doctor: { findMany: vi.fn().mockResolvedValue([{ id: 'doctor-1', territoryId: 'hq-1' }]) },
    chemist: { findMany: vi.fn().mockResolvedValue([]) },
    stockist: { findMany: vi.fn().mockResolvedValue([]) },
    farm: { findMany: vi.fn().mockResolvedValue([]) },
  };
}

const day = {
  date: new Date('2026-10-23T00:00:00.000Z'),
  territoryId: 'hq-1',
  doctorIds: ['doctor-1'],
  chemistIds: [],
  stockistIds: [],
  farmIds: [],
  detailingSelections: [{ targetType: 'doctor' as const, targetId: 'doctor-1', assetId: 'asset-1' }],
};

describe('tour-plan detailing reconciliation', () => {
  it('freezes the approved asset metadata beside the stable tour plan', async () => {
    const tx = transaction();
    await reconcileTourPlanDetailing(tx as never, {
      tenantId: 'tenant', repId: 'rep', tourPlanId: 'plan', days: [day], replaceSnapshot: true,
    });
    expect(tx.detailingPlan.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({
      tourPlanId: 'plan', plannedDate: day.date, targetType: 'doctor', doctorId: 'doctor-1',
      assetId: 'asset-1', assetVersion: 4, assetTitleSnapshot: 'Cardio deck', productNameSnapshot: 'CardioMax',
    })] });
  });

  it('rejects an archived or missing material before replacing the existing plan', async () => {
    const tx = transaction();
    tx.detailingAsset.findMany.mockResolvedValue([]);
    await expect(reconcileTourPlanDetailing(tx as never, {
      tenantId: 'tenant', repId: 'rep', tourPlanId: 'plan', days: [day], replaceSnapshot: true,
    })).rejects.toMatchObject({ statusCode: 409 });
    expect(tx.detailingPlan.deleteMany).not.toHaveBeenCalled();
  });

  it('lets an older client preserve valid selections but removes ghost rows', async () => {
    const tx = transaction();
    tx.detailingPlan.findMany.mockResolvedValue([
      { id: 'keep', plannedDate: day.date, territoryId: 'hq-1', targetType: 'doctor', doctorId: 'doctor-1', chemistId: null, stockistId: null, farmId: null },
      { id: 'remove', plannedDate: day.date, territoryId: 'hq-1', targetType: 'chemist', doctorId: null, chemistId: 'chemist-removed', stockistId: null, farmId: null },
    ]);
    await reconcileTourPlanDetailing(tx as never, {
      tenantId: 'tenant', repId: 'rep', tourPlanId: 'plan', days: [{ ...day, detailingSelections: undefined }], replaceSnapshot: false,
    });
    expect(tx.detailingPlan.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['remove'] } } });
    expect(tx.detailingPlan.createMany).not.toHaveBeenCalled();
  });
});
