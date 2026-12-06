import type { FastifyRequest, FastifyReply } from "fastify";
import { accessAtLeast, permissionForUser } from "../routes/rbac.js";
import { endpointModules } from "../routes/mobile.js";

/**
 * Enforce the tenant RBAC matrix on write requests.
 *
 * The matrix is what admins edit in `/rbac`, but nothing enforced it: it was
 * read by two endpoints and never by a guard. Setting a module to `read` hid a
 * button on mobile and changed nothing else — web still rendered the control
 * and the API still accepted the write. The matrix was decoration, not access
 * control.
 *
 * Scope is deliberately conservative:
 *  - **writes only.** Reads keep their existing `requireRole` guards. A read
 *    that slips through is bounded by those; an unauthorised write is not.
 *  - **only when the module resolves.** An unmapped prefix falls through to
 *    whatever guard the route already had, so this can never be the sole
 *    reason a request fails.
 *  - **only for authenticated requests.** If `jwtVerify` fails we return and
 *    let the route's own guard produce the 401, so error shapes don't change.
 */

/** Prefixes that must stay reachable without a matrix check. */
const EXEMPT_PREFIXES = [
  "/api/v1/auth/",
  "/api/v1/files/",
  "/api/v1/webhooks/",
  "/api/v1/onboarding/",
  "/api/v1/doctor-portal/",
  // The public careers page: nobody is signed in.
  "/api/v1/careers/",
  // Self-service: a user editing their own profile/preferences/avatar, or
  // acting on their own notifications, is not exercising a module permission.
  "/api/v1/users/me",
  "/api/v1/notifications/",
  "/api/v1/account-integrity/",
  // The matrix editor itself is role-gated (admin/super_admin); gating it on
  // the matrix would let an admin lock themselves out irrecoverably.
  "/api/v1/rbac/",
  // Self-reported telemetry about the rep's own working day: starting a field
  // day, a GPS selfie, a location trail. `endpointModules` maps these to the
  // `live` module, but that module is the *manager's* Live Tracking view —
  // and `mr` holds `live: none` by default. Gating on it would 403 the entire
  // check-in and anti-fraud flow for every rep.
  "/api/v1/field-days",
  "/api/v1/selfie",
  "/api/v1/tracking",
];

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** First path segment after the /api/v1 prefix, e.g. "expenses". */
function moduleForUrl(url: string): string | null {
  const path = url.split("?")[0] ?? "";
  const rest = path.startsWith("/api/v1/") ? path.slice("/api/v1/".length) : null;
  if (!rest) return null;
  const head = rest.split("/")[0];
  if (!head) return null;
  return endpointModules[head] ?? null;
}

export async function rbacGuard(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!WRITE_METHODS.has(req.method)) return;

  const url = req.url ?? "";
  // Company Updates participation is self-service, not a Dashboard write.
  // These routes still authenticate and enforce tenant/audience, archive state
  // and comment ownership. Do not exempt authoring, uploads or publishing.
  const path = url.split('?')[0] ?? '';
  if ((req.method === 'PATCH' && /^\/api\/v1\/announcements\/(?:read-all|[^/]+\/read)$/.test(path)) ||
      ((req.method === 'PUT' || req.method === 'DELETE') && /^\/api\/v1\/announcements\/[^/]+\/like$/.test(path)) ||
      (req.method === 'POST' && /^\/api\/v1\/announcements\/[^/]+\/comments$/.test(path)) ||
      ((req.method === 'PATCH' || req.method === 'DELETE') && /^\/api\/v1\/announcements\/[^/]+\/comments\/[^/]+$/.test(path))) return;
  // Recording who received an e-detailing presentation is an intentional
  // Read-level participation capability. The route itself authenticates and
  // requires detailing:read; exempt only this exact endpoint from the generic
  // write floor so no other Detailing mutation is widened.
  if (req.method === "POST" && path === "/api/v1/detailing/session") return;
  // Completing the signed-in employee's approved non-field work record is a
  // self-service attendance action. Reps normally hold Daily Plan read access;
  // requiring write here rejects the exact outcome the plan asks them to
  // submit. The route itself authenticates, binds the session to req.user.sub,
  // validates the approved revision and applies device-integrity checks.
  if (
    req.method === "POST" &&
    /^\/api\/v1\/daily-plan\/\d{4}-\d{2}-\d{2}\/confirm-activity$/.test(path)
  ) return;
  // Applicability is a read-only quote for the current order basket. It uses
  // POST so product/quantity inputs can be sent in the body, but it does not
  // create or change a scheme. Scheme administration remains protected by the
  // normal schemes:write floor, while this exact endpoint performs its own
  // authentication, tenant and customer-scope checks.
  if (req.method === "POST" && path === "/api/v1/schemes/applicable") return;
  // The workflow route checks recorded assignment/store membership per action.
  if (/^\/api\/v1\/orders\/[^/]+\/actions\/[^/?]+(?:\?|$)/.test(url)) return;
  // Payment collection is a warehouse-custody capability, not an ordinary
  // Orders-module write. The dedicated routes recheck live custody (or Full
  // Orders access for tenant administrators), tenant ownership, order state
  // and idempotency. Applying the generic `orders: write` floor here rejects
  // legitimate store-department members before those stronger checks run.
  if (req.method === "POST" && /^\/api\/v1\/orders\/[^/]+\/(?:payment|payments\/apply-credit)$/.test(path)) return;
  // These decisions enforce exact shared-route assignment under a row lock.
  // Legacy expense decisions still require Full Expenses in the service.
  if (req.method === 'PATCH' && /^\/api\/v1\/expenses\/(?:bulk-approve|bulk-reject|[^/]+\/(?:approve|reject|request-information))$/.test(path)) return;
  if (req.method === 'POST' && /^\/api\/v1\/travel-claims\/[^/]+\/(?:quote|decision)$/.test(path)) return;
  if (EXEMPT_PREFIXES.some((p) => url.startsWith(p))) return;

  const module = moduleForUrl(url);
  if (!module) return;

  try {
    await req.jwtVerify();
  } catch {
    return; // let the route's own guard answer
  }
  if (!req.user?.tenantId || !req.user?.role) return;

  // Per-person, not per-role: a custody department raises inventory, samples,
  // batches, products and stock requests on top of the matrix. Everyone else
  // resolves exactly as before — see `permissionForUser`.
  const granted = await permissionForUser(req.user, module);
  if (!accessAtLeast(granted, "write")) {
    return reply.code(403).send({
      error: "Forbidden",
      message: `Your role does not have write access to ${module}.`,
      module,
      required: "write",
      granted,
    });
  }
}
