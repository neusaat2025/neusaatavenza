import { prisma } from "../src/db.js";

async function main() {
  const email = process.argv[2] ?? "admin@apex.com";
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    console.error("User not found:", email);
    process.exit(2);
  }
  const hrms = await prisma.hrmsIntegration.findUnique({ where: { tenantId: user.tenantId } });
  console.log({ tenantId: user.tenantId, hrms });
}

main().catch((e) => {
  console.error(e);
  process.exit(3);
});
