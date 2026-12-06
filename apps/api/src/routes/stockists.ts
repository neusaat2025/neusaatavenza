import { registerClientWrites } from "../services/client-changes.service.js";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import {
  resolveTerritoryForUpdate,
  resolveTerritoryForWrite,
  territoryColumns,
  territoryScopeWhere,
} from "../lib/access-control.js";
import {
  drugLicenceNumber,
  foodLicenceNumber,
  gstNumber,
  optionalEmail,
  optionalPhoneNumber,
  phoneNumber,
} from "../lib/client-validation.js";
import { enqueueAudit } from "../queues.js";
import { allocateCode } from "../services/code-sequence.service.js";
import { clientGeofenceRadius } from "../services/client-geofence.js";
import { OrgPlacementInput, placementFilter, placementInclude, placementView } from "../services/client-org-placement.service.js";

/**
 * A stockist, as the business actually needs one recorded.
 *
 * Almost everything below was optional, which meant a stockist could be created
 * with a name, an address and nothing else — no way to call them, no GST number
 * to raise an invoice against, no licence to prove they may hold schedule drugs,
 * and no pin, so they never appeared in a route plan. Those records then sat in
 * the master looking complete.
 *
 * What is required here is what an order against this stockist needs, so the gap
 * is caught at entry rather than at billing.
 *
 * **`contactName`, not `contactPerson`.** Both columns exist. `contactName` is
 * the one web's list column and detail drawer read and the one mobile writes;
 * `contactPerson` is vestigial for stockists and stays optional so nothing that
 * still sends it breaks.
 *
 * **Updates are unaffected.** `UpdateStockist` is `.partial()`, so a stockist
 * created before these rules can still be edited without being forced complete
 * in one sitting — a field supplied must be valid, a field omitted is left
 * alone. Tighten that once the existing rows have been backfilled.
 */
const CreateStockist = z.object({
  name: z.string().trim().min(1),
  ownerName: z.string().trim().min(2).optional().or(z.literal("").transform(() => undefined)),
  contactName: z.string().trim().min(2).optional().or(z.literal("").transform(() => undefined)),
  contactPerson: z.string().optional(),
  phone: optionalPhoneNumber,
  phone2: optionalPhoneNumber,
  email: optionalEmail,
  gstNo: gstNumber.optional().or(z.literal("").transform(() => undefined)),
  dlNo: drugLicenceNumber.optional().or(z.literal("").transform(() => undefined)),
  foodLicenseNo: foodLicenceNumber.optional().or(z.literal("").transform(() => undefined)),
  address: z.string().trim().min(2).optional().or(z.literal("").transform(() => undefined)),
  city: z.string().trim().min(2).optional().or(z.literal("").transform(() => undefined)),
  territory: z.string().optional(),
  /**
   * Territory master reference. Required on every create and update: the API
   * enforces it rather than the column, because rows predating the master can
   * hold a free-text `territory` matching nothing. `territory` above stays for
   * spreadsheet imports, which carry a name rather than an id.
   */
  territoryId: z.string().optional(),
  orgPlacement: OrgPlacementInput.optional(),
  creditLimit: z.coerce.number().min(0).optional(),
  creditDays: z.coerce.number().int().min(0).optional(),
  isActive: z.boolean().optional(),
  /**
   * Required, as a pair, on create.
   *
   * The map was the last field on the form and optional, so it was routinely
   * skipped — and a stockist with no coordinates is invisible to
   * `/tour-plan/nearby`, which needs both, and cannot be geofence-checked on a
   * visit. The form now asks for the pin first, which also gives it the address
   * and city to fill in.
   *
   * Refused as a pair rather than individually: one coordinate without the
   * other is not a partial answer, it is a corrupt one.
   */
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  geofenceRadiusMeters: clientGeofenceRadius.default(200),
});

/**
 * The Excel import: the manual form's rules, minus the map pin, which only a
 * phone on site can supply — the rep adds it on the first visit. Without this
 * the import fell back to `CreateStockist` and refused every row for lacking GPS.
 */
const BulkStockist = CreateStockist.partial({ latitude: true, longitude: true });

const UpdateStockist = CreateStockist.partial();

/**
 * Nothing left to clean.
 *
 * This used to drop an empty email so it could not reach the column. The schema
 * normalises a blank to `undefined` now, at the point the value is parsed, so
 * the special case would be a second answer to the same question. Kept because
 * `ClientAdapter` requires a `clean`, and because the next field that needs
 * shaping belongs here rather than back in the schema.
 */
function cleanStockist(data: Record<string, unknown>): Record<string, unknown> {
  return { ...data };
}

const ListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  city: z.string().optional(),
  q: z.string().optional(),
  /** `missing`: only clients with no map location yet (e.g. imported from Excel). */
  location: z.enum(["missing"]).optional(),
  isActive: z.enum(["true", "false"]).transform((value) => value === "true").default("true"),
  headquarterId: z.string().optional(),
  routeId: z.string().optional(),
  areaId: z.string().optional(),
});

function stockistRow(s: {
  id: string; code?: string | null; name: string; ownerName?: string | null; contactName: string | null;
  contactPerson?: string | null; phone: string | null; phone2?: string | null; email?: string | null;
  gstNo: string | null; address: string | null; city: string | null; territory: string | null; territoryId: string | null;
  foodLicenseNo?: string | null; isActive?: boolean;
  latitude: number | null; longitude: number | null; createdAt: Date;
  creditLimit?: { toNumber: () => number } | number | null;
  creditDays?: number | null;
  outstandingBalance?: { toNumber: () => number } | number;
  dlNo?: string | null;
  _count?: { orders: number };
}) {
  const toNum = (v: { toNumber: () => number } | number | null | undefined) =>
    v == null ? null : typeof v === "number" ? v : v.toNumber();
  return {
    id: s.id,
    code: s.code ?? null,
    name: s.name,
    ownerName: s.ownerName ?? null,
    contactName: s.contactName,
    contactPerson: s.contactPerson ?? null,
    phone: s.phone,
    phone2: s.phone2 ?? null,
    email: s.email ?? null,
    gstNo: s.gstNo,
    address: s.address,
    city: s.city,
    territory: s.territory,
    territoryId: s.territoryId,
    foodLicenseNo: s.foodLicenseNo ?? null,
    isActive: s.isActive ?? true,
    latitude: s.latitude,
    longitude: s.longitude,
    creditLimit: toNum(s.creditLimit),
    creditDays: s.creditDays ?? null,
    outstandingBalance: toNum(s.outstandingBalance) ?? 0,
    dlNo: s.dlNo ?? null,
    orderCount: s._count?.orders ?? 0,
    createdAt: s.createdAt,
    locationReady: s.latitude != null && s.longitude != null,
    ...placementView(s),
  };
}

export const stockistRoutes: FastifyPluginAsync = async (app) => {
  registerClientWrites(app, { type: "stockist", create: CreateStockist, bulkCreate: BulkStockist, update: UpdateStockist, clean: cleanStockist, serialize: stockistRow, include: { ...placementInclude, _count: { select: { orders: true } } } });
  app.get("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId } = req.user;
    const { page, limit, city, q, isActive } = parsed.data;


    // A rep sees only their own territories' records. Empty for a manager, an
    // admin, or a rep with no territory assigned — see `territoryScopeWhere`.
    const scope = await territoryScopeWhere(req.user);
    const orgScope = await placementFilter(prisma as never, tenantId, parsed.data);
    const where = {
      tenantId,
      isActive,
      ...(city ? { city } : {}),
      ...(parsed.data.location === "missing" ? { latitude: null } : {}),
      ...((Object.keys(scope).length || Object.keys(orgScope).length)
        ? { AND: [scope, orgScope].filter((item) => Object.keys(item).length) }
        : {}),
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: "insensitive" as const } },
              { city: { contains: q, mode: "insensitive" as const } },
              { contactName: { contains: q, mode: "insensitive" as const } },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      prisma.stockist.findMany({
        where,
        orderBy: { name: "asc" },
        skip: (page - 1) * limit,
        take: limit,
        include: { ...placementInclude, _count: { select: { orders: true } } },
      }),
      prisma.stockist.count({ where }),
    ]);

    return { items: items.map(stockistRow), page, limit, total, totalPages: Math.ceil(total / limit) };
  });

  app.get("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const s = await prisma.stockist.findUnique({
      where: { id },
      include: {
        ...placementInclude,
        _count: { select: { orders: true } },
        orders: {
          orderBy: { orderDate: "desc" },
          take: 10,
          include: { rep: { select: { name: true } }, items: { include: { product: { select: { name: true } } } } },
        },
        // Stock held, alongside the orders. `GET /chemists/:id` already returns
        // the equivalent as `inventory`; a client wanting the same for a
        // stockist had to know to call `/inventory?stockistId=` separately,
        // which is why "stock held" was missing from the detail view rather
        // than merely unrendered.
        inventory: {
          orderBy: { product: { name: "asc" } },
          include: { product: { select: { name: true, category: true } } },
        },
      },
    });
    if (!s || s.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    return {
      ...stockistRow(s),
      recentOrders: s.orders.map((o) => ({
        id: o.id,
        orderDate: o.orderDate,
        status: o.status,
        totalValue: Number(o.totalValue),
        repName: o.rep.name,
        itemCount: o.items.length,
      })),
      // Same key and shape as the chemist endpoint, so one client model reads
      // both.
      inventory: s.inventory.map((inv) => ({
        productId: inv.productId,
        productName: inv.product.name,
        category: inv.product.category,
        quantity: inv.quantity,
        updatedAt: inv.updatedAt,
      })),
    };
  });

  

  // Bulk upload from spreadsheet (map/GPS excluded, set per stockist later).
  

  

  app.get("/:id/ledger", { preHandler: app.requireRole(["admin", "super_admin", "manager"]) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId } = req.user;

    const s = await prisma.stockist.findUnique({
      where: { id },
      include: {
        _count: { select: { orders: true } },
        orders: {
          orderBy: { orderDate: "desc" },
          take: 50,
          include: { rep: { select: { name: true } } },
        },
      },
    });
    if (!s || s.tenantId !== tenantId) return reply.code(404).send({ error: "Not found" });

    const orders = s.orders.map(o => {
      const totalWithGst = o.totalValueWithGst != null ? Number(o.totalValueWithGst) : Number(o.totalValue);
      const paid         = Number(o.paidAmount ?? 0);
      const outstanding  = Math.max(0, totalWithGst - paid);
      const paymentStatus = paid <= 0 ? "unpaid" : paid >= totalWithGst - 0.01 ? "paid" : "partial";
      return {
        id: o.id,
        orderDate: o.orderDate,
        deliveryDate: o.deliveryDate,
        invoiceNo: o.invoiceNo,
        status: o.status,
        repName: o.rep.name,
        totalValue: Number(o.totalValue),
        totalValueWithGst: totalWithGst,
        paidAmount: paid,
        outstanding,
        paymentStatus,
        paymentMode: o.paymentMode,
        paymentDate: o.paymentDate,
      };
    });

    const totalBilled      = orders.reduce((s, o) => s + o.totalValueWithGst, 0);
    const totalPaid        = orders.reduce((s, o) => s + o.paidAmount, 0);
    const totalOutstanding = orders.reduce((s, o) => s + o.outstanding, 0);

    return {
      stockist: {
        ...stockistRow(s),
        creditLimit: s.creditLimit != null ? Number(s.creditLimit) : null,
        creditDays: s.creditDays,
        outstandingBalance: Number(s.outstandingBalance),
        dlNo: s.dlNo,
      },
      creditSummary: {
        creditLimit:       s.creditLimit != null ? Number(s.creditLimit) : null,
        outstandingBalance: Number(s.outstandingBalance),
        totalBilled:       Math.round(totalBilled * 100) / 100,
        totalPaid:         Math.round(totalPaid * 100) / 100,
        totalOutstanding:  Math.round(totalOutstanding * 100) / 100,
        utilizationPct:    s.creditLimit
          ? Math.round((Number(s.outstandingBalance) / Number(s.creditLimit)) * 100)
          : null,
      },
      orders,
    };
  });

  app.delete("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    if (!["admin", "super_admin"].includes(req.user.role)) {
      return reply.code(403).send({ error: "Forbidden" });
    }
    const { id } = req.params as { id: string };
    const existing = await prisma.stockist.findUnique({ where: { id } });
    if (!existing || existing.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });

    // A stockist can be referenced by orders, inventory and ledger history.
    // Retire it from all active pickers without breaking those records.
    await prisma.stockist.update({ where: { id }, data: { isActive: false } });
    await enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "deactivate", entityType: "Stockist", entityId: id });
    return { ok: true };
  });
};
