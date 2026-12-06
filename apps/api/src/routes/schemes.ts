import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { SchemeType, Prisma } from "@prisma/client";
import { enqueueAudit } from "../queues.js";
import { writableTerritoryIds } from "../lib/access-control.js";
import {
  combinedDiscountRejection, grantsAnything, normalizeSchemeDate, schemeLifecycle,
  rankSchemesByBenefit, schemeQualifies, schemeRejection, schemeValidationIssues, tenantSchemeTimezone,
  type SchemeEffectiveStatus, type SchemeLine,
} from "../services/scheme.service.js";

const CreateScheme = z.object({
  name:         z.string().min(2),
  type:         z.nativeEnum(SchemeType),
  principalId:  z.string().optional(),
  appliesTo:    z.enum(["primary", "secondary", "both"]).default("secondary"),
  startDate:    z.coerce.date().transform(normalizeSchemeDate),
  endDate:      z.coerce.date().transform(normalizeSchemeDate),
  isActive:     z.boolean().default(true),
  conditions:   z.record(z.unknown()).default({}),
  benefits:     z.record(z.unknown()).default({}),
  applicableTo: z.string().default("all"),
  productIds:   z.array(z.string()).default([]),
})
  // A scheme that ends before it starts saves happily and then never applies —
  // silently, because nothing on any screen contradicts it.
  .refine((v) => v.endDate >= v.startDate, {
    message: "End date must be on or after the start date",
    path: ["endDate"],
  })
  // Likewise a scheme with no benefit this engine can grant: it appears in the
  // list, is offered to the rep, attaches to the order, and changes nothing
  // about what the chemist pays.
  .refine((v) => grantsAnything(v.type, v.benefits), {
    message: "This scheme grants nothing — set a discount, a bonus value or free units",
    path: ["benefits"],
  })
  .refine((v) => !(["primary", "both"].includes(v.appliesTo) && v.applicableTo !== "all"), {
    message: "Primary and Both schemes must use the unrestricted audience",
    path: ["applicableTo"],
  });

/// `.partial()` is not available on a refined schema, so the shape is declared
/// once and the refinements are re-applied against the merged result inside the
/// PATCH handler, where the existing row is known.
const UpdateScheme = z.object({
  name:         z.string().min(2).optional(),
  type:         z.nativeEnum(SchemeType).optional(),
  principalId:  z.string().optional(),
  appliesTo:    z.enum(["primary", "secondary", "both"]).optional(),
  startDate:    z.coerce.date().transform(normalizeSchemeDate).optional(),
  endDate:      z.coerce.date().transform(normalizeSchemeDate).optional(),
  isActive:     z.boolean().optional(),
  conditions:   z.record(z.unknown()).optional(),
  benefits:     z.record(z.unknown()).optional(),
  applicableTo: z.string().optional(),
  productIds:   z.array(z.string()).optional(),
});

const ExplicitBoolean = z.preprocess((value) => {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value === 1 ? true : value === 0 ? false : value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "yes", "y", "1"].includes(normalized)) return true;
    if (["false", "no", "n", "0"].includes(normalized)) return false;
  }
  return value;
}, z.boolean());

const ListQuery = z.object({
  isActive:    ExplicitBoolean.optional(),
  principalId: z.string().optional(),
  type:        z.nativeEnum(SchemeType).optional(),
  appliesTo:   z.enum(["primary", "secondary", "both"]).optional(),
  status:      z.enum(["active", "scheduled", "expired", "inactive", "invalid"]).optional(),
  page:        z.coerce.number().int().min(1).default(1),
  limit:       z.coerce.number().int().min(1).max(100).default(50),
});

const ApplicableQuery = z.object({
  chemistId:  z.string().optional(),
  totalValue: z.coerce.number().optional(),
  productIds: z.string().optional(),
});

const ApplicableBody = z.object({
  orderKind: z.enum(["primary", "secondary"]),
  customerId: z.string().min(1),
  customerType: z.enum(["doctor", "chemist", "farm", "stockist"]),
  lines: z.array(z.object({
    productId: z.string().min(1),
    quantity: z.number().int().positive(),
    manualDiscount: z.number().min(0).max(100).default(0),
  })).min(1).max(200),
});

function schemeRow(s: {
  id: string; name: string; type: SchemeType; principalId: string | null;
  appliesTo: string; startDate: Date; endDate: Date; isActive: boolean;
  conditions: unknown; benefits: unknown; applicableTo: string;
  createdAt: Date; updatedAt: Date;
  version?: number;
  principal?: { name: string } | null;
  products?: { id: string; name: string }[];
  _count?: { secondaryOrders: number; primaryOrders?: number };
}, timezone = "Asia/Kolkata", recommended = false) {
  const lifecycle = schemeLifecycle(s, new Date(), timezone);
  return {
    id: s.id,
    name: s.name,
    type: s.type,
    principalId: s.principalId,
    principalName: s.principal?.name ?? null,
    appliesTo: s.appliesTo,
    startDate: s.startDate,
    endDate: s.endDate,
    isActive: s.isActive,
    version: s.version ?? 1,
    ...lifecycle,
    recommended,
    conditions: s.conditions,
    benefits: s.benefits,
    applicableTo: s.applicableTo,
    products: s.products ?? [],
    usageCount: (s._count?.secondaryOrders ?? 0) + (s._count?.primaryOrders ?? 0),
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
}

export const schemeRoutes: FastifyPluginAsync = async (app) => {
  // GET /schemes/applicable — active schemes for secondary order create modal
  app.get("/applicable", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ApplicableQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const { tenantId } = req.user;
    const { chemistId, totalValue, productIds } = parsed.data;
    const productIdList = productIds ? productIds.split(",").filter(Boolean) : [];
    const now = new Date();
    const timezone = await tenantSchemeTimezone(prisma, tenantId);

    // `chemistId` was accepted here and then never destructured, so the tier
    // restriction every scheme carries in `applicableTo` — and which both
    // clients render as "Tier A only" — was enforced nowhere at all.
    const territoryIds = await writableTerritoryIds(req.user);
    const chemist = chemistId
      ? await prisma.chemist.findFirst({ where: { id: chemistId, tenantId, territoryId: territoryIds === null ? { not: null } : { in: territoryIds } }, select: { tier: true } })
      : null;
    if (chemistId && !chemist) return reply.code(404).send({ error: "Customer not found" });

    const schemes = await prisma.salesScheme.findMany({
      where: {
        tenantId,
        isActive: true,
        appliesTo: { in: ["secondary", "both"] },
      },
      include: {
        principal: { select: { name: true } },
        products: { select: { id: true, name: true } },
        _count: { select: { secondaryOrders: true, primaryOrders: true } },
      },
    });

    // The basket as the engine sees it. Values are already net of any manual
    // discount on the client, so `discount: 0` here — this stands in for the
    // real lines, which this endpoint is not given.
    const basket: SchemeLine[] = productIdList.length > 0
      ? productIdList.map((productId) => ({
          productId,
          quantity: 1,
          // Split evenly across the products, so an order-level `minValue` is
          // measured against the whole basket rather than one line — which is
          // what the apply side now does too.
          ptr: (totalValue ?? 0) / productIdList.length,
          discount: 0,
        }))
      : [{ productId: "", quantity: 1, ptr: totalValue ?? 0, discount: 0 }];

    const applicable = schemes.filter((s) => {
      // Exactly the rule the save enforces, so nothing offered here can be
      // refused on submit and nothing hidden here can be attached anyway.
      if (schemeRejection(s, { now, timezone, orderKind: "secondary", chemistTier: chemist?.tier })) return false;
      // With no products named yet, a scoped scheme is still worth offering —
      // the rep may be about to add one it covers.
      const conditions = s.conditions && typeof s.conditions === "object" ? s.conditions as Record<string, unknown> : {};
      const minValue = Number(conditions.minValue);
      if (Number.isFinite(minValue) && (totalValue ?? 0) < minValue) return false;
      if (productIdList.length === 0 || s.products.length === 0) return true;
      return s.products.some(product => productIdList.includes(product.id));
    });

    applicable.sort((a, b) => b.startDate.getTime() - a.startDate.getTime() || b.updatedAt.getTime() - a.updatedAt.getTime() || b.id.localeCompare(a.id));
    return { items: applicable.map((s, index) => schemeRow(s, timezone, index === 0)) };
  });

  app.post("/applicable", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ApplicableBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId } = req.user;
    const { orderKind, customerId, customerType, lines } = parsed.data;
    if ((orderKind === "primary") !== (customerType === "stockist")) {
      return reply.code(400).send({ error: "Primary schemes require a Stockist; Secondary schemes require a Doctor, Chemist or Farm." });
    }

    const territoryIds = await writableTerritoryIds(req.user);
    const customerScope = { tenantId, territoryId: territoryIds === null ? { not: null } : { in: territoryIds } };
    let chemistTier: string | null = null;
    if (customerType === "stockist") {
      if (!await prisma.stockist.findFirst({ where: { id: customerId, ...customerScope, isActive: true }, select: { id: true } })) return reply.code(404).send({ error: "Customer not found" });
    } else if (customerType === "chemist") {
      const customer = await prisma.chemist.findFirst({ where: { id: customerId, ...customerScope, isActive: true }, select: { tier: true } });
      if (!customer) return reply.code(404).send({ error: "Customer not found" });
      chemistTier = customer.tier;
    } else {
      const customer = customerType === "doctor"
        ? await prisma.doctor.findFirst({ where: { id: customerId, ...customerScope }, select: { id: true } })
        : await prisma.farm.findFirst({ where: { id: customerId, ...customerScope, isActive: true }, select: { id: true } });
      if (!customer) return reply.code(404).send({ error: "Customer not found" });
    }

    const productIds = [...new Set(lines.map(line => line.productId))];
    const products = await prisma.product.findMany({ where: { tenantId, id: { in: productIds } }, select: { id: true, ptr: true, pts: true } });
    if (products.length !== productIds.length) return reply.code(400).send({ error: "One or more products not found" });
    const byId = new Map(products.map(product => [product.id, product]));
    const basket: SchemeLine[] = lines.map(line => ({
      productId: line.productId,
      quantity: line.quantity,
      ptr: Number(orderKind === "primary" ? byId.get(line.productId)!.pts : byId.get(line.productId)!.ptr),
      discount: line.manualDiscount,
    }));
    if (basket.some(line => !Number.isFinite(line.ptr) || line.ptr <= 0)) return reply.code(422).send({ error: "PRICE_NOT_CONFIGURED", message: `${orderKind === "primary" ? "PTS" : "PTR"} must be configured for every product.` });

    const [timezone, schemes] = await Promise.all([
      tenantSchemeTimezone(prisma, tenantId),
      prisma.salesScheme.findMany({
        where: { tenantId, isActive: true, appliesTo: { in: [orderKind, "both"] } },
        include: { principal: { select: { name: true } }, products: { select: { id: true, name: true } }, _count: { select: { secondaryOrders: true, primaryOrders: true } } },
      }),
    ]);
    const applicable = schemes.filter(scheme =>
      !schemeRejection(scheme, { now: new Date(), timezone, orderKind, chemistTier }) &&
      schemeQualifies(scheme, basket) &&
      !combinedDiscountRejection(scheme, basket));
    const ranked = rankSchemesByBenefit(applicable, basket);
    return {
      bestSchemeId: ranked[0]?.scheme.id ?? null,
      items: ranked.map(({ scheme, preview }, index) => ({
        ...schemeRow(scheme, timezone, index === 0),
        preview,
      })),
    };
  });

  app.get("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const { tenantId } = req.user;
    const { isActive, principalId, type, appliesTo, status, page, limit } = parsed.data;

    const where: Record<string, unknown> = { tenantId };
    if (isActive != null)  where.isActive    = isActive;
    if (principalId)       where.principalId = principalId;
    if (type)              where.type        = type;
    if (appliesTo)         where.appliesTo   = appliesTo;

    const [allItems, timezone] = await Promise.all([
      prisma.salesScheme.findMany({
        where,
        include: {
          principal: { select: { name: true } },
          products: { select: { id: true, name: true } },
          _count: { select: { secondaryOrders: true, primaryOrders: true } },
        },
      }),
      tenantSchemeTimezone(prisma, tenantId),
    ]);
    const rank: Record<SchemeEffectiveStatus, number> = { active: 0, scheduled: 1, invalid: 2, expired: 3, inactive: 4 };
    const lifecycle = new Map(allItems.map(item => [item.id, schemeLifecycle(item, new Date(), timezone)]));
    const statusCounts = allItems.reduce<Record<SchemeEffectiveStatus, number>>((counts, item) => {
      counts[lifecycle.get(item.id)!.effectiveStatus]++;
      return counts;
    }, { active: 0, scheduled: 0, expired: 0, inactive: 0, invalid: 0 });
    const matching = status ? allItems.filter(item => lifecycle.get(item.id)!.effectiveStatus === status) : allItems;
    matching.sort((a, b) => {
      const as = lifecycle.get(a.id)!.effectiveStatus; const bs = lifecycle.get(b.id)!.effectiveStatus;
      if (rank[as] !== rank[bs]) return rank[as] - rank[bs];
      if (as === "scheduled") return a.startDate.getTime() - b.startDate.getTime() || a.id.localeCompare(b.id);
      if (as === "expired") return b.endDate.getTime() - a.endDate.getTime() || b.id.localeCompare(a.id);
      if (as === "inactive") return b.updatedAt.getTime() - a.updatedAt.getTime() || b.id.localeCompare(a.id);
      return b.startDate.getTime() - a.startDate.getTime() || b.updatedAt.getTime() - a.updatedAt.getTime() || b.id.localeCompare(a.id);
    });
    const total = matching.length;
    const items = matching.slice((page - 1) * limit, page * limit);
    return { items: items.map(item => schemeRow(item, timezone)), statusCounts, page, limit, total, totalPages: Math.ceil(total / limit) };
  });

  app.get("/reconciliation", { preHandler: app.requirePermission("schemes", "full") }, async (req) => {
    const { tenantId } = req.user;
    const [schemes, timezone] = await Promise.all([
      prisma.salesScheme.findMany({
        where: { tenantId },
        include: { principal: { select: { name: true } }, products: { select: { id: true, name: true } }, _count: { select: { secondaryOrders: true, primaryOrders: true } } },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      }),
      tenantSchemeTimezone(prisma, tenantId),
    ]);
    const items = schemes.map(scheme => schemeRow(scheme, timezone)).filter(scheme => scheme.validationIssues.length > 0);
    return { generatedAt: new Date(), timezone, total: items.length, items };
  });

  app.get("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const s = await prisma.salesScheme.findUnique({
      where: { id },
      include: {
        principal: { select: { name: true } },
        products: { select: { id: true, name: true, mrp: true } },
        _count: { select: { secondaryOrders: true, primaryOrders: true } },
      },
    });
    if (!s || s.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    const timezone = await tenantSchemeTimezone(prisma, req.user.tenantId);
    return schemeRow(s, timezone);
  });

  app.post("/", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req, reply) => {
    const parsed = CreateScheme.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const { tenantId } = req.user;
    const issues = schemeValidationIssues(parsed.data);
    if (issues.length) {
      return reply.code(400).send({ error: "invalid_scheme", message: issues[0], validationIssues: issues });
    }

    const { productIds, ...rest } = parsed.data;
    const uniqueProductIds = [...new Set(productIds)];
    if (uniqueProductIds.length && await prisma.product.count({ where: { tenantId, id: { in: uniqueProductIds } } }) !== uniqueProductIds.length) {
      return reply.code(400).send({ error: "invalid_products", message: "One or more selected products do not belong to this tenant." });
    }
    if (rest.principalId && !await prisma.principal.findFirst({ where: { id: rest.principalId, tenantId }, select: { id: true } })) {
      return reply.code(400).send({ error: "invalid_principal", message: "The selected principal does not belong to this tenant." });
    }

    const scheme = await prisma.salesScheme.create({
      data: {
        tenantId,
        ...rest,
        conditions: rest.conditions as Prisma.InputJsonValue,
        benefits:   rest.benefits   as Prisma.InputJsonValue,
        products: uniqueProductIds.length > 0
          ? { connect: uniqueProductIds.map(id => ({ id })) }
          : undefined,
      },
      include: {
        principal: { select: { name: true } },
        products: { select: { id: true, name: true } },
        _count: { select: { secondaryOrders: true, primaryOrders: true } },
      },
    });

    await enqueueAudit({ tenantId, userId: req.user.sub, action: "create", entityType: "SalesScheme", entityId: scheme.id });
    const timezone = await tenantSchemeTimezone(prisma, tenantId);
    return reply.code(201).send(schemeRow(scheme, timezone));
  });

  // Bulk upload from spreadsheet. Products are referenced by name (comma-separated)
  // and resolved to IDs; simple minValue / benefit fields map into conditions/benefits.
  app.post("/bulk", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req, reply) => {
    const BulkScheme = z.object({
      name:         z.string().min(2),
      type:         z.nativeEnum(SchemeType),
      appliesTo:    z.enum(["primary", "secondary", "both"]).default("secondary"),
      startDate:    z.coerce.date().transform(normalizeSchemeDate),
      endDate:      z.coerce.date().transform(normalizeSchemeDate),
      isActive:     ExplicitBoolean.default(true),
      applicableTo: z.string().default("all"),
      minValue:     z.coerce.number().min(0).optional(),
      benefitType:  z.string().optional(),
      benefitValue: z.coerce.number().optional(),
      productNames: z.string().optional(),
    });
    const Body = z.object({ rows: z.array(BulkScheme).min(1).max(1000) });
    const parsed = Body.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;

    // Pre-load products once so we can resolve names to IDs.
    const allProducts = await prisma.product.findMany({ where: { tenantId }, select: { id: true, name: true } });
    const byName = new Map(allProducts.map((p) => [p.name.toLowerCase(), p.id]));

    const results: { index: number; status: "created" | "error"; id?: string; error?: string }[] = [];
    for (let i = 0; i < parsed.data.rows.length; i++) {
      const r = parsed.data.rows[i];
      if (!r) continue;
      try {
        const productIds = (r.productNames ?? "")
          .split(",")
          .map((n) => byName.get(n.trim().toLowerCase()))
          .filter((id): id is string => Boolean(id));
        const conditions: Record<string, unknown> = {};
        if (r.minValue != null) conditions.minValue = r.minValue;
        const benefits: Record<string, unknown> = {};
        if (r.benefitType && r.benefitValue != null) benefits[r.benefitType] = r.benefitValue;

        const issues = schemeValidationIssues({
          type: r.type, appliesTo: r.appliesTo, applicableTo: r.applicableTo,
          startDate: r.startDate, endDate: r.endDate, isActive: r.isActive,
          conditions, benefits,
        });
        if (issues.length) throw new Error(issues.join(" "));

        const scheme = await prisma.salesScheme.create({
          data: {
            tenantId,
            name: r.name,
            type: r.type,
            appliesTo: r.appliesTo,
            startDate: r.startDate,
            endDate: r.endDate,
            isActive: r.isActive,
            applicableTo: r.applicableTo,
            conditions: conditions as Prisma.InputJsonValue,
            benefits: benefits as Prisma.InputJsonValue,
            products: productIds.length ? { connect: productIds.map((id) => ({ id })) } : undefined,
          },
        });
        results.push({ index: i, status: "created", id: scheme.id });
      } catch (err) {
        results.push({ index: i, status: "error", error: err instanceof Error ? err.message : "Failed" });
      }
    }
    const created = results.filter((r) => r.status === "created").length;
    await enqueueAudit({ tenantId, userId: sub, action: "bulk-create", entityType: "SalesScheme", entityId: `${created}` });
    return { created, failed: results.length - created, results };
  });

  app.patch("/:id", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = UpdateScheme.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const existing = await prisma.salesScheme.findUnique({ where: { id } });
    if (!existing || existing.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });

    // Validated against the *merged* scheme, not the patch. Checking only the
    // fields in the body would let a one-field edit — moving `startDate` past
    // the untouched `endDate`, or switching `type` to one the existing benefits
    // cannot satisfy — produce a scheme that saves and then never applies.
    const merged = {
      type:      parsed.data.type      ?? existing.type,
      appliesTo: parsed.data.appliesTo ?? existing.appliesTo,
      applicableTo: parsed.data.applicableTo ?? existing.applicableTo,
      startDate: parsed.data.startDate ?? existing.startDate,
      endDate:   parsed.data.endDate   ?? existing.endDate,
      isActive:  parsed.data.isActive  ?? existing.isActive,
      conditions: parsed.data.conditions ?? existing.conditions,
      benefits:  parsed.data.benefits  ?? existing.benefits,
    };
    if (merged.endDate < merged.startDate) {
      return reply.code(400).send({ error: "End date must be on or after the start date" });
    }
    if (!grantsAnything(merged.type, merged.benefits)) {
      return reply.code(400).send({
        error: "This scheme grants nothing — set a discount, a bonus value or free units",
      });
    }

    const mergedIssues = schemeValidationIssues(merged);
    if (mergedIssues.length) {
      return reply.code(400).send({ error: "invalid_scheme", message: mergedIssues[0], validationIssues: mergedIssues });
    }

    const { productIds, ...rest } = parsed.data;
    const uniqueProductIds = productIds == null ? undefined : [...new Set(productIds)];
    if (uniqueProductIds?.length && await prisma.product.count({ where: { tenantId: req.user.tenantId, id: { in: uniqueProductIds } } }) !== uniqueProductIds.length) {
      return reply.code(400).send({ error: "invalid_products", message: "One or more selected products do not belong to this tenant." });
    }
    if (rest.principalId && !await prisma.principal.findFirst({ where: { id: rest.principalId, tenantId: req.user.tenantId }, select: { id: true } })) {
      return reply.code(400).send({ error: "invalid_principal", message: "The selected principal does not belong to this tenant." });
    }
    const updateData: Prisma.SalesSchemeUpdateInput = {
      ...rest,
      version: { increment: 1 },
      conditions: rest.conditions != null ? (rest.conditions as Prisma.InputJsonValue) : undefined,
      benefits:   rest.benefits   != null ? (rest.benefits   as Prisma.InputJsonValue) : undefined,
      ...(uniqueProductIds != null
        ? { products: { set: uniqueProductIds.map(pid => ({ id: pid })) } }
        : {}),
    };
    const updated = await prisma.salesScheme.update({
      where: { id },
      data: updateData,
      include: {
        principal: { select: { name: true } },
        products: { select: { id: true, name: true } },
        _count: { select: { secondaryOrders: true, primaryOrders: true } },
      },
    });

    await enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "update", entityType: "SalesScheme", entityId: id });
    const timezone = await tenantSchemeTimezone(prisma, req.user.tenantId);
    return schemeRow(updated, timezone);
  });

  app.delete("/:id", { preHandler: app.requirePermission("schemes", "full") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await prisma.salesScheme.findUnique({
      where: { id },
      include: { _count: { select: { secondaryOrders: true, primaryOrders: true } } },
    });
    if (!existing || existing.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });

    if (existing._count.secondaryOrders > 0 || existing._count.primaryOrders > 0) {
      await prisma.salesScheme.update({ where: { id }, data: { isActive: false, version: { increment: 1 } } });
      return { ok: true, deactivated: true };
    }
    await prisma.salesScheme.delete({ where: { id } });
    return { ok: true };
  });
};
