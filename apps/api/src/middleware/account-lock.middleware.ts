import type { FastifyRequest, FastifyReply } from "fastify";
import { prisma } from "../db.js";
import { EMPLOYMENT_INACTIVE, hasLeftEmployment } from "../lib/employment.js";
import { effectiveAccessForUser } from "../services/account-access.service.js";

const PUBLIC_PREFIXES = ["/api/v1/auth/", "/api/v1/health", "/api/v1/files/", "/api/v1/careers/"];
const RESTRICTED_PREFIXES = [
  "/api/v1/account-integrity/",
  "/api/v1/notifications",
  "/api/v1/users/me",
  "/api/v1/mobile/fcm-token",
  "/api/v1/mobile/push-token",
];

export function restrictedPathAllowed(url: string): boolean {
  const path = (url || "").split("?")[0] ?? "";
  return RESTRICTED_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix));
}

/** Database-backed access boundary. Global hooks run before route auth, so this
 * guard verifies the JWT instead of assuming req.user is already populated. */
export async function accountLockGuard(req: FastifyRequest, reply: FastifyReply) {
  const path = (req.url ?? "").split("?")[0] ?? "";
  if (PUBLIC_PREFIXES.some((prefix) => path.startsWith(prefix))) return;
  try {
    await req.jwtVerify();
  } catch {
    return; // let the route's own authentication return its normal 401
  }
  if (!req.user?.sub) return;

  const user = await prisma.user.findFirst({
    where: { id: req.user.sub, tenantId: req.user.tenantId },
    select: {
      accountStatus: true,
      complianceStatus: true,
      currentCaseId: true,
      lockedAt: true,
      hrmsEmployeeId: true,
      hrmsStatus: true,
      employeeProfile: { select: { status: true } },
    },
  });
  if (!user) return reply.code(401).send({ error: "user_gone" });
  // Takes effect on the next request, not when the access token expires.
  if (hasLeftEmployment(user)) return reply.code(403).send(EMPLOYMENT_INACTIVE);

  const access = effectiveAccessForUser(user);
  if (access === "full") return;
  if (access === "restricted" && restrictedPathAllowed(path)) return;
  if (access === "denied") {
    return reply.code(403).send({
      error: "HRMS_INACTIVE",
      code: "HRMS_INACTIVE",
      message: "This account is not active in HRMS.",
    });
  }
  return reply.code(423).send({
    error: "COMPLIANCE_RESTRICTED",
    code: "COMPLIANCE_RESTRICTED",
    message: "Your access is restricted while this compliance case is resolved.",
    caseId: user.currentCaseId,
    lockedAt: user.lockedAt,
    complianceStatus: user.complianceStatus,
  });
}
