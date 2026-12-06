import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { derivePrefix } from "../src/lib/slug.js";

const prisma = new PrismaClient();

async function main() {
  const tenantName = process.env.TENANT_NAME    ?? "PharmaRep";
  const tenantSlug = process.env.TENANT_SLUG    ?? "pharmarep";
  const adminEmail = process.env.SEED_ADMIN_EMAIL ?? "admin@pharmarep.local";
  const mgrEmail   = process.env.SEED_MGR_EMAIL   ?? "mgr@pharmarep.local";
  const mrEmail    = process.env.SEED_MR_EMAIL    ?? "mr@pharmarep.local";
  const password   = process.env.SEED_ADMIN_PASSWORD ?? "Admin@1234";

  const hash = await bcrypt.hash(password, 12);

  const tenant = await prisma.tenant.upsert({
    where:  { slug: tenantSlug },
    update: { name: tenantName },
    create: { name: tenantName, slug: tenantSlug, settings: { codePrefix: derivePrefix(tenantName) } },
  });

  await prisma.user.upsert({
    where:  { email: adminEmail },
    update: {},
    create: {
      tenantId:     tenant.id,
      email:        adminEmail,
      name:         "System Admin",
      passwordHash: hash,
      role:         "super_admin",
    },
  });

  await prisma.user.upsert({
    where:  { email: mgrEmail },
    update: {},
    create: {
      tenantId:     tenant.id,
      email:        mgrEmail,
      name:         "Manager",
      passwordHash: hash,
      role:         "manager",
    },
  });

  await prisma.user.upsert({
    where:  { email: mrEmail },
    update: {},
    create: {
      tenantId:     tenant.id,
      email:        mrEmail,
      name:         "MR User",
      passwordHash: hash,
      role:         "mr",
    },
  });

  const line = "─".repeat(48);
  console.log(`\n✓ Seed complete — tenant: ${tenantName} (${tenantSlug})\n`);
  console.log(line);
  console.log("  Email".padEnd(32) + "Role");
  console.log(line);
  console.log(`  ${adminEmail.padEnd(30)}super_admin`);
  console.log(`  ${mgrEmail.padEnd(30)}manager`);
  console.log(`  ${mrEmail.padEnd(30)}mr`);
  console.log(line);
  console.log(`  Password (all accounts): ${password}\n`);
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
