/**
 * Warehouse staff chosen by the company admin, mounted at /admin/warehouse-staff.
 *
 * Works on any plan with inventory or orders and needs no HRMS. It adds to the
 * HRMS department setting rather than replacing it (see inventory-custody).
 *
 * Adding needs the feature. Removing never does, so after a downgrade an admin
 * can still take somebody out of the warehouse workspace.
 */
import { randomBytes } from "node:crypto";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../db.js";
import { newEmail } from "../lib/email.js";
import { enqueueAudit, notificationsQueue } from "../queues.js";
import { assertSeatAvailable, isModuleEnabled, SeatLimitError } from "../services/entitlements/entitlements.service.js";
import { custodyDepartmentIds, invalidateCustodyCache } from "../services/inventory-custody.service.js";

const PERSON = { id: true, name: true, email: true, role: true, accountStatus: true } as const;

async function warehouseInPlan(tenantId: string) {
  return (await isModuleEnabled(tenantId, "warehouse")) || (await isModuleEnabled(tenantId, "order_fulfilment"));
}

/** Guards and open sessions must see the change straight away. */
async function afterChange(req: FastifyRequest, action: string, userId: string) {
  const { tenantId, sub } = req.user;
  invalidateCustodyCache(tenantId);
  await prisma.tenant.update({ where: { id: tenantId }, data: { accessScopeRevision: { increment: 1 } } });
  await enqueueAudit({ tenantId, userId: sub, action, entityType: "user", entityId: userId, ip: req.ip });
}

export const warehouseStaffRoutes: FastifyPluginAsync = async (app) => {
  const admin = { preHandler: app.requireRole(["admin", "super_admin"]) };
  const adding = {
    preHandler: [
      app.requireRole(["admin", "super_admin"]),
      async (req: FastifyRequest, reply: FastifyReply) => {
        if (await warehouseInPlan(req.user.tenantId)) return;
        return reply.code(403).send({
          error: "FEATURE_NOT_ENABLED", code: "FEATURE_NOT_ENABLED",
          message: "Your plan does not include orders or inventory. Please contact your administrator.",
        });
      },
    ],
  };

  app.get("/", admin, async (req) => {
    const { tenantId } = req.user;
    const [available, departments, staff, candidates] = await Promise.all([
      warehouseInPlan(tenantId),
      custodyDepartmentIds(tenantId),
      prisma.user.findMany({ where: { tenantId, isWarehouseStaff: true }, select: PERSON, orderBy: { name: "asc" } }),
      prisma.user.findMany({
        where: { tenantId, isWarehouseStaff: false, accountStatus: "ACTIVE" },
        select: { ...PERSON, _count: { select: { reports: { where: { accountStatus: "ACTIVE" } } } } },
        orderBy: { name: "asc" },
        take: 1000,
      }),
    ]);
    return {
      available,
      usesHrmsDepartments: departments.length > 0,
      staff,
      candidates: candidates.map(({ _count, ...person }) => ({ ...person, teamSize: _count.reports })),
    };
  });

  app.post("/", adding, async (req, reply) => {
    const parsed = z.object({ userId: z.string().min(1).max(64) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Choose a user." });
    const { tenantId } = req.user;
    const user = await prisma.user.findFirst({
      where: { id: parsed.data.userId, tenantId, accountStatus: "ACTIVE" },
      select: { ...PERSON, _count: { select: { reports: { where: { accountStatus: "ACTIVE" } } } } },
    });
    if (!user) return reply.code(404).send({ error: "USER_NOT_FOUND", message: "Active user not found." });
    // Anyone but an admin moves to the warehouse workspace, which has no team
    // screens, so their team's approvals would have nobody to decide them.
    if (!["admin", "super_admin"].includes(user.role) && user._count.reports > 0) {
      return reply.code(409).send({
        error: "HAS_TEAM", code: "HAS_TEAM",
        message: `${user.name} has ${user._count.reports} people reporting to them. Give those people another manager first.`,
      });
    }
    await prisma.user.updateMany({ where: { id: user.id, tenantId }, data: { isWarehouseStaff: true } });
    await afterChange(req, "warehouse_staff_added", user.id);
    return reply.code(201).send({ ok: true });
  });

  app.post("/invite", adding, async (req, reply) => {
    const parsed = z.object({ name: z.string().trim().min(2).max(120), email: newEmail }).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Enter a name and a valid email." });
    const { tenantId } = req.user;
    const { name, email } = parsed.data;
    const taken = () => reply.code(409).send({ error: "EMAIL_IN_USE", code: "EMAIL_IN_USE", message: "That email already has an account." });
    if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) return taken();
    let user: { id: string };
    try {
      await assertSeatAvailable(tenantId, 1);
      // `employee`, so store staff never count as field reps. The random password
      // is never shown or sent: they choose one from the invitation link.
      user = await prisma.user.create({
        data: { tenantId, name, email, role: "employee", isWarehouseStaff: true, passwordHash: await bcrypt.hash(randomBytes(32).toString("base64url"), 10) },
        select: { id: true },
      });
    } catch (err) {
      if (err instanceof SeatLimitError) {
        return reply.code(409).send({
          error: "SEAT_LIMIT_REACHED", code: "SEAT_LIMIT_REACHED", maxUsers: err.maxUsers, used: err.used,
          message: `Your plan allows ${err.maxUsers} users and ${err.used} are in use. Ask the platform administrator to add seats.`,
        });
      }
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return taken();
      throw err;
    }
    void notificationsQueue
      .add("invite_email", { kind: "invite_email", to: email, name, tenantId }, { removeOnComplete: true, removeOnFail: 100 })
      .catch(() => {});
    await afterChange(req, "warehouse_staff_invited", user.id);
    return reply.code(201).send({ ok: true });
  });

  app.delete("/:userId", admin, async (req, reply) => {
    const { userId } = req.params as { userId: string };
    const { count } = await prisma.user.updateMany({
      where: { id: userId, tenantId: req.user.tenantId, isWarehouseStaff: true },
      data: { isWarehouseStaff: false },
    });
    if (!count) return reply.code(404).send({ error: "USER_NOT_FOUND", message: "That person is not on the warehouse staff list." });
    await afterChange(req, "warehouse_staff_removed", userId);
    return { ok: true };
  });
};
