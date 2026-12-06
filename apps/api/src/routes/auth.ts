import { diagnosticsPolicy } from '../services/mobile-diagnostics.js';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "node:crypto";

import { prisma } from "../db.js";
import { isHrmsActive } from "../services/hrms-org.js";
import { effectiveAccessForUser } from "../services/account-access.service.js";
import { publicAssetUrl, requestOrigin } from "../lib/storage.js";
import { EmailService } from "../services/email.service.js";
import { MANAGED_EXTERNALLY, canChangePassword } from "../lib/credentials.js";
import { isHrmsTableMissingError, validateHrmsLogin, validateHrmsRestrictedLogin } from "./integrations.js";
import { findByTypedEmail, typedEmail } from "../lib/email.js";
import { EMPLOYMENT_INACTIVE, hasLeftEmployment, isNoSignIn } from "../lib/employment.js";
import { getTenantEntitlements } from "../services/entitlements/entitlements.service.js";
import { makeResetToken, verifyResetToken } from "../lib/reset-token.js";

const LoginBody = z.object({
  email: typedEmail,
  password: z.string().min(6),
});

type Role = "super_admin" | "admin" | "manager" | "mr" | "employee";

const REFRESH_TTL_DAYS = Number(process.env.REFRESH_TOKEN_TTL_DAYS ?? 7);
const ACCESS_TTL = process.env.ACCESS_TOKEN_TTL ?? "15m";

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

const isProduction = process.env.NODE_ENV === "production";

/**
 * `SameSite=Lax` is NOT sent on a cross-site `fetch()` — only on top-level
 * navigations. The web app calls `POST /auth/refresh` with `credentials:
 * "include"` from JavaScript, so if the dashboard and the API are served from
 * different hostnames, Lax silently withholds this cookie and every silent
 * re-login fails. `None` covers that and is identical in effect when the two
 * are same-site, so it is correct either way.
 *
 * `None` requires `Secure`, which requires HTTPS — so plain-HTTP local dev
 * keeps `Lax`. Override with REFRESH_COOKIE_SAMESITE if a deployment needs it.
 *
 * CSRF exposure stays bounded: the cookie is scoped to `/api/v1/auth`, CORS
 * runs a strict origin allow-list, and refresh tokens rotate on every use with
 * reuse detection.
 */
function refreshCookieSameSite(): "lax" | "none" | "strict" {
  const configured = process.env.REFRESH_COOKIE_SAMESITE?.toLowerCase();
  if (configured === "lax" || configured === "none" || configured === "strict") {
    return configured;
  }
  return isProduction ? "none" : "lax";
}

function setRefreshCookie(reply: FastifyReply, token: string): void {
  reply.setCookie("pr_rt", token, {
    httpOnly: true,
    secure: isProduction,
    sameSite: refreshCookieSameSite(),
    path: "/api/v1/auth",
    maxAge: 60 * 60 * 24 * REFRESH_TTL_DAYS,
  });
}

function asSettings(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function brandingFromTenant(
  tenant: { name: string; settings: unknown } | null,
  req?: FastifyRequest,
) {
  const branding = asSettings(asSettings(tenant?.settings).branding);
  const storedIcon = typeof branding.iconUrl === "string" ? branding.iconUrl : "";
  return {
    appName: typeof branding.appName === "string" ? branding.appName : "Neusaat Avenza",
    title: typeof branding.title === "string" ? branding.title : tenant?.name ?? "Neusaat Avenza",
    subtitle: typeof branding.subtitle === "string" ? branding.subtitle : "Field intelligence suite",
    browserTitle: typeof branding.browserTitle === "string" ? branding.browserTitle : "Neusaat Avenza",
    iconText: typeof branding.iconText === "string" ? branding.iconText : "NA",
    // Through GET /files/* — this one renders on the login page, before any
    // token exists, so it can never rely on an authenticated storage fetch.
    iconUrl: publicAssetUrl(storedIcon, requestOrigin(req)) ?? "",
  };
}

/**
 * Phase 6 — refresh-token rotation.
 *
 *  - Each refresh token is a random 256-bit secret stored as SHA-256 hash.
 *  - Tokens belong to a `family` (one per login session). When a token from
 *    the family is rotated, the old row is marked revoked and replacedBy is
 *    set to the new id. If a revoked token is presented again, the entire
 *    family is revoked (replay attack mitigation).
 *  - Access tokens are signed JWTs (RS256 in production, HS256 in dev).
 *  - The JWT itself carries only the user identity claims. The refresh
 *    secret is never embedded in a JWT.
 */
export const authRoutes: FastifyPluginAsync = async (app) => {
  app.get("/branding", async (req, reply) => {
    // Public, near-static config read on every login-page render. A short
    // browser cache keeps repeated loads and redirect bounces off the API
    // entirely, which is what pushed this endpoint into 429 territory.
    reply.header("Cache-Control", "public, max-age=60");
    // Which company's branding the public login screen shows:
    //   1. explicit ?tenant=<slug> (a company's own login link)
    //   2. PRIMARY_TENANT_SLUG (an install that serves one company)
    //   3. otherwise the product's own branding.
    // Never "the oldest company": with many companies on one install, that
    // showed one customer's name and logo to everybody.
    const slug = typeof (req.query as { tenant?: unknown }).tenant === "string"
      ? (req.query as { tenant: string }).tenant.trim()
      : undefined;
    const primarySlug = process.env.PRIMARY_TENANT_SLUG?.trim() || undefined;

    const tenant =
      (slug
        ? await prisma.tenant.findFirst({ where: { slug }, select: { name: true, settings: true } })
        : null) ??
      (primarySlug
        ? await prisma.tenant.findFirst({ where: { slug: primarySlug }, select: { name: true, settings: true } })
        : null);

    return { branding: brandingFromTenant(tenant, req) };
  });

  app.post("/login", async (req, reply) => {
    const parsed = LoginBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const user = await findByTypedEmail(parsed.data.email, (email) => prisma.user.findUnique({
      where: { email },
      include: { tenant: true, employeeProfile: { select: { status: true, employmentType: true } } },
    }));
    if (!user) return reply.code(401).send({ error: "Invalid credentials" });
    // Wage workers never sign in, whatever password the account may hold. Said like a wrong password.
    if (isNoSignIn(user)) return reply.code(401).send({ error: "Invalid credentials" });

    // ------------------------------------------------------------------
    // Federated login.
    //
    // An account mirrored from HRMS is governed by HRMS: it decides both the
    // password and whether the person may sign in at all. An account that has
    // no HRMS id is local and is unaffected by any of this -- which is what
    // keeps a tenant's own administrators reachable when HRMS is down.
    // ------------------------------------------------------------------
    let ok = false;
    let hrmsConfig: { isEnabled: boolean; baseUrl: string; apiKey: string } | null = null;
    try {
      hrmsConfig = await prisma.hrmsIntegration.findUnique({
        where: { tenantId: user.tenantId },
        select: {
          isEnabled: true,
          baseUrl: true,
          apiKey: true,
        },
      });
    } catch (err) {
      // If migration hasn't been applied yet, keep login working via local auth.
      if (!isHrmsTableMissingError(err)) throw err;
    }
    const hrmsGoverned = Boolean(user.hrmsEmployeeId) && Boolean(hrmsConfig?.isEnabled);

    if (hrmsGoverned) {
      // Checked before the password, deliberately.
      //
      // `validateHrmsLogin` performs a real login at the far end, so it
      // increments `failed_login_attempts` and can trip `locked_until` on the
      // employee's actual HRMS record. Probing with the credentials of somebody
      // who already may not sign in achieves nothing and risks locking them out
      // of HRMS itself.
      const restricted = effectiveAccessForUser(user) === "restricted";
      if (!isHrmsActive(user.hrmsStatus) && !restricted) {
        return reply.code(403).send({ error: "HRMS_INACTIVE", code: "HRMS_INACTIVE", message: "This account is not active in HRMS. Your HR team can restore it there." });
      }

      const result = !isHrmsActive(user.hrmsStatus)
        ? await validateHrmsRestrictedLogin(hrmsConfig!.baseUrl, hrmsConfig!.apiKey, parsed.data.email, parsed.data.password)
        : await validateHrmsLogin(hrmsConfig!.baseUrl, hrmsConfig!.apiKey, parsed.data.email, parsed.data.password);

      if (result.error) {
        // Said plainly rather than as "invalid credentials". Told their password
        // is wrong, somebody retries -- and every retry that does reach HRMS
        // counts against the lockout on their real employee record.
        //
        // There is deliberately no local fallback here. For an account created
        // by the sync the stored hash is an unmatchable random string, so the
        // fallback could never have worked; where a real local password does
        // survive -- an account adopted by email on the first sync -- honouring
        // it is the hole, because it keeps working after HRMS has deactivated
        // the person.
        return reply.code(503).send({
          error: "hrms_unavailable",
          message:
            "Sign-in is temporarily unavailable because the HR system could not be reached. Please try again shortly.",
        });
      }
      if (!isHrmsActive(user.hrmsStatus) && result.valid &&
          (!("caseId" in result) || result.caseId !== user.currentCaseId || result.employeeId !== user.hrmsEmployeeId)) {
        return reply.code(403).send({
          error: "restricted_case_mismatch",
          message: "The HR access block does not match this compliance case. Ask an administrator to reconcile the integration.",
        });
      }
      ok = result.valid;
    } else {
      ok = await bcrypt.compare(parsed.data.password, user.passwordHash);
    }
    if (!ok) return reply.code(401).send({ error: "Invalid credentials" });

    // Checked after the password, so this does not reveal who has left.
    if (hasLeftEmployment(user)) return reply.code(403).send(EMPLOYMENT_INACTIVE);

    // Subscription gate. Checked after the password so an unauthenticated caller
    // learns nothing about whether an organisation exists or is suspended.
    const entitlements = await getTenantEntitlements(user.tenantId);
    if (entitlements && (entitlements.status === "suspended" || entitlements.status === "expired")) {
      return reply.code(403).send({
        error: "TENANT_INACTIVE",
        code: "TENANT_INACTIVE",
        message: "Your organisation's subscription is inactive. Please contact your administrator.",
      });
    }

    const effectiveAccess = effectiveAccessForUser(user);
    const accessToken = app.jwt.sign(
      { sub: user.id, tenantId: user.tenantId, role: user.role, accessMode: effectiveAccess },
      { expiresIn: ACCESS_TTL },
    );

    const refreshSecret = randomBytes(48).toString("base64url");
    const family = randomBytes(16).toString("hex");
    const expiresAt = new Date(Date.now() + REFRESH_TTL_DAYS * 86_400_000);
    await prisma.refreshToken.create({
      data: {
        userId: user.id,
        tenantId: user.tenantId,
        tokenHash: hashToken(refreshSecret),
        family,
        expiresAt,
        userAgent: req.headers["user-agent"] ?? null,
        ipAddress: req.ip,
      },
    });
    setRefreshCookie(reply, refreshSecret);

    return {
      accessToken,
      refreshToken: refreshSecret,
      user: {
        id: user.id,
        name: user.name,
        designation: user.designation,
        departmentName: user.departmentName,
        roleDashboardEnabled: (user.tenant.settings as { features?: { roleDashboards?: boolean } } | null)?.features?.roleDashboards === true,
        email: user.email,
        role: user.role,
        tenantId: user.tenantId,
        tenantName: user.tenant.name,
        mobileDiagnostics: diagnosticsPolicy(user.tenant.settings, user.id),
        accessScopeRevision: `${user.tenant.accessScopeRevision}.${user.tenant.entitlementRevision ?? 0}:${JSON.stringify((user.tenant.settings as any)?.features ?? {})}`,
        // Sent here as well as on `/users/me` so a client is right from the
        // first screen. Mobile opens on a cached profile and revalidates in the
        // background, so a flag that only arrived with the profile would be a
        // launch behind on exactly the device most likely to be a synced user's.
        //
        // Note this is *not* `hrmsGoverned` from the sign-in gate above, which
        // also requires the integration to be enabled. See `lib/credentials.ts`:
        // a synced account has no local password whether the integration is on
        // or off, so the password rule must not consult `isEnabled`.
        canChangePassword: canChangePassword(user),
        effectiveAccess,
        complianceStatus: user.complianceStatus,
      },
    };
  });

  app.post("/refresh", async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const token = req.cookies.pr_rt ?? (body.refreshToken as string | undefined);
    if (!token) return reply.code(401).send({ error: "no_refresh_token" });

    const row = await prisma.refreshToken.findUnique({
      where: { tokenHash: hashToken(token) },
    });
    if (!row) return reply.code(401).send({ error: "invalid_refresh_token" });

    // Suspending a company revokes its sessions, so on a page reload the
    // renewal fails. Say why, so the sign-in page can explain it, instead of a
    // bare "expired". Checked before replay detection: a revoked token is
    // expected here, not a sign of theft.
    const company = await getTenantEntitlements(row.tenantId);
    if (company && (company.status === "suspended" || company.status === "expired")) {
      return reply.code(403).send({ error: "TENANT_INACTIVE", code: "TENANT_INACTIVE" });
    }

    // Replay detection: presenting an already-revoked token revokes the family.
    if (row.revokedAt) {
      await prisma.refreshToken.updateMany({
        where: { family: row.family, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      return reply.code(401).send({ error: "token_reused" });
    }
    if (row.expiresAt < new Date()) {
      return reply.code(401).send({ error: "expired" });
    }

    const user = await prisma.user.findUnique({ where: { id: row.userId }, include: { employeeProfile: { select: { status: true, employmentType: true } } } });
    if (!user) return reply.code(401).send({ error: "user_gone" });
    if (isNoSignIn(user)) {
      await prisma.refreshToken.updateMany({ where: { family: row.family, revokedAt: null }, data: { revokedAt: new Date() } });
      return reply.code(401).send({ error: "user_gone" });
    }
    if (hasLeftEmployment(user)) {
      await prisma.refreshToken.updateMany({ where: { family: row.family, revokedAt: null }, data: { revokedAt: new Date() } });
      return reply.code(403).send(EMPLOYMENT_INACTIVE);
    }

    const effectiveAccess = effectiveAccessForUser(user);
    if (effectiveAccess === "denied") {
      await prisma.refreshToken.updateMany({ where: { family: row.family, revokedAt: null }, data: { revokedAt: new Date() } });
      return reply.code(403).send({ error: "HRMS_INACTIVE", code: "HRMS_INACTIVE" });
    }

    const newSecret = randomBytes(48).toString("base64url");
    const expiresAt = new Date(Date.now() + REFRESH_TTL_DAYS * 86_400_000);
    const newRow = await prisma.refreshToken.create({
      data: {
        userId: user.id,
        tenantId: user.tenantId,
        tokenHash: hashToken(newSecret),
        family: row.family,
        expiresAt,
        userAgent: req.headers["user-agent"] ?? null,
        ipAddress: req.ip,
      },
    });
    await prisma.refreshToken.update({
      where: { id: row.id },
      data: { revokedAt: new Date(), replacedBy: newRow.id },
    });

    const accessToken = app.jwt.sign(
      { sub: user.id, tenantId: user.tenantId, role: user.role as Role, accessMode: effectiveAccess },
      { expiresIn: ACCESS_TTL },
    );
    setRefreshCookie(reply, newSecret);
    return { accessToken, refreshToken: newSecret, accessMode: effectiveAccess };
  });

  // -----------------------------------------------------------------------
  // Password reset flow — HMAC-signed token, 1-hour expiry.
  // Token format: <userId>.<expiryEpoch>.<hmac>
  // The HMAC covers "userId.expiryEpoch" using JWT_SECRET so the token is
  // self-contained — no DB row needed.
  // -----------------------------------------------------------------------
  const WEB_URL = process.env.WEB_URL ?? "http://localhost:3000";


  app.post("/forgot-password", async (req, reply) => {
    const parsed = z.object({ email: typedEmail }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const user = await findByTypedEmail(parsed.data.email, (email) => prisma.user.findUnique({
      where: { email },
      select: { id: true, name: true, email: true, hrmsEmployeeId: true },
    }));
    // Always return 200 to prevent email enumeration.
    if (!user) return { ok: true };

    // An HRMS-governed account gets no reset mail. `/reset-password` refuses it
    // anyway, so sending one only walks the person to a locked door: they wait
    // for the message, follow the link, type a new password and are told 409.
    // Silence is a poor answer too, but it is the honest one available here --
    // the same 200 as an unknown address, because saying "that account is
    // HRMS-managed" would confirm the address exists.
    if (!canChangePassword(user)) {
      req.log.info({ userId: user.id }, "password_reset_skipped_hrms_managed");
      return { ok: true };
    }

    const token = makeResetToken(user.id);
    const resetUrl = `${WEB_URL}/reset-password?token=${token}`;
    try {
      await EmailService.sendPasswordReset(user.email, user.name, resetUrl);
    } catch (err) {
      req.log.warn({ err }, "password reset email failed");
    }
    return { ok: true };
  });

  app.post("/reset-password", async (req, reply) => {
    const parsed = z
      .object({ token: z.string(), password: z.string().min(8).max(128) })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const verified = verifyResetToken(parsed.data.token);
    if (!verified) return reply.code(400).send({ error: "invalid_or_expired_token" });

    // Same rule as the change-password route, from the same predicate: an
    // HRMS-governed account has no local password, and minting one here would
    // quietly re-open the fallback that sign-in no longer honours. A valid reset
    // token is not enough -- whoever holds it would be creating a credential
    // HRMS knows nothing about.
    const target = await prisma.user.findUnique({
      where: { id: verified.userId },
      select: { hrmsEmployeeId: true },
    });
    if (!target || !canChangePassword(target)) {
      return reply.code(409).send(MANAGED_EXTERNALLY);
    }

    const hash = await bcrypt.hash(parsed.data.password, 12);
    await prisma.user.update({
      where: { id: verified.userId },
      data: { passwordHash: hash },
    });
    // Revoke all existing refresh tokens for the user (force re-login everywhere).
    await prisma.refreshToken.updateMany({
      where: { userId: verified.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { ok: true };
  });

  app.post("/logout", async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const token = req.cookies.pr_rt ?? (body.refreshToken as string | undefined);
    if (token) {
      const row = await prisma.refreshToken.findUnique({
        where: { tokenHash: hashToken(token) },
      });
      if (row && !row.revokedAt) {
        // Revoke the whole family so all sessions sharing it are killed.
        await prisma.refreshToken.updateMany({
          where: { family: row.family, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
    }
    // Attributes must match setRefreshCookie or the browser keeps the original.
    reply.clearCookie("pr_rt", {
      path: "/api/v1/auth",
      httpOnly: true,
      secure: isProduction,
      sameSite: refreshCookieSameSite(),
    });
    return { ok: true };
  });
};
