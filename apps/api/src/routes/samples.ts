import { createHash } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { territoryChoices } from "../services/import-choices.js";
import { checkTransfers, MAX_TRANSFER_ROWS, sampleProducts, transferTemplate } from "../services/sample-transfer-import.service.js";
import { z } from "zod";
import { UNIT_SELECT, assertUnitVersion, unitMetadata, unitSnapshot, type UnitMetadata } from '../services/product-units.js';
import { prisma } from "../db.js";
import { enqueueAudit } from "../queues.js";
import { isCustodian } from "../services/inventory-custody.service.js";
import { operationalTerritoryIds, repScopeWhere } from "../lib/access-control.js";
import { repTerritoryIds } from "../services/coverage-universe.service.js";
import type { Prisma } from "@prisma/client";
import {
  type PlanCapacityConflict,
  reservePlanCapacity,
  resolveTerritoryForRep,
  returnToMaster,
  shelfFor,
  todayStart,
  transferToTerritory,
} from "../services/sample-stock.service.js";
import { accessAtLeast, permissionForUser } from "./rbac.js";
import { publicAssetUrl, requestOrigin } from "../lib/storage.js";
import { adjustBatchStock, InventoryControlError, normalizeBatchNo } from "../services/inventory-batches.service.js";
import { usableExpiryFloor } from "../services/inventory-batches.service.js";

const InventoryQuery = z.object({
  search: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(24),
});

const HistoryQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  productId: z.string().optional(),
  repId: z.string().optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  q: z.string().optional(),
  territoryId: z.string().optional(),
});

const StockQuery = z.object({
  territoryId: z.string().optional(),
  productId: z.string().optional(),
});

const TransferBody = z.object({
  unitVersion: z.number().int().nonnegative().optional(),
  territoryId: z.string(),
  productId: z.string(),
  batchId: z.string().optional(),
  quantity: z.number().int().min(1).max(100000),
  note: z.string().max(300).optional(),
  mutationId: z.string().min(8).max(150).optional(),
  overrideFefo: z.boolean().optional(),
  overrideReason: z.string().trim().max(500).optional(),
});

const ReturnBody = TransferBody.extend({
  batchId: z.string(),
  /// True writes the units off instead of crediting the warehouse.
  discard: z.boolean().default(false),
});

const LedgerQuery = z.object({
  territoryId: z.string().optional(),
  productId: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const AvailabilityQuery = z.object({
  date: z.coerce.date(),
  doctorId: z.string().optional(),
});

const PlanQuery = z.object({
  repId: z.string().optional(),
  doctorId: z.string().optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

const PlanBody = z.object({
  doctorId: z.string(),
  date: z.string(),
  allocationMode: z.enum(["automatic_fefo", "audited_override"]).optional(),
  overrideReason: z.string().trim().min(3).max(500).optional(),
  lines: z
    .array(
      z.object({
        productId: z.string(),
        // New clients plan a product quantity and let the server choose FEFO.
        // Legacy batch-specific requests remain accepted when they match FEFO.
        batchId: z.string().optional(),
        /// Zero removes the line — that is what unticking a product means.
        quantity: z.number().int().min(0).max(1000),
        unitVersion: z.number().int().nonnegative().optional(),
      }),
    )
    .max(50),
});

const BulkPlanBody = z.object({
  entries: z.array(PlanBody).max(200),
});
const LegacyPlanBody = PlanBody.extend({
  lines: z.array(z.object({
    productId: z.string(),
    batchId: z.string(),
    quantity: z.number().int().min(0).max(1000),
    unitVersion: z.number().int().nonnegative().optional(),
  })).max(50),
});

/**
 * Territories whose shelves this caller may see.
 *
 * Admins see everything; everyone else sees what they hold. A manager reads
 * their own territories the same way a rep does — the manager view is the
 * team's stock, which is the union of those.
 */
async function visibleTerritories(
  tenantId: string,
  userId: string,
  role: string,
): Promise<string[] | "all"> {
  const visible = await operationalTerritoryIds({
    tenantId,
    sub: userId,
    role: role as "super_admin" | "admin" | "manager" | "mr",
  });
  return visible ?? "all";
}

function groupShelfProducts(lines: Awaited<ReturnType<typeof shelfFor>>) {
  const products = new Map<string, UnitMetadata & {
    productId: string;
    productName: string;
    onHand: number;
    reserved: number;
    available: number;
    batches: typeof lines;
    recommendedAllocation: { batchId: string; batchNo: string; quantity: number }[];
  }>();
  for (const line of lines) {
    const product = products.get(line.productId) ?? {
      ...unitMetadata(line),
      productId: line.productId,
      productName: line.productName,
      onHand: 0,
      reserved: 0,
      available: 0,
      batches: [],
      recommendedAllocation: [],
    };
    product.onHand += line.onHand;
    product.reserved += line.reserved;
    product.available += line.available;
    product.batches.push(line);
    if (!line.held && line.available > 0) {
      product.recommendedAllocation.push({ batchId: line.batchId, batchNo: line.batchNo, quantity: line.available });
    }
    products.set(line.productId, product);
  }
  return [...products.values()].sort((a, b) => a.productName.localeCompare(b.productName));
}

const AdjustBody = z.object({
  productId: z.string(),
  batchId: z.string(),
  delta: z.number().int(),
  reason: z.string().min(2),
  mutationId: z.string().min(8).max(150),
});

const BulkAdjustRow = z.object({
  productName: z.string().min(1),
  batchNo: z.string().min(1),
  delta: z.coerce.number().int(),
  reason: z.string().min(2),
  mutationId: z.string().min(8).max(150),
});

const SampleComplianceSettingsBody = z.object({
  enforced: z.boolean(),
  domesticSalesThresholdPercent: z.number().min(0).max(100).default(2),
  domesticSalesAnnualValue: z.number().min(0).nullable().optional(),
  reason: z.string().trim().min(3).max(500),
});

export const samplesRoutes: FastifyPluginAsync = async (app) => {
  app.get("/compliance-settings", { preHandler: app.requireRole(["admin", "super_admin"]) }, async req => {
    const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { settings: true } });
    const settings = (tenant?.settings as Record<string, unknown> | null) ?? {};
    const current = (settings.sampleCompliance as Record<string, unknown> | undefined) ?? {};
    return {
      enforced: current.enforced === true || settings.sampleComplianceEnforced === true,
      domesticSalesThresholdPercent: typeof current.domesticSalesThresholdPercent === "number" ? current.domesticSalesThresholdPercent : 2,
      domesticSalesAnnualValue: typeof current.domesticSalesAnnualValue === "number" ? current.domesticSalesAnnualValue : null,
    };
  });

  app.put("/compliance-settings", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req, reply) => {
    const parsed = SampleComplianceSettingsBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { settings: true } });
    const settings = (tenant?.settings as Record<string, unknown> | null) ?? {};
    const updated = await prisma.tenant.update({ where: { id: req.user.tenantId }, data: {
      settings: { ...settings, sampleCompliance: {
        enforced: parsed.data.enforced,
        domesticSalesThresholdPercent: parsed.data.domesticSalesThresholdPercent,
        domesticSalesAnnualValue: parsed.data.domesticSalesAnnualValue ?? null,
        changedAt: new Date().toISOString(), changedBy: req.user.sub, reason: parsed.data.reason,
      } } as Prisma.InputJsonValue,
    }, select: { settings: true } });
    await enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "sample_compliance_settings_updated",
      entityType: "tenant", entityId: req.user.tenantId, diff: parsed.data });
    const current = ((updated.settings as Record<string, unknown>).sampleCompliance as Record<string, unknown>);
    return { enforced: current.enforced === true, domesticSalesThresholdPercent: current.domesticSalesThresholdPercent,
      domesticSalesAnnualValue: current.domesticSalesAnnualValue ?? null };
  });
  app.get("/inventory", { preHandler: app.requirePermission("sample_operations", "read") }, async (req, reply) => {
    const parsed = InventoryQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId } = req.user;
    const { search, page, limit } = parsed.data;
    const expiryFloor = await prisma.$transaction(db => usableExpiryFloor(db, tenantId));

    // Only products given as samples. Every product used to be listed here, so
    // a range of 400 SKUs buried the dozen actually sampled under "0 · critical".
    const where = {
      tenantId,
      sampleEnabled: true,
      ...(search ? { name: { contains: search, mode: "insensitive" as const } } : {}),
    };

    const [products, total] = await Promise.all([
      prisma.product.findMany({
        where,
        orderBy: { name: "asc" },
        skip: (page - 1) * limit,
        take: limit,
        include: { productBatches: { where: { stockClass: "free_sample", status: "active", expiryDate: { gte: expiryFloor } }, select: { availableQty: true } } },
      }),
      prisma.product.count({ where }),
    ]);

    return {
      items: products.map((p) => {
        const sampleStock = p.productBatches.reduce((sum, batch) => sum + batch.availableQty, 0);
        const status =
          sampleStock <= 0
            ? "critical"
            : sampleStock <= p.reorderThreshold
              ? "low"
              : "ok";
        return {
          id: p.id,
          ...unitMetadata(p),
          name: p.name,
          category: p.category,
          mrp: Number(p.mrp),
          purchaseRate: (p as any).purchaseRate != null ? Number((p as any).purchaseRate) : null,
          pts: p.pts != null ? Number(p.pts) : null,
          ptr: p.ptr != null ? Number(p.ptr) : null,
          hsnCode: p.hsnCode ?? null,
          gstPercent: p.gstPercent != null ? Number(p.gstPercent) : null,
          packSize: p.packSize,
          stock: sampleStock,
          reorderThreshold: p.reorderThreshold,
          // Through the API, not straight from object storage. The bucket is
          // private, so a stored URL handed to a browser 403s — which is what
          // the Samples inventory grid was doing for every product image.
          imageUrl: publicAssetUrl((p as any).imageUrl, requestOrigin(req)),
          status,
        };
      }),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  });

  app.post(
    "/adjust",
    { preHandler: app.requirePermission("sample_operations", "write") },
    async (req, reply) => {
      const parsed = AdjustBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { tenantId, sub } = req.user;
      const { productId, batchId, delta, reason, mutationId } = parsed.data;
      {
        const existingBatch = await prisma.productBatch.findFirst({ where: { id: batchId, productId, tenantId, stockClass: "free_sample" } });
        if (!existingBatch) return reply.code(404).send({
          error: "free_sample_batch_not_found",
          message: "Select an active free-sample batch belonging to this product. Saleable and promotional batches cannot be adjusted as sample stock.",
        });
        try {
          const adjusted = await prisma.$transaction(tx => adjustBatchStock(tx, { tenantId, productId, batchId, delta, reason, mutationId, actorId: sub }));
          void enqueueAudit({ tenantId, userId: sub, action: "adjust_batch_stock", entityType: "product_batch",
            entityId: batchId, diff: { productId, batchId, delta, reason }, ip: req.ip });
          return { id: productId, batchId, batchAvailableQty: adjusted.availableQty };
        } catch (error) {
          if (error instanceof InventoryControlError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, details: error.details });
          throw error;
        }
      }
      /* Legacy product-only counter adjustment removed. Batch balances are the
       * source of truth; retained here temporarily as migration context.
      // Read-then-write is a lost update: two admins adjusting the same product
      // both read the same `existing.stock` and the second overwrites the
      // first, so one adjustment silently disappears. `increment` applies the
      // delta to whatever the row holds at write time instead.
      //
      // A decrement is guarded so it cannot cross zero. It used to floor with
      // `Math.max(0, ...)`, which quietly turned "remove 50" into "remove 12"
      // and reported success — `/inventory/company/adjust` refuses with a 422
      // in the same situation, and refusing is the honest answer.
      const outcome = await prisma.$transaction(async (tx) => {
        const existing = await tx.product.findFirst({ where: { id: productId, tenantId } });
        if (!existing) return { error: "not_found" as const };

        const applied = await tx.product.updateMany({
          where: {
            id: productId,
            tenantId,
            ...(delta < 0 ? { stock: { gte: Math.abs(delta) } } : {}),
          },
          data: { stock: { increment: delta } },
        });
        if (applied.count === 0) return { error: "insufficient" as const, have: existing.stock };

        const after = await tx.product.findFirst({
          where: { id: productId },
          select: { id: true, stock: true },
        });
        return { before: existing.stock, after: after!.stock, id: after!.id };
      });

      if ("error" in outcome) {
        if (outcome.error === "not_found") return reply.code(404).send({ error: "Not found" });
        return reply.code(422).send({
          error: "Insufficient stock",
          message: `Cannot remove ${Math.abs(delta)} — only ${outcome.have} in stock.`,
          available: outcome.have,
        });
      }

      void enqueueAudit({
        tenantId,
        userId: sub,
        action: "adjust_stock",
        entityType: "product",
        entityId: productId,
        diff: { before: outcome.before, after: outcome.after, delta, reason },
        ip: req.ip,
      });
      return { id: outcome.id, stock: outcome.after };
      */
    },
  );

  // POST /samples/bulk-adjust — admin bulk-import stock adjustments from CSV rows
  app.post(
    "/bulk-adjust",
    { preHandler: app.requirePermission("sample_operations", "full") },
    async (req, reply) => {
      const body = req.body as { rows?: unknown };
      if (!Array.isArray(body?.rows)) return reply.code(400).send({ error: "rows must be an array" });
      if (body.rows.length === 0) return reply.code(400).send({ error: "rows must not be empty" });
      if (body.rows.length > 1000) {
        return reply.code(413).send({ error: "Too many rows — limit is 1000 per request" });
      }

      type Result = { productName: string; status: "ok" | "error"; error?: string };
      const results: Result[] = [];
      const { tenantId, sub } = req.user;

      for (const row of body.rows) {
        const parsed = BulkAdjustRow.safeParse(row);
        if (!parsed.success) {
          results.push({ productName: String((row as Record<string, unknown>)?.productName ?? "?"), status: "error", error: parsed.error.issues[0]?.message });
          continue;
        }
        const { productName, batchNo, delta, reason, mutationId } = parsed.data;
        const product = await prisma.product.findFirst({
          where: { tenantId, name: { equals: productName, mode: "insensitive" } },
        });
        if (!product) {
          results.push({ productName, status: "error", error: "Product not found" });
          continue;
        }
        const batch = await prisma.productBatch.findFirst({
          where: { tenantId, productId: product.id, stockClass: "free_sample", batchNo: { equals: normalizeBatchNo(batchNo), mode: "insensitive" } },
        });
        if (!batch) {
          results.push({ productName, status: "error", error: `Free-sample batch ${batchNo} not found for this product` });
          continue;
        }
        try {
          await prisma.$transaction(tx => adjustBatchStock(tx, {
            tenantId, productId: product.id, batchId: batch.id, delta, reason, mutationId, actorId: sub,
          }));
          void enqueueAudit({ tenantId, userId: sub, action: "adjust_batch_stock", entityType: "product_batch",
            entityId: batch.id, diff: { productId: product.id, batchNo, delta, reason, source: "bulk_excel" }, ip: "bulk" });
          results.push({ productName, status: "ok" });
          continue;
        } catch (error) {
          results.push({ productName, status: "error", error: error instanceof Error ? error.message : "Adjustment failed" });
          continue;
        }
        /* Legacy product-only bulk adjustment removed; every row now names a batch.
        // Same correction as `/adjust`: apply the delta to the row rather than
        // to a value read a moment ago, and refuse a decrement that would cross
        // zero instead of silently shrinking it. A bulk import that quietly
        // applies less than the sheet said is worse than one that names the row
        // it could not apply.
        const applied = await prisma.product.updateMany({
          where: {
            id: product.id,
            tenantId,
            ...(delta < 0 ? { stock: { gte: Math.abs(delta) } } : {}),
          },
          data: { stock: { increment: delta } },
        });
        if (applied.count === 0) {
          results.push({
            productName,
            status: "error",
            error: `Cannot remove ${Math.abs(delta)} — only ${product.stock} in stock`,
          });
          continue;
        }
        void enqueueAudit({
          tenantId, userId: sub, action: "adjust_stock", entityType: "product",
          entityId: product.id, diff: { delta, reason, source: "bulk_csv" }, ip: "bulk",
        });
        results.push({ productName, status: "ok" });
        */
      }

      return {
        total: results.length,
        ok: results.filter(r => r.status === "ok").length,
        errors: results.filter(r => r.status === "error"),
      };
    },
  );

  app.get("/history", { preHandler: app.requirePermission("sample_operations", "read") }, async (req, reply) => {
    const parsed = HistoryQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId } = req.user;
    const { page, limit, productId, repId, from, to, q, territoryId } = parsed.data;
    const visible = await isCustodian(req.user) ? null : await operationalTerritoryIds(req.user);
    if (visible && territoryId && !visible.includes(territoryId)) {
      return reply.code(403).send({ error: "territory_out_of_scope", message: "That territory is outside your operational scope." });
    }

    const where = {
      tenantId,
      ...(territoryId
        ? { territoryId }
        : visible
          ? { territoryId: { in: visible } }
          : {}),
      ...(productId ? { productId } : {}),
      ...(from || to
        ? {
            createdAt: {
              ...(from ? { gte: new Date(from) } : {}),
              ...(to ? { lte: new Date(to) } : {}),
            },
          }
        : {}),
      ...(q
        ? {
            OR: [
              { product: { name: { contains: q, mode: "insensitive" as const } } },
              { visit: { rep: { name: { contains: q, mode: "insensitive" as const } } } },
              { visit: { doctor: { name: { contains: q, mode: "insensitive" as const } } } },
            ],
          }
        : {}),
      ...(repId ? { visit: { repId } } : {}),
    };

    const [items, total] = await Promise.all([
      prisma.sample.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          product: { select: { name: true } },
          territory: { select: { id: true, name: true } },
          batch: { select: { id: true, batchNo: true } },
          visit: { include: { rep: { select: { id: true, name: true } }, doctor: { select: { id: true, name: true } } } },
        },
      }),
      prisma.sample.count({ where }),
    ]);

    return {
      items: items.map((s) => ({
        id: s.id,
        createdAt: s.createdAt.toISOString(),
        productId: s.productId,
        productName: s.product.name,
        quantity: s.quantity,
        unitSnapshot: s.unitSnapshot ?? unitSnapshot(),
        visitId: s.visitId,
        repId: s.visit.repId,
        repName: s.visit.rep.name,
        territoryId: s.territoryId,
        territory: s.territory?.name ?? null,
        batchId: s.batchId,
        batchNo: s.batch?.batchNo ?? null,
        doctorId: s.visit.doctorId,
        doctorName: s.visit.doctor?.name ?? null,
      })),
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    };
  });

  /* ── Territory stock ───────────────────────────────────────────────────── */

  /**
   * What sits on a territory's shelf, and how much of it is spoken for.
   *
   * Scoped: a rep only ever sees the territories they hold. `/samples/inventory`
   * — the master warehouse view — is deliberately left tenant-wide as it was,
   * but a shelf is somebody's working stock and there is no reason for a rep in
   * Chennai to read Pune's.
   */
  app.get("/stock", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = StockQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub, role } = req.user;
    const { territoryId, productId } = parsed.data;

    const custodian = await isCustodian(req.user);
    const canOperateSamples = accessAtLeast(
      await permissionForUser(req.user, "sample_operations"),
      "read",
    );
    const visible = custodian
      ? "all"
      : canOperateSamples
        ? await visibleTerritories(tenantId, sub, role)
        : (await repTerritoryIds(tenantId, sub)).map((territory) => territory.id);
    if (visible !== "all" && territoryId && !visible.includes(territoryId)) {
      return reply.code(403).send({ error: "Forbidden" });
    }

    const targets = territoryId
      ? [territoryId]
      : visible === "all"
        ? (await prisma.territory.findMany({ where: { tenantId }, select: { id: true } })).map((t) => t.id)
        : visible;

    const shelves = await Promise.all(
      targets.map(async (id) => ({
        territoryId: id,
        lines: await shelfFor({ tenantId, territoryId: id, productId }),
      })),
    );

    const names = await prisma.territory.findMany({
      where: { tenantId, id: { in: targets } },
      select: { id: true, name: true, city: true },
    });
    const nameOf = new Map(names.map((t) => [t.id, t]));

    return {
      items: shelves.map((s) => ({
        territoryId: s.territoryId,
        territoryName: nameOf.get(s.territoryId)?.name ?? null,
        territoryCity: nameOf.get(s.territoryId)?.city ?? null,
        lines: s.lines,
        products: groupShelfProducts(s.lines),
        totalOnHand: s.lines.reduce((n, l) => n + l.onHand, 0),
        totalAvailable: s.lines.reduce((n, l) => n + l.available, 0),
      })),
    };
  });

  /**
   * Move stock from the master warehouse onto a territory shelf.
   *
   * Requires Full Sample Operations access. Job title alone never grants stock
   * movement; warehouse custody receives the same capability explicitly.
   */
  // ── Bulk transfer to territories, from Excel ─────────────────────────────
  // Template → preview → transfer the good rows. See sample-transfer-import.service.
  const TransferRows = z.array(z.object({
    row: z.number().int().min(2),
    values: z.record(z.string(), z.string().max(500)),
  })).min(1, "The file has no data rows.").max(MAX_TRANSFER_ROWS, `Upload at most ${MAX_TRANSFER_ROWS} rows per file.`);
  const hashTransferRows = (rows: unknown) => createHash("sha256").update(JSON.stringify(rows)).digest("hex");
  const transferPurpose = (hash: string) => `sample_transfer_import:${hash}`;

  app.get("/transfer/bulk/template", { preHandler: app.requirePermission("sample_operations", "full") }, async (req, reply) => {
    const [territories, products] = await Promise.all([
      territoryChoices(prisma as never, req.user.tenantId),
      sampleProducts(prisma as never, req.user.tenantId),
    ]);
    return reply
      .header("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .header("content-disposition", 'attachment; filename="sample-transfers-template.xlsx"')
      .send(await transferTemplate(territories, products));
  });

  app.post("/transfer/bulk/validate", { preHandler: app.requirePermission("sample_operations", "full") }, async (req, reply) => {
    const parsed = TransferRows.safeParse((req.body as { rows?: unknown })?.rows);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_rows", message: parsed.error.issues[0]?.message ?? "Invalid rows." });
    const checked = await checkTransfers(prisma as never, req.user.tenantId, parsed.data);
    const token = checked.summary.ready > 0
      ? app.jwt.sign({ sub: req.user.sub, tenantId: req.user.tenantId, role: req.user.role, typ: transferPurpose(hashTransferRows(parsed.data)) }, { expiresIn: "15m" })
      : null;
    return { summary: checked.summary, rows: checked.rows, token };
  });

  app.post("/transfer/bulk/commit", { preHandler: app.requirePermission("sample_operations", "full") }, async (req, reply) => {
    const body = req.body as { rows?: unknown; token?: unknown };
    const parsed = TransferRows.safeParse(body?.rows);
    if (!parsed.success || typeof body?.token !== "string") {
      return reply.code(400).send({ error: "invalid_rows", message: "Check the file again before transferring." });
    }
    const hash = hashTransferRows(parsed.data);
    let claim: { sub?: string; tenantId?: string; typ?: string };
    try { claim = app.jwt.verify(body.token); }
    catch { return reply.code(400).send({ error: "import_token_expired", message: "The preview expired. Upload the file again." }); }
    if (claim.sub !== req.user.sub || claim.tenantId !== req.user.tenantId || claim.typ !== transferPurpose(hash)) {
      return reply.code(400).send({ error: "import_token_mismatch", message: "The file changed after the preview. Upload it again." });
    }
    // Re-checked: stock may have moved since the preview.
    const checked = await checkTransfers(prisma as never, req.user.tenantId, parsed.data);
    const created: Array<{ row: number; code: string | null; name: string }> = [];
    const failed: Array<{ row: number; name: string; message: string }> = [];
    for (const result of checked.rows) {
      if (result.status !== "ready") continue;
      const input = checked.inputs.get(result.row)!;
      try {
        const moved = await transferToTerritory({
          tenantId: req.user.tenantId, territoryId: input.territoryId, productId: input.productId,
          quantity: input.quantity, note: input.note ?? "Bulk transfer",
          // Same key for the same file and row, so a retried import never moves stock twice.
          mutationId: `bulk:${hash.slice(0, 24)}:${result.row}`,
          actor: { userId: req.user.sub, role: req.user.role, ip: req.ip, userAgent: req.headers["user-agent"] },
        });
        if (moved.ok) created.push({ row: result.row, code: null, name: result.name });
        else failed.push({ row: result.row, name: result.name, message: `only ${moved.available} units were available` });
      } catch (error) {
        failed.push({ row: result.row, name: result.name, message: (error as Error).message });
      }
    }
    if (created.length) {
      void enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "sample_bulk_transfer", entityType: "TerritorySampleStock",
        entityId: hash.slice(0, 24), diff: { transferred: created.length, failed: failed.length } });
    }
    return {
      created, failed,
      skipped: checked.rows.filter((r) => r.status !== "ready"),
      summary: { created: created.length, failed: failed.length, skipped: checked.rows.length - checked.summary.ready },
    };
  });

  app.post(
    "/transfer",
    { preHandler: app.requirePermission("sample_operations", "full") },
    async (req, reply) => {
      const parsed = TransferBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { tenantId, sub, role } = req.user;
      const { territoryId, productId, batchId, quantity, note } = parsed.data;

      const [territory, batch] = await Promise.all([
        prisma.territory.findFirst({ where: { id: territoryId, tenantId } }),
        batchId ? prisma.productBatch.findFirst({ where: { id: batchId, tenantId, productId, stockClass: "free_sample" } }) : Promise.resolve(null),
      ]);
      if (!territory) return reply.code(404).send({ error: "Headquarter not found" });
      if (batchId && !batch) return reply.code(404).send({
        error: "free_sample_batch_not_found",
        message: "The selected batch is not a free-sample batch for this product. Use automatic FEFO or select a free-sample batch.",
      });

      let result;
      try {
        result = await transferToTerritory({
          unitVersion: parsed.data.unitVersion,
          tenantId, territoryId, productId, batchId, quantity, note,
          mutationId: parsed.data.mutationId, overrideFefo: parsed.data.overrideFefo,
          overrideReason: parsed.data.overrideReason,
          actor: { userId: sub, role, ip: req.ip, userAgent: req.headers["user-agent"] },
        });
      } catch (error) {
        if (error instanceof InventoryControlError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, details: error.details });
        throw error;
      }

      if (!result.ok) {
        return reply.code(422).send({
          error: "insufficient_usable_stock",
          message: batch ? `Batch ${batch.batchNo} has ${result.available} left.` : `Only ${result.available} usable units are available.`,
          available: result.available,
        });
      }

      void enqueueAudit({
        tenantId,
        userId: sub,
        action: "sample_transfer",
        entityType: "territory",
        entityId: territoryId,
        diff: { productId, batchId, quantity, note },
        ip: req.ip,
      });
      return { ok: true, onHand: result.onHand };
    },
  );

  /** Territory shelf → master warehouse, or written off when it cannot be used. */
  app.post(
    "/return",
    { preHandler: app.requirePermission("sample_operations", "full") },
    async (req, reply) => {
      const parsed = ReturnBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { tenantId, sub, role } = req.user;
      const { territoryId, productId, batchId, quantity, note, discard } = parsed.data;

      const result = await returnToMaster({
        unitVersion: parsed.data.unitVersion,
        tenantId,
        territoryId,
        productId,
        batchId,
        quantity,
        note,
        discard,
        mutationId: parsed.data.mutationId,
        actor: { userId: sub, role, ip: req.ip, userAgent: req.headers["user-agent"] },
      });
      if (!result.ok) {
        return reply.code(422).send({
          error: "Insufficient shelf stock",
          message: `That territory holds ${result.available} of this batch.`,
          available: result.available,
        });
      }

      void enqueueAudit({
        tenantId,
        userId: sub,
        action: discard ? "sample_write_off" : "sample_return",
        entityType: "territory",
        entityId: territoryId,
        diff: { productId, batchId, quantity, note },
        ip: req.ip,
      });
      return { ok: true };
    },
  );

  /**
   * Every movement of sample stock, newest first.
   *
   * The only thing that answers "why is this number what it is", which is the
   * question a physical count always raises.
   */
  /**
   * What can actually be planned for one day, from the one shelf it would come
   * off.
   *
   * `GET /stock` answers a different question — "every shelf this user is
   * allowed to see" — and for an admin that is every territory in the tenant.
   * The planner was reading that, so an admin picking samples for a day was
   * offered stock from territories the plan has nothing to do with, and then
   * got a 409 on save because `PUT /plans` resolves exactly one territory.
   * Display and save disagreed.
   *
   * This resolves the territory with the same call the save uses, so what is
   * offered is what can be saved. A null territory is a 200 with a reason
   * rather than an error: "nothing available" is a legitimate answer to a
   * display question, and the planner has to render it either way.
   */
  app.get("/availability", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = AvailabilityQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;
    const plannedDate = todayStart(new Date(parsed.data.date));
    const restrictToHeld = req.user.role === "mr";

    const canIssueSamples = accessAtLeast(
      await permissionForUser(req.user, "samples"),
      "write",
    );
    if (!canIssueSamples) {
      return reply.code(403).send({
        error: "sample_issue_forbidden",
        message: "Samples write access is required to issue samples during a visit.",
      });
    }

    const territoryId = await resolveTerritoryForRep({
      tenantId,
      repId: sub,
      date: plannedDate,
      doctorId: parsed.data.doctorId,
      // Reps may issue only from shelves they hold. Managers/admins can issue
      // for a doctor in their operational territory without needing a
      // RepTerritoryAssignment of their own.
      restrictToHeld,
    });

    if (territoryId) {
      const allowed = await operationalTerritoryIds(req.user);
      if (allowed !== null && !allowed.includes(territoryId)) {
        return reply.code(403).send({
          error: "territory_forbidden",
          message: "This doctor's territory is outside your operational scope.",
        });
      }
    }

    if (!territoryId) {
      const held = restrictToHeld ? await repTerritoryIds(tenantId, sub) : [];
      const reason = !restrictToHeld
        ? "entity_has_no_territory"
        : held.length === 0
          ? "no_territory_assigned"
          : "territory_ambiguous";
      return {
        territoryId: null,
        territoryName: null,
        lines: [],
        reason,
        message:
          reason === "entity_has_no_territory"
            ? "This doctor has no territory set, and no territory is set on the tour " +
              "plan for this date, so there is no shelf to plan from."
            : reason === "no_territory_assigned"
              ? "No territory is assigned to you for this date, so there is no sample shelf to use."
            : "You hold more than one territory and none of them is set for this day. " +
              "Set the territory on your tour plan for this date first.",
      };
    }

    const [lines, territory] = await Promise.all([
      shelfFor({ tenantId, territoryId }),
      prisma.territory.findFirst({
        where: { id: territoryId, tenantId },
        select: { name: true, city: true },
      }),
    ]);

    return {
      territoryId,
      territoryName: territory?.name ?? null,
      territoryCity: territory?.city ?? null,
      lines,
      products: groupShelfProducts(lines),
      reason: null,
      message: null,
    };
  });

  /**
   * Plan samples for a whole day, or a whole month, in one call.
   *
   * The tour plan is edited as a local draft and persisted by an explicit save,
   * and sample selections have to follow the same rule: picking a product must
   * not reserve anything until the day it belongs to is actually saved. The
   * per-doctor `PUT /plans` reserved the moment the picker closed, so a rep who
   * opened the picker, chose ten units and then abandoned the day had ten units
   * held against a day that was never planned.
   *
   * One transaction, so a day either saves its samples or does not. Every
   * territory is resolved first, outside it — that reads the tour plan and the
   * doctor, and holding a transaction open across those reads for a month of
   * entries is a long lock for no benefit.
   */
  app.put("/plans/bulk", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = BulkPlanBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const submittedEntries = parsed.data.entries;
    const { tenantId, sub, role } = req.user;
    const restrictToHeld = role === "mr";
    const overrideRequested = parsed.data.entries.some((entry) => entry.allocationMode === "audited_override");
    const overrideAuthorized = overrideRequested
      ? await isCustodian(req.user) || accessAtLeast(await permissionForUser(req.user, "batches"), "full")
      : false;
    if (overrideRequested && !overrideAuthorized) {
      return reply.code(403).send({
        error: "fefo_override_forbidden",
        message: "Full Batch Tracking access or warehouse custody is required to override FEFO.",
      });
    }

    const resolved: {
      doctorId: string;
      plannedDate: Date;
      territoryId: string;
      tourPlanId: string | null;
      lines: { productId: string; batchId: string; quantity: number }[];
    }[] = [];
    const draftUsed = new Map<string, number>();
    const overrideAudits: Array<{
      doctorId: string;
      territoryId: string;
      date: string;
      productId: string;
      reason: string;
      recommended: Array<{ batchId: string; quantity: number }>;
      selected: Array<{ batchId: string; quantity: number }>;
    }> = [];

    for (const entry of parsed.data.entries) {
      const plannedDate = todayStart(new Date(entry.date));

      const territoryId = await resolveTerritoryForRep({
        tenantId,
        repId: sub,
        date: plannedDate,
        doctorId: entry.doctorId,
        restrictToHeld,
      });
      if (!territoryId) {
        return reply.code(409).send({
          error: "territory_ambiguous",
          message:
            "No territory could be resolved for " +
            `${plannedDate.toISOString().slice(0, 10)}. ` +
            "Set the territory on your tour plan for that date first.",
        });
      }

      const doctor = await prisma.doctor.findFirst({
        where: { id: entry.doctorId, tenantId },
        select: { id: true },
      });
      if (!doctor) {
        return reply.code(404).send({ error: "Doctor not found", doctorId: entry.doctorId });
      }

      const month = `${plannedDate.getUTCFullYear()}-${String(plannedDate.getUTCMonth() + 1).padStart(2, "0")}`;
      const tourPlan = await prisma.tourPlan.findFirst({
        where: { tenantId, repId: sub, month },
        select: { id: true },
      });

      const requestedByProduct = new Map<string, { quantity: number; batches: Map<string, number>; productLevel: boolean }>();
      for (const line of entry.lines) {
        const current = requestedByProduct.get(line.productId) ?? {
          quantity: 0,
          batches: new Map<string, number>(),
          productLevel: false,
        };
        current.quantity += line.quantity;
        current.productLevel ||= !line.batchId;
        if (line.batchId) current.batches.set(line.batchId, (current.batches.get(line.batchId) ?? 0) + line.quantity);
        requestedByProduct.set(line.productId, current);
      }

      const allocatedLines: { productId: string; batchId: string; quantity: number }[] = [];
      for (const [productId, requested] of requestedByProduct) {
        const [shelf, existing] = await Promise.all([
          shelfFor({ tenantId, territoryId, productId }),
          prisma.samplePlan.findMany({
            where: { tenantId, repId: sub, plannedDate, doctorId: entry.doctorId, productId },
            select: { batchId: true, plannedQty: true },
          }),
        ]);
        const existingByBatch = new Map(existing.map((line) => [line.batchId, line.plannedQty]));
        if (requested.quantity === 0) {
          // Product-first clients clear every persisted allocation for the
          // product. Legacy clients send the batch they are clearing; include
          // that explicit batch even when the row is not present in the
          // preloaded result so a stale/offline zero remains an idempotent
          // delete rather than silently doing nothing.
          const batchesToClear = new Set([
            ...existing.map((line) => line.batchId),
            ...requested.batches.keys(),
          ]);
          for (const batchId of batchesToClear) {
            allocatedLines.push({ productId, batchId, quantity: 0 });
          }
          continue;
        }
        let remaining = requested.quantity;
        const recommended = new Map<string, number>();
        for (const batch of shelf.filter((line) => !line.held)) {
          const key = `${territoryId}:${batch.batchId}`;
          const capacity = Math.max(0,
            batch.available + (existingByBatch.get(batch.batchId) ?? 0) - (draftUsed.get(key) ?? 0));
          const quantity = Math.min(remaining, capacity);
          if (quantity > 0) {
            recommended.set(batch.batchId, quantity);
            remaining -= quantity;
          }
          if (remaining === 0) break;
        }
        if (remaining > 0) {
          return reply.code(409).send({
            error: "insufficient_sample_stock",
            productId,
            requested: requested.quantity,
            available: requested.quantity - remaining,
          });
        }
        const selected = [...requested.batches].filter(([, quantity]) => quantity > 0);
        const mismatch = !requested.productLevel
          && (selected.length !== recommended.size || selected.some(([batchId, quantity]) => recommended.get(batchId) !== quantity));
        let chosen = [...recommended];
        if (mismatch) {
          if (entry.allocationMode !== "audited_override") {
            return reply.code(409).send({
              error: "fefo_conflict",
              message: "The selected batch is not the FEFO allocation. Use the recommendation or submit an authorized override with a reason.",
              productId,
              recommendedAllocation: [...recommended].map(([batchId, quantity]) => ({ batchId, quantity })),
            });
          }
          if (!entry.overrideReason) {
            return reply.code(400).send({
              error: "fefo_override_reason_required",
              field: "overrideReason",
              message: "Explain why the FEFO recommendation is being overridden.",
            });
          }
          for (const [batchId, quantity] of selected) {
            const batch = shelf.find((line) => line.batchId === batchId && !line.held);
            const key = `${territoryId}:${batchId}`;
            const capacity = batch
              ? Math.max(0, batch.available + (existingByBatch.get(batchId) ?? 0) - (draftUsed.get(key) ?? 0))
              : 0;
            if (!batch || quantity > capacity) {
              return reply.code(409).send({
                error: "batch_unusable",
                productId,
                batchId,
                message: "The override batch is expired, held, or has insufficient available sample stock.",
                recommendedAllocation: [...recommended].map(([id, amount]) => ({ batchId: id, quantity: amount })),
              });
            }
          }
          chosen = selected;
          overrideAudits.push({
            doctorId: entry.doctorId,
            territoryId,
            date: plannedDate.toISOString().slice(0, 10),
            productId,
            reason: entry.overrideReason,
            recommended: [...recommended].map(([batchId, quantity]) => ({ batchId, quantity })),
            selected: selected.map(([batchId, quantity]) => ({ batchId, quantity })),
          });
        }
        for (const [batchId, quantity] of chosen) {
          const key = `${territoryId}:${batchId}`;
          draftUsed.set(key, (draftUsed.get(key) ?? 0) + quantity);
          allocatedLines.push({ productId, batchId, quantity });
        }
      }

      resolved.push({
        doctorId: entry.doctorId,
        plannedDate,
        territoryId,
        tourPlanId: tourPlan?.id ?? null,
        lines: allocatedLines,
      });
    }

    // Capacity is checked and taken inside one transaction, per territory.
    //
    // Advisory reservations were not enough: `available` subtracted everybody's
    // plans on screen, but nothing stopped two reps planning the same last unit
    // at the same moment, or one rep planning it twice on two different days.
    // The shelf row is the lock — see `reservePlanCapacity`.
    const conflicts = await prisma
      .$transaction(async (tx) => {
        const byTerritory = new Map<string, typeof resolved>();
        for (const entry of resolved) {
          (byTerritory.get(entry.territoryId) ?? byTerritory.set(entry.territoryId, []).get(entry.territoryId)!)
            .push(entry);
        }

        const found: PlanCapacityConflict[] = [];
        for (const [territoryId, entries] of byTerritory) {
          const wanted = new Map<string, { productId: string; quantity: number }>();
          for (const entry of entries) {
            for (const line of entry.lines) {
              if (line.quantity <= 0) continue;
              const at = wanted.get(line.batchId);
              wanted.set(line.batchId, {
                productId: line.productId,
                quantity: (at?.quantity ?? 0) + line.quantity,
              });
            }
          }
          found.push(
            ...(await reservePlanCapacity(tx, {
              tenantId,
              territoryId,
              wanted,
              // This save replaces its own previous lines, so they must not
              // count against it — otherwise re-saving an unchanged plan would
              // collide with itself.
              exclude: entries.map((e) => ({
                repId: sub,
                plannedDate: e.plannedDate,
                doctorId: e.doctorId,
              })),
            })),
          );
        }
        if (found.length) return found;

        await writeEntries(tx);
        return [];
      })
      .catch((error) => {
        throw error;
      });

    if (conflicts.length) {
      return reply.code(409).send({
        error: "insufficient_sample_stock",
        message:
          "Somebody else planned these units first. Reduce the quantity or pick another batch.",
        conflicts,
      });
    }

    for (const override of overrideAudits) {
      void enqueueAudit({
        tenantId,
        userId: sub,
        action: "fefo_override",
        entityType: "sample_plan",
        entityId: `${override.doctorId}:${override.date}:${override.productId}`,
        diff: override,
        ip: req.ip,
      });
    }

    return {
      ok: true,
      entries: resolved.length,
      allocations: resolved.map((entry) => ({
        doctorId: entry.doctorId,
        date: entry.plannedDate.toISOString().slice(0, 10),
        territoryId: entry.territoryId,
        lines: entry.lines,
      })),
    };

    async function writeEntries(tx: Prisma.TransactionClient) {
      const products = await tx.product.findMany({ where: { tenantId, id: { in: resolved.flatMap(entry => entry.lines.map(line => line.productId)) } }, select: { id:true, ...UNIT_SELECT } });
      const byProduct = new Map(products.map(product => [product.id,product]));
      for (const input of submittedEntries.flatMap(entry => entry.lines)) {
        const product=byProduct.get(input.productId);
        if (input.quantity > 0 && !product) throw Object.assign(new Error('Product not found.'),{statusCode:404});
        if (product) assertUnitVersion(input,product);
      }
      for (const entry of resolved) {
        for (const line of entry.lines) {
          const where = {
            tenantId,
            repId: sub,
            plannedDate: entry.plannedDate,
            doctorId: entry.doctorId,
            productId: line.productId,
            batchId: line.batchId,
          };
          if (line.quantity <= 0) {
            await tx.samplePlan.deleteMany({ where });
            continue;
          }
          await tx.samplePlan.upsert({
            where: {
              tenantId_repId_plannedDate_doctorId_productId_batchId: where,
            },
            create: {
              ...where,
              territoryId: entry.territoryId,
              tourPlanId: entry.tourPlanId,
              plannedQty: line.quantity,
              unitSnapshot: unitSnapshot(byProduct.get(line.productId)),
            },
            update: {
              plannedQty: line.quantity,
              territoryId: entry.territoryId,
              tourPlanId: entry.tourPlanId,
            },
          });
        }
      }
    }
  });

  app.get("/ledger", { preHandler: app.requirePermission("sample_operations", "read") }, async (req, reply) => {
    const parsed = LedgerQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub, role } = req.user;
    const { territoryId, productId, page, limit } = parsed.data;

    const visible = await isCustodian(req.user) ? "all" : await visibleTerritories(tenantId, sub, role);
    if (visible !== "all" && territoryId && !visible.includes(territoryId)) {
      return reply.code(403).send({ error: "Forbidden" });
    }

    const where = {
      tenantId,
      ...(productId ? { productId } : {}),
      ...(territoryId
        ? { territoryId }
        : visible === "all"
          ? {}
          : { territoryId: { in: visible } }),
    };

    const [rows, total] = await Promise.all([
      prisma.sampleStockTxn.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true, type: true, quantity: true, unitSnapshot: true, unbacked: true, note: true, createdAt: true,
          territory: { select: { id: true, name: true } },
          product: { select: { id: true, name: true } },
          batch: { select: { id: true, batchNo: true, expiryDate: true } },
          holder: { select: { id: true, name: true } },
          visitId: true,
        },
      }),
      prisma.sampleStockTxn.count({ where }),
    ]);

    return {
      items: rows.map((r) => ({
        id: r.id,
        type: r.type,
        quantity: r.quantity,
        unitSnapshot: r.unitSnapshot ?? unitSnapshot(),
        unbacked: r.unbacked,
        note: r.note,
        createdAt: r.createdAt,
        territoryId: r.territory.id,
        territoryName: r.territory.name,
        productId: r.product.id,
        productName: r.product.name,
        batchId: r.batch.id,
        batchNo: r.batch.batchNo,
        expiryDate: r.batch.expiryDate,
        byUserId: r.holder?.id ?? null,
        byUserName: r.holder?.name ?? null,
        visitId: r.visitId,
      })),
      total,
      page,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  });

  /* ── Planned samples ───────────────────────────────────────────────────── */

  /**
   * What a rep has planned to hand out, by day.
   *
   * Ordinary Samples access is self-scoped. Team plan visibility requires the
   * separate Sample Operations permission; planning for somebody else is not
   * a flow that exists, so it is never allowed here either.
   */
  app.get("/plans", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = PlanQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;
    const { from, to, doctorId } = parsed.data;
    const canReadTeamSamples = accessAtLeast(
      await permissionForUser(req.user, "sample_operations"),
      "read",
    );
    const scope = canReadTeamSamples
      ? await repScopeWhere(req.user, parsed.data.repId)
      : parsed.data.repId && parsed.data.repId !== sub
        ? { ok: false as const }
        : { ok: true as const, where: { repId: sub } };
    if (!scope.ok) return reply.code(403).send({ error: "Forbidden" });

    const rows = await prisma.samplePlan.findMany({
      where: {
        tenantId,
        // `repScopeWhere` already resolves this to the right clause: the
        // requested rep when a manager asks for one, the visible set otherwise.
        ...scope.where,
        ...(doctorId ? { doctorId } : {}),
        ...(from || to
          ? { plannedDate: { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lt: new Date(to) } : {}) } }
          : {}),
      },
      orderBy: [{ plannedDate: "asc" }, { doctorId: "asc" }],
      select: {
        id: true, plannedDate: true, plannedQty: true, fulfilledAt: true, doctorId: true, territoryId: true, unitSnapshot:true,
        doctor: { select: { name: true } },
        product: { select: { id: true, name: true } },
        batch: { select: { id: true, batchNo: true, expiryDate: true } },
      },
    });

    return {
      items: rows.map((r) => ({
        id: r.id,
        plannedDate: r.plannedDate,
        plannedQty: r.plannedQty,
        unitSnapshot:r.unitSnapshot ?? unitSnapshot(),
        fulfilledAt: r.fulfilledAt,
        doctorId: r.doctorId,
        doctorName: r.doctor.name,
        territoryId: r.territoryId,
        productId: r.product.id,
        productName: r.product.name,
        batchId: r.batch.id,
        batchNo: r.batch.batchNo,
        expiryDate: r.batch.expiryDate,
      })),
    };
  });

  /**
   * Plan samples for one doctor on one day.
   *
   * Upserted rather than appended, so editing a plan is idempotent and the
   * tour-plan screen can save the same day repeatedly without stacking
   * duplicate rows. A quantity of zero removes the line — that is what
   * unticking a product means, and it keeps the client from needing a separate
   * delete call per row.
   *
   * Nothing is deducted here. A plan is only a plan: the units stay on the
   * shelf until they are actually handed over, and `shelfFor` derives what is
   * spoken for by summing these rows.
   */
  app.put("/plans", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = LegacyPlanBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub, role } = req.user;
    const { doctorId, date, lines } = parsed.data;

    // Midnight UTC, matching `dayBounds()` — the DCR variance join is on this
    // exact value and misses if the time-of-day survives.
    const plannedDate = todayStart(new Date(date));

    // Same rule the availability query uses, so what the planner offers is
    // what this accepts.
    const territoryId = await resolveTerritoryForRep({
      tenantId,
      repId: sub,
      date: plannedDate,
      doctorId,
      restrictToHeld: role === "mr",
    });
    if (!territoryId) {
      return reply.code(409).send({
        error: "territory_ambiguous",
        message:
          "You hold more than one territory and none of them is set for this day. " +
          "Set the territory on your tour plan for this date first.",
      });
    }

    const doctor = await prisma.doctor.findFirst({ where: { id: doctorId, tenantId } });
    if (!doctor) return reply.code(404).send({ error: "Doctor not found" });

    // Which tour plan this line belongs to, so a rejected plan stops reserving.
    //
    // Looked up rather than required from the client: the month is derivable
    // from the date, the plan is unique per (tenant, rep, month), and a client
    // passing its own id could attach lines to somebody else's plan. Null when
    // no plan exists yet — the line still reserves on its date alone, exactly as
    // it did before this link existed.
    const month = `${plannedDate.getUTCFullYear()}-${String(plannedDate.getUTCMonth() + 1).padStart(2, "0")}`;
    const tourPlan = await prisma.tourPlan.findFirst({
      where: { tenantId, repId: sub, month },
      select: { id: true },
    });

    await prisma.$transaction(async (tx) => {
      const products = await tx.product.findMany({ where: { tenantId, id: { in: lines.map(line => line.productId) } }, select: { id:true, ...UNIT_SELECT } });
      const byProduct = new Map(products.map(product => [product.id,product]));
      for (const line of lines) {
        const product = byProduct.get(line.productId);
        if (!product) throw Object.assign(new Error('Product not found.'), {statusCode:404});
        assertUnitVersion(line,product);
        const key = {
          tenantId_repId_plannedDate_doctorId_productId_batchId: {
            tenantId, repId: sub, plannedDate, doctorId,
            productId: line.productId, batchId: line.batchId,
          },
        };
        if (line.quantity <= 0) {
          await tx.samplePlan.deleteMany({
            where: {
              tenantId, repId: sub, plannedDate, doctorId,
              productId: line.productId, batchId: line.batchId,
            },
          });
          continue;
        }
        await tx.samplePlan.upsert({
          where: key,
          create: {
            tenantId, repId: sub, territoryId, plannedDate, doctorId,
            tourPlanId: tourPlan?.id ?? null,
            productId: line.productId, batchId: line.batchId, plannedQty: line.quantity,
            unitSnapshot: unitSnapshot(product),
          },
          // Re-stamped on update: the first save of a month can land before the
          // tour plan row exists, and the next one should attach it rather than
          // leaving the line permanently unlinked.
          update: { plannedQty: line.quantity, territoryId, tourPlanId: tourPlan?.id ?? null },
        });
      }
    });

    return { ok: true, territoryId, plannedDate };
  });
};
