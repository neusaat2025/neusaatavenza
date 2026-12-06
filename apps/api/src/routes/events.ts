import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { enqueueAudit } from "../queues.js";
import { isTenantAdmin, operationalTerritoryIds } from "../lib/access-control.js";
import { accessAtLeast, permissionForUser } from "./rbac.js";

const EventFields = z.object({
  title: z.string().trim().min(1).max(160),
  type: z.enum(["cme", "camp", "conference", "rcpa_meet"]),
  startsAt: z.coerce.date(), venue: z.string().max(200).nullish(),
  principalId: z.string().nullish(), budget: z.coerce.number().nonnegative().nullish(),
  visibility: z.enum(["territories", "company_wide"]).default("territories"),
  territoryIds: z.array(z.string()).max(100).default([]),
});
const EventBody = EventFields.superRefine((value, ctx) => {
  if (value.visibility === "territories" && value.territoryIds.length === 0) ctx.addIssue({
    code: z.ZodIssueCode.custom, path: ["territoryIds"], message: "Select at least one territory",
  });
});
const EventPatch = EventFields.partial();
const RegBody = z.object({ doctorId: z.string().nullish(), repId: z.string().nullish(), status: z.enum(["invited", "confirmed", "attended", "no_show"]).optional() });
const include = {
  principal: { select: { name: true } },
  territories: { include: { territory: { select: { id: true, name: true } } } },
  _count: { select: { registrations: true } }, registrations: { select: { status: true } },
} as const;

function dto(event: any) {
  return { id: event.id, title: event.title, type: event.type, startsAt: event.startsAt, venue: event.venue,
    principalName: event.principal?.name ?? null, budget: event.budget == null ? null : Number(event.budget),
    organizerId: event.organizerId ?? null, visibility: event.visibility,
    territories: (event.territories ?? []).map((row: any) => row.territory),
    registrations: event._count?.registrations ?? event.registrations?.length ?? 0,
    attended: (event.registrations ?? []).filter((row: any) => row.status === "attended").length };
}
type User = Parameters<typeof permissionForUser>[0];
const eventPermission = (user: User) => permissionForUser(user, "events");
async function validateTerritories(user: User, ids: string[]) {
  const unique = [...new Set(ids)];
  const existing = await prisma.territory.findMany({ where: { tenantId: user.tenantId, id: { in: unique } }, select: { id: true } });
  if (existing.length !== unique.length) return { ok: false as const, error: "One or more territories are invalid." };
  const allowed = await operationalTerritoryIds(user);
  if (allowed !== null && unique.some((id) => !allowed.includes(id))) return { ok: false as const, error: "One or more territories are outside your operational scope." };
  return { ok: true as const, ids: unique };
}
async function visibleWhere(user: User) {
  if (isTenantAdmin(user)) return { tenantId: user.tenantId };
  const ids = await operationalTerritoryIds(user) ?? [];
  return { tenantId: user.tenantId, OR: [
    { visibility: "company_wide" }, { organizerId: user.sub }, { registrations: { some: { repId: user.sub } } },
    { territories: { some: { territoryId: { in: ids } } } },
  ] };
}

export const eventRoutes: FastifyPluginAsync = async (app) => {
  app.get("/", { preHandler: [app.authenticate, app.requirePermission("events", "read")] }, async (req) => {
    const { scope } = req.query as { scope?: string }; const now = new Date();
    const where = { ...(await visibleWhere(req.user)), ...(scope === "past" ? { startsAt: { lt: now } } : scope === "upcoming" ? { startsAt: { gte: now } } : {}) };
    const rows = await prisma.cmeEvent.findMany({ where, orderBy: { startsAt: scope === "past" ? "desc" : "asc" }, include });
    return { items: rows.map(dto) };
  });

  app.post("/", { preHandler: [app.authenticate, app.requirePermission("events", "write")] }, async (req, reply) => {
    const parsed = EventBody.safeParse(req.body); if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (parsed.data.visibility === "company_wide" && !isTenantAdmin(req.user)) return reply.code(403).send({ error: "Only tenant administrators can create company-wide events." });
    const checked = await validateTerritories(req.user, parsed.data.territoryIds); if (!checked.ok) return reply.code(403).send({ error: checked.error });
    const { territoryIds: _, ...data } = parsed.data;
    const event = await prisma.cmeEvent.create({ data: { tenantId: req.user.tenantId, organizerId: req.user.sub, ...data,
      territories: parsed.data.visibility === "territories" ? { create: checked.ids.map((territoryId) => ({ tenantId: req.user.tenantId, territoryId })) } : undefined }, include });
    void enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "create", entityType: "cme_event", entityId: event.id, ip: req.ip });
    return reply.code(201).send(dto(event));
  });

  app.get("/:id", { preHandler: [app.authenticate, app.requirePermission("events", "read")] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const event = await prisma.cmeEvent.findFirst({ where: { id, ...(await visibleWhere(req.user)) }, include: {
      principal: { select: { name: true } }, territories: { include: { territory: { select: { id: true, name: true } } } },
      registrations: { include: { doctor: { select: { name: true } }, rep: { select: { name: true } } }, orderBy: { createdAt: "asc" } },
    } });
    if (!event) return reply.code(404).send({ error: "Not found" });
    const myReg = event.registrations.find((row) => row.repId === req.user.sub);
    return { ...dto(event), myRegistration: myReg ? { id: myReg.id, status: myReg.status } : null,
      registrations: event.registrations.map((row) => ({ id: row.id, status: row.status, feedback: row.feedback,
        doctorId: row.doctorId, doctorName: row.doctor?.name ?? null, repId: row.repId, repName: row.rep?.name ?? null })) };
  });

  app.get("/:id/doctor-options", { preHandler: [app.authenticate, app.requirePermission("events", "write")] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const query = z.object({
      search: z.string().trim().max(120).default(""),
      cursor: z.string().optional(),
      limit: z.coerce.number().int().min(1).max(100).default(25),
    }).parse(req.query);
    const event = await prisma.cmeEvent.findFirst({
      where: { id, ...(await visibleWhere(req.user)) },
      include: { territories: { select: { territoryId: true } } },
    });
    if (!event) return reply.code(404).send({ error: "Not found" });
    const operational = await operationalTerritoryIds(req.user);
    const eventTerritories = event.territories.map(row => row.territoryId);
    const territoryIds = event.visibility === "company_wide"
      ? operational
      : operational === null
        ? eventTerritories
        : eventTerritories.filter(territoryId => operational.includes(territoryId));
    if (territoryIds !== null && territoryIds.length === 0) return { items: [], nextCursor: null };
    const rows = await prisma.doctor.findMany({
      where: {
        tenantId: req.user.tenantId,
        territoryId: territoryIds === null ? { not: null } : { in: territoryIds },
        ...(query.search ? { OR: [
          { name: { contains: query.search, mode: "insensitive" } },
          { city: { contains: query.search, mode: "insensitive" } },
          { specialty: { contains: query.search, mode: "insensitive" } },
        ] } : {}),
      },
      select: {
        id: true, name: true, city: true, specialty: true, territoryId: true,
        eventRegistrations: { where: { eventId: id }, select: { id: true, status: true }, take: 1 },
      },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      take: query.limit + 1,
    });
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    return {
      items: page.map(doctor => ({
        id: doctor.id, name: doctor.name, city: doctor.city, specialty: doctor.specialty,
        territoryId: doctor.territoryId,
        alreadyInvited: doctor.eventRegistrations.length > 0,
        registrationStatus: doctor.eventRegistrations[0]?.status ?? null,
      })),
      nextCursor: hasMore ? page.at(-1)?.id ?? null : null,
    };
  });

  app.patch("/:id", { preHandler: [app.authenticate, app.requirePermission("events", "write")] }, async (req, reply) => {
    const { id } = req.params as { id: string }; const parsed = EventPatch.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const existing = await prisma.cmeEvent.findFirst({ where: { id, ...(await visibleWhere(req.user)) }, include: { territories: true } });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    if (existing.organizerId !== req.user.sub && !accessAtLeast(await eventPermission(req.user), "full")) return reply.code(403).send({ error: "Forbidden" });
    const visibility = parsed.data.visibility ?? existing.visibility;
    if (parsed.data.visibility === "company_wide" && existing.visibility !== "company_wide" && !isTenantAdmin(req.user)) return reply.code(403).send({ error: "Only tenant administrators can make an event company-wide." });
    const targetIds = parsed.data.territoryIds ?? existing.territories.map((row) => row.territoryId);
    const checked = await validateTerritories(req.user, targetIds); if (!checked.ok) return reply.code(403).send({ error: checked.error });
    if (visibility === "territories" && checked.ids.length === 0) return reply.code(400).send({
      error: { fieldErrors: { territoryIds: ["Select at least one territory"] } },
    });
    const { territoryIds: _, ...data } = parsed.data;
    const updated = await prisma.$transaction(async (tx) => {
      if (parsed.data.territoryIds !== undefined || parsed.data.visibility !== undefined) {
        await tx.eventTerritory.deleteMany({ where: { eventId: id } });
        if (visibility === "territories") await tx.eventTerritory.createMany({ data: checked.ids.map((territoryId) => ({ tenantId: req.user.tenantId, eventId: id, territoryId })) });
      }
      return tx.cmeEvent.update({ where: { id }, data: { ...data, visibility }, include });
    });
    void enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "update", entityType: "cme_event", entityId: id, ip: req.ip });
    return dto(updated);
  });

  app.delete("/:id", { preHandler: [app.authenticate, app.requirePermission("events", "full")] }, async (req, reply) => {
    const { id } = req.params as { id: string }; const existing = await prisma.cmeEvent.findFirst({ where: { id, ...(await visibleWhere(req.user)) }, select: { id: true } });
    if (!existing) return reply.code(404).send({ error: "Not found" }); await prisma.cmeEvent.delete({ where: { id } });
    void enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "delete", entityType: "cme_event", entityId: id, ip: req.ip });
    return reply.code(204).send();
  });

  app.post("/:id/register", { preHandler: [app.authenticate, app.requirePermission("events", "read")] }, async (req, reply) => {
    const parsed = RegBody.safeParse(req.body ?? {}); if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { id } = req.params as { id: string }; const event = await prisma.cmeEvent.findFirst({ where: { id, ...(await visibleWhere(req.user)) }, include: { territories: true } });
    if (!event) return reply.code(404).send({ error: "Not found" }); const doctorId = parsed.data.doctorId ?? null;
    if (doctorId) {
      const doctor = await prisma.doctor.findFirst({ where: { id: doctorId, tenantId: req.user.tenantId }, select: { territoryId: true } });
      const allowed = await operationalTerritoryIds(req.user); const targeted = event.visibility === "company_wide" || (!!doctor?.territoryId && event.territories.some((row) => row.territoryId === doctor.territoryId));
      if (!doctor?.territoryId || !targeted || (allowed !== null && !allowed.includes(doctor.territoryId))) return reply.code(403).send({ error: "Doctor is outside the event and your operational Headquarters." });
    }
    const repId = parsed.data.repId ?? (doctorId ? null : req.user.sub);
    if (repId && repId !== req.user.sub && !accessAtLeast(await eventPermission(req.user), "write")) return reply.code(403).send({ error: "Forbidden" });
    const existing = await prisma.eventRegistration.findFirst({ where: { tenantId: req.user.tenantId, eventId: id, ...(doctorId ? { doctorId } : { repId }) } });
    const reg = existing ? await prisma.eventRegistration.update({ where: { id: existing.id }, data: { status: parsed.data.status ?? "confirmed" }, include: { doctor: { select: { name: true } }, rep: { select: { name: true } } } })
      : await prisma.eventRegistration.create({ data: { tenantId: req.user.tenantId, eventId: id, doctorId, repId, status: parsed.data.status ?? "confirmed" }, include: { doctor: { select: { name: true } }, rep: { select: { name: true } } } });
    return reply.code(existing ? 200 : 201).send({ id: reg.id, status: reg.status, feedback: reg.feedback, doctorId: reg.doctorId, doctorName: reg.doctor?.name ?? null, repId: reg.repId, repName: reg.rep?.name ?? null });
  });

  app.patch("/registrations/:regId", { preHandler: [app.authenticate, app.requirePermission("events", "write")] }, async (req, reply) => {
    const parsed = z.object({ status: z.enum(["invited", "confirmed", "attended", "no_show"]).optional(), feedback: z.string().max(2000).nullish() }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() }); const { regId } = req.params as { regId: string };
    const existing = await prisma.eventRegistration.findFirst({ where: { id: regId, tenantId: req.user.tenantId }, include: { event: true } });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    if (existing.event.organizerId !== req.user.sub && existing.repId !== req.user.sub && !accessAtLeast(await eventPermission(req.user), "full")) return reply.code(403).send({ error: "Forbidden" });
    const reg = await prisma.eventRegistration.update({ where: { id: regId }, data: { ...(parsed.data.status ? { status: parsed.data.status } : {}), ...(parsed.data.feedback !== undefined ? { feedback: parsed.data.feedback ?? null } : {}) } });
    void enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "update", entityType: "event_registration", entityId: regId, ip: req.ip }); return reg;
  });
};
