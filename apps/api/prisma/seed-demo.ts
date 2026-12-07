/**
 * Field-sales demo data for an existing local company (run AFTER seed.ts).
 * The data itself lives in src/services/demo/demo-sfa.ts, which the production
 * demo company also uses.
 *
 *   TENANT_SLUG=pharmarep tsx prisma/seed-demo.ts
 */
import { PrismaClient } from "@prisma/client";
import { seedDemoSfa } from "../src/services/demo/demo-sfa.js";

const prisma = new PrismaClient();

async function main() {
  const tenantSlug = process.env.TENANT_SLUG ?? "pharmarep";
  const tenant = await prisma.tenant.findUnique({ where: { slug: tenantSlug } });
  if (!tenant) throw new Error(`Tenant "${tenantSlug}" not found — run seed.ts first.`);
  await seedDemoSfa(prisma, tenant.id, {
    password: process.env.SEED_ADMIN_PASSWORD ?? "Admin@1234",
    manager: { email: process.env.SEED_MGR_EMAIL ?? "mgr@pharmarep.local", name: "Demo Manager" },
    // The first three carry the strike and access-review examples, as before.
    reps: [
      { email: "demo.mr1@demo.local", name: "Ravi Kumar" },
      { email: "demo.mr2@demo.local", name: "Priya Nair" },
      { email: "demo.mr3@demo.local", name: "Amit Singh" },
      { email: process.env.SEED_MR_EMAIL ?? "mr@pharmarep.local", name: "Demo MR" },
    ],
  });
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
