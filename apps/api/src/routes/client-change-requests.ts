import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { canReviewDescendant, reportingApprovalSubjects } from "../services/reporting-approval.service.js";
import { prisma } from "../db.js";
import { permissionFor, accessAtLeast } from "./rbac.js";
import { CLIENT_MODULES, activeActor, adapterFor, adminFor, allowedActions, clientTable, clientWorkflow, decide, fail, reference, writeClient, type ClientType } from "../services/client-changes.service.js";
import { reconcileClientApprovals } from "../services/client-change-delivery.service.js";

type JsonRecord = Record<string, unknown>;

const changeLabels: Record<string, string> = {
  stockistId: "Linked Stockist",
  territoryId: "Territory",
  phone2: "Alternate phone",
  dlNo: "Drug licence no.",
  gstNo: "GST no.",
  foodLicenseNo: "Food licence no.",
  creditLimit: "Credit limit",
  creditDays: "Credit days",
  isActive: "Active",
};

const machineFields = new Set(["id", "tenantId", "masterVersion", "createdAt", "updatedAt"]);

function changeGroup(key: string): string {
  if (["phone", "phone2", "email", "contactName", "contactPerson"].includes(key)) return "Contact";
  if (["address", "street1", "street2", "landmark", "taluk", "city", "district", "state", "pincode", "territory", "territoryId", "latitude", "longitude"].includes(key)) return "Address";
  if (["dlNo", "drugLicenseNo", "foodLicenseNo", "gstNo"].includes(key)) return "Licences";
  if (["creditLimit", "creditDays", "outstandingBalance", "stockistId"].includes(key)) return "Commercial terms";
  if (["tier", "category", "division", "doctorType", "expectedBusiness", "isActive"].includes(key)) return "Classification";
  return "Identity";
}

function humanLabel(key: string): string {
  return changeLabels[key] ?? key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, (value) => value.toUpperCase());
}

async function normalizedChanges(
  tenantId: string,
  operation: string,
  proposed: JsonRecord,
  original: JsonRecord,
) {
  const keys = operation === "create"
    ? Object.keys(proposed)
    : Object.keys(proposed).filter((key) => !machineFields.has(key));
  const stockistIds = [...new Set([
    proposed.stockistId,
    original.stockistId,
  ].filter((value): value is string => typeof value === "string" && value.length > 0))];
  const territoryIds = [...new Set([
    proposed.territoryId,
    original.territoryId,
  ].filter((value): value is string => typeof value === "string" && value.length > 0))];
  const [stockists, territories] = await Promise.all([
    stockistIds.length
      ? prisma.stockist.findMany({ where: { tenantId, id: { in: stockistIds } }, select: { id: true, name: true } })
      : [],
    territoryIds.length
      ? prisma.territory.findMany({ where: { tenantId, id: { in: territoryIds } }, select: { id: true, name: true } })
      : [],
  ]);
  const stockistNames = new Map(stockists.map((row) => [row.id, row.name]));
  const territoryNames = new Map(territories.map((row) => [row.id, row.name]));
  const display = (key: string, value: unknown) => {
    if (key === "stockistId" && typeof value === "string") return stockistNames.get(value) ?? "Unavailable Stockist";
    if (key === "territoryId" && typeof value === "string") return territoryNames.get(value) ?? "Unavailable Territory";
    return value ?? null;
  };
  return keys
    .filter((key) => !machineFields.has(key))
    .map((key) => ({
      key,
      label: humanLabel(key),
      group: changeGroup(key),
      previous: display(key, original[key]),
      proposed: display(key, proposed[key]),
      changed: operation === "create" || JSON.stringify(original[key] ?? null) !== JSON.stringify(proposed[key] ?? null),
    }))
    .filter((change) => operation === "create" || change.changed);
}

const querySchema = z.object({
  view: z.enum(["mine", "assigned", "history", "resolution"]).default("mine"),
  type: z.enum(["doctor", "chemist", "stockist", "farm"]).optional(),
  status: z.enum(["pending", "approved", "rejected", "returned", "withdrawn"]).optional(),
  territoryId: z.string().optional(),
  entityId: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export const clientChangeRoutes: FastifyPluginAsync = async app => {
  app.get("/", { preHandler: app.authenticate }, async req => {
    const q = querySchema.parse(req.query);
    const actor = await activeActor(prisma, req.user.tenantId, req.user.sub);
    await reconcileClientApprovals(actor.tenantId);
    const types: string[] = [];
    const adminTypes: string[] = [];
    for (const [type, module] of Object.entries(CLIENT_MODULES)) {
      if (accessAtLeast(await permissionFor(actor.tenantId, actor.role, module), "read")) types.push(type);
      if (await adminFor(actor, type as ClientType)) adminTypes.push(type);
    }
    const participated = q.view === "history" ? await prisma.approvalStep.findMany({ where: { tenantId: actor.tenantId, entityType: "client_change", OR: [{ actorId: actor.sub }, { toUserId: actor.sub }] }, select: { entityId: true } }) : [];
    const reportingArms = await Promise.all(types.map(async type => ({ clientType: type, submitterId: { in: await reportingApprovalSubjects(actor.tenantId, actor.sub, CLIENT_MODULES[type as ClientType]) } })));
    const reviewScope = { OR: [{ currentApproverId: actor.sub }, ...reportingArms] };
    const visibility = q.view === "mine" ? { submitterId: actor.sub }
      : q.view === "assigned" ? { ...reviewScope, status: "pending", NOT: { submitterId: actor.sub } }
      : q.view === "resolution" ? { clientType: { in: adminTypes }, currentApproverId: null, status: "pending" }
      : { OR: [{ submitterId: actor.sub }, { currentApproverId: actor.sub }, { clientType: { in: adminTypes } }, { id: { in: participated.map(s => s.entityId) } }] };
    const where: any = { AND: [
      { tenantId: actor.tenantId, clientType: { in: types } }, visibility,
      ...(q.type ? [{ clientType: q.type }] : []),
      ...(q.status ? [{ status: q.status }] : []),
      ...(q.territoryId ? [{ territoryId: q.territoryId }] : []),
      ...(q.entityId ? [{ entityId: q.entityId }] : []),
    ] };
    const [rows, total, pendingCount, resolutionCount] = await Promise.all([
      prisma.clientChangeRequest.findMany({ where, orderBy: [{ submittedAt: "desc" }, { id: "desc" }], skip: (q.page - 1) * q.limit, take: q.limit }),
      prisma.clientChangeRequest.count({ where }),
      prisma.clientChangeRequest.count({ where: { tenantId: actor.tenantId, clientType: { in: types }, ...reviewScope, status: "pending", NOT: { submitterId: actor.sub } } }),
      prisma.clientChangeRequest.count({ where: { tenantId: actor.tenantId, clientType: { in: adminTypes }, currentApproverId: null, status: "pending" } }),
    ]);
    const userIds = [...new Set(rows.flatMap(r => [r.submitterId, r.currentApproverId].filter((v): v is string => !!v)))];
    const users = await prisma.user.findMany({ where: { tenantId: actor.tenantId, id: { in: userIds } }, select: { id: true, name: true } });
    const names = new Map(users.map(u => [u.id, u.name]));
    return { items: await Promise.all(rows.map(async r => {
      const approverName = r.currentApproverId ? names.get(r.currentApproverId) : null;
      return { ...r, reference: reference(r.id), submitterName: names.get(r.submitterId), approverName,
        workflow: clientWorkflow(r, approverName), permittedActions: await allowedActions(prisma, actor, r,
          reportingArms.some(arm => arm.clientType === r.clientType && arm.submitterId.in.includes(r.submitterId))) };
    })), total, page: q.page, limit: q.limit, pendingCount, resolutionCount };
  });
  app.get("/:id", { preHandler: app.authenticate }, async req => {
    const actor = await activeActor(prisma, req.user.tenantId, req.user.sub);
    const { id } = req.params as { id: string };
    const r = await prisma.clientChangeRequest.findFirst({ where: { id, tenantId: actor.tenantId } });
    if (!r) fail(404, "Request not found.");
    const type = r.clientType as ClientType;
    if (!accessAtLeast(await permissionFor(actor.tenantId, actor.role, CLIENT_MODULES[type]), "read")) fail(403, "Client module access is required.");
    const steps = await prisma.approvalStep.findMany({ where: { tenantId: actor.tenantId, entityType: "client_change", entityId: id }, orderBy: { createdAt: "asc" } });
    const participant = [r.submitterId, r.currentApproverId].includes(actor.sub) || steps.some(s => s.actorId === actor.sub || s.toUserId === actor.sub);
    if (!participant && !await adminFor(actor, type) && !await canReviewDescendant(actor.tenantId, actor.sub, r.submitterId, CLIENT_MODULES[type])) fail(404, "Request not found.");
    const users = await prisma.user.findMany({ where: { tenantId: actor.tenantId }, select: { id: true, name: true, role: true, accountStatus: true } });
    const candidates = [];
    if (await adminFor(actor, type)) for (const u of users) {
      if (u.id !== r.submitterId && u.accountStatus === "ACTIVE" && accessAtLeast(await permissionFor(actor.tenantId, u.role, CLIENT_MODULES[type]), "write")) candidates.push({ id: u.id, name: u.name });
    }
    const names = new Map(users.map(u => [u.id, u.name]));
    const approverName = r.currentApproverId ? names.get(r.currentApproverId) : null;
    const current = r.entityId
      ? await clientTable(prisma, type).findFirst({ where: { tenantId: actor.tenantId, id: r.entityId } })
      : null;
    const proposed = r.proposed as JsonRecord;
    const original = (r.original ?? {}) as JsonRecord;
    const reviewProposed = r.operation === "update" ? { ...original, ...proposed } : proposed;
    return { ...r, reference: reference(id), submitterName: names.get(r.submitterId), approverName,
      workflow: clientWorkflow(r, approverName),
      current,
      reviewProposed,
      changes: await normalizedChanges(actor.tenantId, r.operation, proposed, original),
      history: steps.map(s => ({ ...s, actorName: s.actorId ? names.get(s.actorId) : "System", toName: s.toUserId ? names.get(s.toUserId) : null })),
      candidates, permittedActions: await allowedActions(prisma, actor, r) };
  });
  app.post("/:id/copy", { preHandler: app.authenticate }, async (req, reply) => {
    const r = await prisma.clientChangeRequest.findFirst({ where: { id: (req.params as { id: string }).id, tenantId: req.user.tenantId, submitterId: req.user.sub, status: { in: ["rejected", "withdrawn"] } } });
    if (!r) fail(404, "No copyable submission found.");
    const body = z.object({ proposed: z.record(z.unknown()) }).parse(req.body);
    const result = await writeClient(req, adapterFor(r.clientType), body.proposed, r.operation === "update" ? r.entityId! : undefined);
    return reply.code(result.statusCode).send(result.response);
  });
  for (const action of ["approve", "reject", "return", "resubmit", "withdraw", "escalate", "assign"]) {
    app.post(`/:id/${action}`, { preHandler: app.authenticate }, async (req, reply) => {
      const comment = ["reject", "return", "escalate", "assign"].includes(action)
        ? z.string().trim().min(1, "Reason or comment is required").max(2000)
        : z.string().trim().max(2000).optional();
      const parsed = z.object({ revision: z.number().int().positive(), comment, approverId: z.string().optional(), proposed: z.record(z.unknown()).optional(), geofenceRadiusMeters: z.number().int().optional() }).safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const body = parsed.data;
      return decide({ tenantId: req.user.tenantId, sub: req.user.sub, role: req.user.role }, (req.params as { id: string }).id, action, body);
    });
  }
};
