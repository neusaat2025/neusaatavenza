import type { FastifyRequest, FastifyReply } from "fastify";
import { isWarehouseUser } from "../services/inventory-custody.service.js";

/** Default deny, including reads, exports and internally replayed mobile mutations. */
export function warehousePathAllowed(path: string, method: string): boolean {
  const read = method === "GET" || method === "HEAD";
  if (/^\/(auth|notifications)(\/|$)/.test(path)) return true;
  if (/^\/announcements(\/|$)/.test(path)) {
    if (read) return true; // Audience, draft and private-media authorization remains in the routes.
    if (path === '/announcements/read-all') return method === 'PATCH';
    if (/^\/announcements\/[^/]+\/read$/.test(path)) return method === 'PATCH';
    if (/^\/announcements\/[^/]+\/like$/.test(path)) return method === 'PUT' || method === 'DELETE';
    if (/^\/announcements\/[^/]+\/comments$/.test(path)) return method === 'POST';
    if (/^\/announcements\/[^/]+\/comments\/[^/]+$/.test(path)) return method === 'PATCH' || method === 'DELETE';
    return false;
  }
  if (/^\/users\/(me|branding|session-config)(\/|$)/.test(path)) return true;
  if (/^\/(hr-self|hr-my-leave|hr-my-attendance|hr-my-overtime|hr-my-payslips|hr-my-tax|hr-my-appraisal|hr-dashboard)(\/|$)/.test(path)) return true; // Scoped to the signed-in person by the routes.
  if (path === "/rbac/effective" || path === "/rbac/modules") return read;
  if (path === "/territories/assignable" || path === "/account-integrity/me") return read;
  if (path === "/account-integrity/appeal") return method === "POST";
  if (/^\/dashboard\/warehouse(\/|$)/.test(path)) return read;
  if (/^\/reports(\/|$)/.test(path)) return true; // Report routes enforce warehouse_reports and warehouse-only definitions.
  if (/^\/(stock-requests|products|batches)(\/|$)/.test(path)) return true;
  if (/^\/orders\/workflow$/.test(path)) return read;
  if (path === "/orders/workflow/report") return read;
  if (/^\/orders\/[^/]+\/workflow$/.test(path)) return read;
  if (/^\/orders\/[^/]+\/actions\/[^/]+$/.test(path)) return method === "POST";
  // Payments have their own transactional endpoints rather than going through
  // the generic workflow action route. The order routes still recheck current
  // custody and tenant ownership before accepting either write.
  if (/^\/orders\/[^/]+\/payment$/.test(path)) return method === "POST";
  if (/^\/orders\/[^/]+\/payments\/apply-credit$/.test(path)) return method === "POST";
  if (/^\/inventory\/(company|expiry)(\/|$)/.test(path)) return true;
  if (/^\/samples\/(inventory|stock|ledger|transfer|return|adjust|bulk-adjust)(\/|$)/.test(path)) return true;
  if (/^\/mobile\/(sync|offline-batch|fcm-token|push-token|device|reminders)(\/|$)/.test(path)) return true;
  if (/^\/files(\/|$)/.test(path)) return true; // Existing owner/entity authorization still applies.
  return false;
}

export async function warehouseGuard(req: FastifyRequest, reply: FastifyReply) {
  const path = req.url.split("?")[0]?.replace(/^\/api\/v1/, "") ?? "";
  if (!req.url.startsWith("/api/v1/") || path.startsWith("/auth/")) return;
  try { await req.jwtVerify(); } catch { return; }
  if (!req.user?.tenantId || !await isWarehouseUser(req.user)) return;
  if (!warehousePathAllowed(path, req.method)) return reply.code(403).send({ error: "warehouse_workspace_only", message: "This feature is not part of your warehouse workspace." });
}
