import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { enqueueAudit } from "../queues.js";
import { isTenantAdmin, operationalTerritoryIds } from "../lib/access-control.js";

const ListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  doctorId: z.string().optional(),
  territoryId: z.string().optional(),
  brand: z.string().optional(),
  company: z.string().optional(),
  minRx: z.coerce.number().int().min(0).optional(),
  maxRx: z.coerce.number().int().min(0).optional(),
  q: z.string().optional(),
});

const CreateBody = z
  .object({
    doctorId: z.string(),
    chemistId: z.string().nullish(),
    source: z.enum(["own", "third_party"]).default("third_party"),
    productId: z.string().nullish(),
    brand: z.string().min(1).max(200).optional(),
    company: z.string().min(1).max(200).optional(),
    qtyPerMonth: z.number().int().min(0),
    notes: z.string().max(1000).nullish(),
    visitId: z.string().nullish(),
  })
  .superRefine((d, ctx) => {
    if (d.source === "own") {
      if (!d.productId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["productId"], message: "Select one of our products" });
    } else {
      if (!d.brand) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["brand"], message: "Brand is required" });
      if (!d.company) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["company"], message: "Company is required" });
    }
  });

const UpdateBody = z.object({
  brand: z.string().min(1).max(200).optional(),
  company: z.string().min(1).max(200).optional(),
  qtyPerMonth: z.number().int().min(0).optional(),
  notes: z.string().max(1000).nullish(),
});

function formatEntry(r: {
  id: string;
  doctorId: string;
  chemistId?: string | null;
  source?: string;
  productId?: string | null;
  visitId: string | null;
  brand: string;
  company: string;
  qtyPerMonth: number;
  notes: string | null;
  createdAt: Date;
  doctor: { name: string };
  chemist?: { name: string } | null;
  product?: { name: string } | null;
  territory?: { id: string; name: string; city: string } | null;
}) {
  return {
    id: r.id,
    doctorId: r.doctorId,
    doctorName: r.doctor.name,
    territoryId: r.territory?.id ?? null,
    territoryName: r.territory?.name ?? null,
    territoryCity: r.territory?.city ?? null,
    chemistId: r.chemistId ?? null,
    chemistName: r.chemist?.name ?? null,
    source: r.source ?? "third_party",
    productId: r.productId ?? null,
    productName: r.product?.name ?? null,
    visitId: r.visitId,
    brand: r.brand,
    company: r.company,
    qtyPerMonth: r.qtyPerMonth,
    notes: r.notes,
    createdAt: r.createdAt.toISOString(),
  };
}

export const rcpaRoutes: FastifyPluginAsync = async (app) => {
  // ── List ──────────────────────────────────────────────────────────────────────
  app.get("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId } = req.user;
    const { page, limit, doctorId, territoryId, brand, company, minRx, maxRx, q } = parsed.data;
    const allowed = await operationalTerritoryIds(req.user);
    if (territoryId && allowed !== null && !allowed.includes(territoryId)) {
      return reply.code(403).send({ error: "territory_forbidden", message: "That territory is outside your operational scope." });
    }

    const where = {
      tenantId,
      ...(territoryId
        ? { territoryId }
        : allowed === null
          ? {}
          : { territoryId: { in: allowed } }),
      ...(doctorId ? { doctorId } : {}),
      ...(brand ? { brand: { contains: brand, mode: "insensitive" as const } } : {}),
      ...(company ? { company: { contains: company, mode: "insensitive" as const } } : {}),
      ...(minRx !== undefined || maxRx !== undefined
        ? { qtyPerMonth: { ...(minRx !== undefined ? { gte: minRx } : {}), ...(maxRx !== undefined ? { lte: maxRx } : {}) } }
        : {}),
      ...(q
        ? {
            OR: [
              { brand: { contains: q, mode: "insensitive" as const } },
              { company: { contains: q, mode: "insensitive" as const } },
              { doctor: { name: { contains: q, mode: "insensitive" as const } } },
            ],
          }
        : {}),
    };

    const [items, total, totalQuantity, byCompany, doctorGroups] = await Promise.all([
      prisma.rcpaEntry.findMany({
        where,
        include: {
          doctor: { select: { name: true } },
          chemist: { select: { name: true } },
          product: { select: { name: true } },
          territory: { select: { id: true, name: true, city: true } },
        },
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.rcpaEntry.count({ where }),
      prisma.rcpaEntry.aggregate({ where, _sum: { qtyPerMonth: true } }),
      prisma.rcpaEntry.groupBy({
        by: ["company"],
        where,
        _sum: { qtyPerMonth: true },
        orderBy: { _sum: { qtyPerMonth: "desc" } },
        take: 5,
      }),
      prisma.rcpaEntry.groupBy({ by: ["doctorId"], where }),
    ]);

    const totalRx = totalQuantity._sum.qtyPerMonth ?? 0;

    return {
      items: items.map(formatEntry),
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      summary: {
        totalRxPerMonth: totalRx,
        doctorsWithCompetitors: doctorGroups.length,
        topCompetitors: byCompany.map((c) => ({ company: c.company, rxPerMonth: c._sum.qtyPerMonth ?? 0 })),
      },
    };
  });

  // ── Create ────────────────────────────────────────────────────────────────────
  app.post("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = CreateBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;

    const allowed = await operationalTerritoryIds(req.user);
    const doctor = await prisma.doctor.findFirst({
      where: { id: parsed.data.doctorId, tenantId },
      select: { id: true, name: true, territoryId: true },
    });
    if (!doctor) return reply.code(404).send({ error: "Doctor not found" });
    if (!doctor.territoryId) {
      return reply.code(409).send({ error: "territory_required", message: "This Doctor has no mapped Headquarter." });
    }
    if (allowed !== null && !allowed.includes(doctor.territoryId)) {
      return reply.code(403).send({ error: "territory_forbidden", message: "This Doctor is outside your operational Headquarters." });
    }

    if (parsed.data.visitId) {
      const visit = await prisma.visit.findFirst({
        where: { id: parsed.data.visitId, tenantId, doctorId: doctor.id, repId: sub },
        select: { id: true },
      });
      if (!visit) return reply.code(404).send({ error: "Visit not found" });
    }

    if (parsed.data.chemistId) {
      const chemist = await prisma.chemist.findFirst({
        where: { id: parsed.data.chemistId, tenantId },
        select: { id: true, territoryId: true },
      });
      if (!chemist) return reply.code(404).send({ error: "Chemist not found" });
      if (!chemist.territoryId || (allowed !== null && !allowed.includes(chemist.territoryId))) {
        return reply.code(403).send({ error: "territory_forbidden", message: "This Chemist is outside your operational Headquarters." });
      }
    }

    // For our own products, derive the brand/company from the product master.
    let brand = parsed.data.brand ?? "";
    let company = parsed.data.company ?? "";
    if (parsed.data.source === "own" && parsed.data.productId) {
      const product = await prisma.product.findFirst({
        where: { id: parsed.data.productId, tenantId },
        select: { name: true, principal: { select: { name: true } } },
      });
      if (!product) return reply.code(404).send({ error: "Product not found" });
      brand = product.name;
      company = product.principal?.name ?? "Own";
    }

    const entry = await prisma.rcpaEntry.create({
      data: {
        tenantId,
        doctorId: parsed.data.doctorId,
        territoryId: doctor.territoryId,
        createdById: sub,
        chemistId: parsed.data.chemistId ?? null,
        source: parsed.data.source,
        productId: parsed.data.source === "own" ? parsed.data.productId ?? null : null,
        brand,
        company,
        qtyPerMonth: parsed.data.qtyPerMonth,
        notes: parsed.data.notes ?? null,
        visitId: parsed.data.visitId ?? null,
      } as never,
      include: {
        doctor: { select: { name: true } },
        chemist: { select: { name: true } },
        product: { select: { name: true } },
        territory: { select: { id: true, name: true, city: true } },
      },
    });

    void enqueueAudit({ tenantId, userId: sub, action: "create", entityType: "rcpa", entityId: entry.id, diff: parsed.data, ip: req.ip });
    return reply.code(201).send(formatEntry(entry));
  });

  // ── Update ────────────────────────────────────────────────────────────────────
  app.patch("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const parsed = UpdateBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const allowed = await operationalTerritoryIds(req.user);
    const existing = await prisma.rcpaEntry.findFirst({
      where: {
        id,
        tenantId,
        ...(allowed === null ? {} : { territoryId: { in: allowed } }),
        ...(!isTenantAdmin(req.user) ? { createdById: sub } : {}),
      },
    });
    if (!existing) return reply.code(404).send({ error: "Not found" });

    const entry = await prisma.rcpaEntry.update({
      where: { id },
      data: {
        ...(parsed.data.brand !== undefined ? { brand: parsed.data.brand } : {}),
        ...(parsed.data.company !== undefined ? { company: parsed.data.company } : {}),
        ...(parsed.data.qtyPerMonth !== undefined ? { qtyPerMonth: parsed.data.qtyPerMonth } : {}),
        ...(parsed.data.notes !== undefined ? { notes: parsed.data.notes ?? null } : {}),
      },
      include: {
        doctor: { select: { name: true } },
        chemist: { select: { name: true } },
        product: { select: { name: true } },
        territory: { select: { id: true, name: true, city: true } },
      },
    });

    void enqueueAudit({ tenantId, userId: sub, action: "update", entityType: "rcpa", entityId: id, diff: parsed.data, ip: req.ip });
    return formatEntry(entry);
  });

  // ── Delete ────────────────────────────────────────────────────────────────────
  app.delete("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const allowed = await operationalTerritoryIds(req.user);
    const existing = await prisma.rcpaEntry.findFirst({
      where: {
        id,
        tenantId,
        ...(allowed === null ? {} : { territoryId: { in: allowed } }),
        ...(!isTenantAdmin(req.user) ? { createdById: sub } : {}),
      },
      select: { id: true },
    });
    if (!existing) return reply.code(404).send({ error: "Not found" });

    await prisma.rcpaEntry.delete({ where: { id } });
    void enqueueAudit({ tenantId, userId: sub, action: "delete", entityType: "rcpa", entityId: id, ip: req.ip });
    return reply.code(204).send();
  });
};
