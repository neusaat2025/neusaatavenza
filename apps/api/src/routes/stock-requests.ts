import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { UNIT_SELECT, unitMetadata } from '../services/product-units.js';
import { writableTerritoryIds, visibleRepIds } from "../lib/access-control.js";
import { accessAtLeast, permissionForUser } from "./rbac.js";
import { custodyDepartmentIds, custodianIds, describeCustodyDepartments } from "../services/inventory-custody.service.js";
import { fetchHrmsOrgOptions } from "./integrations.js";
import { act, actionSchema, actorFor, asJson, createRequest, detail, draftSchema, eligible, fail, resolveRoute, scopeWhere, transaction } from "../services/stock-requests.service.js";
import { InventoryControlError, usableExpiryFloor } from "../services/inventory-batches.service.js";

const createRequestSchema = draftSchema.extend({
  mutationId: z.string().min(8).max(150),
  submit: z.boolean().default(false),
});

function validationError(error: z.ZodError) {
  const flattened = error.flatten();
  const fieldErrors = Object.fromEntries(
    Object.entries(flattened.fieldErrors)
      .filter((entry): entry is [string, string[]] => Array.isArray(entry[1]) && entry[1].length > 0)
      .map(([field, messages]) => [field, messages[0]]),
  );
  return {
    error: "validation_error",
    message: error.issues[0]?.message ?? "Check the highlighted fields.",
    fieldErrors,
    details: flattened,
  };
}

export const stockRequestRoutes: FastifyPluginAsync = async app => {
  app.addHook("preHandler", app.authenticate);
  app.get("/options", async req => {
    const actor = await actorFor(prisma, req.user);
    const territories = actor.custodian ? null : await writableTerritoryIds(actor);
    const reps = await visibleRepIds(actor, { includeSelf: true });
    const [products, principals, destinations, users, policies] = await Promise.all([
      prisma.product.findMany({ where: { tenantId: actor.tenantId }, select: { id: true, name: true, category: true, packSize: true, stock: true, ...UNIT_SELECT }, orderBy: { name: "asc" } }).then(rows => rows.map(product => ({ ...product, ...unitMetadata(product) }))),
      prisma.principal.findMany({ where: { tenantId: actor.tenantId }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
      prisma.territory.findMany({ where: { tenantId: actor.tenantId, ...(territories !== null ? { id: { in: territories } } : {}) }, select: { id: true, name: true, managerId: true }, orderBy: { name: "asc" } }),
      prisma.user.findMany({ where: { tenantId: actor.tenantId, accountStatus: "ACTIVE", ...(actor.admin ? {} : { id: { in: reps ?? [actor.sub] } }) }, select: { id: true, name: true, role: true }, orderBy: { name: "asc" } }),
      actor.admin ? prisma.stockRequestPolicy.findMany({ where: { tenantId: actor.tenantId } }) : [],
    ]);
    const purposes: string[] = [];
    if (accessAtLeast(await permissionForUser(actor, "samples"), "read")) purposes.push("sample");
    if (accessAtLeast(await permissionForUser(actor, "inventory"), "read")) purposes.push("company");
    const departmentIds = await custodyDepartmentIds(actor.tenantId);
    // The live HRMS count explains unsynchronised selections, but never grants
    // stock authority. Only ACTIVE local users may authenticate and fulfil.
    const [members, integration] = await Promise.all([
      prisma.user.findMany({ where: { tenantId: actor.tenantId, departmentId: { in: departmentIds } }, select: { departmentId: true, departmentName: true, accountStatus: true, hrmsEmployeeId: true } }),
      actor.admin && departmentIds.length ? prisma.hrmsIntegration.findUnique({ where: { tenantId: actor.tenantId }, select: { baseUrl: true, apiKey: true, lastSyncAt: true, lastSyncStatus: true, lastSyncError: true } }) : null,
    ]);
    const liveDepartments = integration
      ? await fetchHrmsOrgOptions(integration.baseUrl, integration.apiKey, "departments")
      : { options: [], error: undefined };
    const chosen = await prisma.user.groupBy({ by: ["accountStatus"], where: { tenantId: actor.tenantId, isWarehouseStaff: true }, _count: { _all: true } });
    const chosenActive = chosen.find(row => row.accountStatus === "ACTIVE")?._count._all ?? 0;
    const chosenTotal = chosen.reduce((sum, row) => sum + row._count._all, 0);
    const fulfilmentDepartments = [
      // People the admin picked, in the same shape, so existing screens show them.
      ...(chosenTotal ? [{ id: "warehouse-staff", name: "Warehouse staff", activeMembers: chosenActive, syncedMembers: 0, inactiveMembers: chosenTotal - chosenActive, hrmsActiveEmployees: null, syncRequired: false }] : []),
      ...describeCustodyDepartments(departmentIds, members, liveDepartments.options),
    ];
    return { products, principals, territories: destinations, users, policies, purposes, fulfilmentDepartments, fulfilmentDepartmentStatus: { lastSyncAt: integration?.lastSyncAt ?? null, lastSyncStatus: integration?.lastSyncStatus ?? null, lastSyncError: integration?.lastSyncError ?? null, hrmsAvailable: !liveDepartments.error }, canManageProducts: actor.custodian || (actor.admin && await permissionForUser(actor, "products") === "full"), canWrite: actor.custodian || accessAtLeast(await permissionForUser(actor, "stock_requests"), "write"), canConfigure: actor.admin, canFulfil: actor.custodian, currentUserId: actor.sub };
  });
  app.post("/preview", async req => {
    const actor = await actorFor(prisma, req.user);
    const input = z.object({ purpose: z.enum(["sample", "company"]), territoryId: z.string().nullable().default(null), requestedForUserId: z.string().optional() }).parse(req.body);
    const visible = actor.custodian ? null : await writableTerritoryIds(actor);
    if (input.territoryId && visible !== null && !visible.includes(input.territoryId)) fail(403, "Headquarter is outside your scope.");
    const route = await resolveRoute(prisma, actor, { ...input, requestedForUserId: input.requestedForUserId ?? actor.sub });
    const ids = route.route as string[];
    const users = await prisma.user.findMany({ where: { tenantId: actor.tenantId, id: { in: ids } }, select: { id: true, name: true } });
    return { ...route, people: ids.map(id => ({ id, name: users.find(u => u.id === id)?.name ?? "Unavailable" })) };
  });
  app.put("/policy", async req => {
    const actor = await actorFor(prisma, req.user);
    if (!actor.admin) fail(403, "Only an authorised administrator can configure routing.");
    const input = z.object({ purpose: z.enum(["sample", "company"]), territoryId: z.string().nullable().default(null), headId: z.string().nullable().default(null), centralId: z.string(), enabled: z.boolean(), version: z.number().int().min(0), comment: z.string().trim().min(2).max(1000) }).parse(req.body);
    return transaction(async db => {
      if (input.purpose === "sample" && !input.territoryId) fail(400, "A sample route requires a Headquarter.");
      const t = input.territoryId ? await db.territory.findFirst({ where: { tenantId: actor.tenantId, id: input.territoryId } }) : null;
      if (input.territoryId && !t) fail(400, "Unknown Headquarter.");
      const headId = input.headId ?? t?.managerId ?? null;
      if (input.enabled && input.territoryId && !await eligible(db, actor.tenantId, headId)) fail(400, "Choose an active territory head.");
      if (!await eligible(db, actor.tenantId, input.centralId)) fail(400, "Choose an active tenant user as final approver.");
      const scopeKey = `${input.purpose}:${input.territoryId ?? "company"}`;
      const previous = await db.stockRequestPolicy.findUnique({ where: { tenantId_scopeKey: { tenantId: actor.tenantId, scopeKey } } });
      if ((previous?.version ?? 0) !== input.version) fail(409, "Routing changed. Reload before saving.");
      const data = { headId, centralId: input.centralId, enabled: input.enabled };
      const p = await db.stockRequestPolicy.upsert({ where: { tenantId_scopeKey: { tenantId: actor.tenantId, scopeKey } }, create: { tenantId: actor.tenantId, scopeKey, ...data }, update: { ...data, version: { increment: 1 } } });
      await db.approvalStep.create({ data: { tenantId: actor.tenantId, entityType: "stock_request_policy", entityId: p.id, action: "configured", actorId: actor.sub, comment: JSON.stringify({ text: input.comment, before: previous, after: p }) } });
      return p;
    });
  });
  app.get("/batches", async req => {
    const actor = await actorFor(prisma, req.user);
    if (!actor.inventory && !actor.custodian) fail(403, "Inventory fulfilment permission is required.");
    const q = z.object({ productId: z.string(), purpose: z.enum(["sample", "company"]).default("company") }).parse(req.query);
    const floor = await prisma.$transaction(db => usableExpiryFloor(db, actor.tenantId));
    const items = await prisma.productBatch.findMany({ where: { tenantId: actor.tenantId, productId: q.productId, stockClass: q.purpose === "sample" ? "free_sample" : "saleable", status: "active", expiryDate: { gte: floor }, availableQty: { gt: 0 } }, select: { id: true, batchNo: true, expiryDate: true, firstReceivedAt: true, availableQty: true }, orderBy: [{ expiryDate: "asc" }, { firstReceivedAt: "asc" }, { batchNo: "asc" }] });
    return { items: items.map((item, index) => ({ ...item, fefoPosition: index + 1, recommended: index === 0 })) };
  });
  app.get("/", async req => {
    const actor = await actorFor(prisma, req.user);
    const q = z.object({ view: z.enum(["mine", "assigned", "fulfilment", "catalogue", "history", "resolution"]).default("mine"), purpose: z.enum(["sample", "company"]).optional(), status: z.string().optional(), territoryId: z.string().optional(), priority: z.enum(["normal", "urgent"]).optional(), q: z.string().max(100).optional(), sort: z.enum(["newest", "oldest"]).default("newest"), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(30) }).parse(req.query);
    const scope = await scopeWhere(actor);
    const views = {
      mine: { OR: [{ createdById: actor.sub }, { requestedForUserId: actor.sub }] },
      assigned: { OR: [{ currentApproverId: actor.sub, status: "pending" }, { status: "pending", stage: "manager", createdById: { in: actor.approvalSubjects ?? [] } }, { receiverId: actor.sub, status: "approved", fulfilmentStatus: { in: ["dispatched", "partially_received"] } }] },
      fulfilment: { status: "approved", ...(actor.admin || actor.custodian ? {} : { id: "__none__" }), fulfilmentStatus: { notIn: ["received", "closed_with_shortfall", "cancelled"] } },
      catalogue: { status: "pending", stage: "central", lines: { array_contains: [{ catalogStatus: "awaiting_product_setup" }] }, ...(actor.admin || actor.custodian ? {} : { id: "__none__" }) },
      history: { status: { not: "draft" } },
      resolution: actor.admin ? { resolutionReason: { not: null }, status: { in: ["pending", "approved"] } } : { id: "__none__" },
    };
    const states = q.status === "in_transit" ? ["dispatched", "partially_received"] : q.status === "waiting_for_stock" ? ["waiting_for_stock", "partially_received"] : q.status ? [q.status] : [];
    const filters = { ...(q.purpose ? { purpose: q.purpose } : {}), ...(q.status ? { OR: [{ status: q.status }, { fulfilmentStatus: { in: states } }] } : {}), ...(q.territoryId ? { territoryId: q.territoryId } : {}), ...(q.priority ? { priority: q.priority } : {}), ...(q.q ? { reference: { contains: q.q, mode: "insensitive" as const } } : {}) };
    const where = { AND: [scope, views[q.view], filters] };
    const [rows, total, ...counts] = await Promise.all([
      prisma.stockRequest.findMany({ where, orderBy: [{ updatedAt: q.sort === "newest" ? "desc" : "asc" }, { id: q.sort === "newest" ? "desc" : "asc" }], skip: (q.page - 1) * q.limit, take: q.limit }),
      prisma.stockRequest.count({ where }),
      ...Object.values(views).map(v => prisma.stockRequest.count({ where: { AND: [scope, v] } })),
    ]);
    return { items: await Promise.all(rows.map(r => detail(prisma, actor, r.id))), total, page: q.page, limit: q.limit, totalPages: Math.max(1, Math.ceil(total / q.limit)), sort: q.sort, counts: Object.fromEntries(Object.keys(views).map((k, i) => [k, counts[i]])) };
  });
  app.post("/", async (req, reply) => {
    const parsed = createRequestSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(validationError(parsed.error));
    const { mutationId, submit, ...draft } = parsed.data;
    const result = await createRequest(req.user, draft, mutationId, submit);
    return reply.code(201).send(result);
  });
  app.get("/:id", async req => detail(prisma, await actorFor(prisma, req.user), (req.params as { id: string }).id));
  app.post("/:id/:action", async (req, reply) => {
    const parsedParams = z.object({ id: z.string(), action: z.enum(["edit", "submit", "withdraw", "return", "reject", "forward", "resolve_product", "approve", "assign", "wait", "allocate", "release", "dispatch", "receive", "reconcile", "warehouse_receive", "close"]) }).safeParse(req.params);
    if (!parsedParams.success) return reply.code(400).send(validationError(parsedParams.error));
    const parsedBody = actionSchema.safeParse(req.body);
    if (!parsedBody.success) return reply.code(400).send(validationError(parsedBody.error));
    const { id, action } = parsedParams.data;
    try {
      await act(req.user, id, action, parsedBody.data);
      return detail(prisma, await actorFor(prisma, req.user), id);
    }
    catch (error) {
      if (error instanceof InventoryControlError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, details: error.details });
      if (error instanceof Error && "statusCode" in error && "details" in error) {
        const structured = error as Error & { statusCode: number; details: unknown };
        return reply.code(structured.statusCode).send({ error: "validation_error", message: structured.message, details: structured.details });
      }
      throw error;
    }
  });
};
