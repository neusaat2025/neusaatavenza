import type { Prisma } from '@prisma/client';
import { UNIT_SELECT, assertUnitVersion, unitSnapshot } from './product-units.js';

import { usableExpiryFloor } from './inventory-batches.service.js';
import { reservePlanCapacity, todayStart, type PlanCapacityConflict } from './sample-stock.service.js';

export type TourPlanSampleSelection = {
  doctorId: string;
  productId: string;
  quantity: number;
  unitVersion?: number;
  allocationMode: 'automatic_fefo' | 'audited_override';
  allocations?: Array<{ batchId: string; quantity: number }>;
  overrideReason?: string;
  replaceBlockedAllocation: boolean;
};

export type TourPlanSampleDay = {
  date: Date;
  territoryId?: string | null;
  doctorIds: string[];
  sampleSelections?: TourPlanSampleSelection[];
};

export class TourPlanSampleError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'TourPlanSampleError';
  }
}

type Allocation = {
  repId: string;
  territoryId: string;
  plannedDate: Date;
  doctorId: string;
  productId: string;
  batchId: string;
  quantity: number;
};

type ShelfCandidate = {
  batchId: string;
  batchNo: string;
  expiryDate: Date;
  firstReceivedAt: Date;
  usable: boolean;
  capacity: number;
};

const key = (...parts: string[]) => parts.join('::');

/**
 * Reconcile the complete future sample-selection snapshot for a tour plan.
 *
 * The plan row, day rows and these batch-level reservations are written by the
 * caller in one transaction. Existing valid allocations stay stable; only a
 * changed quantity or an explicit guided replacement invokes FEFO again.
 */
export async function reconcileTourPlanSamples(
  tx: Prisma.TransactionClient,
  input: {
    tenantId: string;
    repId: string;
    tourPlanId: string;
    days: TourPlanSampleDay[];
    overrideAuthorized: boolean;
    /** Validate FEFO/capacity without replacing SamplePlan reservations. */
    persist?: boolean;
  },
): Promise<{
  allocations: Allocation[];
  overrideAudits: Array<Record<string, unknown>>;
}> {
  const from = todayStart();
  const selections = input.days.flatMap((day) => {
    if (day.date < from) return [];
    if (!day.sampleSelections?.length) return [];
    if (!day.territoryId) {
      throw new TourPlanSampleError(400, 'sample_territory_required', 'Select a territory before planning samples.');
    }
    return day.sampleSelections.map((selection) => ({ ...selection, day }));
  });

  const products = selections.length ? await tx.product.findMany({where:{tenantId:input.tenantId,id:{in:[...new Set(selections.map(row=>row.productId))]}},select:{id:true,...UNIT_SELECT}}) : [];
  const byProduct = new Map(products.map(product=>[product.id,product]));
  for (const selection of selections) {
    const product = byProduct.get(selection.productId);
    if (!product) throw new TourPlanSampleError(404,'sample_product_not_found','The selected sample product is no longer available.');
    assertUnitVersion(selection, product);
    if (!selection.day.doctorIds.includes(selection.doctorId)) {
      throw new TourPlanSampleError(400, 'sample_doctor_not_on_day', 'Samples can only be planned for a doctor selected on that day.', {
        doctorId: selection.doctorId,
        date: selection.day.date.toISOString().slice(0, 10),
      });
    }
    if (selection.allocationMode === 'audited_override' && !input.overrideAuthorized) {
      throw new TourPlanSampleError(403, 'fefo_override_forbidden', 'Full Batch Tracking access or warehouse custody is required to override FEFO.');
    }
  }

  const existing = await tx.samplePlan.findMany({
    where: { tenantId: input.tenantId, tourPlanId: input.tourPlanId, fulfilledAt: null, plannedDate: { gte: from } },
    include: { batch: { select: { status: true, expiryDate: true, firstReceivedAt: true, batchNo: true } } },
  });
  const existingBySelection = new Map<string, typeof existing>();
  for (const row of existing) {
    const at = key(row.plannedDate.toISOString().slice(0, 10), row.doctorId, row.productId);
    (existingBySelection.get(at) ?? existingBySelection.set(at, []).get(at)!).push(row);
  }

  const groupKeys = new Map<string, { territoryId: string; productId: string }>();
  for (const selection of selections) {
    groupKeys.set(key(selection.day.territoryId!, selection.productId), {
      territoryId: selection.day.territoryId!, productId: selection.productId,
    });
  }
  // Serialize planners touching the same territory/product before calculating
  // FEFO. The capacity service below performs the final per-batch check under
  // the same transaction.
  for (const group of [...groupKeys.values()].sort((a, b) => key(a.territoryId, a.productId).localeCompare(key(b.territoryId, b.productId)))) {
    await tx.$queryRaw`
      SELECT "batchId" FROM "TerritorySampleStock"
      WHERE "tenantId" = ${input.tenantId}
        AND "territoryId" = ${group.territoryId}
        AND "productId" = ${group.productId}
      ORDER BY "batchId" FOR UPDATE
    `;
  }

  const expiryFloor = await usableExpiryFloor(tx, input.tenantId);
  const shelves = new Map<string, ShelfCandidate[]>();
  async function loadShelf(territoryId: string, productId: string): Promise<ShelfCandidate[]> {
    const shelfKey = key(territoryId, productId);
    const cached = shelves.get(shelfKey);
    if (cached) return cached;
    const [rows, held] = await Promise.all([
      tx.territorySampleStock.findMany({
        where: { tenantId: input.tenantId, territoryId, productId },
        include: { batch: { select: { status: true, expiryDate: true, firstReceivedAt: true, batchNo: true, stockClass: true } } },
      }),
      tx.samplePlan.groupBy({
        by: ['batchId'],
        where: {
          tenantId: input.tenantId, territoryId, productId,
          tourPlanId: { not: input.tourPlanId }, plannedDate: { gte: from }, fulfilledAt: null,
          OR: [{ tourPlanId: null }, { tourPlan: { status: { not: 'rejected' } } }],
        },
        _sum: { plannedQty: true },
      }),
    ]);
    const heldBy = new Map(held.map((row) => [row.batchId, row._sum.plannedQty ?? 0]));
    const result = rows.map((row) => ({
      batchId: row.batchId,
      batchNo: row.batch.batchNo,
      expiryDate: row.batch.expiryDate,
      firstReceivedAt: row.batch.firstReceivedAt,
      usable: row.batch.stockClass === 'free_sample' && row.batch.status === 'active' && row.batch.expiryDate >= expiryFloor,
      capacity: Math.max(0, row.onHand - (heldBy.get(row.batchId) ?? 0)),
    })).sort((a, b) =>
      a.expiryDate.getTime() - b.expiryDate.getTime()
      || a.firstReceivedAt.getTime() - b.firstReceivedAt.getTime()
      || a.batchNo.localeCompare(b.batchNo));
    shelves.set(shelfKey, result);
    return result;
  }

  const draftUsed = new Map<string, number>();
  const allocations: Allocation[] = [];
  const overrideAudits: Array<Record<string, unknown>> = [];

  for (const selection of selections) {
    if (selection.quantity <= 0) continue;
    const territoryId = selection.day.territoryId!;
    const shelf = await loadShelf(territoryId, selection.productId);
    const byBatch = new Map(shelf.map((row) => [row.batchId, row]));
    const selectionKey = key(selection.day.date.toISOString().slice(0, 10), selection.doctorId, selection.productId);
    const old = existingBySelection.get(selectionKey) ?? [];
    const oldUsable = old.every((row) => {
      const batch = byBatch.get(row.batchId);
      return batch?.usable && batch.expiryDate >= selection.day.date
        && (draftUsed.get(key(territoryId, row.batchId)) ?? 0) + row.plannedQty <= batch.capacity;
    });

    if (old.length && !oldUsable && !selection.replaceBlockedAllocation && selection.allocationMode !== 'audited_override') {
      throw new TourPlanSampleError(409, 'reservation_blocked', 'A saved sample batch is no longer usable. Release it and reallocate using FEFO.', {
        date: selection.day.date.toISOString().slice(0, 10),
        doctorId: selection.doctorId,
        productId: selection.productId,
        recommendedAllocation: recommend(shelf, selection.quantity, territoryId, selection.day.date),
      });
    }

    let chosen: Array<{ batchId: string; quantity: number }> = [];
    if (selection.allocationMode === 'audited_override') {
      if (!selection.overrideReason?.trim()) {
        throw new TourPlanSampleError(400, 'fefo_override_reason_required', 'Explain why FEFO is being overridden.', { field: 'overrideReason' });
      }
      chosen = coalesce(selection.allocations ?? []);
      for (const row of chosen) {
        const batch = byBatch.get(row.batchId);
        const used = draftUsed.get(key(territoryId, row.batchId)) ?? 0;
        if (!batch?.usable || batch.expiryDate < selection.day.date || used + row.quantity > (batch?.capacity ?? 0)) {
          throw new TourPlanSampleError(409, 'batch_unusable', 'The override batch is expired, held or has insufficient stock.', {
            productId: selection.productId, batchId: row.batchId,
            recommendedAllocation: recommend(shelf, selection.quantity, territoryId, selection.day.date),
          });
        }
      }
      overrideAudits.push({
        date: selection.day.date.toISOString().slice(0, 10), doctorId: selection.doctorId,
        territoryId, productId: selection.productId, reason: selection.overrideReason,
        selected: chosen, recommended: recommend(shelf, selection.quantity, territoryId, selection.day.date),
      });
    } else if (old.length && oldUsable && !selection.replaceBlockedAllocation) {
      // Preserve existing valid evidence. On reductions retain the earliest
      // expiry rows and release the later ones first; on increases FEFO is used
      // only for the delta.
      let remaining = selection.quantity;
      const sortedOld = [...old].sort((a, b) => {
        const aa = byBatch.get(a.batchId); const bb = byBatch.get(b.batchId);
        return (aa?.expiryDate.getTime() ?? 0) - (bb?.expiryDate.getTime() ?? 0)
          || (aa?.firstReceivedAt.getTime() ?? 0) - (bb?.firstReceivedAt.getTime() ?? 0)
          || (aa?.batchNo ?? '').localeCompare(bb?.batchNo ?? '');
      });
      for (const row of sortedOld) {
        const quantity = Math.min(remaining, row.plannedQty);
        if (quantity > 0) chosen.push({ batchId: row.batchId, quantity });
        remaining -= quantity;
        if (remaining === 0) break;
      }
      if (remaining > 0) chosen.push(...recommend(shelf, remaining, territoryId, selection.day.date, chosen));
    } else {
      chosen = recommend(shelf, selection.quantity, territoryId, selection.day.date);
    }

    chosen = coalesce(chosen);

    const allocated = chosen.reduce((sum, row) => sum + row.quantity, 0);
    if (allocated !== selection.quantity) {
      throw new TourPlanSampleError(409, 'insufficient_sample_stock', 'There is not enough usable territory sample stock for this product.', {
        productId: selection.productId, requested: selection.quantity, available: allocated,
      });
    }
    for (const row of chosen) {
      draftUsed.set(key(territoryId, row.batchId), (draftUsed.get(key(territoryId, row.batchId)) ?? 0) + row.quantity);
      allocations.push({
        repId: input.repId, territoryId, plannedDate: selection.day.date,
        doctorId: selection.doctorId, productId: selection.productId,
        batchId: row.batchId, quantity: row.quantity,
      });
    }
  }

  function recommend(
    shelf: ShelfCandidate[],
    quantity: number,
    territoryId: string,
    effectiveDate: Date,
    already: Array<{ batchId: string; quantity: number }> = [],
  ) {
    const local = new Map(already.map((row) => [row.batchId, row.quantity]));
    let remaining = quantity;
    const result: Array<{ batchId: string; quantity: number }> = [];
    for (const batch of shelf) {
      if (!batch.usable || batch.expiryDate < effectiveDate || remaining <= 0) continue;
      const used = (draftUsed.get(key(territoryId, batch.batchId)) ?? 0) + (local.get(batch.batchId) ?? 0);
      const take = Math.min(remaining, Math.max(0, batch.capacity - used));
      if (take > 0) result.push({ batchId: batch.batchId, quantity: take });
      remaining -= take;
    }
    return result;
  }

  function coalesce(rows: Array<{ batchId: string; quantity: number }>) {
    const merged = new Map<string, number>();
    for (const row of rows) merged.set(row.batchId, (merged.get(row.batchId) ?? 0) + row.quantity);
    return [...merged].map(([batchId, quantity]) => ({ batchId, quantity }));
  }

  const conflicts: PlanCapacityConflict[] = [];
  const byTerritory = new Map<string, Allocation[]>();
  for (const row of allocations) (byTerritory.get(row.territoryId) ?? byTerritory.set(row.territoryId, []).get(row.territoryId)!).push(row);
  const excludes = [...new Map(existing.map((row) => [key(row.repId, row.plannedDate.toISOString(), row.doctorId), {
    repId: row.repId, plannedDate: row.plannedDate, doctorId: row.doctorId,
  }])).values()];
  for (const [territoryId, rows] of byTerritory) {
    const wanted = new Map<string, { productId: string; quantity: number }>();
    for (const row of rows) {
      const current = wanted.get(row.batchId);
      wanted.set(row.batchId, { productId: row.productId, quantity: (current?.quantity ?? 0) + row.quantity });
    }
    conflicts.push(...await reservePlanCapacity(tx, { tenantId: input.tenantId, territoryId, wanted, exclude: excludes }));
  }
  if (conflicts.length) {
    throw new TourPlanSampleError(409, 'insufficient_sample_stock', 'Somebody else planned these units first. Refresh the day and try again.', { conflicts });
  }

  if (input.persist !== false) {
    await tx.samplePlan.deleteMany({
      where: { tenantId: input.tenantId, tourPlanId: input.tourPlanId, fulfilledAt: null, plannedDate: { gte: from } },
    });
    if (allocations.length) {
      await tx.samplePlan.createMany({ data: allocations.map((row) => {
        const prior = existing.find(prior => prior.productId === row.productId && prior.doctorId === row.doctorId && prior.plannedDate.getTime() === row.plannedDate.getTime());
        return ({
        unitSnapshot:prior ? prior.unitSnapshot ?? unitSnapshot() : unitSnapshot(byProduct.get(row.productId)),
        tenantId: input.tenantId, repId: row.repId, territoryId: row.territoryId,
        tourPlanId: input.tourPlanId, plannedDate: row.plannedDate, doctorId: row.doctorId,
        productId: row.productId, batchId: row.batchId, plannedQty: row.quantity,
      }); }) });
    }
  }
  return { allocations, overrideAudits };
}
