import type { Prisma } from "@prisma/client";
import { allocateBatchStock, InventoryControlError, releaseBatchStock, usableExpiryFloor } from "./inventory-batches.service.js";

type Tx = Prisma.TransactionClient;
const HOLD_MS = 24 * 60 * 60 * 1000;

type ReservableOrder = {
  id: string; tenantId: string; repId: string; reservationExpiresAt?: Date | null;
  items: Array<{ id: string; productId: string; quantity: number; freeQty: number }>;
  allocations?: Array<{ id: string; lineId: string; productId: string; batchId: string; quantity: number; state: string; reservationPhase?: string; expiresAt?: Date | null }>;
};

export async function releaseDraftReservations(tx: Tx, order: ReservableOrder, actorId: string, mutationId: string, reason: string) {
  for (const row of order.allocations?.filter((a) => a.state === "reserved") ?? []) {
    await releaseBatchStock(tx, { tenantId: order.tenantId, productId: row.productId, batchId: row.batchId,
      quantity: row.quantity, actorId, referenceType: "primary_order", referenceId: order.id,
      mutationId: `${mutationId}:${row.id}`, reason });
    await tx.orderAllocation.update({ where: { id: row.id }, data: { state: "released", expiresAt: null } });
  }
}

export async function reserveDraftOrder(tx: Tx, order: ReservableOrder, actorId: string, mutationId: string) {
  const expiresAt = new Date(Date.now() + HOLD_MS);
  for (const line of order.items) {
    const quantity = line.quantity + line.freeQty;
    let result;
    try {
      result = await allocateBatchStock(tx, { tenantId: order.tenantId, productId: line.productId,
        quantity, actorId, referenceType: "primary_order", referenceId: order.id,
        mutationId: `${mutationId}:${line.id}`, stockClass: "saleable" });
    } catch (error) {
      if (error instanceof InventoryControlError && ["insufficient_usable_stock", "stock_changed", "batch_unusable"].includes(error.code)) {
        throw new InventoryControlError(409, "reservation_shortfall", "The full draft quantity cannot be reserved from usable saleable stock.", {
          lineId: line.id, productId: line.productId, requested: quantity,
          ...(error.details && typeof error.details === "object" ? error.details : {}),
        });
      }
      throw error;
    }
    for (const batch of result.allocations) await tx.orderAllocation.create({ data: {
      tenantId: order.tenantId, orderId: order.id, lineId: line.id, productId: line.productId,
      batchId: batch.batchId, quantity: batch.quantity, actorId,
      reservationPhase: "draft_hold", reservedAt: new Date(), expiresAt,
    } });
  }
  await tx.order.update({ where: { id: order.id }, data: { reservationExpiresAt: expiresAt } });
  return expiresAt;
}

export async function ensureDraftReservations(tx: Tx, order: ReservableOrder, actorId: string, mutationId: string) {
  const active = order.allocations?.filter((a) => a.state === "reserved") ?? [];
  const complete = order.items.every((line) => active.filter((row) => row.lineId === line.id)
    .reduce((sum, row) => sum + row.quantity, 0) === line.quantity + line.freeQty);
  const usableBatches = await usableReservationBatchCount(tx, order, active);
  const stillUsable = order.reservationExpiresAt && order.reservationExpiresAt > new Date()
    && complete && usableBatches === new Set(active.map((row) => row.batchId)).size;
  if (!stillUsable) {
    await releaseDraftReservations(tx, order, actorId, `${mutationId}:expired-release`, "Draft reservation expired or changed");
    await reserveDraftOrder(tx, { ...order, allocations: [] }, actorId, `${mutationId}:refresh`);
  }
  await tx.orderAllocation.updateMany({ where: { orderId: order.id, state: "reserved" }, data: { reservationPhase: "approval_hold", expiresAt: null } });
  await tx.order.update({ where: { id: order.id }, data: { reservationExpiresAt: null } });
}

export async function refreshDraftReservations(tx: Tx, order: ReservableOrder, actorId: string, mutationId: string) {
  const active = order.allocations?.filter((a) => a.state === "reserved") ?? [];
  const complete = order.items.every((line) => active.filter((row) => row.lineId === line.id)
    .reduce((sum, row) => sum + row.quantity, 0) === line.quantity + line.freeQty);
  const usableBatches = await usableReservationBatchCount(tx, order, active);
  const expiresAt = new Date(Date.now() + HOLD_MS);
  if (order.reservationExpiresAt && order.reservationExpiresAt > new Date() && complete
      && usableBatches === new Set(active.map((row) => row.batchId)).size) {
    await tx.orderAllocation.updateMany({ where: { orderId: order.id, state: "reserved", reservationPhase: "draft_hold" }, data: { expiresAt } });
    await tx.order.update({ where: { id: order.id }, data: { reservationExpiresAt: expiresAt } });
    return expiresAt;
  }
  await releaseDraftReservations(tx, order, actorId, `${mutationId}:release`, "Draft reservation refreshed");
  return reserveDraftOrder(tx, { ...order, allocations: [] }, actorId, `${mutationId}:reserve`);
}

async function usableReservationBatchCount(tx: Tx, order: ReservableOrder, active: NonNullable<ReservableOrder["allocations"]>) {
  const batchIds = [...new Set(active.map((row) => row.batchId))];
  if (!batchIds.length) return 0;
  return tx.productBatch.count({ where: {
    tenantId: order.tenantId,
    id: { in: batchIds },
    status: "active",
    stockClass: "saleable",
    expiryDate: { gte: await usableExpiryFloor(tx, order.tenantId) },
  } });
}

export async function releaseExpiredDraftReservations(limit = 100) {
  const { prisma } = await import("../db.js");
  const rows = await prisma.order.findMany({ where: { status: "draft", reservationExpiresAt: { lte: new Date() } },
    include: { items: true, allocations: true }, take: limit, orderBy: { reservationExpiresAt: "asc" } });
  for (const order of rows) await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${order.tenantId}:${order.id}`}))`;
    const current = await tx.order.findUnique({ where: { id: order.id }, include: { items: true, allocations: true } });
    if (!current || current.status !== "draft" || !current.reservationExpiresAt || current.reservationExpiresAt > new Date()) return;
    await releaseDraftReservations(tx, current, current.repId, `expiry:${current.reservationExpiresAt.toISOString()}`, "Draft hold expired after 24 hours");
    await tx.order.update({ where: { id: current.id }, data: { reservationExpiresAt: null } });
    const dedupeKey = `primary-order-draft-hold-expired:${current.id}:${current.reservationExpiresAt.toISOString()}`;
    await tx.notification.upsert({
      where: { tenantId_userId_dedupeKey: { tenantId: current.tenantId, userId: current.repId, dedupeKey } },
      create: {
        tenantId: current.tenantId,
        userId: current.repId,
        type: "primary_order_draft_hold_expired",
        category: "orders",
        severity: "warning",
        title: "Draft order stock hold expired",
        body: "Reserved stock was released after 24 hours. Open the draft to reserve the currently available batches again.",
        deepLink: `/orders?order=${current.id}`,
        sourceType: "primary_order",
        sourceEntityId: current.id,
        subjectUserId: current.repId,
        recipientBasis: "self",
        dedupeKey,
        pushRequired: true,
        pushStatus: "pending",
      },
      update: {},
    });
  });
  return rows.length;
}
