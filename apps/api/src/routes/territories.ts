import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { enqueueAudit } from "../queues.js";
import { computeBoundsFromCircle } from "../services/territory-geofence.service.js";
import { operationalTerritories, writableTerritoryIds } from "../lib/access-control.js";
import { isCustodian } from "../services/inventory-custody.service.js";

const BBox = z.object({
  latMin: z.number().min(-90).max(90).finite(),
  latMax: z.number().min(-90).max(90).finite(),
  lngMin: z.number().min(-180).max(180).finite(),
  lngMax: z.number().min(-180).max(180).finite(),
});

const Geofence = z.object({
  latitude: z.number().min(-90).max(90).finite(),
  longitude: z.number().min(-180).max(180).finite(),
  geofenceRadiusMeters: z.number().min(50).max(50000).finite(),
  address: z.string().min(3).max(500),
});

const CreateBody = z.object({
  name: z.string().min(2),
  city: z.string().min(2),
  managerId: z.string().optional(),
  orgUnitId: z.string().nullable().optional(),
}).merge(Geofence);

const PutBody = z.object({
  name: z.string().min(2),
  city: z.string().min(2),
  managerId: z.string().nullable().optional(),
  orgUnitId: z.string().nullable().optional(),
}).merge(Geofence);

const PatchBody = z.object({
  name: z.string().min(2).optional(),
  city: z.string().min(2).optional(),
  managerId: z.string().nullable().optional(),
  latitude: z.number().min(-90).max(90).finite().optional(),
  longitude: z.number().min(-180).max(180).finite().optional(),
  geofenceRadiusMeters: z.number().min(50).max(50000).finite().optional(),
  address: z.string().min(3).max(500).optional(),
  bounds: BBox.optional(),
});

const AssignBody = z.object({
  repId: z.string(),
});

const AssignmentsBody = z.object({
  assignments: z.array(
    z.object({ repId: z.string(), isPrimary: z.boolean() }),
  ),
});

const ReconcileBody = z.object({ existingTerritoryId: z.string().min(1) });

/** Any active person in the company may head a Headquarter, whatever their role (owner, 2026-12-19). */
export async function isValidTerritoryHead(
  tenantId: string,
  managerId: string | null | undefined,
  territory?: { id: string; source: string },
): Promise<boolean> {
  if (!managerId) return true;
  const user = await prisma.user.findFirst({
    where: {
      id: managerId,
      tenantId,
      accountStatus: "ACTIVE",
      ...(territory?.source === "hrms"
        ? {
            OR: [
              { territoryId: territory.id },
              { territoryAssignments: { some: { territoryId: territory.id } } },
            ],
          }
        : {}),
    },
    select: { id: true },
  });
  return !!user;
}

function isOperationallyComplete(territory: {
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  geofenceRadiusMeters: number | null;
}): boolean {
  return Boolean(
    territory.address?.trim()
    && territory.latitude != null
    && territory.longitude != null
    && territory.geofenceRadiusMeters != null,
  );
}

export interface TerritoryUsage {
  /** Reps assigned through `RepTerritoryAssignment`. Cascade-deleted with it. */
  assignedReps: number;
  /** Reps whose legacy `User.territoryId` points here. Nulled on delete. */
  legacyReps: number;
  /** Tour plan days scheduled against it. Nulled on delete, losing the link. */
  tourPlanDays: number;
  /** Territories are managed by a user; this is set when one is named. */
  hasManager: boolean;
  total: number;
}

/** Count everything that would be detached if this territory were removed. */
async function territoryUsage(id: string, tenantId: string): Promise<TerritoryUsage> {
  const [assignedReps, legacyReps, tourPlanDays, territory] = await Promise.all([
    prisma.repTerritoryAssignment.count({ where: { territoryId: id, tenantId } }),
    prisma.user.count({ where: { territoryId: id, tenantId } }),
    prisma.tourPlanDay.count({ where: { territoryId: id } }),
    prisma.territory.findFirst({ where: { id, tenantId }, select: { managerId: true } }),
  ]);
  return {
    assignedReps,
    legacyReps,
    tourPlanDays,
    hasManager: territory?.managerId != null,
    // A manager alone does not make a territory "in use" — reassigning one is a
    // single edit, and blocking on it would refuse almost every delete.
    total: assignedReps + legacyReps + tourPlanDays,
  };
}

/** Plain English for the 409, so the client need not assemble it from counts. */
function describeUsage(usage: TerritoryUsage): string {
  const parts: string[] = [];
  const reps = usage.assignedReps + usage.legacyReps;
  if (reps > 0) parts.push(`${reps} rep${reps === 1 ? " is" : "s are"} assigned to it`);
  if (usage.tourPlanDays > 0) {
    parts.push(
      `${usage.tourPlanDays} tour plan day${usage.tourPlanDays === 1 ? "" : "s"} reference${usage.tourPlanDays === 1 ? "s" : ""} it`,
    );
  }
  return `${parts.join(" and ")}. Deleting the Headquarter will detach ${reps > 0 && usage.tourPlanDays > 0 ? "both" : "this"}.`;
}

export const territoriesRoutes: FastifyPluginAsync = async (app) => {
  app.get("/operational", { preHandler: app.authenticate }, async (req) => ({
    territories: await operationalTerritories(req.user),
  }));

  /**
   * The territories this caller may file a record under.
   *
   * Every doctor, farm, chemist and stockist form reads this. It is separate
   * from `GET /` because that endpoint is the management view: it runs a visit
   * count and an active-doctor aggregate per territory, which is a lot of work
   * to populate a dropdown, and it returns the whole tenant regardless of who
   * is asking. A rep picking a territory must only be offered the ones they
   * actually hold, or the form invites a choice the write guard then rejects.
   *
   * Declared before `/:id` so Fastify matches the literal path first.
   */
  app.get("/assignable", { preHandler: app.authenticate }, async (req) => {
    const allowed = await isCustodian(req.user) ? null : await writableTerritoryIds(req.user);
    const territories = await prisma.territory.findMany({
      where:
        allowed === null
          ? { tenantId: req.user.tenantId, isActive: true, readiness: "ready" }
          : {
              tenantId: req.user.tenantId,
              id: { in: allowed },
              isActive: true,
              readiness: "ready",
            },
      select: { id: true, name: true, city: true },
      orderBy: [{ name: "asc" }],
    });
    return { territories };
  });

  /** Management directory. Unlike legacy operational endpoints this includes
   * inactive and incomplete Headquarters so an administrator can finish them. */
  app.get(
    "/directory",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req) => {
      const headquarters = await prisma.territory.findMany({
        where: { tenantId: req.user.tenantId },
        include: {
          manager: { select: { id: true, name: true, accountStatus: true } },
          headquarterOrgUnit: { select: { id: true, name: true, headUserId: true, isActive: true } },
        },
        orderBy: [{ isActive: "desc" }, { name: "asc" }],
      });
      return {
        headquarters: headquarters.map((hq) => ({
          id: hq.id,
          name: hq.name,
          district: hq.hrmsDistrict ?? hq.city,
          state: hq.hrmsState,
          source: hq.source,
          externalId: hq.hrmsHeadquarterId,
          isActive: hq.isActive,
          readiness: hq.readiness,
          lastSeenAt: hq.hrmsLastSeenAt,
          operationalLocation: {
            address: hq.address,
            latitude: hq.latitude,
            longitude: hq.longitude,
            geofenceRadiusMeters: hq.geofenceRadiusMeters,
          },
          head: hq.manager,
          headSource: hq.headAssignmentSource,
          headResolution: hq.headResolution,
          rootOrgUnit: hq.headquarterOrgUnit,
        })),
      };
    },
  );

  app.get("/", { preHandler: app.authenticate }, async (req) => {
    const { tenantId } = req.user;
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

    const territories = await (prisma as any).territory.findMany({
      where: { tenantId },
      include: {
        manager: { select: { id: true, name: true } },
        orgUnit: { select: { id: true, name: true, type: true } },
        headquarterOrgUnit: { select: { id: true, name: true, type: true } },
        // Use RepTerritoryAssignment so both primary and secondary reps appear
        assignments: {
          select: {
            isPrimary: true,
            rep: { select: { id: true, name: true, lastCheckInAt: true } },
          },
        },
      },
      orderBy: { name: "asc" },
    });

    const result = await Promise.all(
      territories.map(async (t: any) => {
        const assignments = t.assignments as Array<{ isPrimary: boolean; rep: { id: string; name: string; lastCheckInAt: Date | null } }>;
        const repIds = assignments.map((a) => a.rep.id);
        const [visits, activeDoctorsAgg] = await Promise.all([
          repIds.length
            ? prisma.visit.count({
                where: { tenantId, repId: { in: repIds }, scheduledAt: { gte: monthStart } },
              })
            : Promise.resolve(0),
          repIds.length
            ? prisma.visit.findMany({
                where: { tenantId, repId: { in: repIds }, scheduledAt: { gte: monthStart } },
                select: { doctorId: true },
                distinct: ["doctorId"],
              })
            : Promise.resolve([]),
        ]);

        return {
          id: t.id,
          name: t.name,
          city: t.city,
          manager: t.manager,
          orgUnit: t.orgUnit ?? null,
          reps: assignments.map((a) => ({
            id: a.rep.id,
            name: a.rep.name,
            lastCheckInAt: a.rep.lastCheckInAt?.toISOString() ?? null,
            isPrimary: a.isPrimary,
          })),
          bounds: {
            latMin: t.latMin,
            latMax: t.latMax,
            lngMin: t.lngMin,
            lngMax: t.lngMax,
          },
          latitude: t.latitude,
          longitude: t.longitude,
          geofenceRadiusMeters: t.geofenceRadiusMeters,
          address: t.address,
          source: t.source,
          externalId: t.hrmsHeadquarterId,
          state: t.hrmsState,
          district: t.hrmsDistrict,
          isActive: t.isActive,
          readiness: t.readiness,
          lastSeenAt: t.hrmsLastSeenAt,
          headSource: t.headAssignmentSource,
          headResolution: t.headResolution,
          headquarterOrgUnit: t.headquarterOrgUnit ?? null,
          activeDoctors: activeDoctorsAgg.length,
          monthVisits: visits,
        };
      }),
    );

    return result;
  });

  app.post(
    "/",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req, reply) => {
      const parsed = CreateBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { tenantId, sub } = req.user;
      const { name, city, managerId, orgUnitId, latitude, longitude, geofenceRadiusMeters, address } = parsed.data;
      if (!(await isValidTerritoryHead(tenantId, managerId))) {
        return reply.code(400).send({ error: "Headquarter head must be an active user in this tenant" });
      }
      if (orgUnitId) {
        const unit = await prisma.orgUnit.findFirst({ where: { id: orgUnitId, tenantId, type: "area" }, select: { id: true } });
        if (!unit) return reply.code(400).send({ error: "orgUnit must be an existing Area-type org unit" });
      }
      const bounds = computeBoundsFromCircle({ latitude, longitude, geofenceRadiusMeters });
      const hrms = await prisma.hrmsIntegration.findUnique({
        where: { tenantId }, select: { tenantId: true },
      }).catch(() => null);
      if (hrms) {
        return reply.code(409).send({
          error: "Create new Headquarters in HRMS, then sync them here.",
          code: "hrms_headquarters_authoritative",
        });
      }
      const t = await prisma.$transaction(async (tx) => {
        const root = await tx.orgUnit.create({
          data: { tenantId, name, type: "hq", headUserId: managerId ?? null, source: "manual" },
        });
        return tx.territory.create({
          data: {
            tenantId,
            name,
            city,
            managerId: managerId ?? null,
            orgUnitId: orgUnitId ?? null,
            headquarterOrgUnitId: root.id,
            source: "manual",
            readiness: "ready",
            latitude,
            longitude,
            geofenceRadiusMeters: Math.round(geofenceRadiusMeters),
            address,
            ...bounds,
          },
        });
      });
      void enqueueAudit({
        tenantId,
        userId: sub,
        action: "create",
        entityType: "territory",
        entityId: t.id,
        diff: parsed.data,
        ip: req.ip,
      });
      return reply.code(201).send(t);
    },
  );

  app.put(
    "/:id",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req, reply) => {
      const parsed = PutBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { id } = req.params as { id: string };
      const { tenantId, sub } = req.user;
      const existing = await prisma.territory.findFirst({ where: { id, tenantId } });
      if (!existing) return reply.code(404).send({ error: "Not found" });

      const { latitude, longitude, geofenceRadiusMeters, address, managerId, orgUnitId, ...rest } = parsed.data;
      if (existing.source === "hrms" && (rest.name !== existing.name || rest.city !== existing.city)) {
        return reply.code(409).send({
          error: "Headquarter identity is managed by HRMS. Edit only its operational location here.",
          code: "hrms_identity_read_only",
        });
      }
      if (!(await isValidTerritoryHead(tenantId, managerId, existing))) {
        return reply.code(400).send({ error: "Headquarter head must be an active member of this Headquarter" });
      }
      if (orgUnitId) {
        const unit = await prisma.orgUnit.findFirst({ where: { id: orgUnitId, tenantId, type: "area" }, select: { id: true } });
        if (!unit) return reply.code(400).send({ error: "orgUnit must be an existing Area-type org unit" });
      }
      const bounds = computeBoundsFromCircle({ latitude, longitude, geofenceRadiusMeters });

      const updated = await prisma.$transaction(async (tx) => {
        const result = await tx.territory.update({
          where: { id },
          data: {
            ...(existing.source === "hrms" ? {} : rest),
            ...(managerId !== undefined
              ? { managerId, headAssignmentSource: "manual", headResolution: "manual_selection" }
              : {}),
            ...(orgUnitId !== undefined ? { orgUnitId } : {}),
            latitude,
            longitude,
            geofenceRadiusMeters: Math.round(geofenceRadiusMeters),
            address,
            ...bounds,
            readiness: existing.isActive ? "ready" : existing.readiness,
          },
        });
        if (managerId !== undefined && existing.headquarterOrgUnitId) {
          await tx.orgUnit.update({ where: { id: existing.headquarterOrgUnitId }, data: { headUserId: managerId } });
        }
        return result;
      });

      void enqueueAudit({
        tenantId,
        userId: sub,
        action: "update",
        entityType: "territory",
        entityId: id,
        diff: parsed.data,
        ip: req.ip,
      });

      return updated;
    },
  );

  app.patch(
    "/:id",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req, reply) => {
      const parsed = PatchBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { id } = req.params as { id: string };
      const { tenantId, sub } = req.user;
      const existing = await prisma.territory.findFirst({ where: { id, tenantId } });
      if (!existing) return reply.code(404).send({ error: "Not found" });
      const { bounds, latitude, longitude, geofenceRadiusMeters, ...rest } = parsed.data;

      if (existing.source === "hrms" && (rest.name !== undefined || rest.city !== undefined)) {
        return reply.code(409).send({
          error: "Headquarter identity is managed by HRMS. Edit only its operational location here.",
          code: "hrms_identity_read_only",
        });
      }
      if (!(await isValidTerritoryHead(tenantId, rest.managerId, existing))) {
        return reply.code(400).send({ error: "Headquarter head must be an active user in this tenant" });
      }

      const geofenceBounds =
        latitude !== undefined && longitude !== undefined && geofenceRadiusMeters !== undefined
          ? computeBoundsFromCircle({ latitude, longitude, geofenceRadiusMeters })
          : null;

      const locationWillBeReady = Boolean(
        (rest.address ?? existing.address)?.trim()
        && (latitude ?? existing.latitude) != null
        && (longitude ?? existing.longitude) != null
        && (geofenceRadiusMeters ?? existing.geofenceRadiusMeters) != null,
      );
      const updated = await prisma.$transaction(async (tx) => {
        const result = await tx.territory.update({
          where: { id },
          data: {
          ...rest,
          ...(rest.managerId !== undefined
            ? { headAssignmentSource: "manual", headResolution: "manual_selection" }
            : {}),
          ...(latitude !== undefined ? { latitude } : {}),
          ...(longitude !== undefined ? { longitude } : {}),
          ...(geofenceRadiusMeters !== undefined
            ? { geofenceRadiusMeters: Math.round(geofenceRadiusMeters) }
            : {}),
          ...(geofenceBounds ? geofenceBounds : {}),
          ...(bounds ? bounds : {}),
          ...(existing.isActive && locationWillBeReady ? { readiness: "ready" } : {}),
          },
        });
        if (rest.managerId !== undefined && existing.headquarterOrgUnitId) {
          await tx.orgUnit.update({
            where: { id: existing.headquarterOrgUnitId },
            data: { headUserId: rest.managerId },
          });
        }
        return result;
      });
      void enqueueAudit({
        tenantId,
        userId: sub,
        action: "update",
        entityType: "territory",
        entityId: id,
        diff: parsed.data,
        ip: req.ip,
      });
      return updated;
    },
  );

  app.post(
    "/:id/reconcile",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req, reply) => {
      const parsed = ReconcileBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { id } = req.params as { id: string };
      const { tenantId, sub } = req.user;
      const [placeholder, target] = await Promise.all([
        prisma.territory.findFirst({ where: { id, tenantId } }),
        prisma.territory.findFirst({ where: { id: parsed.data.existingTerritoryId, tenantId } }),
      ]);
      if (!placeholder || placeholder.source !== "hrms" || placeholder.readiness !== "reconciliation_required") {
        return reply.code(409).send({ error: "This Headquarter is not awaiting reconciliation" });
      }
      if (!target || target.source === "hrms" || target.hrmsHeadquarterId) {
        return reply.code(409).send({ error: "Choose an unbound local Headquarter" });
      }
      const usage = await territoryUsage(placeholder.id, tenantId);
      if (usage.total > 0) return reply.code(409).send({ error: "The placeholder already has operational history and cannot be linked" });

      const linked = await prisma.$transaction(async (tx) => {
        let rootId = target.headquarterOrgUnitId;
        // Release the external identity before assigning it to the retained
        // root. Both columns are unique, so doing this after create/update
        // would make a valid reconciliation fail on the uniqueness guard.
        if (placeholder.headquarterOrgUnitId && placeholder.headquarterOrgUnitId !== rootId) {
          await tx.orgUnit.update({
            where: { id: placeholder.headquarterOrgUnitId },
            data: { isActive: false, headUserId: null, hrmsSourceKey: null, hrmsHeadquarterId: null },
          });
        }
        if (!rootId) {
          const root = await tx.orgUnit.create({
            data: {
              tenantId, name: placeholder.name, type: "hq", source: "hrms",
              hrmsSourceKey: placeholder.hrmsSourceKey,
              hrmsHeadquarterId: placeholder.hrmsHeadquarterId,
              isActive: placeholder.isActive,
            },
          });
          rootId = root.id;
        } else {
          await tx.orgUnit.update({
            where: { id: rootId },
            data: {
              name: placeholder.name, source: "hrms",
              hrmsSourceKey: placeholder.hrmsSourceKey,
              hrmsHeadquarterId: placeholder.hrmsHeadquarterId,
              isActive: placeholder.isActive,
            },
          });
        }
        await tx.territory.update({
          where: { id: placeholder.id },
          data: {
            source: "manual", isActive: false, readiness: "source_removed",
            hrmsSourceKey: null, hrmsHeadquarterId: null, headquarterOrgUnitId: null,
          },
        });
        return tx.territory.update({
          where: { id: target.id },
          data: {
            name: placeholder.name,
            city: placeholder.hrmsDistrict ?? target.city,
            source: "hrms",
            hrmsSourceKey: placeholder.hrmsSourceKey,
            hrmsHeadquarterId: placeholder.hrmsHeadquarterId,
            hrmsState: placeholder.hrmsState,
            hrmsDistrict: placeholder.hrmsDistrict,
            isActive: placeholder.isActive,
            readiness: isOperationallyComplete(target) ? "ready" : "setup_required",
            headquarterOrgUnitId: rootId,
            hrmsLastSeenAt: placeholder.hrmsLastSeenAt,
          },
        });
      });
      void enqueueAudit({ tenantId, userId: sub, action: "reconcile", entityType: "territory", entityId: linked.id, diff: { placeholderId: id }, ip: req.ip });
      return linked;
    },
  );

  app.post(
    "/:id/assign",
    { preHandler: app.requireRole(["admin", "manager", "super_admin"]) },
    async (req, reply) => {
      const parsed = AssignBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { id } = req.params as { id: string };
      const { tenantId, sub } = req.user;
      const [territory, rep] = await Promise.all([
        (prisma as any).territory.findFirst({
          where: { id, tenantId },
          select: { id: true, orgUnitId: true, headquarterOrgUnitId: true, isActive: true, readiness: true },
        }),
        prisma.user.findFirst({ where: { id: parsed.data.repId, tenantId, role: { in: ["mr", "manager"] }, accountStatus: "ACTIVE" } }),
      ]);
      if (!territory) return reply.code(404).send({ error: "Headquarter not found" });
      if (!territory.isActive || territory.readiness !== "ready") {
        return reply.code(409).send({ error: "This Headquarter is not operationally ready" });
      }
      if (!rep) return reply.code(404).send({ error: "Active MR or Manager not found" });
      if (rep.hrmsEmployeeId && rep.territoryId !== id) return reply.code(409).send({error:"HRMS controls the primary Headquarter. Add secondary coverage through user mapping."});
      // Sync user.territoryId, RepTerritoryAssignment (primary), and org unit together
      await prisma.$transaction(async (tx) => {
        // Demote any existing primary before upsert
        await tx.repTerritoryAssignment.updateMany({
          where: { repId: rep.id, tenantId, isPrimary: true },
          data: { isPrimary: false },
        });
        const priorGrant = await tx.repTerritoryAssignment.findUnique({where:{repId_territoryId:{repId:rep.id,territoryId:id}}});
        const explicitGrant = !rep.hrmsEmployeeId || priorGrant?.manualGranted === true;
        await tx.repTerritoryAssignment.upsert({
          where: { repId_territoryId: { repId: rep.id, territoryId: id } },
          create: { tenantId, repId: rep.id, territoryId: id, isPrimary: true, manualGranted: explicitGrant },
          update: { isPrimary: true, manualGranted: explicitGrant },
        });
        await tx.user.update({
          where: { id: rep.id },
          data: {
            territoryId: id,
            ...((territory.headquarterOrgUnitId ?? territory.orgUnitId)
              ? { orgUnitId: territory.headquarterOrgUnitId ?? territory.orgUnitId }
              : {}),
          },
        });
      });
      void enqueueAudit({
        tenantId,
        userId: sub,
        action: "assign_rep",
        entityType: "territory",
        entityId: id,
        diff: { repId: rep.id },
        ip: req.ip,
      });
      return { ok: true };
    },
  );

  // Bulk-replace memberships for one territory. "Primary" belongs to the user,
  // not to the territory: several users may call this their primary territory,
  // while each individual user may have only one primary assignment.
  app.put(
    "/:id/assignments",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req, reply) => {
      const parsed = AssignmentsBody.safeParse(req.body);
      if (!parsed.success) {
        const details = parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join("; ");
        req.log.warn({ errors: parsed.error.errors }, "assignments body invalid");
        return reply.code(400).send({ error: `Invalid request body: ${details}` });
      }
      const { id } = req.params as { id: string };
      const { tenantId, sub } = req.user;

      const territory = await (prisma as any).territory.findFirst({
        where: { id, tenantId }, select: { id: true, isActive: true, readiness: true },
      });
      if (!territory) return reply.code(404).send({ error: "Headquarter not found" });
      if (!territory.isActive || territory.readiness !== "ready") {
        return reply.code(409).send({ error: "This Headquarter is not operationally ready" });
      }

      const { assignments } = parsed.data;

      if (assignments.length > 0) {
        const repIds = assignments.map((a) => a.repId);
        const found = await prisma.user.findMany({
          where: {
            id: { in: repIds },
            tenantId,
            accountStatus: "ACTIVE",
            role: { in: ["mr", "manager"] },
          },
          select: { id: true },
        });
        if (found.length !== repIds.length) {
          const foundIds = new Set(found.map((u) => u.id));
          const missing = repIds.filter((rid) => !foundIds.has(rid));
          return reply.code(400).send({ error: `Users not found: ${missing.join(", ")}` });
        }
      }

      await prisma.$transaction(async (tx) => {
        const formerPrimary = await tx.repTerritoryAssignment.findMany({
          where: { territoryId: id, tenantId, isPrimary: true },
          select: { repId: true },
        });
        const managed = await tx.repTerritoryAssignment.findMany({where:{tenantId,territoryId:id,hrmsManaged:true},select:{repId:true,isPrimary:true,manualGranted:true}});
        if (managed.some(row => !assignments.some(a => a.repId === row.repId && a.isPrimary === row.isPrimary))) throw Object.assign(new Error('HRMS controls primary Headquarter assignments.'),{statusCode:409});
        // Delete all current assignments for this territory
        await (tx as any).repTerritoryAssignment.deleteMany({ where: { territoryId: id, tenantId, hrmsManaged:false } });
        await tx.repTerritoryAssignment.updateMany({where:{territoryId:id,tenantId,hrmsManaged:true},data:{manualGranted:false}});

        // Clear territoryId from users who had this as their primary territory
        await tx.user.updateMany({ where: { tenantId, territoryId: id }, data: { territoryId: null } });

        for (const a of assignments) {
          const assignedUser = await tx.user.findFirst({where:{tenantId,id:a.repId},select:{hrmsEmployeeId:true,territoryId:true}});
          if (a.isPrimary && assignedUser?.hrmsEmployeeId && assignedUser.territoryId !== id) throw Object.assign(new Error('HRMS controls the primary Headquarter.'),{statusCode:409});
          if (a.isPrimary) {
            // Demote any other primary territory this rep currently has
            await (tx as any).repTerritoryAssignment.updateMany({
              where: { repId: a.repId, tenantId, isPrimary: true },
              data: { isPrimary: false },
            });
          }
          const explicitGrant = !a.isPrimary || !assignedUser?.hrmsEmployeeId || managed.some(row => row.repId === a.repId && row.manualGranted === true);
          await tx.repTerritoryAssignment.upsert({
            where:{repId_territoryId:{repId:a.repId,territoryId:id}},
            create:{tenantId,repId:a.repId,territoryId:id,isPrimary:a.isPrimary,manualGranted:explicitGrant},
            update:{isPrimary:a.isPrimary,manualGranted:explicitGrant},
          });
          if (a.isPrimary) {
            await tx.user.update({ where: { id: a.repId }, data: { territoryId: id } });
          }
        }

        // A territory-centric edit may remove a user's primary membership.
        // Promote their oldest remaining assignment rather than leaving the
        // legacy primary pointer aimed at a territory they no longer hold.
        const stillPrimaryHere = new Set(assignments.filter((a) => a.isPrimary).map((a) => a.repId));
        for (const previous of formerPrimary) {
          if (stillPrimaryHere.has(previous.repId)) continue;
          const replacement = await tx.repTerritoryAssignment.findFirst({
            where: { tenantId, repId: previous.repId },
            orderBy: { createdAt: "asc" },
            select: { id: true, territoryId: true },
          });
          if (replacement) {
            await tx.repTerritoryAssignment.update({ where: { id: replacement.id }, data: { isPrimary: true } });
            await tx.user.update({ where: { id: previous.repId }, data: { territoryId: replacement.territoryId } });
          }
        }
      });

      void enqueueAudit({
        tenantId,
        userId: sub,
        action: "set_assignments",
        entityType: "territory",
        entityId: id,
        diff: { count: assignments.length },
        ip: req.ip,
      });
      return { ok: true };
    },
  );

  /**
   * What still points at a territory.
   *
   * Exposed so a client can warn before deleting rather than discovering the
   * consequences afterwards, and reused by DELETE to decide whether to refuse.
   */
  app.get(
    "/:id/usage",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const { tenantId } = req.user;
      const territory = await prisma.territory.findFirst({ where: { id, tenantId } });
      if (!territory) return reply.code(404).send({ error: "Not found" });
      return territoryUsage(id, tenantId);
    },
  );

  /**
   * Delete a territory.
   *
   * Hard, not soft: `Territory` has no `isActive` column, and adding one would
   * mean filtering it out of every picker, list and report that reads a
   * territory — a far larger change than this, for a row that genuinely should
   * disappear once nothing depends on it.
   *
   * The danger is what the schema does quietly. `RepTerritoryAssignment`
   * cascades, and both `User.territoryId` and `TourPlanDay.territoryId` are
   * optional relations, so Prisma's default action nulls them. A plain delete
   * would therefore unassign reps and strip the territory off historical tour
   * plans with nothing said about it.
   *
   * So the first call refuses with 409 and a count of exactly what is attached;
   * the client shows that and asks. `?force=true` is the answer to the question
   * the 409 posed, which is why the destructive path cannot be reached without
   * having been told what it destroys first.
   */
  app.delete(
    "/:id",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const { tenantId, sub } = req.user;
      const force = (req.query as { force?: string }).force === "true";

      const territory = await prisma.territory.findFirst({ where: { id, tenantId } });
      if (!territory) return reply.code(404).send({ error: "Not found" });

      const usage = await territoryUsage(id, tenantId);

      if (usage.total > 0 && !force) {
        return reply.code(409).send({
          error: "Headquarter is in use",
          usage,
          message: describeUsage(usage),
        });
      }

      // Everything referencing it is either cascaded or nulled by the schema,
      // so one delete is enough — but the counts are audited alongside it, or
      // the record would say a territory vanished and not that four reps were
      // unassigned with it.
      await prisma.territory.delete({ where: { id } });

      void enqueueAudit({
        tenantId,
        userId: sub,
        action: "delete",
        entityType: "territory",
        entityId: id,
        diff: { name: territory.name, city: territory.city, detached: usage },
        ip: req.ip,
      });

      return { ok: true, detached: usage };
    },
  );
};
