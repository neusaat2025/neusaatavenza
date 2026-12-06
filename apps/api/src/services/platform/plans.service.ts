import type { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import { prisma } from "../../db.js";
import { FEATURES, FEATURE_KEYS } from "../entitlements/catalogue.js";
import { dependencyProblems } from "../entitlements/compute.js";
import { invalidateEntitlements } from "../entitlements/entitlements.service.js";
import { recordPlatformAudit } from "./audit.js";
import { PlatformError } from "./tenants.service.js";

type Tx = Prisma.TransactionClient;

export async function listPlans() {
  const plans = await prisma.plan.findMany({
    orderBy: { sortOrder: "asc" },
    include: { features: { select: { featureKey: true } }, _count: { select: { tenants: true } } },
  });
  return plans.map((p) => ({
    id: p.id,
    key: p.key,
    name: p.name,
    listPrice: Number(p.listPrice),
    isActive: p.isActive,
    sortOrder: p.sortOrder,
    featureKeys: p.features.map((f) => f.featureKey),
    tenantCount: p._count.tenants,
  }));
}

/** Catalogue with the number of tenants that currently have each feature on. */
export async function listFeatureCatalogue() {
  const tenants = await prisma.tenant.findMany({
    select: {
      plan: { select: { features: { select: { featureKey: true } } } },
      tenantFeatures: { select: { featureKey: true, state: true, expiresAt: true } },
    },
  });
  const now = Date.now();
  const counts = new Map<string, number>();
  for (const t of tenants) {
    const on = new Set<string>(t.plan ? t.plan.features.map((f) => f.featureKey) : FEATURE_KEYS);
    for (const o of t.tenantFeatures) {
      if (o.expiresAt && o.expiresAt.getTime() <= now) continue;
      if (o.state === "on") on.add(o.featureKey);
      else on.delete(o.featureKey);
    }
    for (const k of on) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return FEATURES.map((f) => ({ ...f, wired: f.modules.length > 0, tenantCount: counts.get(f.key) ?? 0 }));
}

async function bumpTenantsOnPlan(tx: Tx, planId: string): Promise<void> {
  await tx.tenant.updateMany({ where: { planId }, data: { entitlementRevision: { increment: 1 } } });
}

function checkFeatureKeys(featureKeys: string[]): void {
  const unknown = featureKeys.filter((k) => !FEATURE_KEYS.includes(k));
  if (unknown.length) throw new PlatformError(400, "UNKNOWN_FEATURE", `Unknown features: ${unknown.join(", ")}`);
}

export async function createPlan(
  adminId: string,
  input: { key: string; name: string; listPrice: number; featureKeys: string[]; cloneFromKey?: string },
) {
  if (await prisma.plan.findUnique({ where: { key: input.key }, select: { id: true } })) {
    throw new PlatformError(409, "PLAN_KEY_IN_USE", "That plan key is taken.");
  }
  let featureKeys = input.featureKeys;
  if (input.cloneFromKey) {
    const src = await prisma.plan.findUnique({ where: { key: input.cloneFromKey }, include: { features: true } });
    if (!src) throw new PlatformError(404, "PLAN_NOT_FOUND", "Plan to clone not found.");
    featureKeys = src.features.map((f) => f.featureKey);
  }
  checkFeatureKeys(featureKeys);
  const max = await prisma.plan.aggregate({ _max: { sortOrder: true } });
  const plan = await prisma.$transaction(async (tx) => {
    const created = await tx.plan.create({
      data: { key: input.key, name: input.name, listPrice: input.listPrice, sortOrder: (max._max.sortOrder ?? 0) + 1 },
    });
    if (featureKeys.length) {
      await tx.planFeature.createMany({ data: featureKeys.map((featureKey) => ({ planId: created.id, featureKey })) });
    }
    await recordPlatformAudit(tx, {
      adminId,
      action: "plan_created",
      entity: "plan",
      entityId: created.id,
      after: { key: input.key, name: input.name, listPrice: input.listPrice, features: featureKeys.length },
    });
    return created;
  });
  return { id: plan.id };
}

export async function updatePlan(
  adminId: string,
  planId: string,
  input: { name?: string; listPrice?: number; isActive?: boolean },
) {
  const before = await prisma.plan.findUnique({ where: { id: planId } });
  if (!before) throw new PlatformError(404, "PLAN_NOT_FOUND", "Plan not found.");
  await prisma.$transaction(async (tx) => {
    const updated = await tx.plan.update({ where: { id: planId }, data: input });
    await recordPlatformAudit(tx, {
      adminId,
      action: "plan_updated",
      entity: "plan",
      entityId: planId,
      before: { name: before.name, listPrice: Number(before.listPrice), isActive: before.isActive },
      after: { name: updated.name, listPrice: Number(updated.listPrice), isActive: updated.isActive },
    });
  });
}

/**
 * Replace a plan feature list. A set that breaks dependencies (payroll without
 * employees, say) is refused unless the caller acknowledges the problems.
 */
export async function setPlanFeatures(adminId: string, planId: string, featureKeys: string[], acknowledge = false) {
  checkFeatureKeys(featureKeys);
  const plan = await prisma.plan.findUnique({ where: { id: planId }, include: { features: true } });
  if (!plan) throw new PlatformError(404, "PLAN_NOT_FOUND", "Plan not found.");
  const problems = dependencyProblems(new Set(featureKeys));
  if (problems.length && !acknowledge) {
    throw new PlatformError(400, "DEPENDENCY_PROBLEMS", "Some features need others that are not in this plan.", { problems });
  }
  const before = plan.features.map((f) => f.featureKey);
  await prisma.$transaction(async (tx) => {
    await tx.planFeature.deleteMany({ where: { planId } });
    if (featureKeys.length) {
      await tx.planFeature.createMany({ data: featureKeys.map((featureKey) => ({ planId, featureKey })) });
    }
    await bumpTenantsOnPlan(tx, planId);
    await recordPlatformAudit(tx, {
      adminId,
      action: "plan_features_changed",
      entity: "plan",
      entityId: planId,
      before: { count: before.length },
      after: {
        count: featureKeys.length,
        added: featureKeys.filter((k) => !before.includes(k)),
        removed: before.filter((k) => !featureKeys.includes(k)),
      },
    });
  });
  invalidateEntitlements();
  return { problems };
}

/* -------------------------------------------------------------------------- */
/*  Platform admins                                                           */
/* -------------------------------------------------------------------------- */

export async function listAdmins() {
  return prisma.platformAdmin.findMany({
    orderBy: { createdAt: "asc" },
    select: { id: true, email: true, name: true, isActive: true, lastLoginAt: true, createdAt: true },
  });
}

export async function createAdmin(actorId: string, input: { email: string; name: string; password: string }) {
  const email = input.email.trim().toLowerCase();
  if (await prisma.platformAdmin.findUnique({ where: { email }, select: { id: true } })) {
    throw new PlatformError(409, "EMAIL_IN_USE", "A platform admin with that email already exists.");
  }
  const admin = await prisma.platformAdmin.create({
    data: { email, name: input.name, passwordHash: await bcrypt.hash(input.password, 12) },
    select: { id: true, email: true, name: true },
  });
  await recordPlatformAudit(prisma, {
    adminId: actorId,
    action: "admin_created",
    entity: "platform_admin",
    entityId: admin.id,
    after: { email },
  });
  return admin;
}

export async function updateAdmin(
  actorId: string,
  id: string,
  input: { name?: string; isActive?: boolean; password?: string },
) {
  const target = await prisma.platformAdmin.findUnique({ where: { id } });
  if (!target) throw new PlatformError(404, "ADMIN_NOT_FOUND", "Platform admin not found.");
  if (input.isActive === false) {
    if (id === actorId) throw new PlatformError(409, "CANNOT_DISABLE_SELF", "You cannot disable your own account.");
    const others = await prisma.platformAdmin.count({ where: { isActive: true, id: { not: id } } });
    if (target.isActive && others === 0) {
      throw new PlatformError(409, "LAST_ADMIN", "At least one platform admin must stay active.");
    }
  }
  await prisma.platformAdmin.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      ...(input.password ? { passwordHash: await bcrypt.hash(input.password, 12) } : {}),
    },
  });
  await recordPlatformAudit(prisma, {
    adminId: actorId,
    action: "admin_updated",
    entity: "platform_admin",
    entityId: id,
    after: { isActive: input.isActive, passwordReset: !!input.password, name: input.name },
  });
}
