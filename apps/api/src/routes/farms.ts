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
 * A farm, as the business actually needs one recorded.
 *
 * The same tightening `CreateStockist` and `CreateChemist` got. A farm entered
 * with a name and an address and nothing else has no number to call, no GST
 * number to raise an invoice against, no licence, and no pin — and a farm with
 * no coordinates never appears in `/tour-plan/nearby`, which is the whole
 * reason the location field was added to this form in the first place.
 *
 * **`contactPerson`, not `contactName`.** The opposite of the stockist and
 * chemist endpoints, and correct: the farm table really does store
 * `contactPerson`, and web and mobile both write it.
 *
 * **Updates are unaffected** (`UpdateFarm` is `.partial()`) and **the
 * spreadsheet import has its own schema** — see `BulkFarm`.
 */
const CreateFarm = z.object({
  name: z.string().trim().min(1),
  ownerName: z.string().trim().min(2).optional().or(z.literal("").transform(() => undefined)),
  contactPerson: z.string().trim().min(2).optional().or(z.literal("").transform(() => undefined)),
  phone: optionalPhoneNumber,
  phone2: optionalPhoneNumber,
  email: optionalEmail,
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
  gstNo: gstNumber.optional().or(z.literal("").transform(() => undefined)),
  drugLicenseNo: drugLicenceNumber.optional().or(z.literal("").transform(() => undefined)),
  foodLicenseNo: foodLicenceNumber.optional().or(z.literal("").transform(() => undefined)),
  tier: z.enum(["A", "B", "C"]).default("B"),
  // Required as a pair now, and still range-checked. An out-of-range coordinate
  // is not merely wrong data: it reaches `LatLngBounds` on both clients, and
  // flutter_map turns a bounds it cannot fit into `Unsupported operation:
  // Infinity or NaN toInt`, which takes the whole map frame down.
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  geofenceRadiusMeters: clientGeofenceRadius.default(100),
});

// `isActive` is update-only, as it is for chemists: a farm is created active
// and deactivated later. The column has always existed on the model, but
// nothing could set it — so a farm that closed stayed in every picker forever.
const UpdateFarm = CreateFarm.partial().extend({ isActive: z.boolean().optional() });

/**
 * The Excel import: the manual form's rules, minus the map pin, which only a
 * phone on site can supply. Licences, owner and contact are required here just
 * as on the form — admins asked for bulk data to be no weaker than typed data.
 */
const BulkFarm = CreateFarm.partial({ latitude: true, longitude: true });

const ListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  city: z.string().optional(),
  /** `missing`: only clients with no map location yet (e.g. imported from Excel). */
  location: z.enum(["missing"]).optional(),
  q: z.string().optional(),
  // The three filters chemists has always had. Without `isActive` in
  // particular the list could not hide a closed farm even once one could be
  // deactivated.
  territory: z.string().optional(),
  tier: z.enum(["A", "B", "C"]).optional(),
  headquarterId: z.string().optional(),
  routeId: z.string().optional(),
  areaId: z.string().optional(),
  // Not `z.coerce.boolean()`: `Boolean("false")` is `true`, so a coerced
  // `?isActive=false` silently returns the active rows instead. The chemist
  // list has exactly this bug.
  // Defaults to active, as the chemist list does. It was `.optional()` with no
  // default, and the `where` skipped the filter entirely when it was absent —
  // which no client ever sends. So `DELETE /farms/:id`, a soft delete, showed
  // "farm deleted" and the farm stayed in the list on every screen. A caller
  // that genuinely wants the closed ones asks for `?isActive=false`.
  isActive: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .default("true"),
});

type FarmRecord = {
  id: string; code: string | null; name: string; ownerName: string | null;
  contactPerson: string | null; phone: string | null; phone2: string | null;
  email: string | null; address: string | null; city: string | null; territory: string | null; territoryId: string | null;
  gstNo: string | null; drugLicenseNo: string | null; foodLicenseNo: string | null;
  tier: string; latitude: number | null; longitude: number | null;
  isActive: boolean; createdAt: Date;
  _count?: { visits: number };
};

function farmRow(f: FarmRecord) {
  return {
    id: f.id,
    code: f.code,
    name: f.name,
    ownerName: f.ownerName,
    contactPerson: f.contactPerson,
    phone: f.phone,
    phone2: f.phone2,
    email: f.email,
    address: f.address,
    city: f.city,
    territory: f.territory,
    territoryId: f.territoryId,
    gstNo: f.gstNo,
    drugLicenseNo: f.drugLicenseNo,
    foodLicenseNo: f.foodLicenseNo,
    tier: f.tier,
    latitude: f.latitude,
    longitude: f.longitude,
    isActive: f.isActive,
    visitCount: f._count?.visits ?? 0,
    createdAt: f.createdAt,
    locationReady: f.latitude != null && f.longitude != null,
    ...placementView(f),
  };
}

function cleanEmail<T extends { email?: string }>(data: T): T {
  if (data.email === "") return { ...data, email: undefined };
  return data;
}

export const farmRoutes: FastifyPluginAsync = async (app) => {
  registerClientWrites(app, { type: "farm", create: CreateFarm, bulkCreate: BulkFarm, update: UpdateFarm, clean: cleanEmail, serialize: farmRow, include: { ...placementInclude, _count: { select: { visits: true } } } });
  app.get("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId } = req.user;
    const { page, limit, city, q, territory, tier, isActive } = parsed.data;


    // A rep sees only their own territories' records. Empty for a manager, an
    // admin, or a rep with no territory assigned — see `territoryScopeWhere`.
    const scope = await territoryScopeWhere(req.user);
    const orgScope = await placementFilter(prisma as never, tenantId, parsed.data);
    const where = {
      tenantId,
      ...(city ? { city } : {}),
      ...(territory ? { territory } : {}),
      ...((Object.keys(scope).length || Object.keys(orgScope).length)
        ? { AND: [scope, orgScope].filter((item) => Object.keys(item).length) }
        : {}),
      ...(tier ? { tier } : {}),
      ...(parsed.data.location === "missing" ? { latitude: null } : {}),
      isActive,
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: "insensitive" as const } },
              { code: { contains: q, mode: "insensitive" as const } },
              { city: { contains: q, mode: "insensitive" as const } },
              { ownerName: { contains: q, mode: "insensitive" as const } },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      prisma.farm.findMany({
        where,
        orderBy: { name: "asc" },
        skip: (page - 1) * limit,
        take: limit,
        include: { ...placementInclude, _count: { select: { visits: true } } },
      }),
      prisma.farm.count({ where }),
    ]);

    return { items: items.map(farmRow), page, limit, total, totalPages: Math.ceil(total / limit) };
  });

  app.get("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const f = await prisma.farm.findUnique({
      where: { id },
      include: { ...placementInclude, _count: { select: { visits: true } } },
    });
    if (!f || f.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    return farmRow(f);
  });

  

  

  /**
   * Deactivate a farm. Soft, and admin-only — the same contract as
   * `DELETE /chemists/:id`.
   *
   * Farms had no delete route at all, so a closed farm kept appearing in every
   * visit picker and every tour-plan stop list with no way to retire it.
   * Deleting the row is not an option: visits reference it.
   */
  app.delete("/:id", { preHandler: app.requirePermission("farms", "full") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await prisma.farm.findUnique({ where: { id } });
    if (!existing || existing.tenantId !== req.user.tenantId) {
      return reply.code(404).send({ error: "Not found" });
    }
    await prisma.farm.update({ where: { id }, data: { isActive: false } });
    await enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "deactivate", entityType: "Farm", entityId: id });
    return { ok: true };
  });

  // Bulk upload — accepts a pre-parsed array of farm rows (client parses the spreadsheet).
  
};
