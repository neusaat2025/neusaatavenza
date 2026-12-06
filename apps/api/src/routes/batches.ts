import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { BatchStatus, InventoryStockClass } from "@prisma/client";
import {
  adjustBatchStock, allocateBatchStock, changeBatchStatus, InventoryControlError, normalizeBatchNo,
  receiveBatch, recordBatchMovement, recomputeProductStock, releaseBatchStock, usableExpiryFloor,
} from "../services/inventory-batches.service.js";
import { notifyInventoryResolution } from "../services/inventory-notifications.service.js";
import { enqueueAudit } from "../queues.js";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { batchReceiptWorkbook } from "../services/inventory-workbooks.service.js";
import { UNIT_SELECT, unitMetadata, assertUnitVersion, canonicalUnit, type UnitMetadata } from '../services/product-units.js';

const CreateBatch = z.object({
  unitVersion: z.number().int().nonnegative().optional(),
  quantityUnit: z.string().trim().min(1).max(60).optional(),
  productId:        z.string(),
  batchNo:          z.string().min(1),
  manufacturedDate: z.coerce.date().optional(),
  expiryDate:       z.coerce.date(),
  quantity:         z.number().int().min(1),
  availableQty:     z.number().int().min(0).optional(),
  status:           z.nativeEnum(BatchStatus).default(BatchStatus.active),
  mutationId:       z.string().min(8).max(150).optional(),
  stockClass:       z.nativeEnum(InventoryStockClass).default(InventoryStockClass.saleable),
  receiptReference: z.string().trim().min(1).max(100),
  supplier:         z.string().trim().max(160).optional(),
  receiptNotes:     z.string().trim().max(500).optional(),
});

const UpdateBatch = z.object({
  status:       z.nativeEnum(BatchStatus).optional(),
  reason:       z.string().trim().min(3),
  mutationId:   z.string().min(8).max(150),
});

const AdjustBatch = z.object({
  delta: z.number().int().refine(value => value !== 0, "Adjustment must be non-zero"),
  reason: z.string().trim().min(3).max(500),
  mutationId: z.string().min(8).max(150),
});

const BulkBatchRow = z.object({
  unitVersion: z.number().int().nonnegative().optional(),
  quantityUnit: z.string().trim().min(1).max(60).optional(),
  productId:        z.string().trim().min(1).optional(),
  productName:      z.string().trim().min(1).optional(),
  batchNo:          z.string().min(1),
  expiryDate:       z.string().min(1),
  quantity:         z.coerce.number().int().min(1),
  manufacturedDate: z.string().optional(),
  availableQty:     z.coerce.number().int().min(0).optional(),
  status:           z.nativeEnum(BatchStatus).default(BatchStatus.active),
  stockClass:       z.nativeEnum(InventoryStockClass).default(InventoryStockClass.saleable),
  receiptReference: z.string().trim().min(1).max(100),
  supplier:         z.string().trim().max(160).optional(),
  receiptNotes:     z.string().trim().max(500).optional(),
}).refine(row => Boolean(row.productId || row.productName), {
  message: "Select a product from the current Batch Receipt template.",
  path: ["productId"],
});

const BulkBatchBody = z.object({
  rows: z.array(BulkBatchRow).min(1).max(500),
  /** The Samples page's sample-receipt upload: every row becomes free_sample. */
  sampleOnly: z.boolean().optional(),
});

/** The sample-receipt template hides the class column; the server decides it. */
const withForcedClass = <T extends { rows: ParsedBulkBatchRow[]; sampleOnly?: boolean }>(body: T): ParsedBulkBatchRow[] =>
  body.sampleOnly ? body.rows.map(row => ({ ...row, stockClass: InventoryStockClass.free_sample })) : body.rows;
const BulkBatchCommitBody = BulkBatchBody.extend({ token: z.string().min(20) });
type ParsedBulkBatchRow = z.infer<typeof BulkBatchRow>;
const bulkRowsHash = (rows: unknown[]) => createHash("sha256").update(JSON.stringify(rows)).digest("hex");

export function resolveBatchBulkProduct(
  products: Array<{ id: string; name: string }>,
  row: { productId?: string; productName?: string },
): { product?: { id: string; name: string }; error?: string } {
  if (row.productId) {
    const product = products.find(item => item.id === row.productId);
    return product
      ? { product }
      : { error: "Product ID was not found in this tenant. Download a fresh template and select the product again." };
  }
  const key = row.productName?.trim().toLocaleLowerCase();
  const matches = key ? products.filter(item => item.name.trim().toLocaleLowerCase() === key) : [];
  if (matches.length > 1) return { error: "More than one Product Master item has this name. Download the V3 template and select the product entry containing its ID." };
  if (matches.length === 1) return { product: matches[0] };
  return { error: "Product was not found in this tenant." };
}

async function validateBatchBulk(db: Prisma.TransactionClient | typeof prisma, tenantId: string, rows: ParsedBulkBatchRow[]) {
  const products = await db.product.findMany({ where: { tenantId }, select: { id: true, name: true, sampleEnabled: true, ...UNIT_SELECT } });
  const custom = rows.some(row => row.quantityUnit !== undefined) ? await db.productUnitEntry.findMany({ where: { tenantId } }) : [];
  const floor = await usableExpiryFloor(db as Prisma.TransactionClient, tenantId);
  const errors: Array<{ row: number; batchNo: string; productName: string; error: string }> = [];
  const valid: Array<{ row: number; data: ParsedBulkBatchRow; productId: string; productName: string; batchNo: string }> = [];
  const seen = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const resolved = resolveBatchBulkProduct(products, row);
    const product = resolved.product;
    const displayProduct = product?.name ?? row.productName ?? row.productId ?? "Unknown product";
    const batchNo = normalizeBatchNo(row.batchNo);
    const rowNumber = index + 2;
    if (!product) { errors.push({ row: rowNumber, batchNo, productName: displayProduct, error: resolved.error ?? "Product was not found in this tenant." }); continue; }
    try {
      const definition = products.find(item => item.id === product.id)!;
      assertUnitVersion(row,definition);
      if (row.quantityUnit !== undefined && canonicalUnit(row.quantityUnit,false,custom) !== (definition.quantityUnit ?? 'unit')) throw new Error('Unit must match the selected product. No conversion is performed.');
    } catch (error) {
      errors.push({row:rowNumber,batchNo,productName:displayProduct,error:(error as Error).message}); continue;
    }
    if (row.stockClass === InventoryStockClass.free_sample && !products.find(p => p.id === product.id)?.sampleEnabled) {
      errors.push({ row: rowNumber, batchNo, productName: product.name, error: "This product is not set up as a sample. Mark it \"Available as sample\" first." });
      continue;
    }
    const key = `${product.id}:${row.stockClass}:${batchNo}`;
    if (seen.has(key)) { errors.push({ row: rowNumber, batchNo, productName: product.name, error: "The same product, stock class and batch appears more than once." }); continue; }
    seen.add(key);
    const expiryDate = new Date(`${row.expiryDate.slice(0, 10)}T00:00:00.000Z`);
    const manufacturedDate = row.manufacturedDate ? new Date(`${row.manufacturedDate.slice(0, 10)}T00:00:00.000Z`) : null;
    if (Number.isNaN(expiryDate.getTime())) { errors.push({ row: rowNumber, batchNo, productName: product.name, error: "Expiry date must be YYYY-MM-DD." }); continue; }
    if (expiryDate < floor) { errors.push({ row: rowNumber, batchNo, productName: product.name, error: "Expired stock cannot be received as active inventory." }); continue; }
    if (manufacturedDate && (Number.isNaN(manufacturedDate.getTime()) || manufacturedDate > expiryDate)) { errors.push({ row: rowNumber, batchNo, productName: product.name, error: "Manufacturing date is invalid or after expiry." }); continue; }
    const existing = await db.productBatch.findFirst({ where: { tenantId, productId: product.id, stockClass: row.stockClass, batchNo: { equals: batchNo, mode: "insensitive" } } });
    if (existing && (existing.expiryDate.toISOString().slice(0, 10) !== row.expiryDate.slice(0, 10)
      || (existing.manufacturedDate?.toISOString().slice(0, 10) ?? null) !== (row.manufacturedDate?.slice(0, 10) ?? null))) {
      errors.push({ row: rowNumber, batchNo, productName: product.name, error: "This existing batch has different manufacturing or expiry details." });
      continue;
    }
    valid.push({ row: rowNumber, data: row, productId: product.id, productName: product.name, batchNo });
  }
  return { valid, errors };
}

async function commitBatchBulk(db: Prisma.TransactionClient, tenantId: string, actorId: string, rows: ParsedBulkBatchRow[]) {
  const checked = await validateBatchBulk(db, tenantId, rows);
  if (checked.errors.length) throw Object.assign(new Error("Workbook no longer validates."), { bulkErrors: checked.errors });
  for (const item of checked.valid) {
    const row = item.data;
    await receiveBatch(db, { tenantId, productId: item.productId, batchNo: item.batchNo,
      unitVersion:row.unitVersion, quantityUnit:row.quantityUnit,
      expiryDate: row.expiryDate, manufacturedDate: row.manufacturedDate, quantity: row.quantity,
      stockClass: row.stockClass, receiptReference: row.receiptReference, supplier: row.supplier,
      receiptNotes: row.receiptNotes, actorId, referenceType: "batch_bulk",
      referenceId: row.receiptReference, idempotencyKey: `batch-bulk:${actorId}:${bulkRowsHash(rows)}:${item.row}` });
  }
  return { created: checked.valid.length, errors: [] as Array<{ batchNo: string; productName: string; error: string }> };
}

const ListQuery = z.object({
  productId:           z.string().optional(),
  status:              z.nativeEnum(BatchStatus).optional(),
  stockClass:          z.nativeEnum(InventoryStockClass).optional(),
  expiringWithinDays:  z.coerce.number().int().min(1).optional(),
  inStockOnly: z.enum(["true", "false"]).optional(),
  page:                z.coerce.number().int().min(1).default(1),
  limit:               z.coerce.number().int().min(1).max(200).default(50),
});

const ResolveException = z.object({
  resolution: z.enum(["reallocated", "supplier_return", "write_off", "destroyed", "corrected", "acknowledged"]),
  quantity: z.number().int().positive().optional(),
  reason: z.string().trim().min(3).max(1000),
  mutationId: z.string().min(8).max(150),
});

const ReconcileProduct = z.object({
  reason: z.string().trim().min(3).max(1000),
  mutationId: z.string().min(8).max(150),
  physicalCounts: z.array(z.object({ batchId: z.string(), availableQty: z.number().int().min(0) })).max(500).optional(),
});

const ExpiryAlertSettings = z.object({
  thresholds: z.array(z.number().int().min(1).max(365)).min(1).max(6),
  fefoEnforced: z.boolean(),
  reason: z.string().trim().min(3).max(500),
});

function batchRow(b: {
  id: string; batchNo: string; productId: string; manufacturedDate: Date | null;
  expiryDate: Date; quantity: number; availableQty: number; status: BatchStatus;
  createdAt: Date; updatedAt: Date;
  stockClass: InventoryStockClass; receiptReference?: string | null; supplier?: string | null; receiptNotes?: string | null;
  product?: { name: string; category: string | null } & UnitMetadata;
}, reserved = 0, expiryFloor?: Date, fefoPosition?: number | null) {
  const floor = expiryFloor ?? new Date(new Date().toISOString().slice(0, 10));
  const daysLeft = Math.round((b.expiryDate.getTime() - floor.getTime()) / 86_400_000);

  // A batch past its expiry date is expired, whatever the column says.
  //
  // `BatchStatus.expired` exists in the schema but nothing in the codebase ever
  // writes it — there is no scheduled job and the column defaults to `active`,
  // so a batch three months past expiry still reported "active" next to a
  // negative `daysLeft`.
  //
  // Derived at read time rather than by a nightly job: it cannot go stale
  // between runs, needs no scheduler, and mirrors how `daysLeft` is already
  // produced. `quarantine` and `recalled` are deliberate human decisions about
  // stock and outrank a date, so only `active` is reinterpreted.
  const effectiveStatus =
    b.status === "active" && b.expiryDate.getTime() < floor.getTime() ? "expired" : b.status;
  return {
    id: b.id,
    batchNo: b.batchNo,
    productId: b.productId,
    productName: b.product?.name,
    ...unitMetadata(b.product ?? {}),
    productCategory: b.product?.category,
    manufacturedDate: b.manufacturedDate,
    expiryDate: b.expiryDate,
    daysLeft,
    quantity: b.quantity,
    availableQty: b.availableQty,
    receivedQty: b.quantity,
    reservedQty: reserved,
    physicalOnHand: b.availableQty + reserved,
    usableAvailable: effectiveStatus === "active" ? b.availableQty : 0,
    heldQty: effectiveStatus === "active" ? 0 : b.availableQty,
    fefoPosition: fefoPosition ?? null,
    useFirst: fefoPosition === 1,
    status: effectiveStatus,
    stockClass: b.stockClass,
    receiptReference: b.receiptReference ?? null,
    supplier: b.supplier ?? null,
    receiptNotes: b.receiptNotes ?? null,
    // The column as stored, so an admin screen can still tell the difference
    // between "we marked this expired" and "the date passed".
    storedStatus: b.status,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
  };
}

async function hasBlockingReconciliationIssues(tenantId: string): Promise<boolean> {
  const floor = await prisma.$transaction(db => usableExpiryFloor(db, tenantId));
  const products = await prisma.product.findMany({ where: { tenantId }, select: {
    stock: true,
    productBatches: { select: {
      id: true, batchNo: true, expiryDate: true, manufacturedDate: true,
      quantity: true, availableQty: true, status: true, stockClass: true,
      _count: { select: { movements: true } },
    } },
  } });
  const unusableBatchIds: string[] = [];
  for (const product of products) {
    const usable = product.productBatches
      .filter(batch => batch.stockClass === "saleable" && batch.status === "active" && batch.expiryDate >= floor)
      .reduce((sum, batch) => sum + batch.availableQty, 0);
    if (product.stock !== usable || (!product.productBatches.length && product.stock !== 0)) return true;
    const byNumber = new Map<string, typeof product.productBatches>();
    for (const batch of product.productBatches) {
      if (batch.availableQty < 0 || batch.availableQty > batch.quantity || (batch._count.movements === 0 && batch.availableQty !== 0)) return true;
      if (batch.status !== "active" || batch.expiryDate < floor) unusableBatchIds.push(batch.id);
      const key = `${batch.stockClass}:${normalizeBatchNo(batch.batchNo)}`;
      byNumber.set(key, [...(byNumber.get(key) ?? []), batch]);
    }
    for (const rows of byNumber.values()) {
      if (rows.length > 1 && new Set(rows.map(row => `${row.expiryDate.toISOString()}:${row.manufacturedDate?.toISOString() ?? ""}`)).size > 1) return true;
    }
  }
  if (!unusableBatchIds.length) return false;
  const [orders, requests] = await Promise.all([
    prisma.orderAllocation.count({ where: { tenantId, batchId: { in: unusableBatchIds }, state: "reserved" } }),
    prisma.stockRequestMovement.count({ where: { tenantId, batchId: { in: unusableBatchIds }, state: "reserved" } }),
  ]);
  return orders + requests > 0;
}

export const batchRoutes: FastifyPluginAsync = async (app) => {
  app.get("/bulk/template", { preHandler: app.requireRoleOrCustody(["admin", "super_admin"]) }, async (req, reply) => {
    const sampleOnly = (req.query as { stockClass?: string }).stockClass === "free_sample";
    const products = await prisma.product.findMany({
      where: { tenantId: req.user.tenantId, ...(sampleOnly ? { sampleEnabled: true } : {}) },
      select: { id: true, name: true, ...UNIT_SELECT },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    const workbook = await batchReceiptWorkbook(products, { sampleOnly });
    return reply.header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .header("Content-Disposition", sampleOnly
        ? 'attachment; filename="avenza-sample-receipts-template-v1.xlsx"'
        : 'attachment; filename="avenza-batch-receipts-template-v3.xlsx"').send(workbook);
  });
  app.get("/settings/expiry", { preHandler: app.requirePermission("batches", "read") }, async (req) => {
    const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { settings: true } });
    const settings = tenant?.settings as Record<string, unknown> | null;
    const configured = Array.isArray(settings?.inventoryExpiryThresholds) ? settings.inventoryExpiryThresholds.filter(value => Number.isInteger(value) && Number(value) > 0).map(Number) : [];
    return {
      thresholds: configured.length ? [...new Set(configured)].sort((a, b) => b - a) : [90, 60, 30],
      fefoEnforced: settings?.inventoryFefoEnforced === true,
    };
  });

  app.put("/settings/expiry", { preHandler: app.requirePermission("batches", "full") }, async (req, reply) => {
    const parsed = ExpiryAlertSettings.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { settings: true } });
    const current = (tenant?.settings as Record<string, unknown> | null) ?? {};
    const thresholds = [...new Set(parsed.data.thresholds)].sort((a, b) => b - a);
    if (parsed.data.fefoEnforced && current.inventoryFefoEnforced !== true && await hasBlockingReconciliationIssues(req.user.tenantId)) {
      return reply.code(409).send({
        error: "inventory_reconciliation_required",
        message: "Resolve the Batch Tracking reconciliation findings before enabling FEFO enforcement.",
      });
    }
    await prisma.tenant.update({ where: { id: req.user.tenantId }, data: { settings: { ...current, inventoryExpiryThresholds: thresholds, inventoryFefoEnforced: parsed.data.fefoEnforced } } });
    void enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "inventory_expiry_settings_updated",
      entityType: "tenant", entityId: req.user.tenantId, diff: {
        thresholds: { before: current.inventoryExpiryThresholds ?? [90, 60, 30], after: thresholds },
        fefoEnforced: { before: current.inventoryFefoEnforced === true, after: parsed.data.fefoEnforced },
        reason: parsed.data.reason,
      }, ip: req.ip });
    return { thresholds, fefoEnforced: parsed.data.fefoEnforced, reason: parsed.data.reason };
  });

  app.get("/", { preHandler: app.requireRoleOrCustody(["admin", "super_admin", "manager"]) }, async (req, reply) => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const { tenantId } = req.user;
    const floor = await prisma.$transaction(db => usableExpiryFloor(db, tenantId));
    const { productId, status, stockClass, expiringWithinDays, page, limit } = parsed.data;

    const where: Record<string, unknown> = { tenantId };
    if (parsed.data.inStockOnly === "true") where.availableQty = { gt: 0 };
    if (productId) where.productId = productId;
    if (stockClass) where.stockClass = stockClass;

    // The status filter has to agree with the status the list reports.
    //
    // `serialize` derives `expired` from the date, because nothing ever writes
    // that status to the column. Filtering on the raw column would therefore
    // return nothing for `expired` while the list plainly showed expired rows,
    // and would include date-expired batches under `active`.
    if (status === "expired") {
      where.OR = [
        { status: "expired" },
        { status: "active", expiryDate: { lt: floor } },
      ];
    } else if (status === "active") {
      where.status = "active";
    } else if (status) {
      where.status = status;
    }

    // Both `status=active` and `expiringWithinDays` constrain `expiryDate`, so
    // they are merged into one range. Assigning twice would silently drop the
    // first bound — "active, expiring within 30 days" would have included
    // batches that expired last year.
    const expiryRange: Record<string, Date> = {};
    if (status === "active") expiryRange.gte = floor;
    if (expiringWithinDays) {
      expiryRange.lte = new Date(Date.now() + expiringWithinDays * 86_400_000);
    }
    if (Object.keys(expiryRange).length > 0) where.expiryDate = expiryRange;

    if (status === "active") where.expiryDate = { ...((where.expiryDate as Record<string, Date> | undefined) ?? {}), gte: floor };
    const [items, total] = await Promise.all([
      prisma.productBatch.findMany({
        where,
        orderBy: { expiryDate: "asc" },
        skip: (page - 1) * limit,
        take: limit,
        include: { product: { select: { name: true, category: true, ...UNIT_SELECT } } },
      }),
      prisma.productBatch.count({ where }),
    ]);

    const ids = items.map(item => item.id);
    const productIds = [...new Set(items.map(item => item.productId))];
    const [orderReservations, requestReservations, fefoRows] = await Promise.all([
      ids.length ? prisma.orderAllocation.groupBy({ by: ["batchId"], where: { tenantId, batchId: { in: ids }, state: "reserved" }, _sum: { quantity: true } }) : [],
      ids.length ? prisma.stockRequestMovement.groupBy({ by: ["batchId"], where: { tenantId, batchId: { in: ids }, state: "reserved" }, _sum: { quantity: true } }) : [],
      productIds.length ? prisma.productBatch.findMany({
        where: { tenantId, productId: { in: productIds }, status: "active", expiryDate: { gte: floor }, availableQty: { gt: 0 } },
        select: { id: true, productId: true, stockClass: true },
        orderBy: [{ expiryDate: "asc" }, { firstReceivedAt: "asc" }, { batchNo: "asc" }],
      }) : [],
    ]);
    const reserved = new Map<string, number>();
    for (const row of [...orderReservations, ...requestReservations]) reserved.set(row.batchId, (reserved.get(row.batchId) ?? 0) + (row._sum.quantity ?? 0));
    const fefoPosition = new Map<string, number>();
    const seenByProduct = new Map<string, number>();
    for (const row of fefoRows) {
      const key = `${row.productId}:${row.stockClass}`;
      const position = (seenByProduct.get(key) ?? 0) + 1;
      seenByProduct.set(key, position);
      fefoPosition.set(row.id, position);
    }
    return { items: items.map(item => batchRow(item, reserved.get(item.id) ?? 0, floor, fefoPosition.get(item.id))), page, limit, total, totalPages: Math.ceil(total / limit) };
  });

  app.get("/reconciliation", { preHandler: app.requirePermission("batches", "full") }, async (req) => {
    const floor = await prisma.$transaction(db => usableExpiryFloor(db, req.user.tenantId));
    const products = await prisma.product.findMany({ where: { tenantId: req.user.tenantId }, select: {
      id: true, name: true, stock: true,
      productBatches: { select: { id: true, batchNo: true, expiryDate: true, manufacturedDate: true, quantity: true, availableQty: true, status: true, stockClass: true, firstReceivedAt: true,
        _count: { select: { movements: true } } } },
    } });
    const batchIds = products.flatMap(product => product.productBatches.map(batch => batch.id));
    const [orderReservations, requestReservations] = batchIds.length ? await Promise.all([
      prisma.orderAllocation.groupBy({ by: ["batchId"], where: { tenantId: req.user.tenantId, batchId: { in: batchIds }, state: "reserved" }, _sum: { quantity: true } }),
      prisma.stockRequestMovement.groupBy({ by: ["batchId"], where: { tenantId: req.user.tenantId, batchId: { in: batchIds }, state: "reserved" }, _sum: { quantity: true } }),
    ]) : [[], []];
    const reserved = new Map<string, number>();
    for (const row of [...orderReservations, ...requestReservations]) reserved.set(row.batchId, (reserved.get(row.batchId) ?? 0) + (row._sum.quantity ?? 0));
    const issues: Array<Record<string, unknown>> = [];
    for (const product of products) {
      const usable = product.productBatches.filter(batch => batch.stockClass === "saleable" && batch.status === "active" && batch.expiryDate >= floor).reduce((sum, batch) => sum + batch.availableQty, 0);
      if (product.stock !== usable) issues.push({ code: "product_projection_mismatch", productId: product.id, productName: product.name, recorded: product.stock, expected: usable });
      if (!product.productBatches.length && product.stock !== 0) issues.push({ code: "unbatched_product_stock", productId: product.id, productName: product.name, recorded: product.stock });
      const byNumber = new Map<string, typeof product.productBatches>();
      for (const batch of product.productBatches) {
        const key = `${batch.stockClass}:${normalizeBatchNo(batch.batchNo)}`;
        byNumber.set(key, [...(byNumber.get(key) ?? []), batch]);
        if (batch.availableQty < 0 || batch.availableQty > batch.quantity) issues.push({ code: "invalid_batch_balance", productId: product.id, productName: product.name, batchId: batch.id, batchNo: batch.batchNo, quantity: batch.quantity, availableQty: batch.availableQty });
        if (batch._count.movements === 0 && batch.availableQty !== 0) issues.push({ code: "missing_opening_ledger", productId: product.id, productName: product.name, batchId: batch.id, batchNo: batch.batchNo, availableQty: batch.availableQty });
        const held = batch.status !== "active" || batch.expiryDate < floor;
        if (held && (reserved.get(batch.id) ?? 0) > 0) issues.push({ code: "reservation_on_unusable_batch", productId: product.id, productName: product.name, batchId: batch.id, batchNo: batch.batchNo, reserved: reserved.get(batch.id), status: batch.status });
      }
      for (const [normalized, rows] of byNumber) {
        if (rows.length > 1 && new Set(rows.map(row => `${row.expiryDate.toISOString()}:${row.manufacturedDate?.toISOString() ?? ""}`)).size > 1) issues.push({ code: "conflicting_duplicate_batch", productId: product.id, productName: product.name, normalizedBatchNo: normalized, batchIds: rows.map(row => row.id) });
      }
    }
    return { asOf: floor, products: products.length, issues, issueCount: issues.length };
  });

  app.post("/reconciliation/:productId/apply", { preHandler: app.requirePermission("batches", "full") }, async (req, reply) => {
    const { productId } = req.params as { productId: string };
    const parsed = ReconcileProduct.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const product = await prisma.product.findFirst({ where: { id: productId, tenantId: req.user.tenantId }, include: { productBatches: { include: { _count: { select: { movements: true } } } } } });
    if (!product) return reply.code(404).send({ error: "Product not found" });
    const counts = new Map((parsed.data.physicalCounts ?? []).map(row => [row.batchId, row.availableQty]));
    if ([...counts.keys()].some(id => !product.productBatches.some(batch => batch.id === id))) return reply.code(400).send({ error: "invalid_batch", message: "A physical count references a batch outside this product." });
    try {
      const projection = await prisma.$transaction(async db => {
        for (const batch of product.productBatches) {
          const count = counts.get(batch.id);
          if (count != null && count !== batch.availableQty) await adjustBatchStock(db, { tenantId: req.user.tenantId, productId, batchId: batch.id, delta: count - batch.availableQty, actorId: req.user.sub, reason: `Reconciliation: ${parsed.data.reason}`, mutationId: `${parsed.data.mutationId}:${batch.id}` });
          if (batch._count.movements === 0) await recordBatchMovement(db, { tenantId: req.user.tenantId, productId, batchId: batch.id, type: "opening_balance", quantityDelta: count ?? batch.availableQty, balanceAfter: count ?? batch.availableQty, actorId: req.user.sub, reason: parsed.data.reason, referenceType: "inventory_reconciliation", referenceId: productId, idempotencyKey: `reconciliation:${parsed.data.mutationId}:${batch.id}` });
        }
        return recomputeProductStock(db, req.user.tenantId, productId);
      });
      return { ok: true, productId, usableStock: projection };
    } catch (error) {
      if (error instanceof InventoryControlError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, details: error.details });
      throw error;
    }
  });

  app.get("/exceptions", { preHandler: app.requirePermission("batches", "read") }, async (req, reply) => {
    const query = z.object({ status: z.enum(["open", "resolved"]).default("open"), type: z.string().optional(), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(50) }).safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
    const where = { tenantId: req.user.tenantId, status: query.data.status, ...(query.data.type ? { type: query.data.type } : {}) };
    const [items, total] = await Promise.all([
      prisma.inventoryException.findMany({ where, include: { product: { select: { name: true } }, batch: { select: { batchNo: true, expiryDate: true, status: true, availableQty: true } } }, orderBy: [{ severity: "asc" }, { createdAt: "asc" }], skip: (query.data.page - 1) * query.data.limit, take: query.data.limit }),
      prisma.inventoryException.count({ where }),
    ]);
    return { items, total, page: query.data.page, totalPages: Math.ceil(total / query.data.limit) };
  });

  app.post("/exceptions/:id/resolve", { preHandler: app.requirePermission("batches", "full") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = ResolveException.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const item = await prisma.inventoryException.findFirst({ where: { id, tenantId: req.user.tenantId, status: "open" }, include: { batch: true } });
    if (!item) return reply.code(404).send({ error: "Exception not found or already resolved" });
    const removeStock = ["supplier_return", "write_off", "destroyed"].includes(parsed.data.resolution);
    const quantity = parsed.data.quantity ?? item.batch.availableQty;
    if (removeStock && quantity <= 0) return reply.code(409).send({ error: "no_free_stock", message: "There is no free batch quantity to dispose. Resolve reservations first." });
    try {
      const resolved = await prisma.$transaction(async db => {
        if (parsed.data.resolution === "reallocated") {
          if (!item.referenceId || !["primary_order", "stock_request"].includes(item.referenceType ?? "")) {
            throw new InventoryControlError(400, "reallocation_not_applicable", "This exception is not linked to an order or stock request reservation.");
          }
          if (item.referenceType === "primary_order") {
            const reservations = await db.orderAllocation.findMany({ where: { tenantId: item.tenantId, orderId: item.referenceId, batchId: item.batchId, state: "reserved" } });
            if (!reservations.length) throw new InventoryControlError(409, "reservation_not_found", "There is no current reservation on this batch.");
            for (const old of reservations) {
              await releaseBatchStock(db, { tenantId: item.tenantId, productId: old.productId, batchId: old.batchId,
                quantity: old.quantity, actorId: req.user.sub, referenceType: "primary_order", referenceId: old.orderId,
                mutationId: `${parsed.data.mutationId}:old:${old.id}`, reason: parsed.data.reason });
              const replacement = await allocateBatchStock(db, { tenantId: item.tenantId, productId: old.productId,
                quantity: old.quantity, actorId: req.user.sub, referenceType: "primary_order", referenceId: old.orderId,
                mutationId: `${parsed.data.mutationId}:new:${old.id}` });
              await db.orderAllocation.update({ where: { id: old.id }, data: { state: "released" } });
              for (const row of replacement.allocations) await db.orderAllocation.create({ data: {
                tenantId: item.tenantId, orderId: old.orderId, lineId: old.lineId, productId: old.productId,
                batchId: row.batchId, quantity: row.quantity, state: "reserved", actorId: req.user.sub,
              } });
            }
            await db.order.update({ where: { id: item.referenceId }, data: { version: { increment: 1 } } });
            await db.approvalStep.create({ data: { tenantId: item.tenantId, entityType: "primary_order", entityId: item.referenceId,
              action: "fefo_reallocated", actorId: req.user.sub, comment: parsed.data.reason } });
          } else {
            const reservations = await db.stockRequestMovement.findMany({ where: { tenantId: item.tenantId, requestId: item.referenceId, batchId: item.batchId, state: "reserved" } });
            if (!reservations.length) throw new InventoryControlError(409, "reservation_not_found", "There is no current reservation on this batch.");
            for (const old of reservations) {
              await releaseBatchStock(db, { tenantId: item.tenantId, productId: old.productId, batchId: old.batchId,
                quantity: old.quantity, actorId: req.user.sub, referenceType: "stock_request", referenceId: old.requestId,
                mutationId: `${parsed.data.mutationId}:old:${old.id}`, reason: parsed.data.reason });
              const replacement = await allocateBatchStock(db, { tenantId: item.tenantId, productId: old.productId,
                quantity: old.quantity, actorId: req.user.sub, referenceType: "stock_request", referenceId: old.requestId,
                mutationId: `${parsed.data.mutationId}:new:${old.id}` });
              await db.stockRequestMovement.update({ where: { id: old.id }, data: { state: "released" } });
              for (const row of replacement.allocations) await db.stockRequestMovement.create({ data: {
                tenantId: item.tenantId, requestId: old.requestId, productId: old.productId,
                batchId: row.batchId, quantity: row.quantity, state: "reserved",
              } });
            }
            await db.stockRequest.update({ where: { id: item.referenceId }, data: { version: { increment: 1 } } });
            await db.approvalStep.create({ data: { tenantId: item.tenantId, entityType: "stock_request", entityId: item.referenceId,
              action: "fefo_reallocated", actorId: req.user.sub, comment: parsed.data.reason } });
          }
        } else if (removeStock) await adjustBatchStock(db, { tenantId: item.tenantId, productId: item.productId, batchId: item.batchId,
          delta: -quantity, actorId: req.user.sub, reason: `${parsed.data.resolution}: ${parsed.data.reason}`, mutationId: parsed.data.mutationId });
        return db.inventoryException.update({ where: { id }, data: { status: "resolved", resolution: `${parsed.data.resolution}: ${parsed.data.reason}`, resolvedById: req.user.sub, resolvedAt: new Date() } });
      });
      void notifyInventoryResolution({ tenantId: item.tenantId, exceptionId: item.id,
        title: "Inventory exception resolved", body: `${item.batch.batchNo} · ${parsed.data.resolution.replaceAll("_", " ")}.` });
      return resolved;
    } catch (error) {
      if (error instanceof InventoryControlError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, details: error.details });
      throw error;
    }
  });

  app.get("/:id", { preHandler: app.requireRoleOrCustody(["admin", "super_admin", "manager"]) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const b = await prisma.productBatch.findUnique({
      where: { id },
      include: { product: { select: { name: true, category: true, mrp: true, ...UNIT_SELECT } } },
    });
    if (!b || b.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    const [orders, requests, movements, floor] = await Promise.all([
      prisma.orderAllocation.aggregate({ where: { tenantId: req.user.tenantId, batchId: id, state: "reserved" }, _sum: { quantity: true } }),
      prisma.stockRequestMovement.aggregate({ where: { tenantId: req.user.tenantId, batchId: id, state: "reserved" }, _sum: { quantity: true } }),
      prisma.inventoryBatchMovement.findMany({ where: { tenantId: req.user.tenantId, batchId: id }, orderBy: { occurredAt: "desc" }, take: 100 }),
      prisma.$transaction(db => usableExpiryFloor(db, req.user.tenantId)),
    ]);
    return { ...batchRow(b, (orders._sum.quantity ?? 0) + (requests._sum.quantity ?? 0), floor), movements };
  });

  app.post("/", { preHandler: app.requireRoleOrCustody(["admin", "super_admin"]) }, async (req, reply) => {
    const parsed = CreateBatch.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const { tenantId } = req.user;
    const { productId, batchNo, manufacturedDate, expiryDate, quantity, availableQty, status, stockClass, receiptReference, supplier, receiptNotes } = parsed.data;

    const product = await prisma.product.findFirst({ where: { id: productId, tenantId } });
    if (!product) return reply.code(404).send({ error: "Product not found" });

    if (availableQty != null && availableQty !== quantity) return reply.code(400).send({ error: "available_quantity_not_editable", message: "New receipts must make the full received quantity available. Use an audited adjustment afterwards." });
    if (status !== BatchStatus.active) return reply.code(400).send({ error: "invalid_receipt_status", message: "Receive the batch as active, then use an audited status action." });
    try {
      const batch = await prisma.$transaction(db => receiveBatch(db, { tenantId, productId, batchNo, manufacturedDate, expiryDate, quantity, unitVersion:parsed.data.unitVersion, quantityUnit:parsed.data.quantityUnit, actorId: req.user.sub, referenceType: "batch_entry", idempotencyKey: parsed.data.mutationId ? `batch-entry:${parsed.data.mutationId}` : undefined, stockClass, receiptReference, supplier, receiptNotes }));
      const enriched = await prisma.productBatch.findUniqueOrThrow({ where: { id: batch.id }, include: { product: { select: { name: true, category: true, ...UNIT_SELECT } } } });
      return reply.code(201).send(batchRow(enriched));
    } catch (error) {
      if (error instanceof InventoryControlError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, details: error.details });
      throw error;
    }
  });

  app.patch("/:id", { preHandler: app.requireRoleOrCustody(["admin", "super_admin", "manager"]) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = UpdateBatch.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const existing = await prisma.productBatch.findUnique({ where: { id } });
    if (!existing || existing.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });

    if (!parsed.data.status) return reply.code(400).send({ error: "status_required", message: "Choose a lifecycle status. Quantity corrections use the Adjust stock action." });
    try {
      await prisma.$transaction(db => changeBatchStatus(db, { tenantId: req.user.tenantId, batchId: id, status: parsed.data.status!, actorId: req.user.sub, reason: parsed.data.reason, mutationId: parsed.data.mutationId }));
      const updated = await prisma.productBatch.findUniqueOrThrow({ where: { id }, include: { product: { select: { name: true, category: true, ...UNIT_SELECT } } } });
      return batchRow(updated);
    } catch (error) {
      if (error instanceof InventoryControlError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, details: error.details });
      throw error;
    }
  });

  app.post("/:id/adjust", { preHandler: app.requirePermission("batches", "full") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = AdjustBatch.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const existing = await prisma.productBatch.findFirst({ where: { id, tenantId: req.user.tenantId } });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    try {
      const updated = await prisma.$transaction(db => adjustBatchStock(db, { tenantId: req.user.tenantId, productId: existing.productId, batchId: id, delta: parsed.data.delta, actorId: req.user.sub, reason: parsed.data.reason, mutationId: parsed.data.mutationId }));
      return batchRow(updated);
    } catch (error) {
      if (error instanceof InventoryControlError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, details: error.details });
      throw error;
    }
  });

  app.delete("/:id", { preHandler: app.requirePermission("batches", "full") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await prisma.productBatch.findUnique({ where: { id } });
    if (!existing || existing.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    const [movements, references] = await Promise.all([
      prisma.inventoryBatchMovement.count({ where: { tenantId: req.user.tenantId, batchId: id } }),
      prisma.productBatch.findFirst({ where: { id, OR: [{ orderAllocations: { some: {} } }, { territorySampleStock: { some: {} } }, { stockistInventory: { some: {} } }, { samplesIssued: { some: {} } }] }, select: { id: true } }),
    ]);
    if (movements || references) return reply.code(409).send({ error: "batch_in_use", message: "A received or referenced batch cannot be deleted. Quarantine or dispose of it with an audited reason." });
    try { await prisma.productBatch.delete({ where: { id } }); }
    catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "P2003") return reply.code(409).send({ error: "batch_in_use", message: "This batch has stock movements or order reservations. Keep its history and quarantine it if it must not be used." });
      throw error;
    }
    return { ok: true };
  });

  app.post("/bulk/validate", { preHandler: app.requireRoleOrCustody(["admin", "super_admin"]) }, async (req, reply) => {
    const parsed = BulkBatchBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const rows = withForcedClass(parsed.data);
    const checked = await validateBatchBulk(prisma, req.user.tenantId, rows);
    const hash = bulkRowsHash(rows);
    const token = checked.errors.length ? null : app.jwt.sign({
      sub: req.user.sub, tenantId: req.user.tenantId, role: req.user.role,
      typ: `batch_bulk_commit:${hash}`,
    }, { expiresIn: "15m" });
    return { valid: checked.valid.map(item => ({ row: item.row, productId: item.productId, productName: item.productName, batchNo: item.batchNo, stockClass: item.data.stockClass })), errors: checked.errors, token };
  });

  app.post("/bulk/commit", { preHandler: app.requireRoleOrCustody(["admin", "super_admin"]) }, async (req, reply) => {
    const parsed = BulkBatchCommitBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    let claim: { sub?: string; tenantId?: string; typ?: string };
    try { claim = app.jwt.verify(parsed.data.token); }
    catch { return reply.code(400).send({ error: "bulk_token_invalid", message: "Validation expired. Validate the workbook again." }); }
    const rows = withForcedClass(parsed.data);
    if (claim.tenantId !== req.user.tenantId || claim.sub !== req.user.sub || claim.typ !== `batch_bulk_commit:${bulkRowsHash(rows)}`) {
      return reply.code(400).send({ error: "bulk_token_mismatch", message: "The workbook changed after validation. Validate it again." });
    }
    try { return reply.code(201).send(await prisma.$transaction(db => commitBatchBulk(db, req.user.tenantId, req.user.sub, rows))); }
    catch (error) {
      const errors = (error as { bulkErrors?: unknown }).bulkErrors;
      if (errors) return reply.code(409).send({ error: "bulk_revalidation_failed", errors });
      throw error;
    }
  });

  app.post("/bulk", { preHandler: app.requireRoleOrCustody(["admin", "super_admin"]) }, async (req, reply) => {
    const parsed = BulkBatchBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const preflight = await validateBatchBulk(prisma, req.user.tenantId, parsed.data.rows);
    if (preflight.errors.length) return reply.code(422).send({ created: 0, errors: preflight.errors.map(row => ({ batchNo: row.batchNo, productName: row.productName, error: `Row ${row.row}: ${row.error}` })) });
    return reply.code(201).send(await prisma.$transaction(db => commitBatchBulk(db, req.user.tenantId, req.user.sub, parsed.data.rows)));

    /* Legacy row-by-row implementation retained in history; the atomic service
       above now handles compatible calls.
    const { tenantId } = req.user;
    const { rows } = parsed.data;

    // Load all products for this tenant once to do name matching
    const products = await prisma.product.findMany({
      where: { tenantId },
      select: { id: true, name: true },
    });

    const productsByNameLower = new Map(products.map(p => [p.name.toLowerCase().trim(), p]));

    let created = 0;
    const errors: Array<{ batchNo: string; productName: string; error: string }> = [];

    for (const row of rows) {
      const product = productsByNameLower.get(row.productName.toLowerCase().trim());
      if (!product) {
        errors.push({ batchNo: row.batchNo, productName: row.productName, error: `Product "${row.productName}" not found in the system.` });
        continue;
      }

      const batchNo = normalizeBatchNo(row.batchNo);

      const duplicate = await prisma.productBatch.findUnique({
        where: { tenantId_productId_batchNo: { tenantId, productId: product.id, batchNo } },
      });
      if (duplicate) {
        errors.push({ batchNo, productName: row.productName, error: `Batch "${batchNo}" already exists for this product.` });
        continue;
      }

      let expiryDate: Date;
      try { expiryDate = new Date(row.expiryDate); if (isNaN(expiryDate.getTime())) throw new Error(); }
      catch { errors.push({ batchNo, productName: row.productName, error: `Invalid expiryDate "${row.expiryDate}".` }); continue; }

      let manufacturedDate: Date | null = null;
      if (row.manufacturedDate) {
        try { manufacturedDate = new Date(row.manufacturedDate); if (isNaN(manufacturedDate.getTime())) throw new Error(); }
        catch { errors.push({ batchNo, productName: row.productName, error: `Invalid manufacturedDate "${row.manufacturedDate}".` }); continue; }
      }

      if (row.availableQty != null && row.availableQty !== row.quantity) { errors.push({ batchNo, productName: row.productName, error: "availableQty must equal quantity for a receipt; use an audited adjustment later." }); continue; }
      if (row.status !== BatchStatus.active) { errors.push({ batchNo, productName: row.productName, error: "New receipts must be active." }); continue; }
      try {
        await prisma.$transaction(db => receiveBatch(db, { tenantId, productId: product.id, batchNo, expiryDate, manufacturedDate, quantity: row.quantity, actorId: req.user.sub, referenceType: "batch_bulk", stockClass: row.stockClass, receiptReference: row.receiptReference, supplier: row.supplier, receiptNotes: row.receiptNotes }));
        created++;
      } catch (error) {
        errors.push({ batchNo, productName: row.productName, error: error instanceof Error ? error.message : "Receipt failed." });
      }
    }

    return reply.code(201).send({ created, errors });
    */
  });
};
