import { prisma } from "../db.js";

/** The longest a disconnected device may continue to use tenant AI. */
export const AI_AUTHORIZATION_LEASE_MS = 15 * 60 * 1000;

export type AiPolicy = { enabled: boolean; policyVersion: number };

/**
 * Product-wide AI switch. Off (owner's decision, 2026-12-06): no company sees
 * or runs AI, whatever its own setting says. Set to true to offer AI again;
 * each company's "AI availability" setting then applies as before.
 */
export const AI_FEATURES_AVAILABLE = false;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

/** Missing settings deliberately mean disabled for all existing tenants. */
export function aiPolicyFromSettings(settings: unknown, available = AI_FEATURES_AVAILABLE): AiPolicy {
  const ai = object(object(settings).ai);
  const version = ai.policyVersion;
  return {
    enabled: available && ai.enabled === true,
    policyVersion: typeof version === "number" && Number.isSafeInteger(version) && version >= 0 ? version : 0,
  };
}

export async function getTenantAiPolicy(tenantId: string): Promise<AiPolicy> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } });
  return aiPolicyFromSettings(tenant?.settings);
}

export function mobileAiEntitlement(policy: AiPolicy, now = new Date()) {
  return {
    enabled: policy.enabled,
    policyVersion: policy.policyVersion,
    expiresAt: new Date(now.getTime() + AI_AUTHORIZATION_LEASE_MS).toISOString(),
  };
}

/** Server-side guard for every present and future AI endpoint or worker. */
export async function assertTenantAiEnabled(tenantId: string): Promise<AiPolicy> {
  const policy = await getTenantAiPolicy(tenantId);
  if (!policy.enabled) {
    const error = new Error("AI is disabled for this tenant") as Error & { code?: string };
    error.code = "AI_DISABLED";
    throw error;
  }
  return policy;
}
