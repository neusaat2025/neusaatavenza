import type { Prisma, Role } from "@prisma/client";
import { prisma } from "../db.js";
import { UNIT_SELECT, unitMetadata, unitSnapshot, assertUnitVersion, type UnitMetadata } from './product-units.js';
import { repTerritoryIds } from "./coverage-universe.service.js";
import { randomUUID } from "node:crypto";
import {
  allocateBatchStock, InventoryControlError, raiseInventoryException, recordBatchMovement,
  recomputeProductStock, usableExpiryFloor,
} from "./inventory-batches.service.js";
import { createInboxNotification } from "./notification-inbox.service.js";
import { resolveNotificationRecipients } from "./notification-recipients.service.js";

/**
 * Moving sample stock: master warehouse → territory shelf → doctor.
 *
 * Every balance mutation in the subsystem goes through here, so the
 * guarded-decrement rule is written once. That rule, taken from
 * `doctor-inventory.ts` and `orders.ts`, is that the sufficiency test belongs
 * *inside* the `WHERE` of the update:
 *
 *     updateMany({ where: { id, onHand: { gte: n } }, data: { decrement: n } })
 *
 * The database then refuses the second of two racing writers by matching no
 * rows, and `count === 0` is the signal. A read-then-compare-then-write cannot
 * do this — both racers read the same sufficient balance and both proceed.
 *
 * ## What `Product.stock` means now
 *
 * Free stock in the **master warehouse**, and nothing else. A transfer moves
 * units off it and onto a territory shelf; issuing a sample at a visit draws
 * from the shelf and must not touch `Product.stock` again, or every sample is
 * deducted twice. There was no such invariant before — `samples.ts` moved
 * `Product.stock` alone, `inventory.ts` moved it alongside the batch — so this
 * is a definition being introduced, not one being preserved.
 */

/** Thrown when a guarded decrement matched nothing. Carries what was there. */
export class InsufficientSampleStock extends Error {
  constructor(
    readonly productId: string,
    readonly requested: number,
    readonly available: number,
  ) {
    super(`Insufficient sample stock for ${productId}: wanted ${requested}, have ${available}`);
    this.name = "InsufficientSampleStock";
  }
}

export interface IssueLine {
  productId: string;
  quantity: number;
  /** Omitted means "pick by FEFO". */
  batchId?: string;
}

export interface IssueOutcome {
  shortfalls: Array<{ productId: string; requested: number; available: number }>;
  /** What actually left, per line, once batches were resolved. */
  issued: Array<{ productId: string; batchId: string; quantity: number }>;
}

export interface ActorContext {
  userId: string;
  role?: Role;
  ip?: string;
  userAgent?: string;
}

/** Regulatory checks for the public visit write path. Kept separate from the
 * stock decrement so reconciliation/migration utilities can replay historical
 * ledger evidence without pretending the original handover did not occur. */
export async function validateSampleIssueCompliance(tx: Prisma.TransactionClient, input: {
  tenantId: string; doctorId: string; lines: IssueLine[]; at: Date;
}) {
  const tenant = await tx.tenant.findUnique({ where: { id: input.tenantId }, select: { settings: true } });
  const settings = tenant?.settings as Record<string, unknown> | null;
  const compliance = settings?.sampleCompliance as Record<string, unknown> | undefined;
  if (settings?.sampleComplianceEnforced !== true && compliance?.enforced !== true) return;
  const [doctor, products] = await Promise.all([
    tx.doctor.findFirst({ where: { id: input.doctorId, tenantId: input.tenantId },
      select: { doctorType: true, qualification: true } }),
    tx.product.findMany({ where: { tenantId: input.tenantId, id: { in: [...new Set(input.lines.map(line => line.productId))] } },
      select: { id: true, samplePackSize: true, maxSamplePacksPerIssue: true, maxSamplePacksRollingYear: true, sampleRestricted: true } }),
  ]);
  if (!doctor) throw new InventoryControlError(404, "sample_recipient_not_found", "The sample recipient was not found.");
  if (doctor.doctorType !== "prescriber" || !doctor.qualification?.trim()) {
    throw new InventoryControlError(422, "sample_recipient_ineligible", "The doctor must be an eligible prescriber with a recorded qualification before samples can be issued.");
  }
  const since = new Date(input.at.getTime() - 365 * 86_400_000);
  const productById = new Map(products.map(product => [product.id, product]));
  for (const line of input.lines) {
    const product = productById.get(line.productId);
    if (!product || product.sampleRestricted) throw new InventoryControlError(422, "sample_product_restricted", "This product is not eligible for free-sample distribution.");
    const packSize = Math.max(1, product.samplePackSize);
    const requestedPacks = Math.ceil(line.quantity / packSize);
    if (requestedPacks > product.maxSamplePacksPerIssue) throw new InventoryControlError(422, "sample_issue_limit", `A single issue cannot exceed ${product.maxSamplePacksPerIssue} sample packs for this product.`);
    const prior = await tx.sample.aggregate({ where: { tenantId: input.tenantId, productId: line.productId,
      visit: { doctorId: input.doctorId, completedAt: { gte: since } } }, _sum: { quantity: true } });
    const priorPacks = Math.ceil((prior._sum.quantity ?? 0) / packSize);
    if (priorPacks + requestedPacks > product.maxSamplePacksRollingYear) throw new InventoryControlError(422, "sample_annual_limit", `The rolling twelve-month limit of ${product.maxSamplePacksRollingYear} packs has been reached for this doctor and product.`);
  }
}

/* ── batch selection ─────────────────────────────────────────────────────── */

/**
 * Batches on a shelf that can still be given out, earliest expiry first.
 *
 * FEFO — first expiry, first out — is the only correct order for drug samples:
 * anything else grows a tail of stock that quietly expires on the shelf.
 * Expired batches are excluded regardless of their stored `status`, because
 * `status` is a field somebody has to remember to update and `expiryDate` is a
 * fact. `batches.ts` derives the effective status the same way.
 */
export async function fefoBatches(
  tx: Prisma.TransactionClient,
  input: { tenantId: string; territoryId: string; productId: string; now?: Date },
): Promise<Array<{ batchId: string; batchNo: string; expiryDate: Date; onHand: number }>> {
  const now = input.now ?? new Date();
  const floor = await usableExpiryFloor(tx, input.tenantId, now);
  const rows = await tx.territorySampleStock.findMany({
    where: {
      tenantId: input.tenantId,
      territoryId: input.territoryId,
      productId: input.productId,
      onHand: { gt: 0 },
      batch: { stockClass: "free_sample", expiryDate: { gte: floor }, status: "active" },
    },
    select: {
      batchId: true,
      onHand: true,
      batch: { select: { batchNo: true, expiryDate: true, firstReceivedAt: true } },
    },
    orderBy: [
      { batch: { expiryDate: "asc" } },
      { batch: { firstReceivedAt: "asc" } },
      { batch: { batchNo: "asc" } },
    ],
  });
  return rows.map((r) => ({
    batchId: r.batchId,
    batchNo: r.batch.batchNo,
    expiryDate: r.batch.expiryDate,
    onHand: r.onHand,
  }));
}

/* ── the shelf ───────────────────────────────────────────────────────────── */

/**
 * Master warehouse → territory shelf.
 *
 * Decrements the batch **and** `Product.stock`, because both describe the
 * warehouse and they have to stay in step from here on. The batch carries the
 * guard: it is the narrower constraint, and it is the one with an expiry.
 */
export async function transferToTerritory(input: {
  unitVersion?: number;
  tenantId: string;
  territoryId: string;
  productId: string;
  batchId?: string;
  quantity: number;
  actor: ActorContext;
  note?: string;
  mutationId?: string;
  overrideFefo?: boolean;
  overrideReason?: string;
}): Promise<{ ok: true; onHand: number } | { ok: false; available: number }> {
  return prisma.$transaction(async (tx) => {
    try {
      const mutationId = input.mutationId ?? randomUUID();
      const product = await tx.product.findFirst({ where: { id: input.productId, tenantId: input.tenantId }, select: { sampleEnabled: true, ...UNIT_SELECT } });
      if (!product?.sampleEnabled) {
        throw new InventoryControlError(400, "product_not_sample", "This product is not set up as a sample, so it cannot be sent to territory sample stock.");
      }
      const prior = await tx.inventoryBatchMovement.findFirst({ where: { tenantId: input.tenantId, idempotencyKey: { startsWith: `sample_transfer:${input.territoryId}:${mutationId}:reserve:` } } });
      if (prior) {
        const shelf = await tx.territorySampleStock.aggregate({ where: { tenantId: input.tenantId, territoryId: input.territoryId, productId: input.productId }, _sum: { onHand: true } });
        return { ok: true as const, onHand: shelf._sum.onHand ?? 0 };
      }
      assertUnitVersion(input, product);
      const allocation = await allocateBatchStock(tx, {
        tenantId: input.tenantId, productId: input.productId, quantity: input.quantity,
        actorId: input.actor.userId, referenceType: "sample_transfer", referenceId: input.territoryId,
        mutationId, requestedBatchId: input.batchId,
        override: input.overrideFefo, overrideReason: input.overrideReason ?? input.note,
        overrideAuthorized: true, movementType: "transfer_out",
        stockClass: "free_sample",
      });
      let onHand = 0;
      for (const row of allocation.allocations) {
        const shelf = await tx.territorySampleStock.upsert({
          where: { territoryId_productId_batchId: { territoryId: input.territoryId, productId: input.productId, batchId: row.batchId } },
          create: { tenantId: input.tenantId, territoryId: input.territoryId, productId: input.productId, batchId: row.batchId, onHand: row.quantity },
          update: { onHand: { increment: row.quantity } },
        });
        onHand += shelf.onHand;
        await tx.sampleStockTxn.create({ data: { tenantId: input.tenantId, territoryId: input.territoryId,
          productId: input.productId, batchId: row.batchId, type: "transfer_in", quantity: row.quantity,
          unitSnapshot: unitSnapshot(product),
          holderUserId: input.actor.userId, note: input.note, actorRole: input.actor.role,
          actorIp: input.actor.ip, actorUserAgent: input.actor.userAgent } });
      }
      return { ok: true as const, onHand };
    } catch (error) {
      if (error instanceof InventoryControlError && ["insufficient_usable_stock", "batch_unusable", "stock_changed"].includes(error.code)) {
        const batch = input.batchId ? await tx.productBatch.findFirst({ where: { id: input.batchId, tenantId: input.tenantId }, select: { availableQty: true } }) : null;
        const aggregate = batch ? null : await tx.productBatch.aggregate({ where: { tenantId: input.tenantId, productId: input.productId, stockClass: "free_sample", status: "active" }, _sum: { availableQty: true } });
        return { ok: false as const, available: batch?.availableQty ?? aggregate?._sum.availableQty ?? 0 };
      }
      throw error;
    }
  });
}

/**
 * Territory shelf → master warehouse. The inverse of a transfer, for stock a
 * territory cannot use before it expires.
 */
export async function returnToMaster(input: {
  unitVersion?: number;
  tenantId: string;
  territoryId: string;
  productId: string;
  batchId: string;
  quantity: number;
  actor: ActorContext;
  note?: string;
  mutationId?: string;
  /** `write_off` discards the units instead of crediting them back. */
  discard?: boolean;
}): Promise<{ ok: true } | { ok: false; available: number }> {
  return prisma.$transaction(async (tx) => {
    const mutationId = input.mutationId ?? randomUUID();
    const movementKey = `sample-${input.discard ? "write-off" : "return"}:${input.territoryId}:${input.batchId}:${mutationId}`;
    const prior = await tx.inventoryBatchMovement.findUnique({ where: { tenantId_idempotencyKey: { tenantId: input.tenantId, idempotencyKey: movementKey } } });
    if (prior) return { ok: true as const };
    if (input.unitVersion !== undefined) {
      const product = await tx.product.findFirst({where:{id:input.productId,tenantId:input.tenantId},select:UNIT_SELECT});
      if (!product) throw new InventoryControlError(404, 'product_not_found', 'Product not found.');
      assertUnitVersion(input, product);
    }
    const taken = await tx.territorySampleStock.updateMany({
      where: {
        tenantId: input.tenantId,
        territoryId: input.territoryId,
        productId: input.productId,
        batchId: input.batchId,
        onHand: { gte: input.quantity },
      },
      data: { onHand: { decrement: input.quantity } },
    });
    if (taken.count === 0) {
      const shelf = await tx.territorySampleStock.findFirst({
        where: {
          tenantId: input.tenantId,
          territoryId: input.territoryId,
          productId: input.productId,
          batchId: input.batchId,
        },
        select: { onHand: true },
      });
      return { ok: false as const, available: shelf?.onHand ?? 0 };
    }

    // A write-off destroys the units; only a return credits the warehouse.
    // Legacy territory shelves can still reference a batch that predates stock
    // classes. Never return those sample units into saleable inventory: create
    // or reuse the free-sample class twin for the same physical lot.
    if (!input.discard) {
      const sourceBatch = await tx.productBatch.findUniqueOrThrow({ where: { id: input.batchId } });
      if (sourceBatch.tenantId && (sourceBatch.tenantId !== input.tenantId || sourceBatch.productId !== input.productId)) {
        throw new InventoryControlError(404, "batch_not_found", "The territory batch does not belong to this tenant and product.");
      }
      let returnBatchId = sourceBatch.id ?? input.batchId;
      if (sourceBatch.stockClass != null && sourceBatch.stockClass !== "free_sample") {
        const freeSampleTwin = await tx.productBatch.upsert({
          where: { tenantId_productId_batchNo_stockClass: { tenantId: input.tenantId, productId: input.productId, batchNo: sourceBatch.batchNo, stockClass: "free_sample" } },
          update: {},
          create: {
            tenantId: input.tenantId, productId: input.productId, batchNo: sourceBatch.batchNo,
            manufacturedDate: sourceBatch.manufacturedDate, expiryDate: sourceBatch.expiryDate,
            quantity: 0, availableQty: 0, status: sourceBatch.status, stockClass: "free_sample",
            receiptReference: `TERRITORY-RETURN-${input.territoryId}`,
            receiptNotes: "Created from a legacy territory sample return; never saleable.",
            firstReceivedAt: sourceBatch.firstReceivedAt,
            unitSnapshot: unitSnapshot(sourceBatch.unitSnapshot as Parameters<typeof unitSnapshot>[0] ?? undefined),
          },
        });
        returnBatchId = freeSampleTwin.id;
      }
      const credited = await tx.productBatch.updateMany({
        where: { id: returnBatchId, tenantId: input.tenantId, productId: input.productId },
        data: { quantity: { increment: input.quantity }, availableQty: { increment: input.quantity } },
      });
      if (credited.count === 0) throw new InventoryControlError(409, "batch_changed", "The return batch changed. Refresh and retry.");
      const batch = await tx.productBatch.findUniqueOrThrow({ where: { id: returnBatchId }, select: { availableQty: true } });
      await recordBatchMovement(tx, { tenantId: input.tenantId, productId: input.productId, batchId: returnBatchId,
        type: "return", quantityDelta: input.quantity, balanceAfter: batch.availableQty,
        idempotencyKey: movementKey,
        actorId: input.actor.userId, reason: input.note, referenceType: "territory_sample", referenceId: input.territoryId });
      await recomputeProductStock(tx, input.tenantId, input.productId);
    } else {
      const shelf = await tx.territorySampleStock.findFirst({ where: { tenantId: input.tenantId, territoryId: input.territoryId, productId: input.productId, batchId: input.batchId }, select: { onHand: true } });
      await recordBatchMovement(tx, { tenantId: input.tenantId, productId: input.productId, batchId: input.batchId,
        type: "write_off", quantityDelta: -input.quantity, balanceAfter: shelf?.onHand ?? 0,
        locationType: "territory", locationId: input.territoryId,
        idempotencyKey: movementKey,
        actorId: input.actor.userId, reason: input.note, referenceType: "territory_sample", referenceId: input.territoryId });
    }

    const productUnits = await tx.product.findFirst({ where: { id: input.productId, tenantId: input.tenantId }, select: UNIT_SELECT });
    await tx.sampleStockTxn.create({
      data: {
        tenantId: input.tenantId,
        territoryId: input.territoryId,
        productId: input.productId,
        batchId: input.batchId,
        type: input.discard ? "write_off" : "return",
        unitSnapshot: unitSnapshot(productUnits ?? undefined),
        quantity: input.quantity,
        holderUserId: input.actor.userId,
        note: input.note,
        actorRole: input.actor.role,
        actorIp: input.actor.ip,
        actorUserAgent: input.actor.userAgent,
      },
    });
    return { ok: true as const };
  });
}

/* ── issuing at a visit ──────────────────────────────────────────────────── */

/**
 * Deduct issued samples from a territory shelf.
 *
 * `replay` decides what an empty shelf means, and the distinction matters more
 * than it looks:
 *
 * - **false** (a rep is on the screen now) — throw. They are standing in front
 *   of the doctor and can pick something else, so refusing is honest and
 *   actionable.
 *
 * - **true** (`/mobile/sync/mutations` is draining a queue) — never throw. The
 *   visit being replayed *already happened*, possibly days ago; the samples are
 *   already out of the bag. Rejecting it would delete the record of a real call
 *   because a number moved afterwards, and `offline_queue.dart` treats a 4xx as
 *   terminal, so it would go to the sync-issues screen and never be recorded.
 *
 *   The shelf is floored at zero, the shortfall is returned for someone to
 *   reconcile, and the ledger row is flagged `unbacked`. The count on screen
 *   stays truthful; the discrepancy becomes a person's job rather than silent
 *   data loss.
 */
export async function issueSamples(
  tx: Prisma.TransactionClient,
  input: {
    tenantId: string;
    territoryId: string;
    lines: IssueLine[];
    replay: boolean;
    visitId?: string;
    actor: ActorContext;
    /**
     * Who the handover was for, so the plan that reserved these units can be
     * retired. Optional: an issue with no plan behind it is perfectly normal —
     * a doctor asking for something unplanned is the common case.
     */
    repId?: string;
    doctorId?: string;
    plannedDate?: Date;
  },
): Promise<IssueOutcome> {
  const shortfalls: IssueOutcome["shortfalls"] = [];
  const issued: IssueOutcome["issued"] = [];

  // Repeated lines for one product are summed first. Two rows of 3 must
  // contend for 6 units, not twice for 3 against the same balance — `orders.ts`
  // makes the same collapse before reserving, for the same reason.
  const wanted = new Map<string, { quantity: number; batchId?: string }>();
  for (const line of input.lines) {
    const key = `${line.productId}::${line.batchId ?? ""}`;
    const prior = wanted.get(key);
    wanted.set(key, {
      quantity: (prior?.quantity ?? 0) + line.quantity,
      batchId: line.batchId,
    });
  }

  for (const [key, want] of wanted) {
    const productId = key.split("::")[0]!;
    const productUnits = await tx.product.findFirst({ where: { id: productId, tenantId: input.tenantId }, select: UNIT_SELECT });

    const at = input.plannedDate ?? new Date();
    const availableFefo = await fefoBatches(tx, {
      tenantId: input.tenantId, territoryId: input.territoryId, productId, now: at,
    });
    // Interactive issues must use the first-expiring shelf batch. Offline replay
    // records what physically happened, then raises an exception if that batch
    // is now recalled/held or was already expired on the activity date.
    let candidates = availableFefo;
    if (want.batchId) {
      const named = availableFefo.find(row => row.batchId === want.batchId);
      if (!input.replay && availableFefo[0]?.batchId !== want.batchId) {
        throw new InsufficientSampleStock(productId, want.quantity, named?.onHand ?? 0);
      }
      if (named) candidates = [named];
      else if (input.replay) {
        const historical = await tx.territorySampleStock.findFirst({ where: {
          tenantId: input.tenantId, territoryId: input.territoryId, productId, batchId: want.batchId,
        }, include: { batch: true } });
        candidates = historical ? [{ batchId: historical.batchId, batchNo: historical.batch.batchNo,
          expiryDate: historical.batch.expiryDate, onHand: historical.onHand }] : [];
        if (historical) await raiseInventoryException(tx, {
          tenantId: input.tenantId, productId, batchId: historical.batchId,
          type: historical.batch.status === "recalled" ? "recall_exposure" : "offline_unusable_issue",
          severity: "critical", locationType: "territory", locationId: input.territoryId,
          referenceType: "visit", referenceId: input.visitId,
          dedupeKey: `offline-issue:${input.visitId ?? input.actor.userId}:${historical.batchId}`,
          details: { eventDate: at.toISOString(), batchStatus: historical.batch.status, expiryDate: historical.batch.expiryDate.toISOString() },
        });
      } else candidates = [];
    }

    let outstanding = want.quantity;
    for (const candidate of candidates) {
      if (outstanding <= 0) break;
      const take = Math.min(outstanding, candidate.onHand);
      if (take <= 0) continue;

      const ok = await tx.territorySampleStock.updateMany({
        where: {
          tenantId: input.tenantId,
          territoryId: input.territoryId,
          productId,
          batchId: candidate.batchId,
          onHand: { gte: take },
        },
        data: { onHand: { decrement: take } },
      });
      if (ok.count === 0) continue;

      await tx.sampleStockTxn.create({
        data: {
          tenantId: input.tenantId,
          territoryId: input.territoryId,
          productId,
          batchId: candidate.batchId,
          type: "issue",
          quantity: take,
          unitSnapshot: unitSnapshot(productUnits ?? undefined),
          visitId: input.visitId,
          holderUserId: input.actor.userId,
          actorRole: input.actor.role,
          actorIp: input.actor.ip,
          actorUserAgent: input.actor.userAgent,
        },
      });
      issued.push({ productId, batchId: candidate.batchId, quantity: take });
      outstanding -= take;
    }

    if (outstanding <= 0) continue;

    const available = want.quantity - outstanding;
    if (!input.replay) throw new InsufficientSampleStock(productId, want.quantity, available);

    // Replay: record what could not be backed, against the batch the rep named
    // or the earliest-expiring one, so the ledger still says which lot it was.
    const fallbackBatch = want.batchId ?? candidates[0]?.batchId;
    if (fallbackBatch) {
      await tx.sampleStockTxn.create({
        data: {
          tenantId: input.tenantId,
          territoryId: input.territoryId,
          productId,
          batchId: fallbackBatch,
          type: "issue",
          quantity: outstanding,
          unitSnapshot: unitSnapshot(productUnits ?? undefined),
          unbacked: true,
          visitId: input.visitId,
          holderUserId: input.actor.userId,
          note: "Issued offline; shelf did not hold these units when it synced.",
          actorRole: input.actor.role,
          actorIp: input.actor.ip,
          actorUserAgent: input.actor.userAgent,
        },
      });
      issued.push({ productId, batchId: fallbackBatch, quantity: outstanding });
    }
    shortfalls.push({ productId, requested: want.quantity, available });
  }

  // Retire the plans these units were reserved against.
  //
  // Without this the reservation outlives the handover: the units are gone from
  // `onHand` and still counted in `reserved`, so every other rep in the
  // territory sees them subtracted twice until the planned date passes.
  //
  // Matched on the batches actually issued, so an unplanned product handed over
  // at the same call retires nothing, and a plan for a *different* batch keeps
  // its hold.
  if (input.repId && input.doctorId && input.plannedDate && issued.length) {
    await tx.samplePlan.updateMany({
      where: {
        tenantId: input.tenantId,
        repId: input.repId,
        doctorId: input.doctorId,
        plannedDate: input.plannedDate,
        fulfilledAt: null,
        OR: issued.map((i) => ({ productId: i.productId, batchId: i.batchId })),
      },
      data: { fulfilledAt: new Date() },
    });
  }

  return { shortfalls, issued };
}

/* ── planning capacity ───────────────────────────────────────────────────── */

export interface PlanCapacityConflict {
  productId: string;
  batchId: string;
  /** What this save asked to hold, across every day in it. */
  requested: number;
  /** Already held by somebody — possibly this same rep, on another day. */
  reservedByOthers: number;
  onHand: number;
  /** `onHand - reservedByOthers`, floored at zero. */
  available: number;
}

/**
 * Reserve planning capacity, serialised per batch.
 *
 * Reservations were advisory: `available` subtracted everybody's plans on
 * screen, but nothing stopped two reps planning the same last unit, and nothing
 * stopped one rep planning it twice on two different days. With a dozen reps
 * working the same territory that is not a rare race — it is the normal case,
 * and the loser finds out in front of a doctor.
 *
 * Made binding here without introducing a stored counter, which the design
 * deliberately avoided: a stored `reserved` would need a timezone-aware nightly
 * sweeper to reclaim plans whose day passed, and that sweeper would have to race
 * a late-syncing offline visit. Instead the shelf row is the lock. `SELECT …
 * FOR UPDATE` on `TerritorySampleStock` serialises every planner touching that
 * batch, the reservation is recomputed *inside* the lock, and expiry stays what
 * it always was: a date filter that needs no cleanup.
 *
 * `exclude` is the rows this save is replacing — its own previous lines — so
 * re-saving an unchanged plan does not collide with itself.
 *
 * Must be called inside a transaction, or the lock is released immediately and
 * the check means nothing.
 */
export async function reservePlanCapacity(
  tx: Prisma.TransactionClient,
  input: {
    tenantId: string;
    territoryId: string;
    /** Total wanted per batch across this whole save. */
    wanted: Map<string, { productId: string; quantity: number }>;
    /** (repId, plannedDate, doctorId) triples this save replaces. */
    exclude: { repId: string; plannedDate: Date; doctorId: string }[];
  },
): Promise<PlanCapacityConflict[]> {
  const batchIds = [...input.wanted.keys()];
  if (batchIds.length === 0) return [];

  // The lock. Ordered so two concurrent saves touching the same pair of batches
  // take them in the same sequence and cannot deadlock against each other.
  const ordered = [...batchIds].sort();
  const shelf = await tx.$queryRaw<{ batchId: string; onHand: number }[]>`
    SELECT "batchId", "onHand"
    FROM "TerritorySampleStock"
    WHERE "tenantId" = ${input.tenantId}
      AND "territoryId" = ${input.territoryId}
      AND "batchId" = ANY(${ordered})
    ORDER BY "batchId"
    FOR UPDATE
  `;
  const onHandBy = new Map(shelf.map((r) => [r.batchId, Number(r.onHand)]));

  // Recomputed under the lock, so nothing can slip in between the read and the
  // write. Everything still ahead of us, not yet handed over, not on a rejected
  // plan — the same rule `shelfFor` shows on screen.
  const held = await tx.samplePlan.groupBy({
    by: ["batchId"],
    where: {
      tenantId: input.tenantId,
      territoryId: input.territoryId,
      batchId: { in: ordered },
      plannedDate: { gte: todayStart() },
      fulfilledAt: null,
      OR: [{ tourPlanId: null }, { tourPlan: { status: { not: "rejected" } } }],
      NOT: input.exclude.length
        ? {
            OR: input.exclude.map((e) => ({
              repId: e.repId,
              plannedDate: e.plannedDate,
              doctorId: e.doctorId,
            })),
          }
        : undefined,
    },
    _sum: { plannedQty: true },
  });
  const heldBy = new Map(held.map((h) => [h.batchId, h._sum.plannedQty ?? 0]));

  const conflicts: PlanCapacityConflict[] = [];
  for (const [batchId, want] of input.wanted) {
    if (want.quantity <= 0) continue;
    const onHand = onHandBy.get(batchId) ?? 0;
    const others = heldBy.get(batchId) ?? 0;
    const available = Math.max(0, onHand - others);
    if (want.quantity > available) {
      conflicts.push({
        productId: want.productId,
        batchId,
        requested: want.quantity,
        reservedByOthers: others,
        onHand,
        available,
      });
    }
  }
  return conflicts;
}

/**
 * Re-check a whole tour plan's sample lines against the shelf.
 *
 * Capacity is taken when the plan is saved, so this is a safety net rather than
 * the primary control — but the shelf can move underneath a saved plan without
 * any other rep being involved: an admin returning stock to the warehouse or
 * writing off an expired batch both lower `onHand` after the fact. Submitting a
 * plan that can no longer be filled sends a rep out expecting samples that are
 * not there.
 *
 * Reads only — no lock. The reservation it validates is already held, and a
 * refusal here costs a retry rather than a wrong answer.
 */
export async function validatePlanAgainstShelf(input: {
  tenantId: string;
  tourPlanId: string;
}): Promise<PlanCapacityConflict[]> {
  const lines = await prisma.samplePlan.groupBy({
    by: ["territoryId", "productId", "batchId"],
    where: {
      tenantId: input.tenantId,
      tourPlanId: input.tourPlanId,
      plannedDate: { gte: todayStart() },
      fulfilledAt: null,
    },
    _sum: { plannedQty: true },
  });
  if (lines.length === 0) return [];
  const floor = await prisma.$transaction(db => usableExpiryFloor(db, input.tenantId));

  const [shelf, otherHolds] = await Promise.all([
    prisma.territorySampleStock.findMany({
      where: {
        tenantId: input.tenantId,
        OR: lines.map((l) => ({ territoryId: l.territoryId, batchId: l.batchId })),
        batch: { status: "active", expiryDate: { gte: floor } },
      },
      select: { territoryId: true, batchId: true, onHand: true },
    }),
    // Everybody else's live holds on the same batches. This plan's own lines are
    // excluded, or it would be judged against itself.
    prisma.samplePlan.groupBy({
      by: ["territoryId", "batchId"],
      where: {
        tenantId: input.tenantId,
        tourPlanId: { not: input.tourPlanId },
        plannedDate: { gte: todayStart() },
        fulfilledAt: null,
        OR: [{ tourPlanId: null }, { tourPlan: { status: { not: "rejected" } } }],
      },
      _sum: { plannedQty: true },
    }),
  ]);

  const key = (t: string, b: string) => `${t}::${b}`;
  const onHandBy = new Map(shelf.map((r) => [key(r.territoryId, r.batchId), r.onHand]));
  const othersBy = new Map(
    otherHolds.map((r) => [key(r.territoryId, r.batchId), r._sum.plannedQty ?? 0]),
  );

  const conflicts: PlanCapacityConflict[] = [];
  for (const line of lines) {
    const wanted = line._sum.plannedQty ?? 0;
    if (wanted <= 0) continue;
    const k = key(line.territoryId, line.batchId);
    const onHand = onHandBy.get(k) ?? 0;
    const others = othersBy.get(k) ?? 0;
    const available = Math.max(0, onHand - others);
    if (wanted > available) {
      conflicts.push({
        productId: line.productId,
        batchId: line.batchId,
        requested: wanted,
        reservedByOthers: others,
        onHand,
        available,
      });
    }
  }
  return conflicts;
}

/* ── availability ────────────────────────────────────────────────────────── */

/** Start of today, in the same UTC frame `dcr-day.service.ts` uses. */
export function todayStart(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export interface ShelfLine extends UnitMetadata {
  productId: string;
  productName: string;
  batchId: string;
  batchNo: string;
  expiryDate: Date;
  onHand: number;
  reserved: number;
  available: number;
  status: string;
  held: boolean;
}

/**
 * What a territory has, and how much of it is already spoken for.
 *
 * `reserved` is **derived** from `SamplePlan`, never stored. A cached counter
 * would hold a reservation forever when a planned day passes with no visit, and
 * reclaiming it needs a timezone-aware nightly sweeper that must not race a
 * late-syncing offline visit. Derived, a stale plan simply stops counting at
 * midnight — no cron, no reconciliation job, nothing to get wrong.
 *
 * It is also advisory, not enforcing. Issuing contends on `onHand` alone, so a
 * rep in front of a doctor is never refused because a colleague *planned* that
 * batch for Tuesday.
 */
export async function shelfFor(input: {
  tenantId: string;
  territoryId: string;
  productId?: string;
  now?: Date;
}): Promise<ShelfLine[]> {
  const from = todayStart(input.now);
  const floor = await prisma.$transaction(db => usableExpiryFloor(db, input.tenantId, input.now));
  const [rows, plans] = await Promise.all([
    prisma.territorySampleStock.findMany({
      where: {
        tenantId: input.tenantId,
        territoryId: input.territoryId,
        ...(input.productId ? { productId: input.productId } : {}),
        batch: { stockClass: "free_sample" },
      },
      select: {
        productId: true,
        batchId: true,
        onHand: true,
        product: { select: { name: true, ...UNIT_SELECT } },
        batch: { select: { batchNo: true, expiryDate: true, status: true } },
      },
    }),
    prisma.samplePlan.groupBy({
      by: ["productId", "batchId"],
      where: {
        tenantId: input.tenantId,
        territoryId: input.territoryId,
        ...(input.productId ? { productId: input.productId } : {}),
        // Only plans still ahead of us reserve anything.
        plannedDate: { gte: from },
        // And only ones not yet handed over. An issue moves the units out of
        // `onHand`; a plan that keeps reserving them afterwards subtracts the
        // same units twice, so `available` read low by exactly the amount
        // already given out. This is the "no matching Sample exists" clause the
        // original design named and that was never implemented.
        fulfilledAt: null,
        // A rejected tour plan will not be worked, so its lines must stop
        // holding stock. Without this they kept reserving until their dates
        // rolled by, and those units were invisible to every other rep in the
        // territory the whole time.
        //
        // `tourPlanId: null` still reserves: rows written before the link
        // existed have no plan to judge, and a line that quietly stopped
        // reserving would let the same units be planned twice.
        OR: [
          { tourPlanId: null },
          { tourPlan: { status: { not: "rejected" } } },
        ],
      },
      _sum: { plannedQty: true },
    }),
  ]);

  const reservedBy = new Map(
    plans.map((p) => [`${p.productId}::${p.batchId}`, p._sum.plannedQty ?? 0]),
  );

  return rows
    .map((r) => {
      const reserved = reservedBy.get(`${r.productId}::${r.batchId}`) ?? 0;
      const held = r.batch.status !== "active" || r.batch.expiryDate < floor;
      return {
        productId: r.productId,
        productName: r.product.name,
        ...unitMetadata(r.product),
        batchId: r.batchId,
        batchNo: r.batch.batchNo,
        expiryDate: r.batch.expiryDate,
        onHand: r.onHand,
        reserved,
        status: held && r.batch.status === "active" ? "expired" : r.batch.status,
        held,
        // Never negative on screen: over-planning is a planning problem, not a
        // stock problem, and a negative "available" reads as corruption.
        available: held ? 0 : Math.max(0, r.onHand - reserved),
      };
    })
    .sort((a, b) =>
      a.productName === b.productName
        ? a.expiryDate.getTime() - b.expiryDate.getTime()
        : a.productName.localeCompare(b.productName),
    );
}

/* ── which shelf does this rep draw from ─────────────────────────────────── */

/**
 * Resolve the territory a rep is working from, for a given day and doctor.
 *
 * A rep can hold several territories, so "the rep's territory" is not a single
 * value. Resolved once and then **frozen on the row** — never re-derived, or a
 * later assignment change would silently rewrite history.
 *
 * Order, most explicit first:
 *   1. The territory the rep declared on their tour plan for that date.
 *   2. The doctor's own territory, where the rep holds it.
 *   3. The rep's primary assignment.
 *   4. Their only territory, if they have exactly one.
 *
 * Returns null when it is genuinely ambiguous — the caller must then ask,
 * rather than guess. Shelves are deliberately not pooled across a rep's
 * territories: pooling would destroy the per-territory audit that is the point
 * of holding stock per territory.
 */
export async function resolveTerritoryForRep(input: {
  tenantId: string;
  repId: string;
  date?: Date;
  doctorId?: string;
  /**
   * The other three call kinds. Samples are handed over at chemist and farm
   * calls too, and reading only the doctor meant those fell through to the
   * rep's primary territory — which is wrong the moment a rep works more than
   * one, because the stock comes off whichever shelf the visit actually
   * belongs to.
   */
  chemistId?: string;
  farmId?: string;
  stockistId?: string;
  /**
   * Whether the caller may only draw on territories they personally hold.
   *
   * True for a rep, and load-bearing there: issuing samples off a colleague's
   * shelf takes stock this rep never had.
   *
   * False for admins and managers, who are never given a
   * `RepTerritoryAssignment` at all. With it left true they resolved to
   * `null` on the first line — so an admin opening the sample planner was told
   * "you have no territory assigned" even when the doctor plainly had one.
   * They are not territory-restricted, so the answer for them is simply
   * whichever territory the day or the entity belongs to.
   */
  restrictToHeld?: boolean;
}): Promise<string | null> {
  const restrict = input.restrictToHeld ?? true;
  const held = await repTerritoryIds(input.tenantId, input.repId);
  if (restrict && held.length === 0) return null;
  const heldIds = new Set(held.map((t) => t.id));

  /** Unrestricted callers accept any territory in the tenant. */
  const allowed = (territoryId: string) => !restrict || heldIds.has(territoryId);

  if (input.date) {
    const day = todayStart(input.date);
    const next = new Date(day.getTime() + 24 * 60 * 60 * 1000);
    const planned = await prisma.tourPlanDay.findFirst({
      where: {
        tenantId: input.tenantId,
        date: { gte: day, lt: next },
        territoryId: { not: null },
        tourPlan: { repId: input.repId, status: "approved" },
      },
      select: { territoryId: true },
    });
    if (planned?.territoryId && allowed(planned.territoryId)) return planned.territoryId;
  }

  // Whichever entity the call was against. Only one of these is ever set.
  const entity = input.doctorId
    ? await prisma.doctor.findFirst({
        where: { id: input.doctorId, tenantId: input.tenantId },
        select: { territoryId: true, territory: true, city: true },
      })
    : input.chemistId
      ? await prisma.chemist.findFirst({
          where: { id: input.chemistId, tenantId: input.tenantId },
          select: { territoryId: true, territory: true, city: true },
        })
      : input.farmId
        ? await prisma.farm.findFirst({
            where: { id: input.farmId, tenantId: input.tenantId },
            select: { territoryId: true, territory: true, city: true },
          })
        : input.stockistId
          ? await prisma.stockist.findFirst({
              where: { id: input.stockistId, tenantId: input.tenantId },
              select: { territoryId: true, territory: true, city: true },
            })
          : null;

  if (entity) {
    // The reference, where the entity has one. Exact, and the only branch that
    // runs for anything created or edited since the territory master became
    // mandatory.
    //
    // Held-territory check retained deliberately: a doctor can legitimately
    // belong to a territory this rep does not work — covering for a colleague,
    // or a record filed by an admin. Drawing that call's samples off a shelf the
    // rep has no stock on would be wrong, so fall through instead.
    if (entity.territoryId && allowed(entity.territoryId)) return entity.territoryId;

    // The legacy rule, for rows the backfill could not match. Same order
    // `territoryMatchWhere` uses: the name first, city only where it is blank.
    //
    // Matched against the caller's own territories, so it only applies to a
    // restricted caller. For an unrestricted one there is nothing to match
    // against and no defensible guess — the record needs a real territory,
    // which is what the master reference is for.
    if (!entity.territoryId && restrict) {
      const byName = held.find((t) => entity.territory && t.name === entity.territory);
      if (byName) return byName.id;
      if (!entity.territory) {
        const byCity = held.find((t) => t.city === entity.city);
        if (byCity) return byCity.id;
      }
    }
  }

  const primary = held.find((t) => t.isPrimary);
  if (primary) return primary.id;

  return held.length === 1 ? held[0]!.id : null;
}

/* ── telling somebody ────────────────────────────────────────────────────── */

/**
 * Tell somebody that a replayed visit issued stock the shelf did not hold.
 *
 * Best-effort and deliberately outside the transaction: the visit is already
 * committed and a failure to notify must not roll it back. Routed by territory
 * the way DCR and tour-plan approvals are — to the rep's own manager, with null
 * left as a tenant-wide broadcast rather than dropped, since an unrouted stock
 * discrepancy must still reach somebody.
 *
 * This followed `rep.territory.managerId` until the reporting line became the
 * one hierarchy. A discrepancy is something the rep has to be asked about, so it
 * belongs with the person who manages them rather than the person who owns the
 * shelf.
 */
export async function notifySampleShortfall(input: {
  tenantId: string;
  repId: string;
  visitId: string;
  shortfalls: IssueOutcome["shortfalls"];
}): Promise<void> {
  if (input.shortfalls.length === 0) return;
  try {
    const [rep, products] = await Promise.all([
      prisma.user.findFirst({
        where: { id: input.repId, tenantId: input.tenantId },
        select: { name: true, managerId: true },
      }),
      prisma.product.findMany({
        where: { tenantId: input.tenantId, id: { in: input.shortfalls.map((s) => s.productId) } },
        select: { id: true, name: true },
      }),
    ]);
    const nameOf = new Map(products.map((p) => [p.id, p.name]));
    const detail = input.shortfalls
      .map((s) => `${nameOf.get(s.productId) ?? s.productId} (needed ${s.requested}, had ${s.available})`)
      .join(", ");

    const title = "Samples issued beyond recorded stock";
    const body = `${rep?.name ?? "A rep"} logged a visit offline that issued more samples than the ` +
      `territory shelf showed when it synced: ${detail}. The visit was recorded; the stock count needs a check.`;
    const recipients = await resolveNotificationRecipients({
      tenantId: input.tenantId, explicitUserIds: [rep?.managerId], administrators: "fallback",
    });
    for (const userId of recipients) {
      const alert = await prisma.alert.create({ data: {
        tenantId: input.tenantId, userId, type: "sample.stock_shortfall",
        severity: "warning", title, body, entityId: input.visitId,
      } });
      await createInboxNotification({
        tenantId: input.tenantId, userId, title, body, type: "sample.stock_shortfall",
        category: "inventory", severity: "warning", deepLink: "/samples",
        sourceType: "alert", sourceEntityId: input.visitId, dedupeKey: `alert:${alert.id}`,
        pushRequired: true, subjectUserId: input.repId,
        recipientBasis: rep?.managerId === userId ? "direct_manager" : "admin_resolution",
      });
    }
  } catch {
    // Notification is a courtesy on top of a committed visit, never a reason to
    // fail one.
  }
}
