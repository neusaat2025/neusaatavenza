import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { operationalTerritoryIds } from "../lib/access-control.js";
import { placementView } from "../services/client-org-placement.service.js";

const Query = z.object({
  type: z.enum(["doctor", "chemist", "stockist", "farm"]),
  territoryId: z.string().optional(),
  search: z.string().trim().max(120).optional(),
  q: z.string().trim().max(120).optional(),
  scope: z.literal("operational").default("operational"),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

const select = {
  id: true, name: true, code: true, city: true, territoryId: true,
  latitude: true, longitude: true,
  geofenceRadiusMeters: true,
  territoryRef: { select: { id: true, name: true } },
  orgUnit: { select: { id: true, name: true, type: true, parent: { select: { id: true, name: true, type: true } } } },
} as const;

export const clientOptionRoutes: FastifyPluginAsync = async (app) => {
  app.get("/options", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = Query.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { type, territoryId, limit } = parsed.data;
    const search = parsed.data.search ?? parsed.data.q;
    const allowed = await operationalTerritoryIds(req.user);
    if (territoryId && allowed !== null && !allowed.includes(territoryId)) {
      return reply.code(403).send({ error: "territory_forbidden", message: "That Headquarter is outside your operational scope." });
    }
    const territoryWhere = territoryId
      ? { territoryId }
      : allowed === null ? { territoryId: { not: null } } : { territoryId: { in: allowed } };
    const text = search ? { contains: search, mode: "insensitive" as const } : undefined;
    const common = {
      tenantId: req.user.tenantId,
      ...territoryWhere,
      ...(text ? { OR: [{ name: text }, { code: text }, { city: text }] } : {}),
    };

    const items = type === "doctor"
      ? await prisma.doctor.findMany({ where: common, select: {...select, qualification:true, specialty:true, tier:true, hospital:true, phone:true}, orderBy: [{ name: "asc" }, { id: "asc" }], take: limit })
      : type === "chemist"
        ? await prisma.chemist.findMany({ where: { ...common, isActive: true }, select: { ...select, stockistId: true }, orderBy: [{ name: "asc" }, { id: "asc" }], take: limit })
        : type === "stockist"
          ? await prisma.stockist.findMany({ where: { ...common, isActive: true }, select, orderBy: [{ name: "asc" }, { id: "asc" }], take: limit })
          : await prisma.farm.findMany({ where: { ...common, isActive: true }, select, orderBy: [{ name: "asc" }, { id: "asc" }], take: limit });

    return {
      items: items.map((item) => ({ ...item, ...placementView(item) })),
      reason: allowed !== null && allowed.length === 0 ? "no_territory_assigned" : null,
    };
  });
};
