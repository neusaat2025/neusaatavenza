/**
 * Tenant-admin side of the SaaS model, mounted under /api/v1/admin:
 *
 *  GET  /subscription            plan, seats and which features the organisation has
 *  POST /feature-requests        ask the platform owner for a feature
 *  GET  /users/bulk/template     Excel template for importing users
 *  POST /users/bulk/validate     preview an import (rows are parsed in the browser)
 *  POST /users/bulk/commit       create the validated users and email invitations
 */
import type { FastifyPluginAsync } from "fastify";
import { createHash } from "node:crypto";
import { z } from "zod";
import { prisma } from "../db.js";
import { enqueueAudit, notificationsQueue } from "../queues.js";
import { getTenantEntitlements } from "../services/entitlements/entitlements.service.js";
import { describeFeatures } from "../services/entitlements/compute.js";
import {
  USER_IMPORT_SIGNATURE,
  UserImportSeatError,
  checkUserImport,
  commitUserImport,
  userImportTemplate,
} from "../services/user-import.service.js";
import { daysLeft } from "../services/platform/renewal.js";

const hashRows = (rows: unknown) => createHash("sha256").update(JSON.stringify(rows)).digest("hex");
const purpose = (hash: string) => `user_import:${hash}`;
const ImportRows = z
  .array(z.object({ row: z.number().int().positive(), values: z.record(z.string(), z.string()) }))
  .min(1, "The file has no rows.")
  .max(2000, "Upload at most 2,000 users at a time.");

const MAX_REQUESTS_PER_DAY = 5;

export const tenantAccountRoutes: FastifyPluginAsync = async (app) => {
  const adminOnly = { preHandler: app.requireRole(["admin", "super_admin"]) };

  /* ------------------------------------------------ plan and features */

  app.get("/subscription", adminOnly, async (req) => {
    const { tenantId } = req.user;
    const [tenant, used, entitlements] = await Promise.all([
      prisma.tenant.findUnique({
        where: { id: tenantId },
        select: {
          minBillableUsers: true,
          maxUsers: true,
          freeWarehouseUsers: true,
          validUntil: true,
          plan: { select: { key: true, name: true, features: { select: { featureKey: true } } } },
          tenantFeatures: { select: { featureKey: true, state: true, expiresAt: true } },
        },
      }),
      prisma.user.count({ where: { tenantId, accountStatus: "ACTIVE" } }),
      getTenantEntitlements(tenantId),
    ]);
    if (!tenant || !entitlements) return { subscription: null };

    const features = describeFeatures({
      planFeatureKeys: tenant.plan ? tenant.plan.features.map((f) => f.featureKey) : null,
      overrides: tenant.tenantFeatures.map((o) => ({ featureKey: o.featureKey, state: o.state, expiresAt: o.expiresAt })),
      now: new Date(),
    });
    return {
      subscription: {
        status: entitlements.status,
        plan: tenant.plan ? { key: tenant.plan.key, name: tenant.plan.name } : null,
        validUntil: tenant.validUntil,
        daysLeft: tenant.validUntil ? daysLeft(tenant.validUntil, new Date(), entitlements.zone) : null,
        renewContact: process.env.BILLING_CONTACT_EMAIL?.trim() || null,
        seats: { used, max: tenant.maxUsers, minBillable: tenant.minBillableUsers, freeWarehouse: tenant.freeWarehouseUsers },
        // Only what the customer needs: whether each feature is on. Reasons and
        // override history stay with the platform owner.
        features: features.map((f) => ({
          key: f.key,
          name: f.name,
          group: f.group,
          product: f.product,
          description: f.description,
          included: f.effective,
          mobile: f.mobile,
          available: f.wired,
        })),
      },
    };
  });

  app.post("/feature-requests", adminOnly, async (req, reply) => {
    const parsed = z
      .object({ featureKey: z.string().max(80).optional(), message: z.string().trim().min(3).max(1000) })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid_request", message: "Describe what you need (3 to 1000 characters)." });
    }
    const { tenantId, sub } = req.user;
    const since = new Date(Date.now() - 86_400_000);
    const recent = await prisma.platformAuditLog.count({
      where: { tenantId, action: "feature_request", createdAt: { gte: since } },
    });
    if (recent >= MAX_REQUESTS_PER_DAY) {
      return reply
        .code(429)
        .send({ error: "TOO_MANY_REQUESTS", message: "You have sent several requests today. The platform team will reply soon." });
    }
    const requester = await prisma.user.findUnique({ where: { id: sub }, select: { id: true, name: true, email: true } });
    await prisma.platformAuditLog.create({
      data: {
        tenantId,
        adminId: null,
        action: "feature_request",
        entity: "feature",
        entityId: parsed.data.featureKey ?? null,
        after: { message: parsed.data.message, requestedBy: requester },
      },
    });
    return reply.code(201).send({ ok: true });
  });

  /* -------------------------------------------------- bulk user import */

  app.get("/users/bulk/template", adminOnly, async (_req, reply) => {
    return reply
      .header("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .header("content-disposition", 'attachment; filename="users-upload-template.xlsx"')
      .header("x-template-signature", USER_IMPORT_SIGNATURE)
      .send(await userImportTemplate());
  });

  app.post("/users/bulk/validate", adminOnly, async (req, reply) => {
    const parsed = ImportRows.safeParse((req.body as { rows?: unknown })?.rows);
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid_rows", message: parsed.error.issues[0]?.message ?? "Invalid rows." });
    }
    const checked = await checkUserImport(prisma as never, req.user.tenantId, parsed.data);
    const token =
      checked.summary.ready > 0
        ? app.jwt.sign(
            { sub: req.user.sub, tenantId: req.user.tenantId, role: req.user.role, typ: purpose(hashRows(parsed.data)) },
            { expiresIn: "15m" },
          )
        : null;
    return { summary: checked.summary, rows: checked.rows, token };
  });

  app.post("/users/bulk/commit", adminOnly, async (req, reply) => {
    const body = req.body as { rows?: unknown; token?: unknown };
    const parsed = ImportRows.safeParse(body.rows);
    if (!parsed.success || typeof body.token !== "string") {
      return reply.code(400).send({ error: "invalid_rows", message: "Validate the file again before importing." });
    }
    const hash = hashRows(parsed.data);
    let claim: { sub?: string; tenantId?: string; typ?: string };
    try {
      claim = app.jwt.verify(body.token);
    } catch {
      return reply.code(400).send({ error: "import_token_expired", message: "The preview expired. Upload the file again." });
    }
    if (claim.sub !== req.user.sub || claim.tenantId !== req.user.tenantId || claim.typ !== purpose(hash)) {
      return reply
        .code(400)
        .send({ error: "import_token_mismatch", message: "The file changed after the preview. Upload it again." });
    }

    const checked = await checkUserImport(prisma as never, req.user.tenantId, parsed.data);
    const ready = [...checked.inputs.values()];
    if (!ready.length) {
      return reply
        .code(409)
        .send({ error: "import_data_changed", message: "Nothing can be imported now. Validate the file again.", rows: checked.rows });
    }

    let created: Array<{ email: string; id: string }>;
    try {
      created = await prisma.$transaction((tx) => commitUserImport(tx, req.user.tenantId, ready), {
        isolationLevel: "Serializable",
        timeout: 60_000,
      });
    } catch (err) {
      if (err instanceof UserImportSeatError) {
        return reply.code(409).send({
          error: "SEAT_LIMIT_REACHED",
          code: "SEAT_LIMIT_REACHED",
          message: `Your plan allows ${err.maxUsers} users. Ask the platform administrator to add seats.`,
        });
      }
      throw err;
    }

    for (const u of created) {
      void notificationsQueue
        .add("invite_email", { kind: "invite_email", to: u.email, tenantId: req.user.tenantId }, { removeOnComplete: true, removeOnFail: 100 })
        .catch(() => {});
    }
    void enqueueAudit({
      tenantId: req.user.tenantId,
      userId: req.user.sub,
      action: "bulk_import",
      entityType: "user",
      entityId: hash.slice(0, 32),
      diff: { created: created.length, skipped: checked.rows.length - created.length },
      ip: req.ip,
    });
    // Same shape the shared bulk-import dialog reads for every import.
    const byEmail = new Map(created.map((u) => [u.email, u.id]));
    const createdRows = [...checked.inputs].map(([row, input]) => ({ row, code: null, name: input.name, email: input.email, id: byEmail.get(input.email) ?? null }));
    const skipped = checked.rows.filter((r) => r.status !== "ready");
    return { created: createdRows, failed: [], skipped, summary: { created: createdRows.length, failed: 0, skipped: skipped.length } };
  });
};
