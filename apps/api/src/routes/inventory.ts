import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { UNIT_SELECT, unitMetadata, assertUnitVersion } from '../services/product-units.js';
import { prisma } from "../db.js";
import { randomUUID } from "node:crypto";
import { permissionForUser } from "./rbac.js";
import {
  adjustBatchStock, allocateBatchStock, InventoryControlError, receiveBatch,
  usableExpiryFloor,
} from "../services/inventory-batches.service.js";
import { InventoryStockClass } from "@prisma/client";

const ReceiveCompanyBody = z.object({
  unitVersion: z.number().int().nonnegative().optional(),
  quantityUnit: z.string().trim().min(1).max(60).optional(),
  productId:        z.string(),
  batchNo:          z.string().min(1).max(40),
  expiryDate:       z.string().transform(s => new Date(s)),
  quantity:         z.number().int().min(1),
  manufacturedDate: z.string().optional().transform(s => (s ? new Date(s) : undefined)),
  notes:            z.string().optional(),
  stockClass:       z.nativeEnum(InventoryStockClass).default(InventoryStockClass.saleable),
  receiptReference: z.string().trim().min(1).max(100),
  supplier:         z.string().trim().max(160).optional(),
  mutationId:       z.string().min(8).max(150).optional(),
});

const ReceiveStockQuery = z.object({
  unitVersion: z.number().int().nonnegative().optional(),
  stockistId: z.string(),
  productId:  z.string(),
  batchId:    z.string().optional(),
  quantity:   z.number().int().min(1),
  mutationId: z.string().min(8).max(150).optional(),
  overrideFefo: z.boolean().optional(),
  overrideReason: z.string().trim().max(500).optional(),
});

const UpdateChemistInvBody = z.object({
  unitVersion: z.number().int().nonnegative().optional(),
  quantity: z.number().int().min(0),
  note:     z.string().optional(),
});

const AdjustStockBody = z.object({
  unitVersion: z.number().int().nonnegative().optional(),
  productId: z.string(),
  batchId:   z.string(),
  delta:     z.number().int().refine(d => d !== 0, "Delta must be non-zero"),
  reason:    z.string().min(1).max(200),
  mutationId: z.string().min(8).max(150).optional(),
});

const ExpiryQuery = z.object({
  days: z.coerce.number().int().min(1).default(90),
});

const GapQuery = z.object({
  territory: z.string().optional(),
  month:     z.string().regex(/^\d{4}-\d{2}$/).optional(),
});

export const inventoryRoutes: FastifyPluginAsync = async (app) => {
  /* ------------------------------------------------------------------ */
  /*  Company stock — products + batch breakdown                          */
  /* ------------------------------------------------------------------ */
  app.get("/company", { preHandler: app.authenticate }, async (req, reply) => {
    const { tenantId } = req.user;
    const floor = await prisma.$transaction(db => usableExpiryFloor(db, tenantId));
    const products = await prisma.product.findMany({
      where: { tenantId },
      orderBy: { name: "asc" },
      include: {
        productBatches: {
          where: { stockClass: "saleable" },
          orderBy: [{ expiryDate: "asc" }, { firstReceivedAt: "asc" }, { batchNo: "asc" }],
          select: { id: true, batchNo: true, quantity: true, availableQty: true, expiryDate: true, status: true, stockClass: true, firstReceivedAt: true },
        },
      },
    });
    const batchIds = products.flatMap(product => product.productBatches.map(batch => batch.id));
    const [orderReservations, requestReservations, movementTotals] = await Promise.all([
      batchIds.length ? prisma.orderAllocation.groupBy({ by: ["batchId"], where: { tenantId, batchId: { in: batchIds }, state: "reserved" }, _sum: { quantity: true } }) : [],
      batchIds.length ? prisma.stockRequestMovement.groupBy({ by: ["batchId"], where: { tenantId, batchId: { in: batchIds }, state: "reserved" }, _sum: { quantity: true } }) : [],
      prisma.inventoryBatchMovement.groupBy({ by: ["productId", "type"], where: { tenantId, type: { in: ["transfer_out", "dispatch", "write_off", "supplier_return", "destroyed"] } }, _sum: { quantityDelta: true } }),
    ]);
    const reserved = new Map<string, number>();
    for (const row of [...orderReservations, ...requestReservations]) reserved.set(row.batchId, (reserved.get(row.batchId) ?? 0) + (row._sum.quantity ?? 0));

    return {
      items: products.map(p => {
        const usableBatches = p.productBatches.filter(batch => batch.status === "active" && batch.expiryDate >= floor);
        const productReserved = p.productBatches.reduce((sum, batch) => sum + (reserved.get(batch.id) ?? 0), 0);
        const held = p.productBatches.filter(batch => batch.status === "quarantine" || batch.status === "recalled").reduce((sum, batch) => sum + batch.availableQty, 0);
        const expired = p.productBatches.filter(batch => batch.status === "expired" || batch.expiryDate < floor).reduce((sum, batch) => sum + batch.availableQty, 0);
        const totals = Object.fromEntries(movementTotals.filter(row => row.productId === p.id).map(row => [row.type, Math.abs(row._sum.quantityDelta ?? 0)]));
        return ({
        ...unitMetadata(p),
        id: p.id,
        name: p.name,
        category: p.category,
        stock: usableBatches.reduce((sum, batch) => sum + batch.availableQty, 0),
        recordedStock: p.stock,
        physicalOnHand: p.productBatches.reduce((sum, batch) => sum + batch.availableQty + (reserved.get(batch.id) ?? 0), 0),
        reservedQty: productReserved,
        quarantinedOrRecalledQty: held,
        expiredAwaitingDispositionQty: expired,
        movementTotals: totals,
        reorderThreshold: p.reorderThreshold,
        mrp: Number(p.mrp),
        pts: p.pts != null ? Number(p.pts) : null,
        ptr: p.ptr != null ? Number(p.ptr) : null,
        hsnCode: p.hsnCode,
        gstPercent: p.gstPercent != null ? Number(p.gstPercent) : null,
        packSize: p.packSize,
        batches: p.productBatches.map((b) => ({
          id: b.id,
          batchNo: b.batchNo,
          receivedQty: b.quantity,
          availableQty: b.availableQty,
          reservedQty: reserved.get(b.id) ?? 0,
          physicalOnHand: b.availableQty + (reserved.get(b.id) ?? 0),
          usableAvailable: b.status === "active" && b.expiryDate >= floor ? b.availableQty : 0,
          heldQty: b.status === "active" && b.expiryDate >= floor ? 0 : b.availableQty,
          expiryDate: b.expiryDate,
          status: b.status,
          stockClass: b.stockClass,
          fefoPosition: usableBatches.findIndex(candidate => candidate.id === b.id) + 1 || null,
          useFirst: usableBatches[0]?.id === b.id,
          daysLeft: Math.round((b.expiryDate.getTime() - floor.getTime()) / 86_400_000),
        })),
      }); }),
    };
  });

  /* ------------------------------------------------------------------ */
  /*  Company GRN — add stock to company inventory                       */
  /* ------------------------------------------------------------------ */
  app.post("/company/receive", { preHandler: app.requireRoleOrCustody(["admin", "super_admin"]) }, async (req, reply) => {
    const parsed = ReceiveCompanyBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const { tenantId } = req.user;
    const { productId, batchNo, expiryDate, quantity, manufacturedDate, stockClass, receiptReference, supplier } = parsed.data;

    const product = await prisma.product.findFirst({ where: { id: productId, tenantId } });
    if (!product) return reply.code(404).send({ error: "Product not found" });

    let batch;
    try {
      batch = await prisma.$transaction(db => receiveBatch(db, {
        tenantId, productId, batchNo, expiryDate, manufacturedDate, quantity,
        unitVersion:parsed.data.unitVersion, quantityUnit:parsed.data.quantityUnit,
        actorId: req.user.sub, reason: parsed.data.notes, referenceType: "grn",
        referenceId: receiptReference, stockClass, receiptReference, supplier, receiptNotes: parsed.data.notes,
        idempotencyKey: `grn:${parsed.data.mutationId ?? randomUUID()}`,
      }));
    } catch (error) {
      if (error instanceof InventoryControlError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, details: error.details });
      throw error;
    }

    const updated = await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { name: true, stock: true } });

    return {
      ok: true,
      product: { name: updated.name, stock: updated.stock },
      batch: { id: batch.id, batchNo: batch.batchNo, availableQty: batch.availableQty },
    };
  });

  /* ------------------------------------------------------------------ */
  /*  Company stock adjustment (signed delta, admin only)               */
  /* ------------------------------------------------------------------ */
  app.post("/company/adjust", { preHandler: app.requireRoleOrCustody(["admin", "super_admin"]) }, async (req, reply) => {
    const parsed = AdjustStockBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const { tenantId } = req.user;
    const { productId, batchId, delta, reason } = parsed.data;

    const product = await prisma.product.findFirst({ where: { id: productId, tenantId } });
    if (!product) return reply.code(404).send({ error: "Product not found" });
    assertUnitVersion(parsed.data, product);
    const batch = await prisma.productBatch.findFirst({ where: { id: batchId, tenantId, productId, stockClass: "saleable" }, select: { id: true } });
    if (!batch) return reply.code(404).send({ error: "batch_not_found", message: "Select a saleable batch belonging to this product." });
    try {
      await prisma.$transaction(db => adjustBatchStock(db, {
        tenantId, productId, batchId, delta, actorId: req.user.sub, reason,
        mutationId: parsed.data.mutationId ?? randomUUID(),
      }));
    } catch (error) {
      if (error instanceof InventoryControlError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, details: error.details });
      throw error;
    }
    const updated = await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { name: true, stock: true } });

    return { ok: true, product: { name: updated.name, stock: updated.stock }, adjustment: delta, reason };
  });

  /* ------------------------------------------------------------------ */
  /*  Stockist inventory — aggregated across all stockists               */
  /* ------------------------------------------------------------------ */
  app.get("/stockist", { preHandler: app.authenticate }, async (req, reply) => {
    const { tenantId } = req.user;
    const { stockistId, productId, q } = req.query as Record<string, string | undefined>;

    const where: Record<string, unknown> = { tenantId };
    if (stockistId) where.stockistId = stockistId;
    if (productId)  where.productId  = productId;

    const items = await prisma.stockistInventory.findMany({
      where,
      orderBy: [{ stockist: { name: "asc" } }, { product: { name: "asc" } }],
      include: {
        stockist: { select: { id: true, name: true, city: true } },
        product:  { select: { id: true, name: true, category: true, ...UNIT_SELECT } },
        batch:    { select: { id: true, batchNo: true, expiryDate: true } },
      },
    });

    const filtered = q
      ? items.filter(i =>
          i.stockist.name.toLowerCase().includes(q.toLowerCase()) ||
          i.product.name.toLowerCase().includes(q.toLowerCase()),
        )
      : items;

    return {
      items: filtered.map(i => ({
        id: i.id,
        stockistId: i.stockistId,
        stockistName: i.stockist.name,
        stockistCity: i.stockist.city,
        productId: i.productId,
        productName: i.product.name,
        ...unitMetadata(i.product),
        productCategory: i.product.category,
        batchId: i.batchId,
        batchNo: i.batch?.batchNo ?? null,
        batchExpiry: i.batch?.expiryDate ?? null,
        quantity: i.quantity,
        updatedAt: i.updatedAt,
      })),
    };
  });

  app.get("/stockist/:stockistId", { preHandler: app.authenticate }, async (req, reply) => {
    const { stockistId } = req.params as { stockistId: string };
    const { tenantId } = req.user;

    const [stockist, items] = await Promise.all([
      prisma.stockist.findFirst({ where: { id: stockistId, tenantId }, select: { id: true, name: true, city: true, creditLimit: true, outstandingBalance: true } }),
      prisma.stockistInventory.findMany({
        where: { tenantId, stockistId },
        include: {
          product: { select: { id: true, name: true, category: true, ptr: true, ...UNIT_SELECT } },
          batch:   { select: { id: true, batchNo: true, expiryDate: true, status: true } },
        },
      }),
    ]);
    if (!stockist) return reply.code(404).send({ error: "Not found" });

    return {
      stockist: {
        ...stockist,
        creditLimit: stockist.creditLimit != null ? Number(stockist.creditLimit) : null,
        outstandingBalance: Number(stockist.outstandingBalance),
      },
      inventory: items.map(i => ({
        id: i.id,
        productId: i.productId,
        productName: i.product.name,
        ...unitMetadata(i.product),
        category: i.product.category,
        ptr: i.product.ptr != null ? Number(i.product.ptr) : null,
        batchId: i.batchId,
        batchNo: i.batch?.batchNo ?? null,
        batchExpiry: i.batch?.expiryDate ?? null,
        batchStatus: i.batch?.status ?? null,
        quantity: i.quantity,
        updatedAt: i.updatedAt,
      })),
    };
  });

  /* Receive stock from company → stockist */
  app.post("/stockist/receive", { preHandler: app.requireRoleOrCustody(["admin", "super_admin", "manager"]) }, async (req, reply) => {
    const parsed = ReceiveStockQuery.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const { tenantId } = req.user;
    const { stockistId, productId, batchId, quantity } = parsed.data;

    const [stockist, product, batch] = await Promise.all([
      prisma.stockist.findFirst({ where: { id: stockistId, tenantId } }),
      prisma.product.findFirst({ where: { id: productId, tenantId } }),
      batchId ? prisma.productBatch.findFirst({ where: { id: batchId, tenantId, productId, stockClass: "saleable" } }) : Promise.resolve(null),
    ]);
    if (!stockist) return reply.code(404).send({ error: "Stockist not found" });
    if (!product)  return reply.code(404).send({ error: "Product not found" });
    assertUnitVersion(parsed.data, product);
    if (batchId && !batch) return reply.code(404).send({ error: "Batch not found" });

    // The sufficiency test belongs inside the UPDATE, not in front of it.
    //
    // This read `batch.availableQty` above, compared it in JS, and then ran an
    // unguarded `decrement` — so two dispatches of the same batch both passed
    // the check and both wrote, driving `availableQty` negative. The `gte`
    // predicate makes the database refuse the second one by matching no rows,
    // which is the idiom `doctor-inventory.ts:92` and `orders.ts:249` use.
    //
    // An interactive transaction rather than the array form, because the
    // outcome of the first write now decides whether the rest should happen.
    const overrideAuthorized = await permissionForUser(req.user, "batches") === "full";
    const mutationId = parsed.data.mutationId ?? randomUUID();
    const priorTransfer = await prisma.inventoryBatchMovement.findFirst({ where: {
      tenantId, referenceType: "direct_stockist_transfer", referenceId: stockistId,
      idempotencyKey: { startsWith: `direct_stockist_transfer:${stockistId}:${mutationId}:reserve:` },
    } });
    if (priorTransfer) return { ok: true, quantity, allocationMode: "replayed", allocations: [] };
    let allocation;
    try {
      allocation = await prisma.$transaction(async tx => {
        const result = await allocateBatchStock(tx, {
          tenantId, productId, quantity, actorId: req.user.sub,
          referenceType: "direct_stockist_transfer", referenceId: stockistId,
          mutationId, requestedBatchId: batchId,
          override: parsed.data.overrideFefo, overrideReason: parsed.data.overrideReason,
          overrideAuthorized, movementType: "dispatch",
        });
        for (const row of result.allocations) await tx.stockistInventory.upsert({
          where: { stockistId_productId_batchId: { stockistId, productId, batchId: row.batchId } },
          create: { tenantId, stockistId, productId, batchId: row.batchId, quantity: row.quantity },
          update: { quantity: { increment: row.quantity } },
        });
        return result;
      });
    } catch (error) {
      if (error instanceof InventoryControlError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, details: error.details });
      throw error;
    }

    if (!allocation) {
      if (!batchId) return reply.code(422).send({ error: "Insufficient usable stock", available: 0 });
      // Re-read for the message only once the guard has already refused —
      // reading it to decide would be the race this replaced.
      const now = await prisma.productBatch.findFirst({
        where: { id: batchId, tenantId },
        select: { availableQty: true },
      });
      return reply.code(422).send({ error: "Insufficient batch stock", available: now?.availableQty ?? 0 });
    }

    return { ok: true, quantity, allocationMode: allocation.mode, allocations: allocation.allocations };
  });

  /* ------------------------------------------------------------------ */
  /*  Chemist inventory                                                   */
  /* ------------------------------------------------------------------ */
  app.get("/chemist", { preHandler: app.authenticate }, async (req, reply) => {
    const { tenantId } = req.user;
    const { chemistId, repId, productId } = req.query as Record<string, string | undefined>;

    const where: Record<string, unknown> = { tenantId };
    if (chemistId) where.chemistId = chemistId;
    if (repId)     where.repId     = repId;
    if (productId) where.productId = productId;

    const items = await prisma.chemistInventory.findMany({
      where,
      include: {
        chemist: { select: { id: true, name: true, city: true } },
        product: { select: { id: true, name: true, category: true, ...UNIT_SELECT } },
      },
    });

    return {
      items: items.map(i => ({
        id: i.id,
        chemistId: i.chemistId,
        chemistName: i.chemist.name,
        chemistCity: i.chemist.city,
        productId: i.productId,
        productName: i.product.name,
        ...unitMetadata(i.product),
        category: i.product.category,
        quantity: i.quantity,
        note: i.note,
        repId: i.repId,
        updatedAt: i.updatedAt,
      })),
    };
  });

  app.get("/chemist/:chemistId", { preHandler: app.authenticate }, async (req, reply) => {
    const { chemistId } = req.params as { chemistId: string };
    const { tenantId } = req.user;

    const [chemist, items] = await Promise.all([
      prisma.chemist.findFirst({ where: { id: chemistId, tenantId }, select: { id: true, name: true, city: true, tier: true } }),
      prisma.chemistInventory.findMany({
        where: { tenantId, chemistId },
        include: { product: { select: { id: true, name: true, category: true, ptr: true, ...UNIT_SELECT } } },
      }),
    ]);
    if (!chemist) return reply.code(404).send({ error: "Not found" });

    return {
      chemist,
      inventory: items.map(i => ({
        id: i.id,
        productId: i.productId,
        productName: i.product.name,
        ...unitMetadata(i.product),
        category: i.product.category,
        ptr: i.product.ptr != null ? Number(i.product.ptr) : null,
        quantity: i.quantity,
        note: i.note,
        repId: i.repId,
        updatedAt: i.updatedAt,
      })),
    };
  });

  app.patch("/chemist/:chemistId/product/:productId", { preHandler: app.authenticate }, async (req, reply) => {
    const { chemistId, productId } = req.params as { chemistId: string; productId: string };
    const parsed = UpdateChemistInvBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const { tenantId } = req.user;

    const [chemist, product] = await Promise.all([
      prisma.chemist.findFirst({ where: { id: chemistId, tenantId } }),
      prisma.product.findFirst({ where: { id: productId, tenantId } }),
    ]);
    if (!chemist) return reply.code(404).send({ error: "Chemist not found" });
    if (!product) return reply.code(404).send({ error: "Product not found" });
    assertUnitVersion(parsed.data, product);

    const inv = await prisma.chemistInventory.upsert({
      where: { chemistId_productId: { chemistId, productId } },
      create: { tenantId, chemistId, productId, repId: req.user.sub, quantity: parsed.data.quantity, note: parsed.data.note },
      update: { quantity: parsed.data.quantity, repId: req.user.sub, note: parsed.data.note },
    });

    return { id: inv.id, chemistId, productId, quantity: inv.quantity, note: inv.note, updatedAt: inv.updatedAt };
  });

  /* ------------------------------------------------------------------ */
  /*  Expiry tracker                                                      */
  /* ------------------------------------------------------------------ */
  app.get("/expiry", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ExpiryQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const { tenantId } = req.user;
    const { days } = parsed.data;
    const floor = await prisma.$transaction(db => usableExpiryFloor(db, tenantId));
    const cutoff = new Date(floor.getTime() + days * 86_400_000);

    const batches = await prisma.productBatch.findMany({
      where: { tenantId, expiryDate: { lte: cutoff }, status: { in: ["active", "expired", "quarantine", "recalled"] }, availableQty: { gt: 0 } },
      orderBy: { expiryDate: "asc" },
      include: { product: { select: { name: true, category: true, ...UNIT_SELECT } } },
    });

    return {
      items: batches.map(b => {
        const daysLeft = Math.round((b.expiryDate.getTime() - floor.getTime()) / 86_400_000);
        const severity = daysLeft < 0 || b.status !== "active" ? "critical" : daysLeft <= 30 ? "critical" : daysLeft <= 90 ? "warning" : "info";
        return {
          id: b.id,
          batchNo: b.batchNo,
          productId: b.productId,
          productName: b.product.name,
          ...unitMetadata(b.product),
          productCategory: b.product.category,
          stockClass: b.stockClass,
          expiryDate: b.expiryDate,
          daysLeft,
          severity,
          availableQty: b.availableQty,
          status: b.status === "active" && b.expiryDate < floor ? "expired" : b.status,
        };
      }),
    };
  });

  /* ------------------------------------------------------------------ */
  /*  Primary-Secondary Gap analytics (current month)                    */
  /* ------------------------------------------------------------------ */
  app.get("/gap", { preHandler: app.requireRole(["admin", "super_admin", "manager"]) }, async (req, reply) => {
    const parsed = GapQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const { tenantId } = req.user;
    const { month } = parsed.data;
    let monthStart: Date, monthEnd: Date;
    if (month) {
      const [rawYear, rawMonth] = month.split("-").map(Number);
      const now = new Date();
      const y = typeof rawYear === "number" && Number.isFinite(rawYear) ? rawYear : now.getFullYear();
      const m = typeof rawMonth === "number" && Number.isFinite(rawMonth) ? rawMonth : now.getMonth() + 1;
      monthStart = new Date(y, m - 1, 1);
      monthEnd   = new Date(y, m, 0, 23, 59, 59);
    } else {
      const now = new Date();
      monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
      monthEnd   = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);
    }

    // Primary sales MTD — sum of order items × unitPrice × (1 - discount/100), delivered orders
    const primaryItems = await prisma.orderItem.findMany({
      where: {
        order: {
          tenantId,
          status: { in: ["delivered", "dispatched"] },
          orderDate: { gte: monthStart, lte: monthEnd },
        },
      },
      include: { product: { select: { id: true, name: true, category: true } } },
    });

    // Secondary sales MTD — sum of secondary order items × ptr × (1 - (discount + schemeDiscount) / 100)
    const secondaryItems = await prisma.secondaryOrderItem.findMany({
      where: {
        order: {
          tenantId,
          status: { in: ["delivered", "dispatched", "invoiced"] },
          orderDate: { gte: monthStart, lte: monthEnd },
        },
      },
      include: { product: { select: { id: true, name: true, category: true } } },
    });

    // Aggregate by product
    const primaryByProduct = new Map<string, { name: string; category: string | null; value: number }>();
    for (const item of primaryItems) {
      const pid  = item.productId;
      const val  = item.quantity * Number(item.unitPrice) * (1 - Number(item.discount) / 100);
      const prev = primaryByProduct.get(pid);
      if (prev) prev.value += val;
      else primaryByProduct.set(pid, { name: item.product.name, category: item.product.category, value: val });
    }

    const secondaryByProduct = new Map<string, number>();
    for (const item of secondaryItems) {
      const pid = item.productId;
      const val = item.quantity * Number(item.ptr) * (1 - (Number(item.discount) + Number(item.schemeDiscount)) / 100);
      secondaryByProduct.set(pid, (secondaryByProduct.get(pid) ?? 0) + val);
    }

    // Union of all product ids seen
    const allPids = new Set([...primaryByProduct.keys(), ...secondaryByProduct.keys()]);
    const gapItems = [...allPids].map(pid => {
      const primary   = primaryByProduct.get(pid);
      const secValue  = secondaryByProduct.get(pid) ?? 0;
      const priValue  = primary?.value ?? 0;
      const gap       = priValue - secValue;
      const trend     = gap > priValue * 0.15 ? "loading" : gap < -(priValue * 0.1) ? "stockout_risk" : "balanced";
      return {
        productId:      pid,
        productName:    primary?.name ?? "Unknown",
        category:       primary?.category ?? null,
        primarySales:   Math.round(priValue * 100) / 100,
        secondarySales: Math.round(secValue * 100) / 100,
        gap:            Math.round(gap * 100) / 100,
        trend,
      };
    }).sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap));

    return { month: monthStart.toISOString().slice(0, 7), items: gapItems };
  });
};
