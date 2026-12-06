import { prisma } from "../db.js";
import { unitSnapshot, type UnitMetadata } from './product-units.js';
import { dayBounds } from "./dcr-day.service.js";
import type { ActorContext } from "./sample-stock.service.js";

/**
 * Returning a rejected day's samples to the shelf, and taking them back out if
 * the day is later approved.
 *
 * Stock moves when a **visit** is logged, not when the report is approved. So a
 * rejected DCR used to leave the units deducted: a manager had said the day did
 * not happen as reported, and the shelf still showed the samples gone.
 *
 * The reversal has to be symmetric. A rejected DCR can be corrected and
 * resubmitted — the submit route accepts `rejected` and flags it as a
 * resubmission — so crediting on rejection without deducting again on approval
 * would leave the shelf permanently inflated by every day ever bounced back.
 * `Dcr.samplesReversedAt` records which side of that a day is on, so rejecting
 * twice cannot credit twice.
 *
 * Neither direction blocks the decision. A manager approving or rejecting a
 * report is ruling on what happened, and stock arithmetic must not stand in the
 * way of that: a re-deduction that cannot be covered is written as an unbacked
 * movement for someone to reconcile, exactly as an offline visit that syncs
 * against an empty shelf is. Losing the manager's decision would be worse than
 * an unreconciled count.
 */

interface DayLine {
  unitSnapshot?: UnitMetadata;
  territoryId: string;
  batchId: string;
  productId: string;
  quantity: number;
}

/** Every sample issued on this DCR's day that came off a territory shelf. */
async function linesFor(dcr: {
  tenantId: string;
  repId: string;
  date: Date;
}): Promise<DayLine[]> {
  const { start, end } = dayBounds(dcr.date);
  const rows = await prisma.sample.groupBy({
    by: ["territoryId", "batchId", "productId", "unitSnapshot"],
    where: {
      tenantId: dcr.tenantId,
      // A sample with no territory or batch never came off a shelf — it predates
      // territory stock — so there is nothing to give back.
      territoryId: { not: null },
      batchId: { not: null },
      visit: { repId: dcr.repId, scheduledAt: { gte: start, lt: end } },
    },
    _sum: { quantity: true },
  });

  return rows
    .filter((r) => r.territoryId && r.batchId && (r._sum.quantity ?? 0) > 0)
    .map((r) => ({
      territoryId: r.territoryId!,
      batchId: r.batchId!,
      productId: r.productId,
      unitSnapshot: unitSnapshot(r.unitSnapshot as UnitMetadata | undefined),
      quantity: r._sum.quantity ?? 0,
    }));
}

export interface ReversalOutcome {
  /** Lines moved, in units. Empty when the day issued nothing off a shelf. */
  moved: number;
  /** Lines that could not be covered on the way back out. */
  unbacked: DayLine[];
}

/**
 * Release every still-open sample reservation for an approved DCR day.
 *
 * A partial handover closes the matching product while the visit is logged,
 * but products not handed over have no Sample row to trigger that path.  They
 * must remain reserved while the report is awaiting review/correction and be
 * returned to the territory's usable balance once the manager accepts the
 * day.  This update is idempotent and does not move physical stock.
 */
export async function closeDaySampleReservations(dcrId: string): Promise<number> {
  const dcr = await prisma.dcr.findUnique({
    where: { id: dcrId },
    select: { tenantId: true, repId: true, date: true, status: true },
  });
  if (!dcr || dcr.status !== "approved") return 0;
  const { start, end } = dayBounds(dcr.date);
  const result = await prisma.samplePlan.updateMany({
    where: {
      tenantId: dcr.tenantId,
      repId: dcr.repId,
      plannedDate: { gte: start, lt: end },
      fulfilledAt: null,
    },
    data: { fulfilledAt: new Date() },
  });
  return result.count;
}

/**
 * Credit a rejected day's samples back to the shelves they came off.
 *
 * No-op when the day was already reversed, which is what makes a double
 * rejection safe.
 */
export async function reverseDayIssues(
  dcrId: string,
  actor: ActorContext,
): Promise<ReversalOutcome> {
  return prisma.$transaction(async (tx) => {
    // Re-read under the transaction: two managers rejecting the same report at
    // once would otherwise both see it unreversed and both credit the shelf.
    const dcr = await tx.dcr.findUnique({
      where: { id: dcrId },
      select: { id: true, tenantId: true, repId: true, date: true, samplesReversedAt: true },
    });
    if (!dcr || dcr.samplesReversedAt) return { moved: 0, unbacked: [] };

    const lines = await linesFor(dcr);
    let moved = 0;

    for (const line of lines) {
      await tx.territorySampleStock.updateMany({
        where: {
          tenantId: dcr.tenantId,
          territoryId: line.territoryId,
          batchId: line.batchId,
        },
        data: { onHand: { increment: line.quantity } },
      });
      await tx.sampleStockTxn.create({
        data: {
          tenantId: dcr.tenantId,
          territoryId: line.territoryId,
          productId: line.productId,
          batchId: line.batchId,
          type: "adjust",
          quantity: line.quantity,
          holderUserId: dcr.repId,
          unitSnapshot: unitSnapshot(line.unitSnapshot),
          note: `Returned: day report ${dcr.date.toISOString().slice(0, 10)} rejected`,
          actorRole: actor.role,
          actorIp: actor.ip,
          actorUserAgent: actor.userAgent,
        },
      });
      moved += line.quantity;
    }

    // The plans these units were handed over against start holding again: the
    // day is being re-worked, so what it meant to carry is still spoken for.
    const { start, end } = dayBounds(dcr.date);
    await tx.samplePlan.updateMany({
      where: {
        tenantId: dcr.tenantId,
        repId: dcr.repId,
        plannedDate: { gte: start, lt: end },
        fulfilledAt: { not: null },
      },
      data: { fulfilledAt: null },
    });

    await tx.dcr.update({ where: { id: dcrId }, data: { samplesReversedAt: new Date() } });
    return { moved, unbacked: [] };
  });
}

/**
 * Take the samples back out after a previously-rejected day is approved.
 *
 * No-op unless the day was actually reversed, so approving a day that went
 * straight through does not deduct a second time.
 */
export async function reapplyDayIssues(
  dcrId: string,
  actor: ActorContext,
): Promise<ReversalOutcome> {
  return prisma.$transaction(async (tx) => {
    const dcr = await tx.dcr.findUnique({
      where: { id: dcrId },
      select: { id: true, tenantId: true, repId: true, date: true, samplesReversedAt: true },
    });
    if (!dcr || !dcr.samplesReversedAt) return { moved: 0, unbacked: [] };

    const lines = await linesFor(dcr);
    let moved = 0;
    const unbacked: DayLine[] = [];

    for (const line of lines) {
      // Guarded, the same way an issue is: two of these racing must not take the
      // shelf negative.
      const { count } = await tx.territorySampleStock.updateMany({
        where: {
          tenantId: dcr.tenantId,
          territoryId: line.territoryId,
          batchId: line.batchId,
          onHand: { gte: line.quantity },
        },
        data: { onHand: { decrement: line.quantity } },
      });

      if (count === 0) {
        // The stock went elsewhere while the report was being corrected. The
        // handover still happened, so the movement is recorded and flagged
        // rather than the approval being refused.
        unbacked.push(line);
      } else {
        moved += line.quantity;
      }

      await tx.sampleStockTxn.create({
        data: {
          tenantId: dcr.tenantId,
          territoryId: line.territoryId,
          productId: line.productId,
          batchId: line.batchId,
          type: "issue",
          quantity: line.quantity,
          holderUserId: dcr.repId,
          unitSnapshot: unitSnapshot(line.unitSnapshot),
          unbacked: count === 0,
          note:
            count === 0
              ? `Re-issued on approval; shelf could not cover it (day ${dcr.date.toISOString().slice(0, 10)})`
              : `Re-issued: day report ${dcr.date.toISOString().slice(0, 10)} approved after rejection`,
          actorRole: actor.role,
          actorIp: actor.ip,
          actorUserAgent: actor.userAgent,
        },
      });
    }

    const { start, end } = dayBounds(dcr.date);
    await tx.samplePlan.updateMany({
      where: {
        tenantId: dcr.tenantId,
        repId: dcr.repId,
        plannedDate: { gte: start, lt: end },
        fulfilledAt: null,
      },
      data: { fulfilledAt: new Date() },
    });

    await tx.dcr.update({ where: { id: dcrId }, data: { samplesReversedAt: null } });
    return { moved, unbacked };
  });
}

/** Credit only the samples belonging to a rejected late-visit amendment. */
export async function reverseRevisionIssues(
  revisionId: string,
  actor: ActorContext,
): Promise<ReversalOutcome> {
  return prisma.$transaction(async (tx) => {
    const revision = await tx.dcrRevision.findUnique({
      where: { id: revisionId },
      include: { dcr: { select: { tenantId: true, repId: true, date: true } } },
    });
    if (!revision || revision.samplesReversedAt || revision.visitIds.length === 0) {
      return { moved: 0, unbacked: [] };
    }
    const rows = await tx.sample.groupBy({
      by: ['territoryId', 'batchId', 'productId', 'unitSnapshot'],
      where: {
        tenantId: revision.tenantId,
        visitId: { in: revision.visitIds },
        territoryId: { not: null },
        batchId: { not: null },
      },
      _sum: { quantity: true },
    });
    let moved = 0;
    for (const row of rows) {
      const quantity = row._sum.quantity ?? 0;
      if (!row.territoryId || !row.batchId || quantity <= 0) continue;
      await tx.territorySampleStock.updateMany({
        where: { tenantId: revision.tenantId, territoryId: row.territoryId, batchId: row.batchId },
        data: { onHand: { increment: quantity } },
      });
      await tx.sampleStockTxn.create({ data: {
        tenantId: revision.tenantId,
        territoryId: row.territoryId,
        productId: row.productId,
        batchId: row.batchId,
        type: 'adjust',
        quantity,
        holderUserId: revision.dcr.repId,
        unitSnapshot: unitSnapshot(row.unitSnapshot as UnitMetadata | undefined),
        note: `Returned: DCR amendment ${revision.revision} rejected`,
        actorRole: actor.role,
        actorIp: actor.ip,
        actorUserAgent: actor.userAgent,
      } });
      moved += quantity;
    }
    await tx.dcrRevision.update({ where: { id: revision.id }, data: {
      samplesReversedAt: new Date(), reversedVisitIds: revision.visitIds,
    } });
    return { moved, unbacked: [] };
  });
}

/** Re-deduct only a previously rejected amendment's visit samples. */
export async function reapplyRevisionIssues(
  revisionId: string,
  actor: ActorContext,
): Promise<ReversalOutcome> {
  return prisma.$transaction(async (tx) => {
    const revision = await tx.dcrRevision.findUnique({
      where: { id: revisionId },
      include: { dcr: { select: { repId: true } } },
    });
    if (!revision?.samplesReversedAt || revision.reversedVisitIds.length === 0) {
      return { moved: 0, unbacked: [] };
    }
    const rows = await tx.sample.groupBy({
      by: ['territoryId', 'batchId', 'productId', 'unitSnapshot'],
      where: {
        tenantId: revision.tenantId,
        visitId: { in: revision.reversedVisitIds },
        territoryId: { not: null },
        batchId: { not: null },
      },
      _sum: { quantity: true },
    });
    let moved = 0;
    const unbacked: DayLine[] = [];
    for (const row of rows) {
      const quantity = row._sum.quantity ?? 0;
      if (!row.territoryId || !row.batchId || quantity <= 0) continue;
      const line = { territoryId: row.territoryId, batchId: row.batchId, productId: row.productId, quantity };
      const { count } = await tx.territorySampleStock.updateMany({
        where: { tenantId: revision.tenantId, territoryId: row.territoryId, batchId: row.batchId, onHand: { gte: quantity } },
        data: { onHand: { decrement: quantity } },
      });
      if (count) moved += quantity; else unbacked.push(line);
      await tx.sampleStockTxn.create({ data: {
        tenantId: revision.tenantId,
        territoryId: row.territoryId,
        productId: row.productId,
        batchId: row.batchId,
        type: 'issue',
        quantity,
        holderUserId: revision.dcr.repId,
        unitSnapshot: unitSnapshot(row.unitSnapshot as UnitMetadata | undefined),
        unbacked: count === 0,
        note: `Re-issued: DCR amendment ${revision.revision} approved after rejection`,
        actorRole: actor.role,
        actorIp: actor.ip,
        actorUserAgent: actor.userAgent,
      } });
    }
    await tx.dcrRevision.update({ where: { id: revision.id }, data: { samplesReversedAt: null, reversedVisitIds: [] } });
    return { moved, unbacked };
  });
}
