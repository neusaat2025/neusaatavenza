import { diagnosticsPolicy } from '../services/mobile-diagnostics.js';
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import type { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { prisma } from "../db.js";
import { uploadFile, storageKeys, publicAssetUrl, requestOrigin } from "../lib/storage.js";
import { MANAGED_EXTERNALLY, canChangePassword } from "../lib/credentials.js";
import { jointWorkers } from "../lib/hierarchy.js";

const ProfilePatch = z.object({
  name: z.string().min(2).max(120).optional(),
  phone: z.preprocess((value) => (value === "" ? null : value), z.string().min(7).max(20).nullable().optional()),
});

const PreferencesPatch = z.object({
  navMode: z.enum(["sidebar", "tabbar"]).optional(),
  theme: z.enum(["light", "dark", "system"]).optional(),
  language: z.string().min(2).max(8).optional(),
  notifications: z
    .object({
      dcrPending: z.boolean().optional(),
      dailyBrief: z.boolean().optional(),
      lowInventory: z.boolean().optional(),
      repCheckIn: z.boolean().optional(),
    })
    .optional(),
  briefSchedule: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
});

const PasswordPatch = z
  .object({
    current: z.string().min(6),
    next: z.string().min(8).max(128),
    confirm: z.string().min(8).max(128),
  })
  .refine((v) => v.next === v.confirm, { message: "Passwords do not match", path: ["confirm"] });

function asPreferenceObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function asTenantSettings(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function brandingFromSettings(tenantName: string, settings: unknown, req?: FastifyRequest) {
  const branding = asTenantSettings(asTenantSettings(settings).branding);
  const storedIcon = typeof branding.iconUrl === "string" ? branding.iconUrl : "";
  return {
    appName: typeof branding.appName === "string" ? branding.appName : "Neusaat Avenza",
    title: typeof branding.title === "string" ? branding.title : tenantName,
    subtitle: typeof branding.subtitle === "string" ? branding.subtitle : "Field intelligence suite",
    browserTitle: typeof branding.browserTitle === "string" ? branding.browserTitle : "Neusaat Avenza",
    iconText: typeof branding.iconText === "string" ? branding.iconText : "NA",
    // This is the endpoint the web header, the browser-tab favicon and the
    // mobile app all read, so it is the one that actually renders the logo.
    iconUrl: publicAssetUrl(storedIcon, requestOrigin(req)) ?? "",
  };
}

async function getStoredPreferences(userId: string): Promise<Record<string, unknown> | null> {
  const rows = await prisma.$queryRaw<Array<{ preferences: Prisma.JsonValue }>>`
    SELECT "preferences" FROM "UserPreference" WHERE "userId" = ${userId} LIMIT 1
  `;
  return rows[0]?.preferences ? asPreferenceObject(rows[0].preferences) : null;
}

export const usersMeRoutes: FastifyPluginAsync = async (app) => {
  app.get("/branding", { preHandler: app.authenticate }, async (req) => {
    const tenant = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: { name: true, settings: true },
    });
    return { branding: brandingFromSettings(tenant?.name ?? "Workspace", tenant?.settings, req) };
  });

  /**
   * Colleagues in the same tenant, for the joint-working picker on a visit.
   *
   * Deliberately not `/team` or `/admin/users`: a rep holds `team: none` and
   * `users: none` in the default RBAC matrix, so neither is available to them —
   * yet `POST /visits` accepts `accompaniedById` and the web visit detail
   * renders it as "Joint working". Without this the field was writable by the
   * API, displayable on web, and settable by nobody.
   *
   * Returns id, name and role only. Naming who accompanied you does not
   * require their contact details, so none are exposed here.
   */
  app.get("/colleagues", { preHandler: app.authenticate }, async (req) => {
    const { tenantId, sub } = req.user;
    // No active/inactive filter: `User` has no such flag — deactivation only
    // scrambles the password hash — so filtering on one would be inventing a
    // rule the data does not support.
    return { items: await jointWorkers(tenantId, sub) };
  });

  // Lightweight session config consumed by the web idle-timeout watcher.
  app.get("/session-config", { preHandler: app.authenticate }, async (req) => {
    const tenant = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: { settings: true },
    });
    const security = asTenantSettings(asTenantSettings(tenant?.settings).security);
    const raw = security.sessionTimeoutMinutes;
    const sessionTimeoutMinutes =
      typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
    return { sessionTimeoutMinutes };
  });

  app.get("/me", { preHandler: app.authenticate }, async (req) => {
    const { sub } = req.user;
    const user = await prisma.user.findUnique({
      where: { id: sub },
      include: { tenant: true, territory: true },
    });
    if (!user) return { user: null };
    const preferences = await getStoredPreferences(user.id);
    return {
      user: {
        id: user.id,
        name: user.name,
        designation: user.designation,
        departmentName: user.departmentName,
        roleDashboardEnabled: (user.tenant.settings as { features?: { roleDashboards?: boolean } } | null)?.features?.roleDashboards === true,
        email: user.email,
        role: user.role,
        phone: user.phone,
        tenantId: user.tenantId,
        tenantName: user.tenant.name,
        mobileDiagnostics: diagnosticsPolicy(user.tenant.settings, user.id),
        accessScopeRevision: `${user.tenant.accessScopeRevision}.${user.tenant.entitlementRevision ?? 0}:${JSON.stringify((user.tenant.settings as any)?.features ?? {})}`,
        territory: user.territory ? { id: user.territory.id, name: user.territory.name } : null,
        // Published so a client can hide the change-password form instead of
        // offering one that is refused. Computed by the same predicate the
        // `/me/password` route enforces below, so the button and the handler
        // cannot disagree.
        canChangePassword: canChangePassword(user),
      },
      preferences,
    };
  });

  app.patch("/me", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ProfilePatch.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { sub } = req.user;
    const updated = await prisma.user.update({
      where: { id: sub },
      data: {
        name: parsed.data.name,
        phone: parsed.data.phone,
      },
    });
    return { user: { id: updated.id, name: updated.name, phone: updated.phone } };
  });

  app.patch("/me/preferences", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = PreferencesPatch.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { sub, tenantId } = req.user;
    const existing = await getStoredPreferences(sub);
    const merged = { ...(existing ?? {}), ...parsed.data };
    const id = randomUUID();
    const rows = await prisma.$queryRaw<Array<{ preferences: Prisma.JsonValue }>>`
      INSERT INTO "UserPreference" ("id", "userId", "tenantId", "preferences", "updatedAt")
      VALUES (${id}, ${sub}, ${tenantId}, ${merged as Prisma.InputJsonValue}, CURRENT_TIMESTAMP)
      ON CONFLICT ("userId") DO UPDATE SET
        "preferences" = EXCLUDED."preferences",
        "updatedAt" = CURRENT_TIMESTAMP
      RETURNING "preferences"
    `;
    return { preferences: rows[0]?.preferences ?? merged };
  });

  app.patch("/me/password", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = PasswordPatch.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { sub } = req.user;
    const user = await prisma.user.findUnique({ where: { id: sub } });
    if (!user) return reply.code(404).send({ error: "User not found" });
    // An HRMS-governed account has no local password to change: the credential
    // lives in HRMS and the hash stored here is an unmatchable random string.
    // See `lib/credentials.ts` for why this is not conditioned on the
    // integration being currently enabled.
    if (!canChangePassword(user)) return reply.code(409).send(MANAGED_EXTERNALLY);
    const ok = await bcrypt.compare(parsed.data.current, user.passwordHash);
    if (!ok) return reply.code(401).send({ error: "Current password incorrect" });
    const hash = await bcrypt.hash(parsed.data.next, 10);
    await prisma.user.update({ where: { id: sub }, data: { passwordHash: hash } });
    return { ok: true };
  });

  app.post("/me/avatar", { preHandler: app.authenticate }, async (req, reply) => {
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: "No file uploaded" });
    if (!file.mimetype.startsWith("image/")) {
      return reply.code(415).send({ error: "Only image uploads are allowed" });
    }
    const buf = await file.toBuffer();
    if (buf.length > 5 * 1024 * 1024) return reply.code(413).send({ error: "Avatar too large (>5MB)" });
    const ext = (file.filename.split(".").pop() ?? "png").toLowerCase().replace(/[^a-z0-9]/g, "");
    const { sub } = req.user;
    const key = storageKeys.avatar(sub, ext || "png");
    try {
      const url = await uploadFile({ key, body: buf, contentType: file.mimetype });
      // Avatars are a public prefix too, so the raw storage URL has the same
      // 403 problem the brand icon had. Hand back the proxied form.
      return { url: publicAssetUrl(url, requestOrigin(req)) ?? url, key };
    } catch (err) {
      app.log.error({ err }, "avatar_upload_failed");
      return reply.code(503).send({ error: "Storage unavailable" });
    }
  });
};
