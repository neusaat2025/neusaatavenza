import type { PrismaClient } from "@prisma/client";
import { FEATURES, PLANS, featureKeysForPlan } from "./catalogue.js";

/**
 * Seed the feature catalogue and the default plans.
 *
 *  - Features are code-owned, so they are always upserted from the catalogue.
 *  - Plans are owned by the platform super admin once they exist. A plan that
 *    already exists keeps its price, name and feature list; only a missing plan
 *    is created with its default features.
 */
export async function seedCatalogue(prisma: PrismaClient, log: (line: string) => void = () => {}) {
  for (const [index, f] of FEATURES.entries()) {
    const data = {
      name: f.name,
      product: f.product,
      group: f.group,
      description: f.description,
      modules: f.modules,
      dependsOn: f.dependsOn,
      mobile: f.mobile,
      sortOrder: index,
    };
    await prisma.feature.upsert({ where: { key: f.key }, create: { key: f.key, ...data }, update: data });
  }
  log(`features: ${FEATURES.length} upserted`);

  for (const p of PLANS) {
    const existing = await prisma.plan.findUnique({ where: { key: p.key }, select: { id: true } });
    if (existing) {
      log(`plan ${p.key}: exists, left unchanged`);
      continue;
    }
    const plan = await prisma.plan.create({
      data: { key: p.key, name: p.name, listPrice: p.listPrice, sortOrder: p.sortOrder },
    });
    const keys = featureKeysForPlan(p);
    await prisma.planFeature.createMany({ data: keys.map((featureKey) => ({ planId: plan.id, featureKey })) });
    log(`plan ${p.key}: created with ${keys.length} features`);
  }
}
