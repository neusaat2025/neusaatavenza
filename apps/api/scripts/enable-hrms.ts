import { prisma } from "../src/db.js";

async function main() {
  const email = process.argv[2] ?? "admin@apex.com";
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    console.error("User not found:", email);
    process.exit(2);
  }
  const tenantId = user.tenantId;
  const existing = await prisma.hrmsIntegration.findUnique({ where: { tenantId } });
  if (!existing) {
    console.error("No HRMS integration found for tenant", tenantId);
    process.exit(2);
  }
  await prisma.hrmsIntegration.update({ where: { tenantId }, data: { isEnabled: true } });
  console.log("Enabled HRMS integration for tenant", tenantId);
}

main().catch((e) => {
  console.error(e);
  process.exit(3);
});
