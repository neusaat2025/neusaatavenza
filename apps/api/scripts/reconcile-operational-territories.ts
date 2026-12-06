import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const commit = process.argv.includes("--commit");

async function main() {
  const users = await prisma.user.findMany({
    select: {
      id: true,
      tenantId: true,
      email: true,
      territoryId: true,
      territoryAssignments: {
        where: { isPrimary: true },
        orderBy: { createdAt: "asc" },
        select: { id: true, territoryId: true, tenantId: true },
      },
    },
  });

  const duplicate = users.filter((user) => user.territoryAssignments.length > 1);
  const crossTenant = users.flatMap((user) =>
    user.territoryAssignments
      .filter((assignment) => assignment.tenantId !== user.tenantId)
      .map((assignment) => ({ userId: user.id, assignmentId: assignment.id })),
  );
  const [unresolvedRcpaTerritories, unattributedRcpaEntries] = await Promise.all([
    prisma.rcpaEntry.count({ where: { territoryId: null } }),
    prisma.rcpaEntry.count({ where: { createdById: null } }),
  ]);
  console.log(JSON.stringify({
    mode: commit ? "commit" : "report-only",
    duplicatePrimaryUsers: duplicate.map((user) => ({
      userId: user.id,
      tenantId: user.tenantId,
      email: user.email,
      legacyTerritoryId: user.territoryId,
      primaryTerritoryIds: user.territoryAssignments.map((assignment) => assignment.territoryId),
    })),
    crossTenant,
    unresolvedRcpaTerritories,
    unattributedRcpaEntries,
  }, null, 2));

  if (!commit) return;
  if (crossTenant.length) throw new Error("Cross-tenant assignment rows require manual review before commit.");

  await prisma.$transaction(async (tx) => {
    for (const user of duplicate) {
      const preferred = user.territoryAssignments.find((row) => row.territoryId === user.territoryId)
        ?? user.territoryAssignments[0];
      await tx.repTerritoryAssignment.updateMany({
        where: { tenantId: user.tenantId, repId: user.id, isPrimary: true, id: { not: preferred.id } },
        data: { isPrimary: false },
      });
      await tx.user.update({ where: { id: user.id }, data: { territoryId: preferred.territoryId } });
    }
  });
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
