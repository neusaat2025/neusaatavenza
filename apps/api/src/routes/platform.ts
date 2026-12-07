/**
 * /api/v1/platform — the owner's console API.
 *
 * Separate login and token from tenant users (see plugins/platform-auth.ts).
 * Every write records a PlatformAuditLog row and bumps the tenant's
 * entitlementRevision so open sessions refresh.
 */
import { PassThrough } from "node:stream";
import type { FastifyPluginAsync, FastifyReply } from "fastify";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../db.js";
import { signPlatformToken } from "../plugins/platform-auth.js";
import {
  PlatformError,
  copyTenantFeatures,
  createTenant,
  describeTenantFeatures,
  getTenantDetail,
  listTenants,
  resendInvite,
  resetTenantFeatures,
  setFeatureOverride,
  previewDowngrade,
  setTenantStatus,
  updateTenant,
} from "../services/platform/tenants.service.js";
import {
  createAdmin,
  createPlan,
  listAdmins,
  listFeatureCatalogue,
  listPlans,
  setPlanFeatures,
  updatePlan,
  updateAdmin,
} from "../services/platform/plans.service.js";
import { startCompanyExport, writeCompanyExport } from "../services/platform/company-export.service.js";
import { deleteCompany } from "../services/platform/company-delete.service.js";
import { startSupportSession } from "../services/platform/support-session.service.js";
import { DEMO_LOGINS, demoCompanyEnabled, demoPassword, findDemoCompany, resetDemoCompany } from "../services/demo/build-demo-company.js";
import { recordPlatformAudit } from "../services/platform/audit.js";

// Compared against when the email is unknown, so response time does not reveal
// whether an account exists.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 12);

const LoginBody = z.object({ email: z.string().email(), password: z.string().min(1).max(200) });

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const dateOrNull = z
  .union([z.string().datetime({ offset: true }), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)])
  .nullable()
  .transform((v) => (v ? new Date(v) : null));

const CreateTenantBody = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z.string().regex(SLUG).max(48).optional(),
  planKey: z.string().min(1),
  status: z.enum(["trial", "active"]).default("active"),
  minBillableUsers: z.number().int().min(0).max(100000).default(5),
  maxUsers: z.number().int().min(1).max(100000).nullable().default(null),
  freeWarehouseUsers: z.number().int().min(0).max(1000).default(1),
  maxWageWorkers: z.number().int().min(0).max(100000).default(0),
  ratePerUser: z.number().min(0).max(1000000).nullable().default(null),
  validUntil: dateOrNull.default(null),
  billingContact: z.string().max(200).nullable().optional(),
  gstin: z.string().max(20).nullable().optional(),
  codePrefix: z.string().regex(/^[A-Za-z]{2,6}$/).optional(),
  admin: z.object({ name: z.string().trim().min(2).max(120), email: z.string().email().max(160) }),
});

const UpdateTenantBody = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  planKey: z.string().min(1).optional(),
  minBillableUsers: z.number().int().min(0).max(100000).optional(),
  maxUsers: z.number().int().min(1).max(100000).nullable().optional(),
  freeWarehouseUsers: z.number().int().min(0).max(1000).optional(),
  maxWageWorkers: z.number().int().min(0).max(100000).optional(),
  ratePerUser: z.number().min(0).max(1000000).nullable().optional(),
  validUntil: dateOrNull.optional(),
  acknowledge: z.boolean().optional(),
  billingContact: z.string().max(200).nullable().optional(),
  gstin: z.string().max(20).nullable().optional(),
  note: z.string().max(500).optional(),
});

const FeatureBody = z.object({
  state: z.enum(["on", "off", "plan"]),
  reason: z.string().max(500).optional(),
  expiresAt: dateOrNull.optional(),
  acknowledge: z.boolean().optional(),
});

function handle(reply: FastifyReply, err: unknown) {
  if (err instanceof PlatformError) {
    return reply.code(err.status).send({ error: err.code, code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
  }
  throw err;
}

export const platformRoutes: FastifyPluginAsync = async (app) => {
  /* ---------------------------------------------------------------- auth */

  app.post("/auth/login", async (req, reply) => {
    const parsed = LoginBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
    const email = parsed.data.email.trim().toLowerCase();
    const admin = await prisma.platformAdmin.findUnique({ where: { email } });
    const ok = await bcrypt.compare(parsed.data.password, admin?.passwordHash ?? DUMMY_HASH);
    if (!admin || !admin.isActive || !ok) return reply.code(401).send({ error: "Invalid credentials" });
    await prisma.platformAdmin.update({ where: { id: admin.id }, data: { lastLoginAt: new Date() } });
    return { accessToken: signPlatformToken(app, admin.id), admin: { id: admin.id, email: admin.email, name: admin.name } };
  });

  const guard = { preHandler: app.requirePlatformAdmin };

  app.get("/me", guard, async (req) => ({ admin: req.platformAdmin }));

  /* ------------------------------------------------------------- tenants */

  app.get("/tenants", guard, async (req) => {
    const q = z
      .object({
        q: z.string().max(100).optional(),
        status: z.enum(["trial", "active", "suspended", "expired", "renewal_due"]).optional(),
        planKey: z.string().optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(25),
      })
      .parse(req.query);
    return listTenants(q);
  });

  app.post("/tenants", guard, async (req, reply) => {
    const parsed = CreateTenantBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", details: parsed.error.flatten() });
    try {
      return reply.code(201).send(await createTenant(req.platformAdmin!.id, parsed.data));
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.get("/tenants/:id", guard, async (req, reply) => {
    try {
      return await getTenantDetail((req.params as { id: string }).id);
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.patch("/tenants/:id", guard, async (req, reply) => {
    const parsed = UpdateTenantBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", details: parsed.error.flatten() });
    try {
      const id = (req.params as { id: string }).id;
      await updateTenant(req.platformAdmin!.id, id, parsed.data);
      return await getTenantDetail(id);
    } catch (err) {
      return handle(reply, err);
    }
  });

  for (const action of ["suspend", "reactivate", "extend"] as const) {
    app.post(`/tenants/:id/${action}`, guard, async (req, reply) => {
      const parsed = z
        .object({ reason: z.string().max(500).optional(), validUntil: dateOrNull.optional() })
        .safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
      if (action === "suspend" && !parsed.data.reason?.trim()) {
        return reply.code(400).send({ error: "REASON_REQUIRED", message: "Add a reason for suspending." });
      }
      try {
        const id = (req.params as { id: string }).id;
        await setTenantStatus(req.platformAdmin!.id, id, action, {
          reason: parsed.data.reason,
          validUntil: parsed.data.validUntil ?? undefined,
        });
        return await getTenantDetail(id);
      } catch (err) {
        return handle(reply, err);
      }
    });
  }

  // The shared demo company for prospects (services/demo/build-demo-company.ts).
  app.get("/demo", guard, async () => {
    const tenant = await findDemoCompany(prisma).catch(() => null);
    return { tenant: tenant ? { id: tenant.id, name: tenant.name } : null, logins: DEMO_LOGINS, nightlyReset: demoCompanyEnabled() };
  });

  app.post("/demo/reset", guard, async (req, reply) => {
    try {
      const built = await resetDemoCompany(prisma, demoPassword(), () => {});
      await recordPlatformAudit(prisma, { adminId: req.platformAdmin!.id, tenantId: built.tenantId, action: "demo.reset", entity: "tenant", entityId: built.tenantId });
      return { tenant: { id: built.tenantId, name: "Demo Pharma" }, logins: DEMO_LOGINS };
    } catch (err) {
      return reply.code(409).send({ error: "DEMO_RESET_FAILED", message: (err as Error).message });
    }
  });

  // Open the company as "Neusaat Support": a one-hour company-owner session,
  // recorded only here (services/platform/support-session.service.ts).
  app.post("/tenants/:id/support-session", guard, async (req, reply) => {
    try {
      const id = (req.params as { id: string }).id;
      const sign = (payload: object, options: { expiresIn: number }) => app.jwt.sign(payload as never, options);
      return await startSupportSession(sign, req.platformAdmin!.id, id, { ip: req.ip, userAgent: req.headers["user-agent"] });
    } catch (err) {
      return handle(reply, err);
    }
  });

  // Deletes the organisation and everything it owns, for good. Only once it is
  // suspended or expired, with its code typed to confirm and a reason.
  app.delete("/tenants/:id", guard, async (req, reply) => {
    const parsed = z.object({ confirm: z.string().max(100), reason: z.string().trim().min(3).max(500) }).safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Type the organisation code and a reason." });
    try {
      return await deleteCompany(req.platformAdmin!.id, (req.params as { id: string }).id, parsed.data);
    } catch (err) {
      return handle(reply, err);
    }
  });

  // A copy of all the organisation's data (CSV per table, in a ZIP), for the
  // company to keep when it leaves or asks for it. Recorded in the audit log.
  app.post("/tenants/:id/export", { ...guard, config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req, reply) => {
    const parsed = z.object({ reason: z.string().trim().min(3).max(500) }).safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Add a reason for exporting." });
    let tenant;
    try {
      tenant = await startCompanyExport(req.platformAdmin!.id, (req.params as { id: string }).id, parsed.data.reason);
    } catch (err) {
      return handle(reply, err);
    }
    const out = new PassThrough();
    writeCompanyExport(tenant, out).catch((err) => {
      req.log.error({ err, tenantId: tenant.id }, "company export failed");
      out.destroy(err as Error);
    });
    const day = new Date().toISOString().slice(0, 10);
    return reply
      .header("Content-Type", "application/zip")
      .header("Content-Disposition", `attachment; filename="${tenant.slug}-data-${day}.zip"`)
      .header("Cache-Control", "no-store")
      .send(out);
  });

  app.post("/tenants/:id/resend-invite", guard, async (req, reply) => {
    try {
      const body = z.object({ userId: z.string().optional() }).parse(req.body ?? {});
      return await resendInvite(req.platformAdmin!.id, (req.params as { id: string }).id, body.userId);
    } catch (err) {
      return handle(reply, err);
    }
  });

  /* ------------------------------------------------------ tenant features */

  app.get("/tenants/:id/features", guard, async (req, reply) => {
    try {
      return await describeTenantFeatures((req.params as { id: string }).id);
    } catch (err) {
      return handle(reply, err);
    }
  });

  // What a plan change or a feature switch-off would leave behind; the console
  // shows it before saving, and the save asks for `acknowledge` when it is not empty.
  app.get("/tenants/:id/downgrade-impact", guard, async (req, reply) => {
    const parsed = z.object({ planKey: z.string().min(1).optional(), featureKey: z.string().optional(), state: z.enum(["on", "off", "plan"]).optional() }).safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
    try {
      return await previewDowngrade((req.params as { id: string }).id, parsed.data);
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.put("/tenants/:id/features/:key", guard, async (req, reply) => {
    const parsed = FeatureBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", details: parsed.error.flatten() });
    try {
      const { id, key } = req.params as { id: string; key: string };
      return await setFeatureOverride(req.platformAdmin!.id, id, key, parsed.data);
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post("/tenants/:id/features/reset", guard, async (req, reply) => {
    try {
      const { acknowledge } = z.object({ acknowledge: z.boolean().optional() }).parse(req.body ?? {});
      return await resetTenantFeatures(req.platformAdmin!.id, (req.params as { id: string }).id, acknowledge);
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post("/tenants/:id/features/copy-from/:otherId", guard, async (req, reply) => {
    try {
      const { id, otherId } = req.params as { id: string; otherId: string };
      const { acknowledge } = z.object({ acknowledge: z.boolean().optional() }).parse(req.body ?? {});
      return await copyTenantFeatures(req.platformAdmin!.id, id, otherId, new Date(), acknowledge);
    } catch (err) {
      return handle(reply, err);
    }
  });

  /* ------------------------------------------------------ plans, catalogue */

  app.get("/features", guard, async () => ({ features: await listFeatureCatalogue() }));

  app.get("/plans", guard, async () => ({ plans: await listPlans() }));

  app.post("/plans", guard, async (req, reply) => {
    const parsed = z
      .object({
        key: z.string().regex(/^[a-z][a-z0-9_-]{1,31}$/),
        name: z.string().trim().min(2).max(80),
        listPrice: z.number().min(0).max(1000000),
        featureKeys: z.array(z.string()).default([]),
        cloneFromKey: z.string().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", details: parsed.error.flatten() });
    try {
      return reply.code(201).send(await createPlan(req.platformAdmin!.id, parsed.data));
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.patch("/plans/:id", guard, async (req, reply) => {
    const parsed = z
      .object({ name: z.string().trim().min(2).max(80).optional(), listPrice: z.number().min(0).max(1000000).optional(), isActive: z.boolean().optional() })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
    try {
      await updatePlan(req.platformAdmin!.id, (req.params as { id: string }).id, parsed.data);
      return { ok: true };
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.put("/plans/:id/features", guard, async (req, reply) => {
    const parsed = z.object({ featureKeys: z.array(z.string()), acknowledge: z.boolean().optional() }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
    try {
      return await setPlanFeatures(req.platformAdmin!.id, (req.params as { id: string }).id, parsed.data.featureKeys, parsed.data.acknowledge);
    } catch (err) {
      return handle(reply, err);
    }
  });

  /* --------------------------------------------------------- platform admins */

  app.get("/admins", guard, async () => ({ admins: await listAdmins() }));

  app.post("/admins", guard, async (req, reply) => {
    const parsed = z
      .object({ email: z.string().email(), name: z.string().trim().min(2).max(120), password: z.string().min(12).max(200) })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Password must be at least 12 characters." });
    try {
      return reply.code(201).send(await createAdmin(req.platformAdmin!.id, parsed.data));
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.patch("/admins/:id", guard, async (req, reply) => {
    const parsed = z
      .object({ name: z.string().trim().min(2).max(120).optional(), isActive: z.boolean().optional(), password: z.string().min(12).max(200).optional() })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Password must be at least 12 characters." });
    try {
      await updateAdmin(req.platformAdmin!.id, (req.params as { id: string }).id, parsed.data);
      return { ok: true };
    } catch (err) {
      return handle(reply, err);
    }
  });

  /* --------------------------------------------------------------- audit */

  app.get("/audit", guard, async (req) => {
    const q = z
      .object({
        tenantId: z.string().optional(),
        adminId: z.string().optional(),
        action: z.string().optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(50),
      })
      .parse(req.query);
    const where = {
      ...(q.tenantId ? { tenantId: q.tenantId } : {}),
      ...(q.adminId ? { adminId: q.adminId } : {}),
      ...(q.action ? { action: q.action } : {}),
      ...(q.from || q.to
        ? { createdAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } }
        : {}),
    };
    const [total, rows] = await Promise.all([
      prisma.platformAuditLog.count({ where }),
      prisma.platformAuditLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: { admin: { select: { name: true, email: true } } },
      }),
    ]);
    const tenantIds = [...new Set(rows.map((r) => r.tenantId).filter((x): x is string => !!x))];
    const tenants = tenantIds.length
      ? await prisma.tenant.findMany({ where: { id: { in: tenantIds } }, select: { id: true, name: true } })
      : [];
    const names = new Map(tenants.map((t) => [t.id, t.name]));
    return {
      total,
      page: q.page,
      pageSize: q.pageSize,
      items: rows.map((r) => ({ ...r, tenantName: r.tenantId ? (names.get(r.tenantId) ?? null) : null })),
    };
  });
};
