import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { accessAtLeast, permissionFor } from "./rbac.js";

const Query = z.object({
  field: z.enum(["state", "district"]),
  q: z.string().trim().max(120).optional(),
  state: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Tenant-local suggestions only. Values remain editable in clients. */
export const clientAddressOptionRoutes: FastifyPluginAsync = async (app) => {
  app.get("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = Query.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const readable = await Promise.all(["doctors", "chemists"].map((module) =>
      permissionFor(req.user.tenantId, req.user.role, module)));
    if (!readable.some((level) => accessAtLeast(level, "read"))) {
      return reply.code(403).send({ error: "Client directory access is required." });
    }
    const { field, q, state, limit } = parsed.data;
    const text = q ? { contains: q, mode: "insensitive" as const } : { not: null };
    const stateWhere = state ? { state: { equals: state, mode: "insensitive" as const } } : {};
    let values: string[];
    if (field === "state") {
      const [doctors, chemists] = await Promise.all([
          prisma.doctor.findMany({ where: { tenantId: req.user.tenantId, state: text }, distinct: ["state"], select: { state: true }, take: limit }),
          prisma.chemist.findMany({ where: { tenantId: req.user.tenantId, state: text }, distinct: ["state"], select: { state: true }, take: limit }),
        ]);
      values = [...doctors, ...chemists].map((row) => row.state).filter((value): value is string => Boolean(value?.trim()));
    } else {
      const [doctors, chemists] = await Promise.all([
          prisma.doctor.findMany({ where: { tenantId: req.user.tenantId, district: text, ...stateWhere }, distinct: ["district"], select: { district: true }, take: limit }),
          prisma.chemist.findMany({ where: { tenantId: req.user.tenantId, district: text, ...stateWhere }, distinct: ["district"], select: { district: true }, take: limit }),
        ]);
      values = [...doctors, ...chemists].map((row) => row.district).filter((value): value is string => Boolean(value?.trim()));
    }
    return { items: [...new Set(values)].sort((a, b) => a.localeCompare(b)).slice(0, limit) };
  });
};
