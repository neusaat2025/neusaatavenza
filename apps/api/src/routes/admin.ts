import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { NO_SIGN_IN } from "../lib/employment.js";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { prisma } from "../db.js";
import { otpPrerequisiteError, readOrderOtpSetting } from "../services/order-otp.service.js";
import { deactivateHrmsEmployee } from "./integrations.js";
import type { AuthContext } from "../lib/access-control.js";
import { createReportRow, serialiseFilters } from "../reports/job.js";
import { getReport } from "../reports/registry.js";
import { enqueueAudit, notificationsQueue, reportsQueue } from "../queues.js";
import { uploadFile, storageKeys, publicAssetUrl, requestOrigin } from "../lib/storage.js";
import { OrderDocumentSettings, orderDocumentHeader, normalizeOrderLogo } from "../services/order-branding.service.js";
import { AI_FEATURES_AVAILABLE, aiPolicyFromSettings } from "../services/ai-policy.service.js";
import { appendNotification } from "./notifications.js";
import { addJob, QUEUE_UNAVAILABLE_BODY } from "../lib/queue-add.js";
import { newEmail } from "../lib/email.js";
import { markNotQueued } from "../reports/job.js";
import { assertSeatAvailable, isModuleEnabled, SeatLimitError } from "../services/entitlements/entitlements.service.js";
import { ChangeStatus, CreateEmployee, changeEmployeeStatus, createEmployee, signInOf } from "../services/hr/employees.service.js";
import { handleError } from "./hr.js";
import { companyBranding, normalizeBrandIcon } from "../lib/company-branding.js";
import { ClientLocationPolicyBody, readClientLocationPolicy } from "../services/client-location-policy.js";

const InviteBody = z.object({
  email: newEmail,
  name: z.string().min(2).max(120),
  role: z.enum(["mr", "manager", "admin"]),
  territoryId: z.string().optional(),
  /** Needed where the company has HR: the invite then creates the employee record too. */
  joiningDate: z.string().optional(),
});
const DeactivateBody = z.object({ reason: z.string().trim().max(500).optional() }).passthrough();

const RoleChange = z.object({ role: z.enum(["mr", "manager", "admin", "super_admin"]) });
const UserTerritoriesBody = z.object({
  territoryIds: z.array(z.string()).max(20),
  primaryTerritoryId: z.string().nullable().optional(),
});
// A company sets only its display name (and logo, via /branding/icon). The
// product's own names are fixed (lib/company-branding.ts); older clients that
// still send appName, subtitle and the rest have those fields ignored.
const BrandingBody = z.object({
  title: z.string().trim().min(2).max(60),
  iconUrl: z
    .string()
    .trim()
    .refine((value) => value === "" || /^https?:\/\//.test(value) || /^data:image\/[a-zA-Z0-9.+-]+;base64,/.test(value), {
      message: "Icon must be an uploaded image or a valid URL",
    })
    .optional(),
});

const ExportBody = z.object({
  entities: z.array(z.enum(["doctors", "visits", "dcrs", "expenses", "samples"])).min(1),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

// Idle session timeout in minutes. 0 disables auto-logout; otherwise 5..480.
const SecurityBody = z.object({
  sessionTimeoutMinutes: z
    .number()
    .int()
    .refine((n) => n === 0 || (n >= 5 && n <= 480), {
      message: "Session timeout must be 0 (off) or between 5 and 480 minutes",
    }),
});
const AiPolicyBody = z.object({ enabled: z.boolean() });

function asSettings(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

async function saveDocumentLogo(tenantId: string, logoDataUrl: string) {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:order-document`}))`;
    const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } });
    const settings = asSettings(tenant?.settings);
    return tx.tenant.update({ where: { id: tenantId }, data: { settings: { ...settings, orderDocument: { ...asSettings(settings.orderDocument), logoDataUrl } } } });
  });
}

function securityFromSettings(settings: unknown): { sessionTimeoutMinutes: number } {
  const security = asSettings(asSettings(settings).security);
  const raw = security.sessionTimeoutMinutes;
  const value = typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
  return { sessionTimeoutMinutes: value };
}


function brandingFromTenant(
  tenant: { name: string; settings: unknown } | null,
  req?: FastifyRequest,
) {
  const branding = asSettings(asSettings(tenant?.settings).branding);
  const storedIcon = typeof branding.iconUrl === "string" ? branding.iconUrl : "";
  // Rewritten at read time, so icons saved with an unloadable storage URL are repaired.
  return companyBranding(tenant, tenant?.settings, publicAssetUrl(storedIcon, requestOrigin(req)) ?? "");
}

export const adminRoutes: FastifyPluginAsync = async (app) => {
  app.get("/order-document", { preHandler: app.requireRole(["admin", "super_admin"]) }, async req => {
    const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { name: true, settings: true } });
    return { header: orderDocumentHeader(tenant) };
  });
  app.put("/order-document", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req, reply) => {
    const parsed = OrderDocumentSettings.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const updated = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${req.user.tenantId}:order-document`}))`;
      const tenant = await tx.tenant.findUnique({ where: { id: req.user.tenantId }, select: { settings: true } });
      const settings = asSettings(tenant?.settings);
      return tx.tenant.update({ where: { id: req.user.tenantId }, data: { settings: { ...settings, orderDocument: { ...asSettings(settings.orderDocument), ...parsed.data } } }, select: { name: true, settings: true } });
    });
    await enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "update", entityType: "OrderDocumentSettings", entityId: req.user.tenantId });
    return { header: orderDocumentHeader(updated) };
  });
  app.post("/order-document/logo", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req, reply) => {
    const file = await req.file({ limits: { fileSize: 2 * 1024 * 1024, files: 1 } });
    if (!file) return reply.code(400).send({ error: "Select a PNG, JPG or WebP logo" });
    let logoDataUrl: string;
    try { logoDataUrl = await normalizeOrderLogo(await file.toBuffer()); }
    catch { return reply.code(400).send({ error: "Use a valid PNG, JPG or WebP logo, at most 2 MB and 16 megapixels" }); }
    await saveDocumentLogo(req.user.tenantId, logoDataUrl);
    await enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "update", entityType: "OrderDocumentLogo", entityId: req.user.tenantId });
    return { logoDataUrl };
  });
  app.delete("/order-document/logo", { preHandler: app.requireRole(["admin", "super_admin"]) }, async req => {
    await saveDocumentLogo(req.user.tenantId, "");
    await enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "update", entityType: "OrderDocumentLogo", entityId: req.user.tenantId });
    return { logoDataUrl: "" };
  });
  app.get(
    "/branding",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req) => {
      const tenant = await prisma.tenant.findUnique({
        where: { id: req.user.tenantId },
        select: { name: true, settings: true },
      });
      return { branding: brandingFromTenant(tenant, req) };
    },
  );

  app.put(
    "/branding",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req, reply) => {
      const parsed = BrandingBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const tenant = await prisma.tenant.findUnique({
        where: { id: req.user.tenantId },
        select: { settings: true },
      });
      const settings = asSettings(tenant?.settings);
      const currentBranding = asSettings(settings.branding);
      // GET returns iconUrl rewritten to the /files proxy form. If the client
      // saves the form unchanged it sends that back, which would overwrite the
      // canonical storage URL and break key recovery if the domain ever moves.
      // Keep whatever is stored unless the user actually supplied a new value.
      const incomingIcon = parsed.data.iconUrl;
      const iconUrl =
        incomingIcon && !incomingIcon.includes("/api/v1/files/")
          ? incomingIcon
          : typeof currentBranding.iconUrl === "string"
            ? currentBranding.iconUrl
            : "";
      const updated = await prisma.tenant.update({
        where: { id: req.user.tenantId },
        data: {
          settings: {
            ...settings,
            branding: { ...parsed.data, iconUrl },
          },
        },
        select: { name: true, settings: true },
      });
      return { branding: brandingFromTenant(updated, req) };
    },
  );

  app.post(
    "/branding/icon",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req, reply) => {
      const file = await req.file();
      if (!file) return reply.code(400).send({ error: "No file uploaded" });
      // PNG, JPG or WebP by content, at most 2 MB; stored as a PNG (never SVG).
      let buf: Buffer;
      try {
        buf = await normalizeBrandIcon(await file.toBuffer());
      } catch (err) {
        return reply.code(400).send({ error: "INVALID_LOGO", message: (err as Error).message });
      }
      const ext = "png";
      let iconUrl: string;
      try {
        iconUrl = await uploadFile({
          key: storageKeys.brandIcon(req.user.tenantId, ext),
          body: buf,
          contentType: "image/png",
          cacheControl: "public, max-age=31536000",
        });
      } catch (err) {
        req.log.warn({ err }, "branding_icon_storage_unavailable");
        iconUrl = `data:image/png;base64,${buf.toString("base64")}`;
      }

      const tenant = await prisma.tenant.findUnique({
        where: { id: req.user.tenantId },
        select: { settings: true },
      });
      const settings = asSettings(tenant?.settings);
      const currentBranding = asSettings(settings.branding);
      const updated = await prisma.tenant.update({
        where: { id: req.user.tenantId },
        data: {
          settings: {
            ...settings,
            branding: {
              ...currentBranding,
              iconUrl,
            },
          },
        },
        select: { name: true, settings: true },
      });

      return { url: publicAssetUrl(iconUrl, requestOrigin(req)) ?? iconUrl, branding: brandingFromTenant(updated, req) };
    },
  );

  // -------- SECURITY (session timeout) --------
  // Idle session timeout in minutes. 0 = disabled (no auto-logout).
  // Bounds keep it sane: 5 minutes to 8 hours.
  app.get(
    "/security",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req) => {
      const tenant = await prisma.tenant.findUnique({
        where: { id: req.user.tenantId },
        select: { settings: true },
      });
      return { security: securityFromSettings(tenant?.settings) };
    },
  );

  app.put(
    "/security",
    { preHandler: app.requireRole(["super_admin"]) },
    async (req, reply) => {
      const parsed = SecurityBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const tenant = await prisma.tenant.findUnique({
        where: { id: req.user.tenantId },
        select: { settings: true },
      });
      const settings = asSettings(tenant?.settings);
      const currentSecurity = asSettings(settings.security);
      const updated = await prisma.tenant.update({
        where: { id: req.user.tenantId },
        data: {
          settings: {
            ...settings,
            security: {
              ...currentSecurity,
              sessionTimeoutMinutes: parsed.data.sessionTimeoutMinutes,
            },
          },
        },
        select: { settings: true },
      });
      return { security: securityFromSettings(updated.settings) };
    },
  );

  /**
   * Team access: whether managers also see the headquarters their team works in
   * (doctor and chemist lists, stock, coverage), not only the ones they hold or
   * head. Their team's own activity follows the reporting line either way. Read
   * by `operationalTerritories` in lib/access-control.ts.
   */
  app.get("/team-scope", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req) => {
    const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { settings: true } });
    return { managersSeeTeamHeadquarters: asSettings(asSettings(tenant?.settings).features).managerEffectiveHeadquarterScope === true };
  });
  app.put("/team-scope", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req, reply) => {
    const parsed = z.object({ managersSeeTeamHeadquarters: z.boolean() }).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const value = parsed.data.managersSeeTeamHeadquarters;
    await prisma.$transaction(async (tx) => {
      // Locked, so a save elsewhere in the settings cannot be lost between the read and the write.
      await tx.$queryRaw`SELECT 1 FROM "Tenant" WHERE "id" = ${req.user.tenantId} FOR UPDATE`;
      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: req.user.tenantId }, select: { settings: true } });
      const settings = asSettings(tenant.settings);
      await tx.tenant.update({
        where: { id: req.user.tenantId },
        data: {
          settings: { ...settings, features: { ...asSettings(settings.features), managerEffectiveHeadquarterScope: value } } as object,
          // Open web and mobile sessions pick up the new scope.
          accessScopeRevision: { increment: 1 },
        },
      });
    });
    await enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "update", entityType: "TeamScope", entityId: req.user.tenantId, diff: { managersSeeTeamHeadquarters: value } });
    return { managersSeeTeamHeadquarters: value };
  });

  /**
   * Client location rules for this company: who may set a client's radius, its
   * default per client type, and whether a check-in outside it is refused.
   * Read by `prepare` (client-changes.service.ts), the visit check-in and
   * `GET /field-days/config`. Settings of one company never touch another.
   */
  const clientLocationView = async (tenantId: string, settings: unknown) => {
    const policy = readClientLocationPolicy(settings);
    const [doctor, chemist, stockist, farm] = await Promise.all([
      prisma.doctor.count({ where: { tenantId, geofenceRadiusMeters: { gt: policy.defaultRadius.doctor } } }),
      prisma.chemist.count({ where: { tenantId, geofenceRadiusMeters: { gt: policy.defaultRadius.chemist } } }),
      prisma.stockist.count({ where: { tenantId, geofenceRadiusMeters: { gt: policy.defaultRadius.stockist } } }),
      prisma.farm.count({ where: { tenantId, geofenceRadiusMeters: { gt: policy.defaultRadius.farm } } }),
    ]);
    return { clientLocation: policy, aboveDefault: { doctor, chemist, stockist, farm } };
  };
  app.get("/client-location", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req) => {
    const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { settings: true } });
    return clientLocationView(req.user.tenantId, tenant?.settings);
  });
  app.put("/client-location", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req, reply) => {
    const body = req.body as { reason?: unknown; policy?: unknown } | null;
    const reason = z.string().trim().min(3, "Add a reason").max(500).safeParse(body?.reason);
    if (!reason.success) return reply.code(400).send({ error: "REASON_REQUIRED", message: "Add a reason for this change." });
    const parsed = ClientLocationPolicyBody.safeParse(body?.policy);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const tenantId = req.user.tenantId;
    const before = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Tenant" WHERE "id" = ${tenantId} FOR UPDATE`;
      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { settings: true } });
      const settings = asSettings(tenant.settings);
      await tx.tenant.update({ where: { id: tenantId }, data: { settings: { ...settings, clientLocation: parsed.data } as object } });
      return readClientLocationPolicy(settings);
    });
    await enqueueAudit({ tenantId, userId: req.user.sub, action: "update", entityType: "ClientLocationPolicy", entityId: tenantId, diff: { before, after: parsed.data, reason: reason.data } });
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } });
    return clientLocationView(tenantId, tenant?.settings);
  });
  /** Brings every client wider than the company default back to it. Audited. */
  app.post("/client-location/reset-radius", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req, reply) => {
    const reason = z.string().trim().min(3).max(500).safeParse((req.body as { reason?: unknown } | null)?.reason);
    if (!reason.success) return reply.code(400).send({ error: "REASON_REQUIRED", message: "Add a reason for this change." });
    const tenantId = req.user.tenantId;
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } });
    const policy = readClientLocationPolicy(tenant?.settings);
    const reset = await prisma.$transaction(async (tx) => {
      const out: Record<string, number> = {};
      for (const kind of ["doctor", "chemist", "stockist", "farm"] as const) {
        const where = { tenantId, geofenceRadiusMeters: { gt: policy.defaultRadius[kind] } };
        const data = { geofenceRadiusMeters: policy.defaultRadius[kind] };
        const result = kind === "doctor" ? await tx.doctor.updateMany({ where, data })
          : kind === "chemist" ? await tx.chemist.updateMany({ where, data })
            : kind === "stockist" ? await tx.stockist.updateMany({ where, data })
              : await tx.farm.updateMany({ where, data });
        out[kind] = result.count;
        if (result.count) {
          await tx.mobileSyncChange.create({ data: { tenantId, userId: req.user.sub, module: `${kind}s`, entityType: kind, entityId: null, operation: "PATCH", payload: { invalidate: true } } });
        }
      }
      return out;
    });
    await enqueueAudit({ tenantId, userId: req.user.sub, action: "client_radius_reset", entityType: "ClientLocationPolicy", entityId: tenantId, diff: { reset, defaultRadius: policy.defaultRadius, reason: reason.data } });
    return { reset, ...(await clientLocationView(tenantId, tenant?.settings)) };
  });

  // AI is a tenant policy, not a role permission. The role matrix is still a
  // second gate once this is enabled, but cannot turn AI back on by itself.
  app.get("/ai-policy", { preHandler: app.requireRole(["admin", "super_admin"]) }, async req => {
    const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { settings: true } });
    return { ai: aiPolicyFromSettings(tenant?.settings) };
  });

  app.put("/ai-policy", { preHandler: app.requireRole(["super_admin"]) }, async (req, reply) => {
    const parsed = AiPolicyBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    // While AI is not offered, switching it on would change nothing and tell
    // every user "AI is now available".
    if (parsed.data.enabled && !AI_FEATURES_AVAILABLE) return reply.code(409).send({ error: "AI_NOT_OFFERED", message: "AI is not offered at the moment." });
    const tenantId = req.user.tenantId;
    const updated = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:ai-policy`}))`;
      const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } });
      const settings = asSettings(tenant?.settings);
      const current = aiPolicyFromSettings(settings);
      return tx.tenant.update({
        where: { id: tenantId },
        data: { settings: { ...settings, ai: { ...asSettings(settings.ai), enabled: parsed.data.enabled, policyVersion: current.policyVersion + 1 } } },
        select: { settings: true },
      });
    });
    const ai = aiPolicyFromSettings(updated.settings);
    await enqueueAudit({ tenantId, userId: req.user.sub, action: "update", entityType: "AiAvailabilityPolicy", entityId: tenantId, diff: { enabled: ai.enabled, policyVersion: ai.policyVersion } });
    const recipients = await prisma.user.findMany({ where: { tenantId, accountStatus: "ACTIVE" }, select: { id: true } });
    await Promise.all(recipients.map(user => appendNotification({
      tenantId, userId: user.id,
      title: ai.enabled ? "AI is now available" : "AI has been turned off",
      body: ai.enabled ? "AI features are available for roles with My Agent access." : "AI features, model downloads, and on-device inference are unavailable for this tenant.",
      category: "security", type: "ai_policy_changed", severity: "info",
      deepLink: "/dashboard", sourceType: "ai_policy", sourceEntityId: tenantId,
      dedupeKey: `ai-policy:${ai.policyVersion}:${user.id}`, pushRequired: true,
    })));
    return { ai };
  });

  /**
   * Whether an order needs the customer's confirmation code to leave draft.
   *
   * Readable by an admin so the setting is not invisible to the people running
   * the tenant, writable only by a super admin — the same split `/security` uses,
   * and for the same reason: this is a control over whether a control exists, so
   * the person who can switch it off should not be the person it constrains.
   *
   * The response also reports whether the provider is actually usable, because
   * "switched on" and "working" are different facts and an admin who cannot see
   * the difference will switch it on and then wonder why every order is stuck.
   */
  app.get(
    "/order-otp",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req) => {
      const tenant = await prisma.tenant.findUnique({
        where: { id: req.user.tenantId },
        select: { settings: true },
      });
      const configError = otpPrerequisiteError();
      return {
        orderOtp: {
          enabled: readOrderOtpSetting(tenant?.settings),
          /** Null when the provider is ready; the reason it is not, otherwise. */
          providerIssue: configError,
        },
      };
    },
  );

  app.put(
    "/order-otp",
    { preHandler: app.requireRole(["super_admin"]) },
    async (req, reply) => {
      const parsed = z.object({ enabled: z.boolean() }).safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const tenant = await prisma.tenant.findUnique({
        where: { id: req.user.tenantId },
        select: { settings: true },
      });
      const settings = asSettings(tenant?.settings);
      const current = asSettings(settings.orderOtp);
      const updated = await prisma.tenant.update({
        where: { id: req.user.tenantId },
        data: {
          settings: { ...settings, orderOtp: { ...current, enabled: parsed.data.enabled } },
        },
        select: { settings: true },
      });
      // Audited: switching this off removes a control on every future order, and
      // the record of who did that is worth more than the setting itself.
      void enqueueAudit({
        tenantId: req.user.tenantId,
        userId: req.user.sub,
        action: parsed.data.enabled ? "order_otp.enabled" : "order_otp.disabled",
        entityType: "tenant_settings",
        entityId: req.user.tenantId,
        ip: req.ip,
      });
      return {
        orderOtp: {
          enabled: readOrderOtpSetting(updated.settings),
          providerIssue: otpPrerequisiteError(),
        },
      };
    },
  );

  // -------- OVERVIEW --------
  app.get(
    "/overview",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req) => {
      const { tenantId } = req.user;
      const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
      const [totalUsers, totalVisits, totalDoctors, totalExpenses, since] = await Promise.all([
        prisma.user.count({ where: { tenantId, accountStatus: "ACTIVE" } }),
        prisma.visit.count({ where: { tenantId } }),
        prisma.doctor.count({ where: { tenantId } }),
        prisma.expense.count({ where: { tenantId } }),
        Promise.resolve(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)),
      ]);
      const dauRaw = await prisma.user.findMany({
        where: { tenantId, accountStatus: "ACTIVE", lastCheckInAt: { gte: since } },
        select: { lastCheckInAt: true },
      });
      const dau: Record<string, number> = {};
      for (const row of dauRaw) {
        if (!row.lastCheckInAt) continue;
        const d = row.lastCheckInAt.toISOString().slice(0, 10);
        dau[d] = (dau[d] ?? 0) + 1;
      }
      return {
        tenant: tenant
          ? { id: tenant.id, name: tenant.name, slug: tenant.slug, createdAt: tenant.createdAt }
          : null,
        usage: { totalUsers, totalVisits, totalDoctors, totalExpenses },
        activity: Object.entries(dau)
          .map(([date, count]) => ({ date, count }))
          .sort((a, b) => a.date.localeCompare(b.date)),
      };
    },
  );

  // -------- USERS --------
  // All users in tenant — used for territory head picker and similar assignment dropdowns.
  // Accessible to managers so they can populate assignment selects.
  app.get(
    "/assignable-users",
    { preHandler: app.requireRole(["manager", "admin", "super_admin"]) },
    async (req) => {
      const { tenantId } = req.user;
      const users = await prisma.user.findMany({
        // Assignment controls are operational, not historical. HRMS sync keeps
        // former employees so their visits, approvals and audit trail remain
        // attributable, but locked accounts must not receive new work.
        where: { tenantId, accountStatus: "ACTIVE" },
        select: { id: true, name: true, email: true, role: true },
        orderBy: { name: "asc" },
      });
      return { users };
    },
  );

  app.get(
    "/users",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req) => {
      const { tenantId } = req.user;
      const users = await prisma.user.findMany({
        // Wage workers are managed in HR. Their accounts never sign in.
        where: { tenantId, accountStatus: { not: NO_SIGN_IN } },
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          accountStatus: true,
          hrmsEmployeeId: true,
          hrmsStatus: true,
          hrmsSyncedAt: true,
          lastCheckInAt: true,
          createdAt: true,
          complianceStatus: true,
          currentCaseId: true,
          employeeProfile: { select: { employeeCode: true, status: true } },
          territory: { select: { id: true, name: true } },
          territoryAssignments: {
            select: {
              territoryId: true,
              isPrimary: true,
              territory: { select: { id: true, name: true, city: true } },
            },
            orderBy: { createdAt: "asc" },
          },
          managedTerritories: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: "desc" },
      });
      // The same sign-in state People > Employees shows, so both pages agree.
      return {
        users: users.map(({ employeeProfile, complianceStatus, currentCaseId, ...u }) => ({
          ...u,
          employee: employeeProfile,
          signIn: signInOf({ accountStatus: u.accountStatus, complianceStatus, currentCaseId }),
        })),
      };
    },
  );

  app.put(
    "/users/:id/territories",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req, reply) => {
      const id = (req.params as { id: string }).id;
      const parsed = UserTerritoriesBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

      const { tenantId } = req.user;
      const user = await prisma.user.findFirst({
        where: { id, tenantId, role: { in: ["mr", "manager"] }, accountStatus: "ACTIVE" },
      });
      if (!user) return reply.code(404).send({ error: "Active field user not found" });

      const uniqueIds = Array.from(new Set(parsed.data.territoryIds));
      const territories = uniqueIds.length
        ? await prisma.territory.findMany({
            where: { id: { in: uniqueIds }, tenantId },
            select: { id: true },
          })
        : [];
      if (territories.length !== uniqueIds.length) {
        return reply.code(400).send({ error: "One or more territory IDs are invalid" });
      }

      const primary =
        parsed.data.primaryTerritoryId && uniqueIds.includes(parsed.data.primaryTerritoryId)
          ? parsed.data.primaryTerritoryId
          : uniqueIds[0] ?? null;

      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT "id" FROM "User" WHERE "id" = ${id} AND "tenantId" = ${tenantId} FOR UPDATE`;
        const currentUser = await tx.user.findUniqueOrThrow({where:{id}});
        const priorGrants = await tx.repTerritoryAssignment.findMany({where:{tenantId,repId:id}});
        await tx.repTerritoryAssignment.deleteMany({ where: { tenantId, repId: id, hrmsManaged: false } });
        await tx.repTerritoryAssignment.updateMany({where:{tenantId,repId:id,hrmsManaged:true},data:{manualGranted:false}});
        if (uniqueIds.length) {
          for (const territoryId of uniqueIds) {
            const explicitGrant = !currentUser.hrmsEmployeeId || currentUser.territoryId !== territoryId || priorGrants.some(row => row.territoryId === territoryId && row.manualGranted === true);
            await tx.repTerritoryAssignment.upsert({
            where:{repId_territoryId:{repId:id,territoryId}},
            create:{tenantId,repId:id,territoryId,isPrimary: currentUser.hrmsEmployeeId ? currentUser.territoryId === territoryId : primary === territoryId,manualGranted:explicitGrant},
            update:{manualGranted:explicitGrant},
          });
          }
        }
        await tx.user.update({
          where: { id },
          data: { territoryId: currentUser.hrmsEmployeeId ? currentUser.territoryId : primary },
        });
      });

      await prisma.tenant.update({where:{id:tenantId},data:{accessScopeRevision:{increment:1}}});
      await enqueueAudit({tenantId,userId:req.user.sub,action:"headquarter_manual_grants_updated",entityType:"user",entityId:id,diff:{territoryIds:uniqueIds,primaryTerritoryId:user.hrmsEmployeeId?user.territoryId:primary}});
      return { ok: true, territoryIds: uniqueIds, primaryTerritoryId: user.hrmsEmployeeId ? user.territoryId : primary };
    },
  );

  app.post(
    "/invite",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req, reply) => {
      const parsed = InviteBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { tenantId } = req.user;
      const exists = await prisma.user.findUnique({ where: { email: parsed.data.email } });
      if (exists) return reply.code(409).send({ error: "Email already in use" });
      // Where the company has HR, everyone gets an employee record from the start,
      // the same way People > Employees adds them; otherwise they show up in
      // HR as somebody missing a record (and field attendance asks HR about them).
      if (await isModuleEnabled(tenantId, "hr_employees")) {
        if (!parsed.data.joiningDate) {
          return reply.code(400).send({ error: "JOINING_DATE_REQUIRED", code: "JOINING_DATE_REQUIRED", message: "Add the joining date. It starts their employee record." });
        }
        try {
          const { role, territoryId, joiningDate, email, name } = parsed.data;
          // Validated by HR's own rules. The role is set after: HR adds staff,
          // reps and managers, while the Admin Console may also invite admins.
          const input = { ...CreateEmployee.parse({ email, name, joiningDate, role: "employee" }), role };
          const created = await createEmployee(req.user as AuthContext, input as never);
          if (territoryId) await prisma.user.update({ where: { id: created.userId }, data: { territoryId } });
          void notificationsQueue
            .add("invite_email", { kind: "invite_email", to: created.email, name: created.name, tenantId }, { removeOnComplete: true, removeOnFail: 100 })
            .catch(() => {});
          await enqueueAudit({ tenantId, userId: req.user.sub, action: "employee_created", entityType: "employee", entityId: created.userId, diff: { from: "admin_invite", role } });
          return reply.code(201).send({ user: { id: created.userId, email: created.email, name: created.name, role } });
        } catch (err) {
          if (err instanceof z.ZodError) {
            return reply.code(400).send({ error: "INVALID_INPUT", code: "INVALID_INPUT", message: err.issues[0]?.message ?? "Invalid input." });
          }
          return handleError(err, req, reply);
        }
      }
      try {
        await assertSeatAvailable(tenantId, 1);
      } catch (err) {
        if (err instanceof SeatLimitError) {
          return reply.code(409).send({
            error: "SEAT_LIMIT_REACHED",
            code: "SEAT_LIMIT_REACHED",
            maxUsers: err.maxUsers,
            used: err.used,
            message: `Your plan allows ${err.maxUsers} users and ${err.used} are in use. Ask the platform administrator to add seats.`,
          });
        }
        throw err;
      }
      // Issue a one-time random password; the welcome email asks the user to reset.
      const tempPassword = `${Math.random().toString(36).slice(2, 10)}!Aa1`;
      const passwordHash = await bcrypt.hash(tempPassword, 10);
      const user = await prisma.user.create({
        data: {
          tenantId,
          email: parsed.data.email,
          name: parsed.data.name,
          passwordHash,
          role: parsed.data.role,
          territoryId: parsed.data.territoryId,
        },
      });
      void notificationsQueue
        .add(
          "invite_email",
          { kind: "invite_email", to: user.email, name: user.name, tempPassword, tenantId },
          { removeOnComplete: true, removeOnFail: 100 },
        )
        .catch(() => {});
      return reply.code(201).send({ user: { id: user.id, email: user.email, name: user.name, role: user.role } });
    },
  );

  app.patch(
    "/users/:id/role",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req, reply) => {
      const id = (req.params as { id: string }).id;
      const parsed = RoleChange.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { tenantId, sub, role } = req.user;
      if (id === sub) return reply.code(400).send({ error: "Cannot change your own role" });
      if (role !== "super_admin" && parsed.data.role === "super_admin") {
        return reply.code(403).send({ error: "Only Super Admin can assign Super Admin" });
      }
      const user = await prisma.user.findFirst({ where: { id, tenantId, accountStatus: { not: NO_SIGN_IN } } });
      if (!user) return reply.code(404).send({ error: "User not found" });
      if (role !== "super_admin" && user.role === "super_admin") {
        return reply.code(403).send({ error: "Only Super Admin can change a Super Admin user" });
      }
      const updated = await prisma.user.update({ where: { id }, data: { role: parsed.data.role } });
      return { user: { id: updated.id, role: updated.role } };
    },
  );

  app.patch(
    "/users/:id/deactivate",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req, reply) => {
      const id = (req.params as { id: string }).id;
      const { tenantId, sub } = req.user;
      if (id === sub) return reply.code(400).send({ error: "Cannot deactivate self" });
      // A wage worker leaves through HR, which keeps their account from ever signing in.
      const user = await prisma.user.findFirst({
        where: { id, tenantId, accountStatus: { not: NO_SIGN_IN } },
        include: { employeeProfile: { select: { status: true } } },
      });
      if (!user) return reply.code(404).send({ error: "User not found" });
      // Someone with an employee record leaves the way HR's status change does,
      // so the record and the sign-in agree, the team is handed over and the
      // reason is kept. Locking only the sign-in left the record "active".
      const profile = user.employeeProfile;
      if (profile && !user.hrmsEmployeeId && (profile.status === "active" || profile.status === "on_leave")) {
        const reason = DeactivateBody.safeParse(req.body ?? {}).data?.reason;
        if (!reason || reason.length < 3) {
          return reply.code(400).send({ error: "REASON_REQUIRED", code: "REASON_REQUIRED", message: "This person has an employee record. Give a reason; it is kept on the record." });
        }
        try {
          const change = await changeEmployeeStatus(req.user as AuthContext, id, ChangeStatus.parse({ status: "inactive", reason }));
          await enqueueAudit({ tenantId, userId: sub, action: "employee_status_changed", entityType: "employee", entityId: id, diff: { ...change, reason, from: "admin_console" } });
        } catch (err) {
          return handleError(err, req, reply);
        }
        return { ok: true, employeeStatus: "inactive" };
      }
      // Rotating the password was the whole of "deactivate", and it left
      // `accountStatus` as ACTIVE -- so a deactivated user still counted as a
      // visible rep, still appeared on `/team` and in reports, and still held
      // whatever approvals were addressed to them. The password rotation is
      // kept as well: it invalidates an HRMS-adopted account's surviving local
      // credential, which sign-in no longer honours but nothing else clears.
      const hash = await bcrypt.hash(`deactivated-${Date.now()}-${Math.random()}`, 10);
      await prisma.user.update({
        where: { id },
        data: { passwordHash: hash, accountStatus: "LOCKED", lockedAt: new Date() },
      });

      // Tell HRMS, when this account came from there.
      //
      // Withdrawing access here while HRMS still lists the person as active
      // leaves the two systems disagreeing about the thing that matters most,
      // and the next sync would read HRMS as authoritative and let them back in.
      //
      // Best effort: the local lock is the control and is already written.
      if (user.hrmsEmployeeId) {
        void deactivateHrmsEmployee(tenantId, user.hrmsEmployeeId, {
          reason: "Deactivated by an administrator in Neusaat Avenza",
          approvedBy: sub,
        }).catch(() => {});
      }
      return { ok: true };
    },
  );

  // Switch a deactivated user back on. People with an employee record come back
  // through HR (People > Employees), where reactivation approval applies.
  app.patch(
    "/users/:id/reactivate",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req, reply) => {
      const id = (req.params as { id: string }).id;
      const { tenantId, sub, role } = req.user;
      const refuse = (status: number, code: string, message: string) => reply.code(status).send({ error: code, code, message });
      if (id === sub) return refuse(400, "CANNOT_CHANGE_SELF", "You cannot reactivate yourself.");
      const user = await prisma.user.findFirst({
        where: { id, tenantId, accountStatus: { not: NO_SIGN_IN } },
        include: { employeeProfile: { select: { id: true } } },
      });
      if (!user) return reply.code(404).send({ error: "User not found" });
      if (user.role === "super_admin" && role !== "super_admin") return refuse(403, "OWNER_PROTECTED", "Only a super admin can change a super admin.");
      const signIn = signInOf(user);
      if (signIn.state === "on") return refuse(409, "ALREADY_ACTIVE", "This user can already sign in.");
      if (signIn.state === "review") {
        return refuse(409, "UNDER_REVIEW", `Sign-in was stopped by a compliance review${signIn.caseId ? ` (case ${signIn.caseId})` : ""}. It is decided in Access Reviews.`);
      }
      if (user.hrmsEmployeeId) return refuse(409, "HRMS_MANAGED", "This person is managed by the connected HRMS. Reactivate them there.");
      if (user.employeeProfile && (await isModuleEnabled(tenantId, "hr_employees"))) {
        return refuse(409, "USE_EMPLOYEE_RECORD", "This person has an employee record. Change their status on People > Employees.");
      }
      try {
        await assertSeatAvailable(tenantId, 1);
      } catch (err) {
        if (err instanceof SeatLimitError) return handleError(err, req, reply);
        throw err;
      }
      await prisma.user.update({ where: { id }, data: { accountStatus: "ACTIVE", lockedAt: null } });
      await enqueueAudit({ tenantId, userId: sub, action: "user_reactivated", entityType: "user", entityId: id });
      // Deactivation replaced their password, so they choose a new one.
      return { ok: true, passwordReset: true };
    },
  );

  // -------- SESSIONS (lightweight: JWT is stateless; surface refresh-cookie revoke) --------
  app.get(
    "/sessions",
    { preHandler: app.authenticate },
    async (req) => {
      // Without a session store, we expose only the current device.
      return {
        sessions: [
          {
            id: "current",
            device: req.headers["user-agent"] ?? "unknown",
            ip: req.ip,
            lastActiveAt: new Date().toISOString(),
            current: true,
          },
        ],
      };
    },
  );

  app.delete(
    "/sessions/:id",
    { preHandler: app.authenticate },
    async (req, reply) => {
      reply.clearCookie("pr_rt", { path: "/api/v1/auth" });
      return { ok: true };
    },
  );

  // -------- EXPORT --------
  /**
   * Bulk export of tenant data, as one queued report per entity.
   *
   * This endpoint had never produced a usable file. It enqueued
   * `{ reportId, tenantId, entities }`, while the worker switched on a `type`
   * field the payload did not carry — so every job fell through to an empty
   * result, wrote `undefined-<id>.csv`, and marked the row `ready`. A caller
   * received a `reportId` that nothing could resolve, because no status or
   * download endpoint existed either.
   *
   * Each requested entity now maps to a real report in the registry and is
   * queued through the same path as any other job, so the files are built by the
   * same code, scoped by the same rules, and fetched from `/reports/jobs/:id`.
   */
  app.post(
    "/export",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req, reply) => {
      const parsed = ExportBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

      const { tenantId, sub, role } = req.user;
      const user = { sub, tenantId, role } as AuthContext;

      // An export with no dates means "everything", which for these entities is
      // bounded by the earliest record rather than by a period the caller chose.
      const from = parsed.data.from ? new Date(parsed.data.from) : new Date(0);
      const to = parsed.data.to ? new Date(parsed.data.to) : new Date();

      const jobs: Array<{ entity: string; reportId: string; report: string }> = [];
      const unavailable: string[] = [];

      for (const entity of parsed.data.entities) {
        const definitionId = EXPORT_REPORTS[entity];
        const definition = definitionId ? getReport(definitionId) : undefined;
        if (!definition) {
          unavailable.push(entity);
          continue;
        }

        const filters = { from, to };
        const reportId = await createReportRow(user, definition.id, filters);
        const queued = await addJob(reportsQueue, "report", {
          reportId,
          definitionId: definition.id,
          tenantId,
          userId: sub,
          format: "xlsx" as const,
          filters: serialiseFilters(filters),
        }).then(() => true, () => false);
        if (!queued) {
          // Redis is down, so the remaining exports would wait and fail too. Exports
          // already queued still run and appear in the report list.
          await markNotQueued(reportId);
          return reply.code(503).send({ ...QUEUE_UNAVAILABLE_BODY, jobs });
        }
        jobs.push({ entity, reportId, report: definition.name });
      }

      if (jobs.length === 0) {
        return reply.code(400).send({ error: "no_exportable_entities", unavailable });
      }
      return reply.code(202).send({ jobs, unavailable, status: "generating" });
    },
  );
};

/**
 * Which report backs each exportable entity.
 *
 * Kept beside the route rather than in the registry: this is the legacy export
 * vocabulary, not a property of the reports themselves.
 */
const EXPORT_REPORTS: Record<string, string> = {
  doctors: "doctor_master",
  visits: "visit_register",
  dcrs: "dcr_statement",
  expenses: "expense_statement",
  samples: "sample_issue_register",
};
