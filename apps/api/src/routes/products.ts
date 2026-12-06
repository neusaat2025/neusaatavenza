import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { uploadFile, storageKeys, publicAssetUrl, requestOrigin } from "../lib/storage.js";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { productMasterWorkbook } from "../services/inventory-workbooks.service.js";
import { COUNT_UNITS, CONTENT_UNITS, PRODUCT_FORMS, catalogueUnit, canonicalUnit, unitInputFields, unitMetadata, type UnitMetadata } from '../services/product-units.js';
import { productUnitChange } from '../services/product-unit-config.service.js';
import { permissionForUser } from './rbac.js';
import { enqueueAudit } from '../queues.js';

const ProductBody = z.object({
  ...unitInputFields,
  name: z.string().min(1).max(120),
  category: z.string().min(1).max(60),
  mrp: z.coerce.number().positive(),
  purchaseRate: z.coerce.number().min(0).optional().nullable(),
  pts: z.coerce.number().positive().optional().nullable(),
  ptr: z.coerce.number().positive().optional().nullable(),
  hsnCode: z.string().max(20).optional().nullable(),
  gstPercent: z.coerce.number().min(0).max(28).optional().nullable(),
  packSize: z.coerce.number().int().positive().default(1),
  reorderThreshold: z.coerce.number().int().min(0).default(50),
  stock: z.coerce.number().int().min(0).default(0),
  samplePackSize: z.coerce.number().int().positive().default(1),
  maxSamplePacksPerIssue: z.coerce.number().int().positive().max(100).default(3),
  maxSamplePacksRollingYear: z.coerce.number().int().positive().max(1000).default(12),
  sampleUnitValue: z.coerce.number().min(0).optional().nullable(),
  sampleValuationBasis: z.string().trim().max(80).optional().nullable(),
  sampleRestricted: z.boolean().default(false),
  /** "Available as sample": listed on the Samples page and may receive sample stock. */
  sampleEnabled: z.boolean().default(false),
  principalId: z.string().optional().nullable(),
  imageUrl: z.string().url().optional().nullable(),
});

const ListQuery = z.object({
  q: z.string().optional(),
  category: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  // Allow up to 500 so template download can fetch all products in one call
  limit: z.coerce.number().int().min(1).max(500).default(50),
});

/**
 * A Yes/No cell. `z.coerce.boolean()` turned the text "false" into true (any
 * non-empty string is truthy), so a sheet saying sampleRestricted = false
 * restricted the product. Yes/No, true/false and 1/0 are read for what they say;
 * anything else is an error naming the row.
 */
const yesNo = z.preprocess((value) => {
  if (typeof value === "boolean" || value == null || value === "") return value === "" ? undefined : value;
  const text = String(value).trim().toLowerCase();
  if (["yes", "y", "true", "1"].includes(text)) return true;
  if (["no", "n", "false", "0"].includes(text)) return false;
  return value;
}, z.boolean({ invalid_type_error: "must be Yes or No" }).optional());

/** The product form's three choices; the upload template offers the same dropdown. */
const SAMPLE_VALUATION_BASES = ["purchase_rate", "price_to_stockist", "configured_sample_value"] as const;

const BulkRow = z.object({
  ...unitInputFields,
  id: z.string().optional(), // if provided → update by ID; empty → upsert by name
  name: z.string().min(1),
  category: z.string().min(1),
  mrp: z.coerce.number().positive(),
  purchaseRate: z.coerce.number().min(0).optional(),
  pts: z.coerce.number().positive().optional(),
  ptr: z.coerce.number().positive().optional(),
  hsnCode: z.string().optional(),
  gstPercent: z.coerce.number().min(0).max(28).optional(),
  packSize: z.coerce.number().int().positive().optional(),
  reorderThreshold: z.coerce.number().int().min(0).optional(),
  stock: z.coerce.number().int().min(0).optional(),
  samplePackSize: z.coerce.number().int().positive().optional(),
  maxSamplePacksPerIssue: z.coerce.number().int().positive().max(100).optional(),
  maxSamplePacksRollingYear: z.coerce.number().int().positive().max(1000).optional(),
  sampleUnitValue: z.coerce.number().min(0).optional(),
  sampleValuationBasis: z.preprocess((v) => (typeof v === "string" && !v.trim() ? undefined : v),
    z.enum(SAMPLE_VALUATION_BASES, { errorMap: () => ({ message: "sampleValuationBasis must be purchase_rate, price_to_stockist or configured_sample_value" }) }).optional()),
  sampleRestricted: yesNo,
  /** V3 column. Absent from V2 files, which leave the setting unchanged. */
  availableAsSample: yesNo,
});

const BulkBody = z.object({ rows: z.array(z.unknown()).min(1).max(2000) });
const BulkCommitBody = BulkBody.extend({ token: z.string().min(20) });
type ProductBulkRow = z.infer<typeof BulkRow>;

const rowsHash = (rows: unknown[]) => createHash("sha256").update(JSON.stringify(rows)).digest("hex");

async function validateProductBulk(db: Prisma.TransactionClient | typeof prisma, tenantId: string, rows: unknown[]) {
  const errors: Array<{ row: number; name: string; error: string }> = [];
  const valid: Array<{ row: number; data: ProductBulkRow; existingId: string | null; action: "created" | "updated" }> = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const parsed = BulkRow.safeParse(row);
    const name = String((row as Record<string, unknown> | null)?.name ?? "?");
    if (!parsed.success) {
      errors.push({ row: index + 2, name, error: parsed.error.issues.map(issue => issue.message).join("; ") });
      continue;
    }
    const d = parsed.data;
    const key = d.name.trim().toLocaleLowerCase();
    if ((d.id && seenIds.has(d.id)) || (!d.id && seenNames.has(key))) {
      errors.push({ row: index + 2, name: d.name, error: "The same product appears more than once in this workbook." });
      continue;
    }
    if (d.id) seenIds.add(d.id); else seenNames.add(key);
    if (!d.id && await db.product.count({ where: { tenantId, name: { equals:d.name, mode:'insensitive' } } }) > 1) {
      errors.push({row:index+2,name:d.name,error:'Multiple products match this name. Supply the immutable product ID.'});
      continue;
    }
    const existing = d.id
      ? await db.product.findFirst({ where: { id: d.id, tenantId } })
      : await db.product.findFirst({ where: { tenantId, name: { equals: d.name, mode: "insensitive" } } });
    if (d.id && !existing) {
      errors.push({ row: index + 2, name: d.name, error: "Product ID was not found in this tenant." });
      continue;
    }
    // V1 templates exported stock. It is accepted only as a read-only snapshot;
    // any attempted change remains a batch adjustment/receipt operation.
    if (d.stock != null && d.stock !== 0) {
      if (!existing || d.stock !== existing.stock) {
        errors.push({ row: index + 2, name: d.name, error: "Stock cannot be changed in Product Master. Use Receive Batch Stock." });
        continue;
      }
    }
    try {
      if (!existing && d.quantityUnit && (d.samplePackSize ?? 1) !== 1) throw new Error('New whole-pack products must use one transaction unit per sample pack.');
      if (existing?.wholePackSampling && d.samplePackSize !== undefined && d.samplePackSize !== 1) throw new Error('Whole-pack products must use one transaction unit per sample pack.');
      await productUnitChange(db, tenantId, d, existing);
    }
    catch (error) { errors.push({row:index+2,name:d.name,error:(error as Error).message}); continue; }
    valid.push({ row: index + 2, data: d, existingId: existing?.id ?? null, action: existing ? "updated" : "created" });
  }
  return { valid, errors };
}

async function commitProductBulk(db: Prisma.TransactionClient, tenantId: string, rows: unknown[]) {
  const checked = await validateProductBulk(db, tenantId, rows);
  if (checked.errors.length) throw Object.assign(new Error("Workbook no longer validates."), { bulkErrors: checked.errors });
  let created = 0;
  let updated = 0;
  for (const item of checked.valid) {
    const d = item.data;
    const current = item.existingId ? await db.product.findFirst({where:{id:item.existingId,tenantId}}) : null;
    const units = await productUnitChange(db,tenantId,d,current);
    const data = {
      ...units,
      name: d.name.trim(), category: d.category.trim(), mrp: d.mrp,
      ...(d.purchaseRate != null ? { purchaseRate: d.purchaseRate } : {}),
      ...(d.pts != null ? { pts: d.pts } : {}), ...(d.ptr != null ? { ptr: d.ptr } : {}),
      ...(d.hsnCode != null ? { hsnCode: d.hsnCode.trim() || null } : {}),
      ...(d.gstPercent != null ? { gstPercent: d.gstPercent } : {}),
      ...(d.packSize != null ? { packSize: d.packSize } : {}),
      ...(d.reorderThreshold != null ? { reorderThreshold: d.reorderThreshold } : {}),
      ...(d.samplePackSize != null ? { samplePackSize: d.samplePackSize } : {}),
      ...(d.maxSamplePacksPerIssue != null ? { maxSamplePacksPerIssue: d.maxSamplePacksPerIssue } : {}),
      ...(d.maxSamplePacksRollingYear != null ? { maxSamplePacksRollingYear: d.maxSamplePacksRollingYear } : {}),
      ...(d.sampleUnitValue != null ? { sampleUnitValue: d.sampleUnitValue } : {}),
      ...(d.sampleValuationBasis != null ? { sampleValuationBasis: d.sampleValuationBasis.trim() || null } : {}),
      ...(d.sampleRestricted != null ? { sampleRestricted: d.sampleRestricted } : {}),
      ...(d.availableAsSample != null ? { sampleEnabled: d.availableAsSample } : {}),
    };
    if (item.existingId) {
      await db.product.update({ where: { id: item.existingId }, data });
      updated++;
    } else {
      await db.product.create({ data: { tenantId, ...data, stock: 0, packSize: d.packSize ?? 1, reorderThreshold: d.reorderThreshold ?? 50,
        samplePackSize: d.samplePackSize ?? 1, maxSamplePacksPerIssue: d.maxSamplePacksPerIssue ?? 3,
        wholePackSampling:!!d.quantityUnit,
        maxSamplePacksRollingYear: d.maxSamplePacksRollingYear ?? 12 } });
      created++;
    }
  }
  return { total: checked.valid.length, created, updated, errors: [] as Array<{ name: string; error: string }> };
}

/**
 * `origin` is required to make the image loadable.
 *
 * `imageUrl` is stored as the object-storage URL, and storage is not reachable
 * from a browser — the bucket is private and, in this deployment, MinIO answers
 * a direct GET with 403. Every readable asset has to be rewritten to
 * `GET /api/v1/files/<key>`, which proxies it through the API. Branding and
 * avatars already did this; products never did, so product images uploaded
 * fine and then failed to load.
 */
function productRow(p: UnitMetadata & {
  id: string; name: string; category: string; mrp: unknown; purchaseRate?: unknown; pts?: unknown; ptr?: unknown;
  hsnCode?: string | null; gstPercent?: unknown; packSize: number; reorderThreshold: number;
  stock: number; principalId?: string | null; imageUrl?: string | null; createdAt: Date;
  samplePackSize: number; maxSamplePacksPerIssue: number; maxSamplePacksRollingYear: number;
  sampleUnitValue?: unknown; sampleValuationBasis?: string | null; sampleRestricted: boolean; sampleEnabled?: boolean;
}, origin: string | null) {
  return {
    ...unitMetadata(p),
    id: p.id,
    name: p.name,
    category: p.category,
    mrp: Number(p.mrp),
    purchaseRate: p.purchaseRate != null ? Number(p.purchaseRate) : null,
    pts: p.pts != null ? Number(p.pts) : null,
    ptr: p.ptr != null ? Number(p.ptr) : null,
    hsnCode: p.hsnCode ?? null,
    gstPercent: p.gstPercent != null ? Number(p.gstPercent) : null,
    packSize: p.packSize,
    reorderThreshold: p.reorderThreshold,
    stock: p.stock,
    samplePackSize: p.samplePackSize,
    maxSamplePacksPerIssue: p.maxSamplePacksPerIssue,
    maxSamplePacksRollingYear: p.maxSamplePacksRollingYear,
    sampleUnitValue: p.sampleUnitValue != null ? Number(p.sampleUnitValue) : null,
    sampleValuationBasis: p.sampleValuationBasis ?? null,
    sampleRestricted: p.sampleRestricted,
    sampleEnabled: p.sampleEnabled ?? false,
    principalId: p.principalId ?? null,
    imageUrl: publicAssetUrl(p.imageUrl, origin),
    createdAt: p.createdAt.toISOString(),
  };
}

export const productRoutes: FastifyPluginAsync = async (app) => {
  app.get('/unit-catalogue', {preHandler:app.authenticate}, async req => {
    const custom = await prisma.productUnitEntry.findMany({where:{tenantId:req.user.tenantId},orderBy:{code:'asc'}});
    return {
      countUnits: [...COUNT_UNITS.map(catalogueUnit), ...custom.filter(entry => entry.kind === 'count')],
      contentUnits: [...CONTENT_UNITS.map(catalogueUnit), ...custom.filter(entry => entry.kind === 'count')],
      forms: [...PRODUCT_FORMS.map(code => ({code,singular:code})), ...custom.filter(entry => entry.kind === 'form')],
    };
  });
  app.post('/unit-catalogue', {preHandler:app.authenticate}, async (req,reply) => {
    if (await permissionForUser(req.user,'products') !== 'full') return reply.code(403).send({message:'Full Product permission is required.'});
    const parsed = z.object({kind:z.enum(['count','form']),singular:z.string().trim().min(1).max(60).regex(/^[\p{L}][\p{L}\p{N} -]*$/u),plural:z.string().trim().min(1).max(60)}).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({error:parsed.error.flatten()});
    const {kind,singular,plural} = parsed.data;
    const code = singular.toLowerCase().replace(/\s+/g,' ');
    if ([...CONTENT_UNITS,...PRODUCT_FORMS].includes(code as never)) return reply.code(409).send({message:'This entry already exists in the standard catalogue.'});
    const custom = await prisma.productUnitEntry.findMany({where:{tenantId:req.user.tenantId}});
    for (const label of [code,plural.toLowerCase().replace(/\s+/g,' ')]) {
      let recognised = false;
      try { canonicalUnit(label,true,custom); recognised = true; } catch { /* An unknown label may be a new count unit. */ }
      if (recognised || custom.some(entry => [entry.code,entry.singular.toLowerCase(),entry.plural.toLowerCase()].includes(label))) return reply.code(409).send({message:'This label is already a unit or alias in the catalogue.'});
    }
    const entry = await prisma.productUnitEntry.upsert({where:{tenantId_kind_code:{tenantId:req.user.tenantId,kind,code}},create:{tenantId:req.user.tenantId,kind,code,singular,plural},update:{}});
    void enqueueAudit({tenantId:req.user.tenantId,userId:req.user.sub,action:'product_unit_catalogue_created',entityType:'product_unit_entry',entityId:entry.id,diff:{kind,code,singular,plural},ip:req.ip});
    return reply.code(201).send(entry);
  });
  app.get("/bulk/template", { preHandler: app.requireRoleOrCustody(["admin", "super_admin"]) }, async (req, reply) => {
    const products = await prisma.product.findMany({ where: { tenantId: req.user.tenantId }, orderBy: { name: "asc" } });
    const custom = await prisma.productUnitEntry.findMany({where:{tenantId:req.user.tenantId}});
    const workbook = await productMasterWorkbook(products,custom);
    return reply.header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .header("Content-Disposition", 'attachment; filename="avenza-products-template-v5.xlsx"').send(workbook);
  });
  // GET /products
  app.get("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId } = req.user;
    const { q, category, page, limit } = parsed.data;

    const where = {
      tenantId,
      ...(q ? { name: { contains: q, mode: "insensitive" as const } } : {}),
      ...(category ? { category: { contains: category, mode: "insensitive" as const } } : {}),
    };

    const [items, total] = await Promise.all([
      prisma.product.findMany({ where, orderBy: { name: "asc" }, skip: (page - 1) * limit, take: limit }),
      prisma.product.count({ where }),
    ]);

    const origin = requestOrigin(req);
    return { items: items.map((p) => productRow(p, origin)), total, page, limit };
  });

  // POST /products
  app.post("/", { preHandler: app.requireRoleOrCustody(["admin", "super_admin"]) }, async (req, reply) => {
    const parsed = ProductBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId } = req.user;
    const d = parsed.data;
    if (d.stock !== 0) return reply.code(400).send({ error: "batch_receipt_required", message: "Opening stock must be received with a batch number and expiry date in Batch Tracking." });

    const units = await productUnitChange(prisma, tenantId, d);
    if (d.quantityUnit && d.samplePackSize !== 1) return reply.code(400).send({message:'New whole-pack products must use one transaction unit per sample pack.'});
    const product = await prisma.product.create({
      data: {
        ...units,
        tenantId,
        name: d.name,
        category: d.category,
        mrp: d.mrp,
        purchaseRate: d.purchaseRate ?? undefined,
        pts: d.pts ?? undefined,
        ptr: d.ptr ?? undefined,
        hsnCode: d.hsnCode ?? undefined,
        gstPercent: d.gstPercent ?? undefined,
        packSize: d.packSize,
        reorderThreshold: d.reorderThreshold,
        samplePackSize: d.samplePackSize,
        wholePackSampling:!!d.quantityUnit,
        maxSamplePacksPerIssue: d.maxSamplePacksPerIssue,
        maxSamplePacksRollingYear: d.maxSamplePacksRollingYear,
        sampleUnitValue: d.sampleUnitValue ?? undefined,
        sampleValuationBasis: d.sampleValuationBasis ?? undefined,
        sampleRestricted: d.sampleRestricted,
        sampleEnabled: d.sampleEnabled,
        stock: 0,
        imageUrl: d.imageUrl ?? undefined,
        ...(d.principalId ? { principalId: d.principalId } : {}),
      },
    });

    if (product.quantityUnit) void enqueueAudit({tenantId,userId:req.user.sub,action:'product_units_configured',entityType:'product',entityId:product.id,diff:unitMetadata(product),ip:req.ip});
    return reply.code(201).send(productRow(product, requestOrigin(req)));
  });

  // PATCH /products/:id
  app.patch("/:id", { preHandler: app.requireRoleOrCustody(["admin", "super_admin"]) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = ProductBody.partial().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId } = req.user;

    const existing = await prisma.product.findFirst({ where: { id, tenantId } });
    if (!existing) return reply.code(404).send({ error: "Product not found" });

    const d = parsed.data;
    if (d.stock != null && d.stock !== existing.stock) return reply.code(400).send({ error: "batch_adjustment_required", message: "Stock is calculated from batches. Use an audited batch adjustment." });
    const product = await prisma.$transaction(async tx => {
      const current = await tx.product.findFirstOrThrow({where:{id,tenantId}});
      if (current.wholePackSampling && d.samplePackSize !== undefined && d.samplePackSize !== 1) throw Object.assign(new Error('Whole-pack products must use one transaction unit per sample pack.'),{statusCode:400});
      const units = await productUnitChange(tx, tenantId, d, current);
      return tx.product.update({
      where: { id },
      data: {
        ...units,
        ...(d.name != null ? { name: d.name } : {}),
        ...(d.category != null ? { category: d.category } : {}),
        ...(d.mrp != null ? { mrp: d.mrp } : {}),
        ...(d.purchaseRate !== undefined ? { purchaseRate: d.purchaseRate } : {}),
        ...(d.pts !== undefined ? { pts: d.pts } : {}),
        ...(d.ptr !== undefined ? { ptr: d.ptr } : {}),
        ...(d.hsnCode !== undefined ? { hsnCode: d.hsnCode } : {}),
        ...(d.gstPercent !== undefined ? { gstPercent: d.gstPercent } : {}),
        ...(d.packSize != null ? { packSize: d.packSize } : {}),
        ...(d.reorderThreshold != null ? { reorderThreshold: d.reorderThreshold } : {}),
        ...(d.samplePackSize != null ? { samplePackSize: d.samplePackSize } : {}),
        ...(d.maxSamplePacksPerIssue != null ? { maxSamplePacksPerIssue: d.maxSamplePacksPerIssue } : {}),
        ...(d.maxSamplePacksRollingYear != null ? { maxSamplePacksRollingYear: d.maxSamplePacksRollingYear } : {}),
        ...(d.sampleUnitValue !== undefined ? { sampleUnitValue: d.sampleUnitValue } : {}),
        ...(d.sampleValuationBasis !== undefined ? { sampleValuationBasis: d.sampleValuationBasis } : {}),
        ...(d.sampleRestricted !== undefined ? { sampleRestricted: d.sampleRestricted } : {}),
        ...(d.sampleEnabled !== undefined ? { sampleEnabled: d.sampleEnabled } : {}),
        ...(d.principalId !== undefined ? { principalId: d.principalId } : {}),
        ...(d.imageUrl !== undefined ? { imageUrl: d.imageUrl } : {}),
      },
    });

    }, {isolationLevel:'Serializable'});
    if (product.unitVersion !== existing.unitVersion) void enqueueAudit({tenantId,userId:req.user.sub,action:'product_units_updated',entityType:'product',entityId:id,diff:{before:unitMetadata(existing),after:unitMetadata(product)},ip:req.ip});
    return productRow(product, requestOrigin(req));
  });

  // POST /products/:id/image — multipart upload
  app.post("/:id/image", { preHandler: app.requireRoleOrCustody(["admin", "super_admin"]) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId } = req.user;

    const existing = await (prisma as any).product.findFirst({ where: { id, tenantId } });
    if (!existing) return reply.code(404).send({ error: "Product not found" });

    const data = await req.file();
    if (!data) return reply.code(400).send({ error: "No file provided" });

    const ext = data.filename.split(".").pop()?.toLowerCase() ?? "jpg";
    if (!["jpg", "jpeg", "png", "webp", "gif"].includes(ext)) {
      return reply.code(400).send({ error: "Only jpg, png, webp, gif images are allowed" });
    }

    const chunks: Buffer[] = [];
    for await (const chunk of data.file) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (body.length > 2 * 1024 * 1024) return reply.code(400).send({ error: "Image must be under 2 MB" });

    const key = storageKeys.productImage(tenantId, id, ext);
    let imageUrl: string;
    try {
      imageUrl = await uploadFile({ key, body, contentType: data.mimetype, cacheControl: "public, max-age=31536000" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.code(503).send({
        error: "storage_unavailable",
        message: `Image storage is not reachable. Check your STORAGE_* environment variables. (${msg})`,
      });
    }

    await (prisma as any).product.update({ where: { id }, data: { imageUrl } });
    // Rewritten too: the caller renders this immediately after upload.
    return { imageUrl: publicAssetUrl(imageUrl, requestOrigin(req)) ?? imageUrl };
  });

  // DELETE /products/:id
  app.delete("/:id", { preHandler: app.requireRoleOrCustody(["admin", "super_admin"]) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId } = req.user;

    const existing = await prisma.product.findFirst({ where: { id, tenantId } });
    if (!existing) return reply.code(404).send({ error: "Product not found" });

    // Block delete if product is referenced by any transactional data
    const [orderItems, secondaryItems, samples, batches] = await Promise.all([
      prisma.orderItem.count({ where: { productId: id } }),
      prisma.secondaryOrderItem.count({ where: { productId: id } }),
      prisma.sample.count({ where: { productId: id } }),
      prisma.productBatch.count({ where: { productId: id } }),
    ]);

    const refs: string[] = [];
    if (orderItems > 0) refs.push(`${orderItems} primary order item${orderItems > 1 ? "s" : ""}`);
    if (secondaryItems > 0) refs.push(`${secondaryItems} secondary order item${secondaryItems > 1 ? "s" : ""}`);
    if (samples > 0) refs.push(`${samples} sample record${samples > 1 ? "s" : ""}`);
    if (batches > 0) refs.push(`${batches} batch${batches > 1 ? "es" : ""}`);

    if (refs.length > 0) {
      return reply.code(422).send({
        error: `Cannot delete: product is linked to ${refs.join(", ")}. Remove all references first or archive instead.`,
      });
    }

    // Safe to delete
    await prisma.$transaction([
      prisma.stockistInventory.deleteMany({ where: { productId: id } }),
      prisma.chemistInventory.deleteMany({ where: { productId: id } }),
      prisma.doctorInventoryBalance.deleteMany({ where: { productId: id } }),
      prisma.doctorInventoryTxn.deleteMany({ where: { productId: id } }),
      prisma.product.delete({ where: { id } }),
    ]);

    return { ok: true };
  });

  app.post("/bulk/validate", { preHandler: app.requireRoleOrCustody(["admin", "super_admin"]) }, async (req, reply) => {
    const parsed = BulkBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const checked = await validateProductBulk(prisma, req.user.tenantId, parsed.data.rows);
    const hash = rowsHash(parsed.data.rows);
    const token = checked.errors.length ? null : app.jwt.sign({
      sub: req.user.sub, tenantId: req.user.tenantId, role: req.user.role,
      typ: `product_bulk_commit:${hash}`,
    }, { expiresIn: "15m" });
    return { valid: checked.valid.map(row => ({ row: row.row, name: row.data.name, action: row.action })), errors: checked.errors, token };
  });

  app.post("/bulk/commit", { preHandler: app.requireRoleOrCustody(["admin", "super_admin"]) }, async (req, reply) => {
    const parsed = BulkCommitBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    let claim: { sub?: string; tenantId?: string; typ?: string };
    try { claim = app.jwt.verify(parsed.data.token); }
    catch { return reply.code(400).send({ error: "bulk_token_invalid", message: "Validation expired. Validate the workbook again." }); }
    if (claim.tenantId !== req.user.tenantId || claim.sub !== req.user.sub || claim.typ !== `product_bulk_commit:${rowsHash(parsed.data.rows)}`) {
      return reply.code(400).send({ error: "bulk_token_mismatch", message: "The workbook changed after validation. Validate it again." });
    }
    try {
      const result = await prisma.$transaction(db => commitProductBulk(db, req.user.tenantId, parsed.data.rows), {isolationLevel:'Serializable'});
      void enqueueAudit({tenantId:req.user.tenantId,userId:req.user.sub,action:'bulk_product_configuration',entityType:'ProductBulk',entityId:rowsHash(parsed.data.rows),diff:{rows:parsed.data.rows,result},ip:req.ip});
      return result;
    }
    catch (error) {
      const errors = (error as { bulkErrors?: unknown }).bulkErrors;
      if (errors) return reply.code(409).send({ error: "bulk_revalidation_failed", errors });
      throw error;
    }
  });

  // POST /products/bulk — compatible legacy endpoint
  app.post("/bulk", { preHandler: app.requireRoleOrCustody(["admin", "super_admin"]) }, async (req, reply) => {
    const body = req.body as { rows?: unknown };
    if (!Array.isArray(body?.rows)) return reply.code(400).send({ error: "rows must be an array" });
    const rows = body.rows;

    const preflight = await validateProductBulk(prisma, req.user.tenantId, rows);
    if (preflight.errors.length) return reply.code(422).send({ total: rows.length, created: 0, updated: 0,
      errors: preflight.errors.map(row => ({ name: row.name, error: `Row ${row.row}: ${row.error}` })) });
    const result = await prisma.$transaction(db => commitProductBulk(db, req.user.tenantId, rows), {isolationLevel:'Serializable'});
    void enqueueAudit({tenantId:req.user.tenantId,userId:req.user.sub,action:'bulk_product_configuration',entityType:'ProductBulk',entityId:rowsHash(rows),diff:{rows,result},ip:req.ip});
    return result;

    /* Legacy row-by-row implementation retained in history; atomic imports use
       the validation/commit service above.

    type Result = { name: string; status: "created" | "updated" | "error"; error?: string };
    const results: Result[] = [];
    const { tenantId } = req.user;

    for (const row of body.rows) {
      const parsed = BulkRow.safeParse(row);
      if (!parsed.success) {
        results.push({ name: String((row as Record<string, unknown>)?.name ?? "?"), status: "error", error: parsed.error.issues[0]?.message });
        continue;
      }
      const d = parsed.data;
      if ((d.stock ?? 0) !== 0) {
        const stockOwner = d.id
          ? await prisma.product.findFirst({ where: { id: d.id, tenantId } })
          : await prisma.product.findFirst({ where: { tenantId, name: { equals: d.name, mode: "insensitive" } } });
        if (!stockOwner || stockOwner.stock !== d.stock) {
          results.push({ name: d.name, status: "error", error: "Stock cannot be changed in Product Master. Use Receive Batch Stock." });
          continue;
        }
        // Legacy V1 templates exported the current stock. Treat an unchanged
        // value as a read-only snapshot rather than failing every product row.
      }

      const updateData = {
        name: d.name,
        category: d.category,
        mrp: d.mrp,
        ...(d.purchaseRate != null ? { purchaseRate: d.purchaseRate } : {}),
        ...(d.pts != null ? { pts: d.pts } : {}),
        ...(d.ptr != null ? { ptr: d.ptr } : {}),
        ...(d.hsnCode ? { hsnCode: d.hsnCode } : {}),
        ...(d.gstPercent != null ? { gstPercent: d.gstPercent } : {}),
        ...(d.packSize != null ? { packSize: d.packSize } : {}),
        ...(d.reorderThreshold != null ? { reorderThreshold: d.reorderThreshold } : {}),
      };

      try {
        if (d.id) {
          // Update by ID — most reliable path for existing products
          const existing = await prisma.product.findFirst({ where: { id: d.id, tenantId } });
          if (!existing) { results.push({ name: d.name, status: "error", error: "Product ID not found in this tenant" }); continue; }
          await prisma.product.update({ where: { id: d.id }, data: updateData });
          results.push({ name: d.name, status: "updated" });
        } else {
          // No ID → upsert by name
          const existing = await prisma.product.findFirst({
            where: { tenantId, name: { equals: d.name, mode: "insensitive" } },
          });
          if (existing) {
            await prisma.product.update({ where: { id: existing.id }, data: updateData });
            results.push({ name: d.name, status: "updated" });
          } else {
            await prisma.product.create({
              data: { tenantId, name: d.name, category: d.category, mrp: d.mrp, purchaseRate: d.purchaseRate ?? undefined, pts: d.pts, ptr: d.ptr, hsnCode: d.hsnCode, gstPercent: d.gstPercent, packSize: d.packSize ?? 1, reorderThreshold: d.reorderThreshold ?? 50, stock: 0 },
            });
            results.push({ name: d.name, status: "created" });
          }
        }
      } catch {
        results.push({ name: d.name, status: "error", error: "Database error" });
      }
    }

    return {
      total: results.length,
      created: results.filter(r => r.status === "created").length,
      updated: results.filter(r => r.status === "updated").length,
      errors: results.filter(r => r.status === "error"),
    };
    */
  });
};
