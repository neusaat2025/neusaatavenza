/**
 * Removes the files of a company that has already been deleted, when the
 * console reported leftovers (for example storage was unreachable).
 *
 *   npx tsx scripts/purge-company-files.ts <companyId> [userId ...]
 *
 * The company id and the user ids are in the platform audit log row
 * "tenant.delete". Safe to run more than once.
 */
import { prisma } from "../src/db.js";
import { purgeCompanyFiles } from "../src/services/platform/company-delete.service.js";

const [tenantId, ...userIds] = process.argv.slice(2);
if (!tenantId) {
  console.error("Usage: npx tsx scripts/purge-company-files.ts <companyId> [userId ...]");
  process.exit(2);
}
if (await prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true } })) {
  console.error("That company still exists; delete it from the platform console first.");
  process.exit(1);
}
const result = await purgeCompanyFiles(tenantId, userIds);
console.log(`removed ${result.files} files${result.leftovers.length ? `; still left: ${result.leftovers.join(", ")}` : ""}`);
await prisma.$disconnect();
process.exit(result.leftovers.length ? 1 : 0);
