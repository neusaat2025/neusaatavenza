import type { FastifyRequest, FastifyReply } from "fastify";
import { endpointModules } from "../routes/mobile.js";
import { getTenantEntitlements } from "../services/entitlements/entitlements.service.js";

/**
 * Plan and subscription gate. Runs for every method, unlike `rbacGuard`
 * (which only checks writes), because a feature that is not in the customer's
 * plan must be unreachable, not merely read-only.
 *
 * Two checks:
 *  1. The tenant's subscription must be live (not suspended or expired).
 *  2. The module behind the URL must be enabled for the tenant.
 *
 * Like the other guards it never produces the first error: with no valid token
 * it returns and lets the route's own guard answer 401. A tenant with no plan is
 * unrestricted, so deployments that predate plans are unchanged.
 */

/** Reachable even when the subscription is inactive or the module is off. */
const EXEMPT_PREFIXES = [
  "/api/v1/auth/",
  "/api/v1/platform/",
  "/api/v1/onboarding/",
  "/api/v1/files/",
  "/api/v1/webhooks/",
  "/api/v1/doctor-portal/",
  "/api/v1/users/me",
  "/api/v1/notifications/",
  "/api/v1/rbac/",
  "/api/v1/app-release",
];

/**
 * Route prefixes that belong to a gated feature but are not in `endpointModules`.
 *
 * Kept apart on purpose. `endpointModules` also feeds `rbacGuard` (write access
 * by role) and offline-sync replay, so adding a prefix there would change who may
 * write; this map only decides whether the tenant's plan includes the feature.
 */
export const ENTITLEMENT_EXTRA_MODULES: Record<string, string> = {
  clients: "doctors",
  "client-change-requests": "doctors",
  "client-address-options": "doctors",
  "dr-score": "doctors",
  "doctor-inventory": "samples",
  "sample-budget": "samples",
  "prescription-intent": "rcpa",
  principals: "products",
  planner: "routes",
  gamification: "leaderboard",
  // Call targets (visits, tier A, DCR), not the sales targets under /sales-targets.
  targets: "coverage",
  "travel-claims": "expenses",
  incentives: "targets",
  "payroll-integration": "payroll_status",
  "hr-employees": "hr_employees",
  "hr-setup": "hr_setup",
  "hr-self": "hr_self",
  "hr-leave": "hr_leave",
  "hr-my-leave": "hr_my_leave",
  "hr-attendance": "hr_attendance",
  "hr-my-attendance": "hr_my_attendance",
  "hr-shifts": "hr_shifts",
  "hr-my-overtime": "hr_my_overtime",
  "hr-my-payslips": "hr_my_payslips",
  "hr-biometric": "hr_biometric",
  "hr-field-attendance": "hr_field_attendance",
  // Uses a key, not a signed-in user, so `authenticateKey` checks the plan itself.
  "biometric-sync": "hr_biometric",
  "hr-ctc-components": "hr_ctc_components",
  "hr-compensation": "hr_compensation",
  "hr-payroll": "hr_payroll",
  "hr-wage-register": "hr_wage_register",
  "hr-tax": "hr_tax",
  "hr-my-tax": "hr_my_tax",
  "hr-appraisals": "hr_appraisals",
  "hr-my-appraisal": "hr_my_appraisal",
  "hr-recruitment": "hr_recruitment",
  "hr-offers": "hr_offers",
  "hr-onboarding": "hr_onboarding",
  "hr-offboarding": "hr_offboarding",
  "hr-licences": "hr_licences",
  "hr-statutory": "hr_statutory",
  "hr-roles": "hr_roles",
  "hr-reports": "hr_reports",
  "hr-dashboard": "hr_self",
  "hr-reactivations": "hr_employees",
};

/**
 * Registered prefixes that are deliberately never plan-gated: sign-in and
 * self-service, public or token-based entry points, platform plumbing, and
 * settings that exist in every plan. A new route prefix must be classified in
 * one of the three maps; `entitlement-coverage.test.ts` fails until it is.
 */
export const UNGATED_PREFIXES = [
  "alerts", "app-release", "auth", "careers", "doctor-portal", "files", "integrations", "mobile",
  "notifications", "onboarding", "platform", "rbac", "users", "webhook-config", "webhooks",
];

/**
 * Prefixes that `endpointModules` maps to a module but that the plan must never
 * block. A locked account can reach only `/account-integrity` (see
 * `accountLockGuard`), so gating it on the compliance feature would leave the
 * person locked out with no way to appeal, and nobody able to review the case.
 * The plan still decides whether new strikes are issued: see `StrikeEngine`.
 * The subscription check (suspended, expired) still applies.
 */
export const NEVER_PLAN_GATED = new Set(["account-integrity"]);

export function moduleForUrl(url: string): string | null {
  const path = url.split("?")[0] ?? "";
  if (!path.startsWith("/api/v1/")) return null;
  const head = path.slice("/api/v1/".length).split("/")[0];
  if (!head || NEVER_PLAN_GATED.has(head)) return null;
  return endpointModules[head] ?? ENTITLEMENT_EXTRA_MODULES[head] ?? null;
}

export async function entitlementGuard(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const url = req.url ?? "";
  if (!url.startsWith("/api/v1/") || EXEMPT_PREFIXES.some((p) => url.startsWith(p))) return;

  try {
    await req.jwtVerify();
  } catch {
    return;
  }
  const tenantId = req.user?.tenantId;
  if (!tenantId) return;

  const entitlements = await getTenantEntitlements(tenantId);
  if (!entitlements) return;

  // A Neusaat Support session may enter a paused company, to help it renew or export.
  if ((entitlements.status === "suspended" || entitlements.status === "expired") && !req.user?.support) {
    return reply.code(403).send({
      error: "TENANT_INACTIVE",
      code: "TENANT_INACTIVE",
      status: entitlements.status,
      message: "Your organisation's subscription is inactive. Please contact your administrator.",
    });
  }

  const module = moduleForUrl(url);
  if (module && entitlements.blockedModules.has(module)) {
    return reply.code(403).send({
      error: "FEATURE_NOT_ENABLED",
      code: "FEATURE_NOT_ENABLED",
      module,
      message: "This feature is not included in your plan. Please contact your administrator.",
    });
  }
}
