import { randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { prisma } from "../../db.js";
import { SUPPORT_ACCOUNT_STATUS } from "../../lib/support-user.js";
import { recordPlatformAudit } from "./audit.js";
import { PlatformError } from "./tenants.service.js";

/**
 * A platform admin opens a company as "Neusaat Support" (owner's decision,
 * 2026-12-07): full company-owner access, recorded only in the platform audit
 * log. Changes made inside show "Neusaat Support" as the actor. The hidden user
 * never signs in with a password (lib/employment.ts isNoSignIn) and never shows
 * in the company's lists (lib/support-user.ts via db.ts).
 */
export const SUPPORT_SESSION_SECONDS = 60 * 60;
export const SUPPORT_USER_NAME = "Neusaat Support";

type Signer = (payload: object, options: { expiresIn: number }) => string;

export async function ensureSupportUser(tenantId: string) {
  const existing = await prisma.user.findFirst({ where: { tenantId, accountStatus: SUPPORT_ACCOUNT_STATUS }, select: { id: true, name: true } });
  if (existing) return existing;
  return prisma.user.create({
    data: {
      tenantId,
      email: `support-${tenantId}@support.avenza.invalid`,
      name: SUPPORT_USER_NAME,
      role: "super_admin",
      accountStatus: SUPPORT_ACCOUNT_STATUS,
      // No one knows this password; sign-in refuses the account anyway.
      passwordHash: await bcrypt.hash(randomBytes(32).toString("hex"), 10),
    },
    select: { id: true, name: true },
  });
}

export async function startSupportSession(sign: Signer, adminId: string, tenantId: string, meta: { ip?: string; userAgent?: string }) {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true, name: true } });
  if (!tenant) throw new PlatformError(404, "TENANT_NOT_FOUND", "Company not found.");
  const user = await ensureSupportUser(tenantId);
  const sessionId = randomUUID();
  const expiresAt = new Date(Date.now() + SUPPORT_SESSION_SECONDS * 1000);
  // A company token like a normal sign-in, with no refresh token: it simply ends after an hour.
  const accessToken = sign(
    { sub: user.id, tenantId, role: "super_admin", accessMode: "full", support: { adminId, sessionId } },
    { expiresIn: SUPPORT_SESSION_SECONDS },
  );
  await recordPlatformAudit(prisma, {
    adminId, tenantId, action: "support_session.start", entity: "tenant", entityId: tenantId,
    after: { sessionId, expiresAt: expiresAt.toISOString(), ip: meta.ip ?? null, userAgent: meta.userAgent ?? null },
  });
  return {
    sessionId,
    accessToken,
    expiresAt: expiresAt.toISOString(),
    tenant: { id: tenant.id, name: tenant.name },
    user: { id: user.id, name: user.name, email: null, role: "super_admin" as const, tenantId },
  };
}

/**
 * onResponse hook: every change made in a support session (any method but
 * GET/HEAD/OPTIONS) goes to the platform audit log, never the company's.
 */
export async function recordSupportRequest(
  req: { method: string; url: string; user?: { tenantId?: string; support?: { adminId: string; sessionId: string } }; log: { warn: (o: object, m: string) => void } },
  reply: { statusCode: number },
): Promise<void> {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
  const support = req.user?.support;
  if (!support || !req.user?.tenantId) return;
  try {
    await recordPlatformAudit(prisma, {
      adminId: support.adminId, tenantId: req.user.tenantId, action: "support_session.request", entity: "request", entityId: support.sessionId,
      after: { method: req.method, path: req.url.split("?")[0], status: reply.statusCode },
    });
  } catch (err) {
    req.log.warn({ err }, "support request could not be recorded");
  }
}
