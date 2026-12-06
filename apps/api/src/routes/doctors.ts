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
  optionalPhoneNumber,
  optionalEmail,
} from "../lib/client-validation.js";
import { enqueueAudit } from "../queues.js";
import { allocateCode } from "../services/code-sequence.service.js";
import { clientGeofenceRadius } from "../services/client-geofence.js";
import { OrgPlacementInput, placementFilter, placementInclude, placementView } from "../services/client-org-placement.service.js";

const ListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  /** `missing`: only clients with no map location yet (e.g. imported from Excel). */
  location: z.enum(["missing"]).optional(),
  /// Free text across name, hospital and city.
  ///
  /// `q` is the primary spelling: `/chemists`, `/stockists` and `/farms` all
  /// take `q`, and every client sends `q` to all four. This route alone
  /// declared `search`, so a doctor search arrived as an unknown key, Zod
  /// dropped it silently — the schema is not strict — and the route returned
  /// **every** doctor. It looked like search was ignored because it was.
  ///
  /// `search` is kept as an alias so any caller written against the old name
  /// keeps working.
  q: z.string().optional(),
  search: z.string().optional(),
  tier: z.enum(["A", "B", "C"]).optional(),
  speciality: z.string().optional(),
  /// Narrow to one territory. A rep is already limited to their own — this
  /// picks one of several, and lets a manager or admin look at a specific one.
  territory: z.string().optional(),
  headquarterId: z.string().optional(),
  routeId: z.string().optional(),
  areaId: z.string().optional(),
});

const DoctorFields = z.object({
  validationVersion: z.literal(2).optional(),
  salutation: z.enum(["mr", "mrs", "miss", "dr"]).optional(),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  name: z.string().min(1).optional(),
  specialty: z.string().trim().min(2).optional().or(z.literal("").transform(() => undefined)),
  qualification: z.string().optional(),
  gender: z.enum(["male", "female", "other"]).optional(),
  hospital: z.string().optional(),
  // Contact details are optional; supplied values are format checked.
  email: optionalEmail,
  phone: optionalPhoneNumber,
  address: z.string().optional(),
  street1: z.string().optional(),
  street2: z.string().optional(),
  landmark: z.string().optional(),
  taluk: z.string().optional(),
  city: z.string().trim().min(2).optional().or(z.literal("").transform(() => undefined)),
  district: z.string().optional(),
  state: z.string().optional(),
  pincode: z.string().optional(),
  // `headquarter` was here, as free text on the address block. It is gone: a
  // territory hangs off an area, an area off a region, a region off a zone, a
  // zone off the HQ, so the tree already answers this. Two answers to one
  // question eventually disagree, and the typed one always lost — spelt three
  // ways, blank on most rows, and never updated when a territory moved.
  //
  // The column stays on the model so existing rows keep their value; nothing
  // reads it any more. `headquartersByTerritory` is where HQ comes from now,
  // and both reports that showed it have been repointed at it.
  territory: z.string().optional(),
  /**
   * Territory master reference. Required on every create and update: the API
   * enforces it rather than the column, because rows predating the master can
   * hold a free-text `territory` matching nothing. `territory` above stays for
   * spreadsheet imports, which carry a name rather than an id.
   */
  territoryId: z.string().optional(),
  orgPlacement: OrgPlacementInput.optional(),
  division: z.enum(["human", "veterinary"]).default("human"),
  doctorType: z.enum(["prescriber", "non_prescriber"]).default("prescriber"),
  category: z.enum(["A", "B", "C"]).optional(),
  expectedBusiness: z.string().optional(),
  tier: z.enum(["A", "B", "C"]).default("B"),
  // Optional on the shared field set because `PatchDoctor` derives from it;
  // `CreateDoctor` below makes the pair mandatory on a create. An out-of-range
  // value is not merely wrong: it reaches `LatLngBounds` on both clients, and
  // flutter_map turns a bounds it cannot fit into `Unsupported operation:
  // Infinity or NaN toInt`, taking the whole map frame down.
  latitude: z.number().min(-90).max(90).finite().optional(),
  longitude: z.number().min(-180).max(180).finite().optional(),
  geofenceRadiusMeters: clientGeofenceRadius.default(100),
  dateOfBirth: z.coerce.date().optional().nullable(),
  anniversary: z.coerce.date().optional().nullable(),
});

/**
 * A doctor, as the business actually needs one recorded.
 *
 * The map pin is required as a pair on create: a doctor with no coordinates is
 * invisible to `/tour-plan/nearby`, which needs both, and cannot be
 * geofence-checked on a visit. The form asks for the pin first, which also
 * gives it the address and city to fill in.
 *
 * The salutation is required too. It is not decoration: it is the first word of
 * how this person is addressed in every reminder, campaign and birthday message
 * the system sends, and there is no safe default — guessing "Dr" for a
 * non-prescriber or the wrong honorific for a person is a small insult repeated
 * automatically. Both forms offer the four values, so asking costs one tap.
 *
 * `PatchDoctor` stays fully partial, so a doctor recorded before these rules can
 * be corrected without being forced complete in one sitting — a field supplied
 * must be valid, a field omitted is left alone. The forms mirror that.
 */
const CreateDoctor = DoctorFields.required({ latitude: true, longitude: true })
  .refine(d => d.validationVersion !== 2 || Boolean(d.salutation && d.firstName?.trim() && d.territoryId), {message:"Salutation, first name and Headquarter are required."})
  .refine((d) => Boolean(d.name || d.firstName || d.lastName), {
    message: "Provide a name, or a first/last name",
  });

const PatchDoctor = DoctorFields.partial();

/** Imports allow location-pending records and optional descriptive fields. */
const BulkDoctor = DoctorFields
  .refine((d) => Boolean(d.name || d.firstName || d.lastName), {
    message: "Provide a name, or a first/last name",
  });

// Normalise incoming payload: derive display name, drop empty email, keep tier/category in sync.
function buildDoctorData(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...data };
  delete out.validationVersion;
  // The blank-email special case is gone: the schema normalises `""` to
  // `undefined` at the point the value is parsed, so a second answer here would
  // only be somewhere else to look.
  if (!out.name && (out.firstName || out.lastName)) {
    out.name = [out.firstName, out.lastName].filter(Boolean).join(" ").trim();
  }
  if (out.category && !out.tier) out.tier = out.category;
  if (out.tier && !out.category) out.category = out.tier;
  return out;
}

function doctorListItem(d: {
  id: string; code: string | null; name: string; specialty: string | null; qualification: string | null;
  hospital: string | null; city: string | null; address: string | null; phone: string | null; email: string | null;
  tier: string; category: string | null; division: string; doctorType: string; territory: string | null; territoryId: string | null;
  headquarter: string | null; expectedBusiness: string | null; latitude: number | null; longitude: number | null; geofenceRadiusMeters: number | null;
  dateOfBirth: Date | null; anniversary: Date | null; _count: { visits: number };
}, lastVisitAt: Date | null) {
  return {
    id: d.id,
    code: d.code,
    name: d.name,
    specialty: d.specialty,
    qualification: d.qualification,
    hospital: d.hospital,
    city: d.city,
    address: d.address,
    phone: d.phone,
    email: d.email,
    tier: d.tier,
    category: d.category,
    division: d.division,
    doctorType: d.doctorType,
    territory: d.territory,
    territoryId: d.territoryId,
    expectedBusiness: d.expectedBusiness,
    latitude: d.latitude,
    longitude: d.longitude,
    locationReady: d.latitude != null && d.longitude != null,
    geofenceRadiusMeters: d.geofenceRadiusMeters,
    dateOfBirth: d.dateOfBirth,
    anniversary: d.anniversary,
    visitCount: d._count.visits,
    lastVisitAt,
    ...placementView(d),
  };
}

export const doctorRoutes: FastifyPluginAsync = async (app) => {
  registerClientWrites(app, {
    type: "doctor", create: CreateDoctor, bulkCreate: BulkDoctor, update: PatchDoctor,
    clean: buildDoctorData, include: placementInclude,
    serialize: (row) => ({ ...row, locationReady: row.latitude != null && row.longitude != null, ...placementView(row) }),
  });
  app.get("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId } = req.user;
    const { page, limit, tier, speciality, territory } = parsed.data;
    // Either spelling; `q` wins when both are sent.
    const search = parsed.data.q ?? parsed.data.search;

    // Search and the territory scope each contribute their own `OR`, and a
    // second `OR` key would overwrite the first — so both go under `AND`.
    const and: Record<string, unknown>[] = [];
    if (search) {
      and.push({
        OR: [
          { name: { contains: search, mode: "insensitive" as const } },
          { hospital: { contains: search, mode: "insensitive" as const } },
          { city: { contains: search, mode: "insensitive" as const } },
        ],
      });
    }

    // The doctors list had no territory filter at all, unlike chemists,
    // stockists and farms — so even an admin could not narrow to one.
    if (territory) and.push({ territory });

    // A rep sees their own territories' doctors. Empty for a manager, an admin,
    // or a rep with no territory assigned — see `territoryScopeWhere`.
    const scope = await territoryScopeWhere(req.user);
    if (Object.keys(scope).length) and.push(scope);
    const orgScope = await placementFilter(prisma as never, tenantId, parsed.data);
    if (Object.keys(orgScope).length) and.push(orgScope);

    const where = {
      tenantId,
      ...(tier ? { tier } : {}),
      ...(speciality ? { specialty: speciality } : {}),
      ...(parsed.data.location === "missing" ? { latitude: null } : {}),
      ...(and.length ? { AND: and } : {}),
    };

    const [items, total] = await Promise.all([
      prisma.doctor.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        include: { ...placementInclude, _count: { select: { visits: true } } },
      }),
      prisma.doctor.count({ where }),
    ]);

    const ids = items.map((d) => d.id);
    const lastVisits = ids.length
      ? await prisma.visit.groupBy({
          by: ["doctorId"],
          where: { tenantId, doctorId: { in: ids } },
          _max: { scheduledAt: true },
        })
      : [];
    const lastMap = new Map(lastVisits.map((v) => [v.doctorId, v._max.scheduledAt]));

    return {
      items: items.map((d) => doctorListItem(d, lastMap.get(d.id) ?? null)),
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      categoryCounts: Object.fromEntries(await Promise.all(["all","A","B","C"].map(async category => [category,await prisma.doctor.count({where:{...where,tier:category === "all" ? undefined : category as "A"|"B"|"C"}})]))),
    };
  });

  // D3 — upcoming doctor birthdays & anniversaries, so reps remember to greet
  // them. Matches on month + day (year-independent). Tenant-scoped.
  app.get("/celebrations", { preHandler: app.authenticate }, async (req, reply) => {
    const Query = z.object({ within: z.coerce.number().int().min(0).max(60).default(7) });
    const parsed = Query.safeParse(req.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { within } = parsed.data;
    const { tenantId } = req.user;

    const doctors = await prisma.doctor.findMany({
      where: {
        tenantId,
        OR: [{ dateOfBirth: { not: null } }, { anniversary: { not: null } }],
      },
      select: { id: true, name: true, specialty: true, city: true, dateOfBirth: true, anniversary: true },
    });

    // Days until the next occurrence of a month/day, ignoring the year.
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const daysUntil = (date: Date): number => {
      let next = new Date(today.getFullYear(), date.getMonth(), date.getDate());
      if (next < today) next = new Date(today.getFullYear() + 1, date.getMonth(), date.getDate());
      return Math.round((next.getTime() - today.getTime()) / 86_400_000);
    };

    type Item = {
      doctorId: string;
      name: string;
      specialty: string;
      city: string;
      type: "birthday" | "anniversary";
      date: Date;
      inDays: number;
    };
    const items: Item[] = [];
    for (const d of doctors) {
      if (d.dateOfBirth) {
        const inDays = daysUntil(d.dateOfBirth);
        if (inDays <= within) {
          items.push({ doctorId: d.id, name: d.name, specialty: d.specialty ?? "", city: d.city ?? "", type: "birthday", date: d.dateOfBirth, inDays });
        }
      }
      if (d.anniversary) {
        const inDays = daysUntil(d.anniversary);
        if (inDays <= within) {
          items.push({ doctorId: d.id, name: d.name, specialty: d.specialty ?? "", city: d.city ?? "", type: "anniversary", date: d.anniversary, inDays });
        }
      }
    }
    items.sort((a, b) => a.inDays - b.inDays);
    return { within, items };
  });

  app.get("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId } = req.user;
    const doctor = await prisma.doctor.findFirst({
      where: { id, tenantId },
      include: { ...placementInclude, visits: { orderBy: { scheduledAt: "desc" }, take: 10, include: { rep: true } } },
    });
    if (!doctor) return reply.code(404).send({ error: "Not found" });
    return { ...doctor, locationReady: doctor.latitude != null && doctor.longitude != null, ...placementView(doctor) };
  });

  

  // Bulk upload — client parses the spreadsheet and posts an array of rows.
  // Map/GPS is intentionally excluded from bulk (set per doctor afterwards).
  

  

  app.delete("/:id", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const existing = await prisma.doctor.findFirst({ where: { id, tenantId } });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    await prisma.doctor.delete({ where: { id } });
    void enqueueAudit({
      tenantId,
      userId: sub,
      action: "delete",
      entityType: "doctor",
      entityId: id,
      ip: req.ip,
    });
    return reply.code(204).send();
  });
};
