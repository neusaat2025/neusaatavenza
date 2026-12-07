/**
 * Build or rebuild the demo company (services/demo/build-demo-company.ts).
 *
 *   DEMO_PASSWORD=... node dist/cli/demo-company.js reset   (production image)
 *   DEMO_PASSWORD=... npx tsx src/cli/demo-company.ts reset (locally)
 *
 * The worker also does this every night when DEMO_COMPANY=1.
 */
import { prisma } from "../db.js";
import { demoPassword, resetDemoCompany } from "../services/demo/build-demo-company.js";

async function main() {
  const command = process.argv[2];
  if (command !== "reset") throw new Error("Usage: demo-company reset");
  const started = Date.now();
  await resetDemoCompany(prisma, demoPassword());
  console.log(`[demo] done in ${Math.round((Date.now() - started) / 1000)} s`);
}

main()
  .catch((err) => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1; })
  .finally(async () => {
    await prisma.$disconnect();
    // The payroll services open queue connections that would keep Node running.
    process.exit(process.exitCode ?? 0);
  });
