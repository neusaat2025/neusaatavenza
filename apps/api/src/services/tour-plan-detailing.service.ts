import type { Prisma } from '@prisma/client';

import { planError } from './tour-plan-revisions.service.js';

export type TourPlanDetailingSelection = {
  targetType: 'doctor' | 'chemist' | 'stockist' | 'farm';
  targetId: string;
  assetId: string;
};

export type TourPlanDetailingDay = {
  date: Date;
  territoryId?: string | null;
  doctorIds: string[];
  chemistIds: string[];
  stockistIds: string[];
  farmIds: string[];
  detailingSelections?: TourPlanDetailingSelection[];
};

const targetIds = (day: TourPlanDetailingDay, type: TourPlanDetailingSelection['targetType']) =>
  type === 'doctor' ? day.doctorIds : type === 'chemist' ? day.chemistIds : type === 'stockist' ? day.stockistIds : day.farmIds;

/**
 * Reconcile the complete detailing plan in the same transaction as TourPlan
 * days. A legacy client preserves rows that still point at a selected client;
 * it cannot leave ghost rows behind after removing a day/client/Headquarter.
 */
export async function reconcileTourPlanDetailing(
  tx: Prisma.TransactionClient,
  input: {
    tenantId: string;
    repId: string;
    tourPlanId: string;
    days: TourPlanDetailingDay[];
    replaceSnapshot: boolean;
  },
) {
  const dayByKey = new Map(input.days.map(day => [day.date.toISOString().slice(0, 10), day]));
  if (!input.replaceSnapshot) {
    const existing = await tx.detailingPlan.findMany({ where: { tenantId: input.tenantId, tourPlanId: input.tourPlanId } });
    const invalidIds = existing.filter(row => {
      const day = dayByKey.get(row.plannedDate.toISOString().slice(0, 10));
      if (!day || !day.territoryId || day.territoryId !== row.territoryId) return true;
      const targetId = row.doctorId ?? row.chemistId ?? row.stockistId ?? row.farmId;
      return !targetId || !targetIds(day, row.targetType as TourPlanDetailingSelection['targetType']).includes(targetId);
    }).map(row => row.id);
    if (invalidIds.length) await tx.detailingPlan.deleteMany({ where: { id: { in: invalidIds } } });
    return;
  }

  const selected = input.days.flatMap(day => (day.detailingSelections ?? []).map(selection => ({ day, selection })));
  for (const { day, selection } of selected) {
    if (!day.territoryId) planError(400, 'Select a Headquarter before planning e-detailing.');
    if (!targetIds(day, selection.targetType).includes(selection.targetId)) {
      planError(400, 'E-detailing can only be planned for a client selected on that day.');
    }
  }

  const assetIds = [...new Set(selected.map(row => row.selection.assetId))];
  const assets = assetIds.length ? await tx.detailingAsset.findMany({
    where: { tenantId: input.tenantId, id: { in: assetIds }, isActive: true },
    include: { product: { select: { name: true } } },
  }) : [];
  const assetById = new Map(assets.map(asset => [asset.id, asset]));
  const unavailable = assetIds.filter(id => !assetById.has(id));
  if (unavailable.length) planError(409, 'One or more planned e-detailing materials are no longer active. Remove or replace them before saving.');

  const idsByType = (type: TourPlanDetailingSelection['targetType']) => [...new Set(selected.filter(row => row.selection.targetType === type).map(row => row.selection.targetId))];
  const [doctors, chemists, stockists, farms] = await Promise.all([
    tx.doctor.findMany({ where: { tenantId: input.tenantId, id: { in: idsByType('doctor') } }, select: { id: true, territoryId: true } }),
    tx.chemist.findMany({ where: { tenantId: input.tenantId, id: { in: idsByType('chemist') } }, select: { id: true, territoryId: true } }),
    tx.stockist.findMany({ where: { tenantId: input.tenantId, id: { in: idsByType('stockist') } }, select: { id: true, territoryId: true } }),
    tx.farm.findMany({ where: { tenantId: input.tenantId, id: { in: idsByType('farm') } }, select: { id: true, territoryId: true } }),
  ]);
  const clientTerritory = new Map<string, string | null>([
    ...doctors.map(row => [`doctor:${row.id}`, row.territoryId] as const),
    ...chemists.map(row => [`chemist:${row.id}`, row.territoryId] as const),
    ...stockists.map(row => [`stockist:${row.id}`, row.territoryId] as const),
    ...farms.map(row => [`farm:${row.id}`, row.territoryId] as const),
  ]);
  for (const { day, selection } of selected) {
    const territory = clientTerritory.get(`${selection.targetType}:${selection.targetId}`);
    if (territory === undefined) planError(400, 'A selected e-detailing client no longer exists.');
    if (territory !== day.territoryId) planError(400, 'A planned e-detailing client does not belong to the selected Headquarter.');
  }

  await tx.detailingPlan.deleteMany({ where: { tenantId: input.tenantId, tourPlanId: input.tourPlanId } });
  if (!selected.length) return;
  await tx.detailingPlan.createMany({ data: selected.map(({ day, selection }) => {
    const asset = assetById.get(selection.assetId)!;
    return {
      tenantId: input.tenantId, tourPlanId: input.tourPlanId, repId: input.repId,
      territoryId: day.territoryId!, plannedDate: day.date, targetType: selection.targetType,
      doctorId: selection.targetType === 'doctor' ? selection.targetId : null,
      chemistId: selection.targetType === 'chemist' ? selection.targetId : null,
      stockistId: selection.targetType === 'stockist' ? selection.targetId : null,
      farmId: selection.targetType === 'farm' ? selection.targetId : null,
      assetId: asset.id, assetVersion: asset.version, assetTitleSnapshot: asset.title,
      productNameSnapshot: asset.product?.name ?? null,
    };
  }) });
}
