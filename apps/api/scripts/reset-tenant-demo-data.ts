import { Prisma, PrismaClient } from "@prisma/client";

/**
 * Remove one tenant's operational/demo data without touching its identity,
 * organisation, access-control, HRMS or application configuration.
 *
 * Dry-run (default):
 *   npm run data:reset-tenant -- --tenant=tenant-slug
 *
 * Execute (the confirmation must exactly match the resolved tenant id or slug):
 *   npm run data:reset-tenant -- --tenant=tenant-slug --execute --confirm=tenant-slug
 */

const prisma = new PrismaClient();

const RESET_MODELS = [
  "StockRequestMovement",
  "StockRequestEvent",
  "StockRequestMutation",
  "StockRequest",
  "ClientChangeEvent",
  "ClientChangeRequest",
  "ClientWriteReceipt",
  "DoctorCallCadence",
  "DoctorInventoryTxn",
  "DoctorInventoryBalance",
  "DoctorRelationshipScore",
  "DoctorPortalToken",
  "PrescriptionIntent",
  "RcpaEntry",
  "SamplePlan",
  "SampleStockTxn",
  "TerritorySampleStock",
  "SampleAllocation",
  "Sample",
  "DcrRevision",
  "Dcr",
  "ApprovedTourPlanRevision",
  "TourPlanDay",
  "TourPlan",
  "CoveragePlan",
  "FieldEvidenceGapCandidate",
  "TravelGapBridge",
  "FieldDayAlert",
  "FieldDaySegment",
  "FieldDaySession",
  "VisitIntegrity",
  "LocationTrail",
  "RepLocationStats",
  "SelfieVerification",
  "LivenessAttempt",
  "MobileLocation",
  "RepCurrentLocation",
  "DailyTrail",
  "Visit",
  "Route",
  "OrderOtpChallenge",
  "OrderAllocation",
  "OrderShipment",
  "OrderWorkflowEvent",
  "OrderMutation",
  "OrderShareEvent",
  "OrderPayment",
  "StockistCreditMovement",
  "SecondaryOrder",
  "Order",
  "InventoryBatchMovement",
  "InventoryException",
  "StockistInventory",
  "ChemistInventory",
  "ProductBatch",
  "SalesScheme",
  "Stockist",
  "Chemist",
  "Farm",
  "Doctor",
  "Product",
  "Principal",
  "Expense",
  "PayrollExpenseRevision",
  "VerifiedWorkday",
  "WorkdayAttendanceReview",
  "PayrollOutbox",
  "PayrollSettlementEvent",
  "PayrollNotificationEvent",
  "PayrollIntegrationIncident",
  "PayrollIntegrationEvent",
  "AnnouncementAttachment",
  "AnnouncementRead",
  "AnnouncementLike",
  "AnnouncementComment",
  "AnnouncementPublication",
  "Announcement",
  "Notification",
  "Alert",
  "LearningProgress",
  "QuizAttempt",
  "Question",
  "LearningContent",
  "Course",
  "EventRegistration",
  "EventTerritory",
  "CmeEvent",
  "DetailingSession",
  "DetailingAsset",
  "IncentivePayout",
  "IncentiveScheme",
  "SalesTarget",
  "TerritorySalesTarget",
  "ProductSalesTarget",
  "RepTarget",
  "Badge",
  "AiInsight",
  "ChurnPrediction",
  "VisitPrediction",
  "RepCoachingCard",
  "CoachKnowledgeCard",
  "Report",
  "WebhookDelivery",
  "ApprovalStep",
  "AuditLog",
  "MobileSyncChange",
] as const;

const CHILD_SCOPES = [
  { model: "RouteWaypoint", where: (tenantId: string) => ({ route: { tenantId } }) },
  { model: "OrderItem", where: (tenantId: string) => ({ order: { tenantId } }) },
  { model: "SecondaryOrderItem", where: (tenantId: string) => ({ order: { tenantId } }) },
  { model: "FieldDayStop", where: (tenantId: string) => ({ session: { tenantId } }) },
  { model: "FieldDayEvent", where: (tenantId: string) => ({ session: { tenantId } }) },
  { model: "FieldDayTrackingPoint", where: (tenantId: string) => ({ session: { tenantId } }) },
] as const;

type Delegate = {
  count(args: { where: Record<string, unknown> }): Promise<number>;
  deleteMany(args: { where: Record<string, unknown> }): Promise<{ count: number }>;
};

type DbClient = PrismaClient | Prisma.TransactionClient;

function delegate(client: DbClient, model: string): Delegate {
  const property = model.slice(0, 1).toLowerCase() + model.slice(1);
  const value = (client as unknown as Record<string, unknown>)[property];
  if (!value) throw new Error(`Prisma delegate is unavailable for ${model}. Run prisma:generate first.`);
  return value as Delegate;
}

function option(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length).trim() || undefined;
}

function deletionOrder(): string[] {
  const requested = new Set<string>(RESET_MODELS);
  const definitions = new Map(Prisma.dmmf.datamodel.models.map((model) => [model.name, model]));
  const outgoing = new Map<string, Set<string>>();
  const incoming = new Map<string, number>();

  for (const name of requested) {
    const model = definitions.get(name);
    if (!model) throw new Error(`Unknown Prisma model in reset list: ${name}`);
    if (!model.fields.some((field) => field.name === "tenantId")) {
      throw new Error(`${name} is not directly tenant-scoped and needs an explicit CHILD_SCOPES entry.`);
    }
    outgoing.set(name, new Set());
    incoming.set(name, 0);
  }

  // If A owns a foreign key to B, delete A before B. Cascading relations would
  // tolerate the opposite order, but this also handles Restrict relations.
  for (const name of requested) {
    const model = definitions.get(name)!;
    for (const field of model.fields) {
      const relationFields = field.relationFromFields ?? [];
      if (field.kind !== "object" || relationFields.length === 0 || field.type === name || !requested.has(field.type)) continue;
      const edges = outgoing.get(name)!;
      if (!edges.has(field.type)) {
        edges.add(field.type);
        incoming.set(field.type, (incoming.get(field.type) ?? 0) + 1);
      }
    }
  }

  const ready = [...requested].filter((name) => incoming.get(name) === 0).sort();
  const result: string[] = [];
  while (ready.length) {
    const name = ready.shift()!;
    result.push(name);
    for (const dependency of outgoing.get(name) ?? []) {
      const next = (incoming.get(dependency) ?? 0) - 1;
      incoming.set(dependency, next);
      if (next === 0) {
        ready.push(dependency);
        ready.sort();
      }
    }
  }

  if (result.length !== requested.size) {
    const cycle = [...requested].filter((name) => !result.includes(name));
    throw new Error(`Cannot derive a safe deletion order; relation cycle: ${cycle.join(", ")}`);
  }
  return result;
}

async function counts(tenantId: string, order: string[]): Promise<Array<{ model: string; count: number }>> {
  const rows: Array<{ model: string; count: number }> = [];
  for (const child of CHILD_SCOPES) {
    rows.push({ model: child.model, count: await delegate(prisma, child.model).count({ where: child.where(tenantId) }) });
  }
  for (const model of order) {
    rows.push({ model, count: await delegate(prisma, model).count({ where: { tenantId } }) });
  }
  return rows;
}

function usage(): void {
  console.log([
    "Tenant demo-data reset (dry-run unless --execute is supplied)",
    "",
    "List tenants:",
    "  npm run data:reset-tenant -- --list",
    "",
    "Preview:",
    "  npm run data:reset-tenant -- --tenant=<tenant-id-or-slug>",
    "",
    "Execute:",
    "  npm run data:reset-tenant -- --tenant=<tenant-id-or-slug> --execute --confirm=<resolved-id-or-slug>",
  ].join("\n"));
}

async function main(): Promise<void> {
  if (process.argv.includes("--help")) {
    usage();
    return;
  }
  if (process.argv.includes("--validate")) {
    const order = deletionOrder();
    console.log(`Reset definition is valid: ${order.length} tenant-scoped models and ${CHILD_SCOPES.length} scoped child models.`);
    return;
  }
  if (process.argv.includes("--list")) {
    console.table(await prisma.tenant.findMany({ orderBy: { name: "asc" }, select: { id: true, slug: true, name: true } }));
    return;
  }

  const target = option("tenant");
  if (!target) {
    usage();
    throw new Error("Missing required --tenant=<tenant-id-or-slug>.");
  }

  const tenant = await prisma.tenant.findFirst({
    where: { OR: [{ id: target }, { slug: target }] },
    select: { id: true, slug: true, name: true },
  });
  if (!tenant) throw new Error(`Tenant not found: ${target}`);

  const order = deletionOrder();
  const before = await counts(tenant.id, order);
  const affected = before.filter((row) => row.count > 0);
  const total = affected.reduce((sum, row) => sum + row.count, 0);

  console.log(`Tenant: ${tenant.name} (${tenant.slug}, ${tenant.id})`);
  console.table(affected);
  console.log(`Rows selected for deletion: ${total}`);
  console.log("Preserved: users, reporting hierarchy, Headquarters, org mappings, RBAC, HRMS/payroll configuration, app settings and login/device registrations.");

  if (!process.argv.includes("--execute")) {
    console.log("DRY RUN ONLY. No data was changed.");
    console.log(`To execute, repeat with --execute --confirm=${tenant.slug}`);
    return;
  }

  const confirmation = option("confirm");
  if (confirmation !== tenant.id && confirmation !== tenant.slug) {
    throw new Error(`Confirmation mismatch. Use --confirm=${tenant.slug} (or the exact tenant id).`);
  }

  const deleted = await prisma.$transaction(async (tx) => {
    let deletedRows = 0;
    for (const child of CHILD_SCOPES) {
      deletedRows += (await delegate(tx, child.model).deleteMany({ where: child.where(tenant.id) })).count;
    }
    for (const model of order) {
      deletedRows += (await delegate(tx, model).deleteMany({ where: { tenantId: tenant.id } })).count;
    }
    await tx.user.updateMany({ where: { tenantId: tenant.id }, data: { lastCheckInAt: null } });
    return deletedRows;
  }, { maxWait: 10_000, timeout: 180_000 });

  console.log(`Reset complete. Deleted ${deleted} rows from ${tenant.slug}.`);
  console.log("Have mobile users reopen or sign in again before entering new demo data; an unsent local offline queue can otherwise replay old actions.");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());

