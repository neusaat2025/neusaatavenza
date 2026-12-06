import type { FastifyReply, FastifyRequest } from "fastify";
import { isCustodian } from "../services/inventory-custody.service.js";

/**
 * Default-deny boundary for the `employee` role (office staff).
 *
 * Field-force routes widen or narrow results with `role === "mr"`: an MR sees
 * their own rows and everyone else falls through to a wider view. An employee is
 * not an MR, so without this they would read the whole organisation's visits,
 * orders and expenses. Rather than change every such check, and every future
 * one, employees may reach only the routes listed here.
 *
 * Matching uses the route pattern Fastify resolved, not the raw URL, so encoding
 * or odd paths cannot slip past. To give employees a new screen, add its route
 * here and make that route scope itself to the signed-in person.
 *
 * Store staff may hold this role too; `warehouseGuard` is their boundary.
 */
const ALLOWED: RegExp[] = [
  /^\/auth\//,
  /^\/users\/(me|branding|session-config)(\/|$)/,
  /^\/rbac\/effective$/,
  /^\/notifications(\/|$)/,
  /^\/alerts(\/|$)/,
  /^\/hr-self(\/|$)/,
  /^\/hr-my-leave(\/|$)/,
  /^\/hr-my-attendance(\/|$)/,
  /^\/hr-my-overtime(\/|$)/,
  /^\/hr-my-payslips(\/|$)/,
  /^\/hr-my-tax(\/|$)/,
  /^\/hr-my-appraisal(\/|$)/,
  // Company-wide HR screens, for office staff given a custom HR role. Every
  // route here checks the module permission and `requireCompanyHr` or a
  // reporting-line scope, so without a role the answer is still 403.
  // Reactivation requests: the approver may be office staff; the service
  // answers only the named approver.
  /^\/hr-(employees|setup|leave|attendance|shifts|biometric|field-attendance|ctc-components|compensation|payroll|wage-register|tax|appraisals|recruitment|offers|onboarding|offboarding|licences|statutory|reactivations|reports|dashboard)(\/|$)/,
];

/** Company updates: read, and take part. Not write, upload or publish. */
const ANNOUNCEMENTS: Array<[methods: string[], pattern: RegExp]> = [
  [["GET", "HEAD"], /^\/announcements(\/|$)/],
  [["PATCH"], /^\/announcements\/(read-all|:[^/]+\/read)$/],
  [["PUT", "DELETE"], /^\/announcements\/:[^/]+\/like$/],
  [["POST"], /^\/announcements\/:[^/]+\/comments$/],
  [["PATCH", "DELETE"], /^\/announcements\/:[^/]+\/comments\/:[^/]+$/],
];

export function employeeRouteAllowed(pattern: string, method: string): boolean {
  return ALLOWED.some((p) => p.test(pattern)) || ANNOUNCEMENTS.some(([m, p]) => m.includes(method) && p.test(pattern));
}

export async function employeeGuard(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!(req.url ?? "").startsWith("/api/")) return;
  // Signing in, refreshing and resetting a password carry no useful identity.
  const pattern = (req.routeOptions?.url ?? "").replace(/^\/api\/v1/, "");
  if (pattern.startsWith("/auth/")) return;
  try {
    await req.jwtVerify();
  } catch {
    return; // the route's own guard answers 401
  }
  if (req.user?.role !== "employee" || employeeRouteAllowed(pattern, req.method)) return;
  if (await isCustodian(req.user)) return;
  return reply.code(403).send({
    error: "EMPLOYEE_SELF_SERVICE_ONLY",
    code: "EMPLOYEE_SELF_SERVICE_ONLY",
    message: "Your account has access to employee self-service only.",
  });
}
