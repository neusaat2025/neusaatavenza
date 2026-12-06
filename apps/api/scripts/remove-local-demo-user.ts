import { PrismaClient } from "@prisma/client";

/**
 * Permanently remove one local-only demo account while preserving the tenant's
 * organisation. HRMS-managed identities are deliberately refused because the
 * next HRMS sync would recreate them.
 *
 * Preview:
 *   npm run data:remove-demo-user -- --tenant=mg --user=demo@example.com
 * Execute:
 *   npm run data:remove-demo-user -- --tenant=mg --user=demo@example.com --execute --confirm=demo@example.com
 */

const prisma = new PrismaClient();

function option(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length).trim() || undefined;
}

function usage(): void {
  console.log([
    "Remove one local-only demo user (dry-run unless --execute is supplied)",
    "",
    "Preview:",
    "  npm run data:remove-demo-user -- --tenant=<tenant-id-or-slug> --user=<user-id-or-email>",
    "",
    "Execute:",
    "  npm run data:remove-demo-user -- --tenant=<tenant-id-or-slug> --user=<user-id-or-email> --execute --confirm=<exact-email>",
  ].join("\n"));
}

async function main(): Promise<void> {
  if (process.argv.includes("--help")) {
    usage();
    return;
  }

  const tenantTarget = option("tenant");
  const userTarget = option("user")?.toLowerCase();
  if (!tenantTarget || !userTarget) {
    usage();
    throw new Error("Both --tenant and --user are required.");
  }

  const tenant = await prisma.tenant.findFirst({
    where: { OR: [{ id: tenantTarget }, { slug: tenantTarget }] },
    select: { id: true, slug: true, name: true },
  });
  if (!tenant) throw new Error(`Tenant not found: ${tenantTarget}`);

  const user = await prisma.user.findFirst({
    where: { tenantId: tenant.id, OR: [{ id: userTarget }, { email: { equals: userTarget, mode: "insensitive" } }] },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      managerId: true,
      hrmsEmployeeId: true,
      hrmsStatus: true,
    },
  });
  if (!user) throw new Error(`User not found in ${tenant.slug}: ${userTarget}`);

  const [directReports, headquartersLed, orgUnitsLed, assignments, payrollEnrollments, unlockReviews, policyReferences] = await Promise.all([
    prisma.user.count({ where: { tenantId: tenant.id, managerId: user.id } }),
    prisma.territory.count({ where: { tenantId: tenant.id, managerId: user.id } }),
    prisma.orgUnit.count({ where: { tenantId: tenant.id, headUserId: user.id } }),
    prisma.repTerritoryAssignment.count({ where: { tenantId: tenant.id, repId: user.id } }),
    prisma.hrmsPayrollEnrollment.count({ where: { tenantId: tenant.id, repId: user.id } }),
    prisma.unlockRequest.count({ where: { tenantId: tenant.id, reviewedBy: user.id } }),
    prisma.stockRequestPolicy.count({
      where: {
        tenantId: tenant.id,
        OR: [{ headId: user.id }, { centralId: user.id }, { fulfilmentOwnerId: user.id }],
      },
    }),
  ]);

  console.log(`Tenant: ${tenant.name} (${tenant.slug}, ${tenant.id})`);
  console.log(`User: ${user.name} <${user.email}> (${user.id}, ${user.role})`);
  console.table({ directReports, headquartersLed, orgUnitsLed, assignments, payrollEnrollments, unlockReviews, policyReferences });

  if (user.hrmsEmployeeId) {
    throw new Error(`Refused: this is an HRMS-managed user (${user.hrmsEmployeeId}, status ${user.hrmsStatus ?? "unknown"}). Inactivate/remove the employee in HRMS and sync instead.`);
  }
  if (policyReferences > 0) {
    throw new Error("Refused: this user is assigned in Stock Request policy. Replace that policy owner first.");
  }
  if (user.role === "super_admin") {
    const superAdmins = await prisma.user.count({ where: { tenantId: tenant.id, role: "super_admin" } });
    if (superAdmins <= 1) throw new Error("Refused: this is the tenant's last Super Admin.");
  }

  if (!process.argv.includes("--execute")) {
    console.log("DRY RUN ONLY. No data was changed.");
    console.log(`To execute, repeat with --execute --confirm=${user.email}`);
    return;
  }
  if (option("confirm")?.toLowerCase() !== user.email.toLowerCase()) {
    throw new Error(`Confirmation mismatch. Use --confirm=${user.email}`);
  }

  await prisma.$transaction(async (tx) => {
    // Keep the reporting chain intact: the removed manager's reports move one
    // level up. If the demo account had no manager they become unassigned.
    await tx.user.updateMany({
      where: { tenantId: tenant.id, managerId: user.id },
      data: { managerId: user.managerId },
    });
    await tx.territory.updateMany({
      where: { tenantId: tenant.id, managerId: user.id },
      data: {
        managerId: null,
        headAssignmentSource: "unresolved",
        headResolution: "Previous local demo head was removed",
      },
    });
    await tx.orgUnit.updateMany({
      where: { tenantId: tenant.id, headUserId: user.id },
      data: { headUserId: null },
    });
    await tx.unlockRequest.updateMany({
      where: { tenantId: tenant.id, reviewedBy: user.id },
      data: { reviewedBy: null },
    });
    await tx.hrmsPayrollEnrollment.deleteMany({ where: { tenantId: tenant.id, repId: user.id } });
    await tx.repTerritoryAssignment.deleteMany({ where: { tenantId: tenant.id, repId: user.id } });
    await tx.user.delete({ where: { id: user.id } });
  }, { maxWait: 10_000, timeout: 60_000 });

  console.log(`Removed local demo user ${user.email}.`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());

