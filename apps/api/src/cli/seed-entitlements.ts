/**
 * Seed the feature catalogue and the four default plans.
 *
 *   pnpm --filter api prisma:seed-entitlements
 *   node dist/cli/seed-entitlements.js        (production image; see scripts/ops/deploy.sh)
 *   pnpm --filter api prisma:seed-entitlements -- --assign=acme:pro --assign=globex:core
 *
 * Safe to re-run:
 *  - Features are code-owned, so they are always upserted from the catalogue.
 *  - Plans are owned by the platform super admin once they exist. A plan that
 *    already exists keeps its price, name and feature list; only a missing plan
 *    is created with its default features.
 *  - `--assign=<tenantSlug>:<planKey>` attaches a tenant to a plan and records a
 *    subscription history row. Without it no tenant is touched, so every existing
 *    tenant stays unrestricted.
 */
import { PrismaClient } from "@prisma/client";
import { seedCatalogue } from "../services/entitlements/seed.js";

const prisma = new PrismaClient();

async function main() {
  await seedCatalogue(prisma, console.log);

  const assigns = process.argv.filter((a) => a.startsWith("--assign=")).map((a) => a.slice("--assign=".length));
  for (const pair of assigns) {
    const [slug, planKey] = pair.split(":");
    if (!slug || !planKey) throw new Error(`Bad --assign value "${pair}", expected slug:planKey`);
    const [tenant, plan] = await Promise.all([
      prisma.tenant.findUnique({ where: { slug } }),
      prisma.plan.findUnique({ where: { key: planKey } }),
    ]);
    if (!tenant) throw new Error(`Tenant "${slug}" not found`);
    if (!plan) throw new Error(`Plan "${planKey}" not found`);
    await prisma.$transaction([
      prisma.tenant.update({
        where: { id: tenant.id },
        data: { planId: plan.id, planStartsAt: new Date(), entitlementRevision: { increment: 1 } },
      }),
      prisma.tenantSubscription.create({
        data: {
          tenantId: tenant.id,
          planId: plan.id,
          minBillableUsers: tenant.minBillableUsers,
          maxUsers: tenant.maxUsers,
          ratePerUser: tenant.ratePerUser,
          note: "Assigned by seed-entitlements",
        },
      }),
    ]);
    console.log(`tenant ${slug}: assigned to plan ${planKey}`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
