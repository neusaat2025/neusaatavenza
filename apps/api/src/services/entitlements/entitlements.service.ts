/**
 * Per-tenant entitlements: plan + overrides + status, cached for a minute.
 *
 * Mirrors the matrix cache in routes/rbac.ts: reads are cheap because the data
 * changes only when the platform super admin saves something, and every such
 * save calls `invalidateEntitlements`.
 */
import { prisma } from "../../db.js";
import { zoneOf } from "../platform/renewal.js";
import {
  computeBlockedModules,
  computeEffectiveFeatures,
  effectiveStatus,
  type EffectiveStatus,
} from "./compute.js";

export interface TenantEntitlements {
  tenantId: string;
  status: EffectiveStatus;
  /** True when the tenant has a plan; false = legacy tenant, nothing is plan-gated. */
  restricted: boolean;
  planKey: string | null;
  planName: string | null;
  features: Set<string>;
  blockedModules: Set<string>;
  validUntil: Date | null;
  /** The company's time zone, in which its last paid day counts in full. */
  zone: string;
  maxUsers: number | null;
  /** Changes whenever a plan, seat or feature setting changes. */
  revision: number;
}

const TTL_MS = 60_000;
const cache = new Map<string, { value: TenantEntitlements; expires: number }>();

export function invalidateEntitlements(tenantId?: string): void {
  if (tenantId) cache.delete(tenantId);
  else cache.clear();
}

export async function getTenantEntitlements(tenantId: string, now = new Date()): Promise<TenantEntitlements | null> {
  const hit = cache.get(tenantId);
  if (hit && hit.expires > now.getTime()) return hit.value;

  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: {
      status: true,
      validUntil: true,
      settings: true,
      maxUsers: true,
      entitlementRevision: true,
      plan: { select: { key: true, name: true, features: { select: { featureKey: true } } } },
      tenantFeatures: { select: { featureKey: true, state: true, expiresAt: true } },
    },
  });
  if (!tenant) return null;

  const features = computeEffectiveFeatures({
    planFeatureKeys: tenant.plan ? (tenant.plan.features ?? []).map((f) => f.featureKey) : null,
    overrides: (tenant.tenantFeatures ?? []).map((o) => ({ featureKey: o.featureKey, state: o.state, expiresAt: o.expiresAt })),
    now,
  });

  const value: TenantEntitlements = {
    tenantId,
    status: effectiveStatus(tenant.status, tenant.validUntil, now, zoneOf(tenant.settings)),
    zone: zoneOf(tenant.settings),
    restricted: tenant.plan !== null,
    planKey: tenant.plan?.key ?? null,
    planName: tenant.plan?.name ?? null,
    features,
    blockedModules: computeBlockedModules(features),
    validUntil: tenant.validUntil,
    maxUsers: tenant.maxUsers,
    revision: tenant.entitlementRevision,
  };
  cache.set(tenantId, { value, expires: now.getTime() + TTL_MS });
  return value;
}

/** Worker- and route-friendly check: is this feature on for the tenant? */
export async function isFeatureEnabled(tenantId: string, featureKey: string): Promise<boolean> {
  const e = await getTenantEntitlements(tenantId);
  return !!e && e.status !== "suspended" && e.status !== "expired" && e.features.has(featureKey);
}

/**
 * Tenants a scheduled job should process: subscription live and, when a feature
 * is given, that feature on. One tenant failing to resolve never stops the rest.
 */
export async function tenantsForJob(featureKey?: string): Promise<Array<{ id: string }>> {
  const tenants = await prisma.tenant.findMany({ select: { id: true } });
  const out: Array<{ id: string }> = [];
  for (const t of tenants) {
    try {
      const e = await getTenantEntitlements(t.id);
      if (!e || e.status === "suspended" || e.status === "expired") continue;
      if (featureKey && !e.features.has(featureKey)) continue;
      out.push(t);
    } catch (err) {
      console.warn(`[entitlements] tenant ${t.id} skipped:`, (err as Error).message);
    }
  }
  return out;
}

/** Is an RBAC module reachable for the tenant? Ungated modules are always reachable. */
export async function isModuleEnabled(tenantId: string, module: string): Promise<boolean> {
  const e = await getTenantEntitlements(tenantId);
  return !e || !e.blockedModules.has(module);
}

export class SeatLimitError extends Error {
  constructor(public readonly maxUsers: number, public readonly used: number) {
    super(`Seat limit reached: ${used} of ${maxUsers} users are in use.`);
  }
}

/**
 * Throws `SeatLimitError` when adding `adding` active users would exceed the
 * tenant's `maxUsers`. `maxUsers = null` means unlimited. The minimum billable
 * users is a billing floor only and never blocks anything.
 */
export async function assertSeatAvailable(tenantId: string, adding = 1): Promise<void> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { maxUsers: true } });
  if (!tenant || tenant.maxUsers === null) return;
  const used = await prisma.user.count({ where: { tenantId, accountStatus: "ACTIVE" } });
  if (used + adding > tenant.maxUsers) throw new SeatLimitError(tenant.maxUsers, used);
}
