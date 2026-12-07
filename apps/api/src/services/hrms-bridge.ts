import { assertPublicUrl } from "../lib/public-url.js";
import { getTenantEntitlements } from "./entitlements/entitlements.service.js";

/**
 * The connection to another HR system (routes/integrations.ts). It can hand a
 * company's sign-in to that system, so it is an add-on the platform switches
 * on per company (feature integration.external_hrms, module hrms_bridge).
 * When off: no set-up, no sync and no federated sign-in for that company only.
 */
export async function externalHrmsAllowed(tenantId: string): Promise<boolean> {
  const entitlements = await getTenantEntitlements(tenantId);
  return !entitlements || !entitlements.blockedModules.has("hrms_bridge");
}

/**
 * Every call to an external HRMS: only public addresses (the URL is entered by
 * the company), and no redirects, which could lead into the server's network.
 */
export async function hrmsFetch(url: string, init: RequestInit): Promise<Response> {
  await assertPublicUrl(url, { allowHttp: true });
  return fetch(url, { ...init, redirect: "error" });
}
