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
import { ChemistTier } from "@prisma/client";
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
 * A chemist, as the business actually needs one recorded.
 *
 * The same tightening `CreateStockist` got, and for the same reason: almost
 * every field was optional, so a chemist could be created with a name and an
 * address and nothing else — no number to call, no GST number to raise an
 * invoice against, no drug licence proving they may dispense at all, and no
 * pin, so they never appeared in a route plan.
 *
 * **`contactName`, not `contactPerson`.** Both columns exist. `contactName` is
 * the one the list column and the detail drawer read and the one both clients
 * write; `contactPerson` stays optional so nothing sending it breaks.
 *
 * **Updates are unaffected**, because `UpdateChemist` is `.partial()`: a
 * chemist created before these rules can still be corrected without being
 * forced complete in one sitting. The forms mirror that — see
 * `grandfatheredKeys` on mobile and `grandfathered` on web.
 */
const CreateChemist = z.object({
  name:          z.string().trim().min(1),
  ownerName:     z.string().trim().min(2).optional().or(z.literal("").transform(() => undefined)),
  stockistId:    z.string().optional(),
  contactName:   z.string().trim().min(2).optional().or(z.literal("").transform(() => undefined)),
  contactPerson: z.string().optional(),
  phone:         optionalPhoneNumber,
  phone2:        optionalPhoneNumber,
  email:         optionalEmail,
  dlNo:          drugLicenceNumber.optional().or(z.literal("").transform(() => undefined)),
  gstNo:         gstNumber.optional().or(z.literal("").transform(() => undefined)),
  foodLicenseNo: foodLicenceNumber.optional().or(z.literal("").transform(() => undefined)),
  address:       z.string().trim().min(2).optional().or(z.literal("").transform(() => undefined)),
  city:          z.string().trim().min(2).optional().or(z.literal("").transform(() => undefined)),
  district:      z.string().trim().max(120).optional(),
  state:         z.string().trim().max(120).optional(),
  pincode:       z.string().trim().regex(/^\d{6}$/, "Pincode must contain 6 digits.").optional(),
  territory:     z.string().optional(),
  /**
   * Territory master reference. Required on every create and update: the API
   * enforces it rather than the column, because rows predating the master can
   * hold a free-text `territory` matching nothing. `territory` above stays for
   * spreadsheet imports, which carry a name rather than an id.
   */
  territoryId: z.string().optional(),
  orgPlacement: OrgPlacementInput.optional(),
  tier:          z.nativeEnum(ChemistTier).default(ChemistTier.B),
  creditLimit:   z.number().positive().optional(),
  creditDays:    z.number().int().min(0).default(0),
  /**
   * Required, as a pair, on create — and range-checked, which they were not.
   *
   * A chemist with no coordinates is invisible to `/tour-plan/nearby`, which
   * needs both, and cannot be geofence-checked on a visit. An out-of-range one
   * is worse than absent: it reaches `LatLngBounds` on both clients, and
   * flutter_map turns a bounds it cannot fit into `Unsupported operation:
   * Infinity or NaN toInt`, taking the whole map frame down. `CreateFarm`
   * already guarded this; chemists did not.
   */
  latitude:      z.number().min(-90).max(90),
  longitude:     z.number().min(-180).max(180),
  geofenceRadiusMeters: clientGeofenceRadius.default(100),
});

/**
 * The Excel import: the manual form's rules, minus the map pin, which only a
 * phone on site can supply — the rep adds it on the first visit. Without this
 * the import fell back to `CreateChemist` and refused every row for lacking GPS.
 */
const BulkChemist = CreateChemist.partial({ latitude: true, longitude: true });

const UpdateChemist = CreateChemist.partial().extend({
  stockistId: z.string().nullable().optional(),
  contactPerson: z.string().nullable().optional(),
  phone2: optionalPhoneNumber.nullable(),
  email: optionalEmail.nullable(),
  district: z.string().trim().max(120).nullable().optional(),
  state: z.string().trim().max(120).nullable().optional(),
  pincode: z.string().trim().regex(/^\d{6}$/, "Pincode must contain 6 digits.").nullable().optional(),
  creditLimit: z.number().positive().nullable().optional(),
  isActive: z.boolean().optional(),
});

/**
 * Nothing left to clean — the schema normalises a blank email to `undefined`
 * at the point it is parsed. Kept because `ClientAdapter` requires a `clean`.
 */
function cleanChemist(data: Record<string, unknown>): Record<string, unknown> {
  return { ...data };
}

const ListQuery = z.object({
  /** `missing`: only clients with no map location yet (e.g. imported from Excel). */
  location: z.enum(["missing"]).optional(),
  q:          z.string().optional(),
  city:       z.string().optional(),
  territory:  z.string().optional(),
  stockistId: z.string().optional(),
  headquarterId: z.string().optional(),
  routeId: z.string().optional(),
  areaId: z.string().optional(),
  tier:       z.nativeEnum(ChemistTier).optional(),
  // Not `z.coerce.boolean()`: `Boolean("false")` is `true`, so `?isActive=false`
  // silently returned the *active* chemists — the inactive list could not be
  // reached at all. The default stays `true`, so callers sending nothing are
  // unaffected.
  isActive:   z.enum(["true", "false"]).transform((v) => v === "true").default("true"),
  page:       z.coerce.number().int().min(1).default(1),
  limit:      z.coerce.number().int().min(1).max(200).default(50),
});

function chemistRow(c: {
  id: string; code?: string | null; name: string; ownerName?: string | null; stockistId: string | null;
  contactName: string | null; contactPerson?: string | null; phone: string | null; phone2?: string | null;
  email?: string | null; dlNo: string | null; gstNo: string | null; foodLicenseNo?: string | null;
  address: string | null; city: string | null; district?: string | null; state?: string | null; pincode?: string | null;
  territory: string | null; territoryId: string | null; tier: ChemistTier;
  creditLimit: import("@prisma/client").Prisma.Decimal | null;
  creditDays: number | null; latitude: number | null; longitude: number | null;
  isActive: boolean; createdAt: Date;
  stockist?: { name: string } | null;
  _count?: { secondaryOrders: number };
}) {
  return {
    id: c.id,
    code: c.code ?? null,
    name: c.name,
    ownerName: c.ownerName ?? null,
    stockistId: c.stockistId,
    stockistName: c.stockist?.name ?? null,
    contactName: c.contactName,
    contactPerson: c.contactPerson ?? null,
    phone: c.phone,
    phone2: c.phone2 ?? null,
    email: c.email ?? null,
    dlNo: c.dlNo,
    gstNo: c.gstNo,
    foodLicenseNo: c.foodLicenseNo ?? null,
    address: c.address,
    city: c.city,
    district: c.district ?? null,
    state: c.state ?? null,
    pincode: c.pincode ?? null,
    territory: c.territory,
    territoryId: c.territoryId,
    tier: c.tier,
    creditLimit: c.creditLimit != null ? Number(c.creditLimit) : null,
    creditDays: c.creditDays,
    latitude: c.latitude,
    longitude: c.longitude,
    isActive: c.isActive,
    orderCount: c._count?.secondaryOrders ?? 0,
    createdAt: c.createdAt,
    locationReady: c.latitude != null && c.longitude != null,
    ...placementView(c),
  };
}

export const chemistRoutes: FastifyPluginAsync = async (app) => {
  registerClientWrites(app, { type: "chemist", create: CreateChemist, bulkCreate: BulkChemist, update: UpdateChemist, clean: cleanChemist, serialize: chemistRow, include: { ...placementInclude, stockist: { select: { name: true } }, _count: { select: { secondaryOrders: true } } } });
  app.get("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const { tenantId } = req.user;
    const { q, city, territory, stockistId, tier, isActive, page, limit } = parsed.data;


    // A rep sees only their own territories' records. Empty for a manager, an
    // admin, or a rep with no territory assigned — see `territoryScopeWhere`.
    const scope = await territoryScopeWhere(req.user);
    const where: Record<string, unknown> = { tenantId, isActive };
    // Under `AND`, because the search below sets its own `OR` and a second
    // `OR` key would overwrite it.
    const orgScope = await placementFilter(prisma as never, tenantId, parsed.data);
    const scopes = [scope, orgScope].filter((item) => Object.keys(item).length);
    if (scopes.length) where.AND = scopes;
    if (city)       where.city       = city;
    if (territory)  where.territory  = territory;
    if (stockistId) where.stockistId = stockistId;
    if (tier)       where.tier       = tier;
    if (parsed.data.location === "missing") where.latitude = null;
    if (q) {
      where.OR = [
        { name: { contains: q, mode: "insensitive" } },
        { city: { contains: q, mode: "insensitive" } },
        { dlNo: { contains: q, mode: "insensitive" } },
        { contactName: { contains: q, mode: "insensitive" } },
      ];
    }

    const [items, total] = await Promise.all([
      prisma.chemist.findMany({
        where,
        orderBy: [{ city: "asc" }, { name: "asc" }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          ...placementInclude,
          stockist: { select: { name: true } },
          _count: { select: { secondaryOrders: true } },
        },
      }),
      prisma.chemist.count({ where }),
    ]);

    return { items: items.map(chemistRow), page, limit, total, totalPages: Math.ceil(total / limit) };
  });

  app.get("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const c = await prisma.chemist.findUnique({
      where: { id },
      include: {
        ...placementInclude,
        stockist: { select: { name: true } },
        _count: { select: { secondaryOrders: true } },
        secondaryOrders: {
          orderBy: { orderDate: "desc" },
          take: 10,
          include: { rep: { select: { name: true } } },
        },
        inventory: {
          include: { product: { select: { name: true, category: true } } },
        },
      },
    });
    if (!c || c.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });

    return {
      ...chemistRow(c),
      recentOrders: c.secondaryOrders.map(o => ({
        id: o.id,
        orderDate: o.orderDate,
        status: o.status,
        totalValue: Number(o.totalValue),
        repName: o.rep.name,
      })),
      inventory: c.inventory.map(inv => ({
        productId: inv.productId,
        productName: inv.product.name,
        category: inv.product.category,
        quantity: inv.quantity,
        updatedAt: inv.updatedAt,
      })),
    };
  });

  

  // Bulk upload from spreadsheet (map/GPS excluded, set per chemist later).
  

  

  app.delete("/:id", { preHandler: app.requirePermission("chemists", "full") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await prisma.chemist.findUnique({ where: { id } });
    if (!existing || existing.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });

    await prisma.chemist.update({ where: { id }, data: { isActive: false } });
    await enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "deactivate", entityType: "Chemist", entityId: id });
    return { ok: true };
  });
};
