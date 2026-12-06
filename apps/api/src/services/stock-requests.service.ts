import { reportingApprovalSubjects, closeApprovalNotifications } from "./reporting-approval.service.js";
import { createHash, randomUUID } from "node:crypto";
import type { Prisma, StockRequest, StockRequestMovement } from "@prisma/client";
import { z } from "zod";
import { assertUnitVersion, unitInputFields, unitSnapshot, unitMetadata, type UnitInput, type UnitMetadata } from './product-units.js';
import { productUnitChange } from './product-unit-config.service.js';
import { prisma } from "../db.js";
import { accessAtLeast, permissionFor, permissionForUser } from "../routes/rbac.js";
import { writableTerritoryIds, visibleRepIds, type AuthContext } from "../lib/access-control.js";
import { custodianIds, custodyUserWhere, isCustodian } from "./inventory-custody.service.js";
import { createInboxNotification } from "./notification-inbox.service.js";
import {
  allocateBatchStock, InventoryControlError, receiveBatch, recordBatchMovement, releaseBatchStock, usableExpiryFloor,
} from "./inventory-batches.service.js";

type Tx = Prisma.TransactionClient;
export function fail(code: number, message: string, details?: unknown): never {
  throw Object.assign(new Error(message), { statusCode: code, ...(details === undefined ? {} : { details }) });
}
export const asJson = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));
export interface ProposedProduct extends UnitInput {
  name: string;
  category: string;
  mrp?: number | null;
  packSize: number;
  principalId?: string | null;
  principalName?: string | null;
  brand: string;
  strength: string;
  dosageForm: string;
}
export interface RequestLine {
  unitSnapshot?:UnitMetadata;
  lineId: string;
  productId: string | null;
  name: string;
  unit: string;
  requested: number;
  approved: number;
  cancelled: number;
  catalogStatus: "linked" | "awaiting_product_setup";
  requestedProduct?: ProposedProduct;
  resolvedAt?: string;
  resolvedById?: string;
}
export const requestLines = (r: StockRequest): RequestLine[] => (r.lines as unknown as Array<Partial<RequestLine> & { productId?: string }>).map(line => ({
  ...line,
  lineId: line.lineId ?? line.productId ?? randomUUID(),
  productId: line.productId ?? null,
  name: line.name ?? "Requested product",
  unit: line.unit ?? "Inventory units",
  requested: line.requested ?? 0,
  approved: line.approved ?? 0,
  cancelled: line.cancelled ?? 0,
  catalogStatus: line.productId ? "linked" : "awaiting_product_setup",
}));
const proposedProductSchema = z.object({
  ...unitInputFields,
  name: z.string().trim().min(2).max(120), category: z.string().trim().min(1).max(60),
  mrp: z.number().positive().max(10000000).nullable().optional(), packSize: z.number().int().positive().max(1000000),
  principalId: z.string().min(1).nullable().optional(), principalName: z.string().trim().max(120).nullable().optional(),
  brand: z.string().trim().max(120).default(""), strength: z.string().trim().max(80).default(""), dosageForm: z.string().trim().max(80).default(""),
});
const neededByDate = z.string().refine((value) => {
  const date = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date && (value.length === 10 || !Number.isNaN(Date.parse(value)));
}, "Needed by must be a valid calendar date.").transform((value) => value.slice(0, 10));
const draftLineSchema = z.object({
  unitVersion:z.number().int().nonnegative().optional(),
  lineId: z.string().min(8).max(150).optional(), productId: z.string().min(1).optional(),
  requestedProduct: proposedProductSchema.optional(), quantity: z.number().int().positive().max(1000000),
}).superRefine((line, ctx) => {
  if (!!line.productId === !!line.requestedProduct) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Choose a catalogue product or provide one new-product request." });
});
export const draftSchema = z.object({
  purpose: z.enum(["sample", "company"]), territoryId: z.string().min(1).nullable().optional(),
  requestedForUserId: z.string().min(1).optional(), priority: z.enum(["normal", "urgent"]).default("normal"),
  reason: z.string({ required_error: "Reason is required." }).trim()
    .min(1, "Reason is required.")
    .min(5, "Reason must contain at least 5 characters.")
    .max(1500, "Reason must not exceed 1,500 characters."),
  notes: z.string().trim().max(3000).default(""),
  neededBy: neededByDate.nullable().optional(),
  lines: z.array(draftLineSchema).min(1).max(100),
});
const expectedSupplyDate = z.string().refine(value => {
  const date = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}, "Choose a valid date").transform(value => value.slice(0, 10));

export const actionSchema = z.object({
  version: z.number().int().positive(), mutationId: z.string().min(8).max(150),
  comment: z.string().trim().max(3000).default(""), draft: draftSchema.optional(),
  userId: z.string().optional(), stage: z.enum(["manager", "head", "central"]).optional(),
  quantities: z.array(z.object({ lineId: z.string().optional(), productId: z.string().optional(), quantity: z.number().int().min(0) }).refine(q => !!q.lineId || !!q.productId, "A request line is required.")).max(100).optional(),
  productId: z.string().optional(), batchId: z.string().optional(), quantity: z.number().int().positive().max(1000000).optional(),
  lineId: z.string().optional(), existingProductId: z.string().optional(), createProduct: z.boolean().optional(),
  productDetails: z.object({
    ...unitInputFields,
    mrp: z.number().positive().max(10000000).optional(),
    principalId: z.string().min(1).nullable().optional(),
    principalName: z.string().trim().max(120).nullable().optional(),
  }).optional(),
  movementId: z.string().optional(), acceptedQty: z.number().int().min(0).optional(),
  resolution: z.enum(["return", "write_off"]).optional(), tracking: z.string().trim().max(200).default(""),
  expectedAt: expectedSupplyDate.nullable().optional(), batchNo: z.string().trim().min(1).max(40).optional(),
  expiryDate: z.string().datetime().optional(),
  overrideFefo: z.boolean().optional(),
});
export type ActionInput = z.infer<typeof actionSchema>;
/** Approval is request-assigned; custody controls stock actions. `inventory`
 * is retained for administrator catalogue lookup, not final approval. */
export type Actor = AuthContext & { access: string; admin: boolean; inventory: boolean; custodian: boolean; batchesFull: boolean; approvalSubjects?: string[] };

export async function actorFor(db: Tx, auth: AuthContext): Promise<Actor> {
  const user = await db.user.findFirst({ where: { tenantId: auth.tenantId, id: auth.sub, accountStatus: "ACTIVE" } });
  if (!user) fail(403, "Your account is not active.");
  const access = await permissionForUser(auth, "stock_requests");
  if (!accessAtLeast(access, "read")) fail(403, "You do not have access to stock requests.");
  const admin = ["admin", "super_admin"].includes(user.role) && access === "full";
  // Re-read membership inside the transaction. A request-level permission
  // snapshot must not survive a department removal before a stock action.
  const configuration = await db.hrmsIntegration.findUnique({ where: { tenantId: auth.tenantId }, select: { custodyDepartmentIds: true } });
  const custodian = user.isWarehouseStaff === true
    || (!!user.departmentId && !!configuration?.custodyDepartmentIds.includes(user.departmentId));
  return {
    ...auth, role: user.role, access, admin,
    inventory: admin && await permissionFor(auth.tenantId, user.role, "inventory") === "full",
    custodian,
    batchesFull: await permissionForUser(auth, "batches") === "full",
    approvalSubjects: await reportingApprovalSubjects(auth.tenantId, auth.sub, "stock_requests", db),
  };
}

export async function transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await prisma.$transaction(work, { isolationLevel: "Serializable", timeout: 25000 }); }
    catch (error: any) { if (["P2034", "P2002"].includes(error.code) && attempt < 3) continue; throw error; }
  }
}

export function cannotSelfApprove(r: Pick<StockRequest, "createdById" | "requestedForUserId">, userId: string) {
  return userId !== r.createdById && userId !== r.requestedForUserId;
}
/** Active tenant users may be named reviewers. Only active store-department
 * members may fulfil. Assignment itself is validated separately per request. */
export type HolderKind = "any" | "central" | "fulfilment";

export async function eligible(
  db: Tx,
  tenantId: string,
  id: string | null,
  excluded: string[] = [],
  kind: HolderKind | boolean = "any",
) {
  if (!id || excluded.includes(id)) return false;
  const mode: HolderKind = kind === true ? "central" : kind === false ? "any" : kind;
  const user = await db.user.findFirst({ where: { id, tenantId, accountStatus: "ACTIVE" } });
  if (!user) return false;
  if (mode !== "fulfilment") return true;
  return await isCustodian({ sub: user.id, tenantId, role: user.role as AuthContext["role"] });
}
export async function scopeWhere(actor: Actor): Promise<Prisma.StockRequestWhereInput> {
  if (actor.admin) return { tenantId: actor.tenantId };
  const territories = await writableTerritoryIds(actor);
  const reps = actor.role === "manager" ? await visibleRepIds(actor, { includeSelf: true }) : [actor.sub];
  return { tenantId: actor.tenantId, OR: [
    { stage: "manager", createdById: { in: actor.approvalSubjects ?? [] } },
    { currentApproverId: actor.sub }, { route: { array_contains: [actor.sub] } }, { createdById: actor.sub }, { requestedForUserId: actor.sub }, { receiverId: actor.sub, status: "approved" },
    // A custodian can act on any approved request, so they have to be able to
    // see one. Deliberately narrow: approved only, never the pending chain.
    ...(actor.custodian ? [{ status: "approved" }, { status: "pending", stage: "central", lines: { array_contains: [{ catalogStatus: "awaiting_product_setup" }] } }] : []),
    { AND: [{ territoryId: { in: actor.custodian ? [] : territories ?? [] } }, actor.role === "mr"
      ? { OR: [{ createdById: actor.sub }, { requestedForUserId: actor.sub }] }
      : { OR: [{ createdById: { in: reps ?? [] } }, { territoryId: { in: territories ?? [] } }] }] },
  ] };
}

export function fulfilmentState(lines: RequestLine[], moves: StockRequestMovement[]) {
  if (moves.some(m => m.state === "discrepancy")) return "discrepancy";
  const received = moves.reduce((n, m) => n + m.receivedQty, 0);
  const outstanding = lines.reduce((n, l) => n + Math.max(0, l.approved - l.cancelled - moves.filter(m => m.productId === l.productId).reduce((s, m) => s + m.receivedQty, 0)), 0);
  if (outstanding === 0) return lines.some(l => l.cancelled > 0) ? "closed_with_shortfall" : "received";
  if (moves.some(m => m.state === "dispatched")) return received ? "partially_received" : "dispatched";
  if (moves.some(m => m.state === "reserved")) return "allocated";
  return received ? "partially_received" : "waiting_for_stock";
}

export async function allowedActions(actor: Actor, r: StockRequest, db: Tx = prisma as unknown as Tx): Promise<string[]> {
  if (actor.tenantId !== r.tenantId) return [];
  const own = actor.sub === r.createdById;
  const actions: string[] = [];
  if (actor.access !== "read" && own && ["draft", "returned", "withdrawn"].includes(r.status)) actions.push("edit", "submit");
  if (own && r.status === "pending") actions.push("withdraw");
  if (["rejected", "withdrawn"].includes(r.status)) actions.push("copy");
  if (r.status === "pending" && (r.currentApproverId === actor.sub || r.stage === "manager" && actor.approvalSubjects?.includes(r.createdById)) && cannotSelfApprove(r, actor.sub)) {
    const unresolved = requestLines(r).some(line => !line.productId);
    actions.push("return", "reject", ...(r.stage === "central"
      ? unresolved ? ["resolve_product"] : ["approve"]
      : ["forward"]));
  }
  if (r.status === "pending" && r.stage === "central" && actor.custodian && requestLines(r).some(l => !l.productId) && !actions.includes("resolve_product")) actions.push("resolve_product");
  if (actor.admin && cannotSelfApprove(r, actor.sub) && r.status === "pending") actions.push("assign");
  if (r.status === "approved" && !["received", "closed_with_shortfall", "cancelled"].includes(r.fulfilmentStatus)) {
    const lines = requestLines(r);
    const moves = await db.stockRequestMovement.findMany({ where: { tenantId: r.tenantId, requestId: r.id } });
    const approved = lines.reduce((sum, line) => sum + Math.max(0, line.approved - line.cancelled), 0);
    const received = moves.reduce((sum, movement) => sum + movement.receivedQty, 0);
    const committed = moves.filter(movement => !["released", "warehouse_supply"].includes(movement.state))
      .reduce((sum, movement) => sum + Math.max(0, movement.quantity - movement.reconciledQty), 0);
    const supplied = moves.filter(movement => movement.state === "warehouse_supply").reduce((sum, movement) => sum + movement.quantity, 0);
    const reserved = moves.some(movement => movement.state === "reserved");
    const dispatched = moves.some(movement => movement.state === "dispatched");
    const discrepancy = moves.some(movement => movement.state === "discrepancy");
    const remaining = Math.max(0, approved - (r.purpose === "company" ? received : committed));
    // Legacy owner fields are historical only. Current department membership wins.
    if (actor.custodian) {
      if (remaining > 0) actions.push("wait");
      if (r.purpose === "company" && received < approved || r.purpose === "sample" && supplied < approved) actions.push("warehouse_receive");
      if (r.purpose === "sample" && remaining > 0) actions.push("allocate");
      if (r.purpose === "sample" && reserved) actions.push("dispatch", "release");
      if (r.purpose === "sample" && discrepancy) actions.push("reconcile");
      if (remaining > 0 && !dispatched && !discrepancy) actions.push("close");
    }
    if (r.purpose === "sample" && r.receiverId === actor.sub && dispatched) actions.push("receive");
  }
  return actions;
}

export async function event(db: Tx, r: StockRequest, action: string, recipients: (string | null)[], actionable = false) {
  const eventKey = `${r.id}:${r.version}:${action}`;
  for (const userId of new Set(recipients.filter((id): id is string => !!id))) {
    const title = `Stock request ${({ product_resolved: "product resolved", warehouse_receive: "stock received at warehouse", needs_admin_resolution: "needs admin resolution" } as Record<string, string>)[action] ?? action.replaceAll("_", " ")}`;
    const body = `${r.reference} · ${requestLines(r).map(l => l.name).slice(0, 2).join(", ")}${r.resolutionReason ? ` · ${r.resolutionReason}` : ""}`;
    // A client retry may reach this point with a new mutation id after the
    // original response was lost. The workflow event is the durable outbox, so
    // creating it must be idempotent; a unique-key failure here used to roll
    // back the otherwise valid Stock Request and surfaced as a generic 500/503.
    const workflowEvent = await db.stockRequestEvent.upsert({
      where: { tenantId_eventKey_userId: { tenantId: r.tenantId, eventKey, userId } },
      create: { id: randomUUID(), tenantId: r.tenantId, requestId: r.id, userId, eventKey, title, body, actionable },
      update: { title, body, actionable },
    });
    // Keep the compatibility alert in lockstep with the outbox without making
    // a duplicate delivery capable of aborting the business transaction.
    await db.alert.upsert({
      where: { id: workflowEvent.id },
      create: { id: workflowEvent.id, tenantId: r.tenantId, userId, type: "stock_request", entityId: r.id, title, body },
      update: { userId, entityId: r.id, title, body },
    });
    const view = r.status === "pending" ? "assigned"
      : r.status === "approved" && r.receiverId === userId ? "assigned"
      : r.status === "approved" ? "fulfilment" : "mine";
    await createInboxNotification({
      id: workflowEvent.id, tenantId: r.tenantId, userId, type: "stock_request", category: "approval",
      severity: action.includes("reject") || action.includes("unavailable") ? "warning" : "info",
      title, body, deepLink: `/stock-requests?view=${view}&purpose=${r.purpose}&request=${r.id}`,
      sourceType: "stock_request", sourceEntityId: r.id,
      dedupeKey: `stock-request-event:${workflowEvent.id}`, pushRequired: false,
    }, db);
  }
}
export async function routingNotice(db: Tx, r: StockRequest, submitted: boolean) {
  if (r.currentApproverId) {
    await event(db, r, submitted ? "submitted" : "forwarded", [r.currentApproverId], true);
    if (r.stage === "central" && requestLines(r).some(line => !line.productId)) {
      await event(db, r, "product_setup_required", await custodianIds(r.tenantId), true);
    }
    if (!submitted) await event(db, r, "review_updated", [r.createdById, r.requestedForUserId]);
  } else {
    const admins = await db.user.findMany({ where: { tenantId: r.tenantId, role: { in: ["admin", "super_admin"] }, accountStatus: "ACTIVE" } });
    const ids: string[] = [];
    for (const u of admins) if (await eligible(db, r.tenantId, u.id, [r.createdById, r.requestedForUserId])) ids.push(u.id);
    await event(db, r, "needs_admin_resolution", [...ids, r.createdById, r.requestedForUserId]);
  }
}
export async function history(db: Tx, r: StockRequest, action: string, actorId: string | null, comment: string, from: string | null = null) {
  await db.approvalStep.create({ data: { tenantId: r.tenantId, entityType: "stock_request", entityId: r.id, action, actorId,
    fromUserId: from, toUserId: r.currentApproverId,
    comment: JSON.stringify({ text: comment, revision: r.revision, version: r.version, stage: r.stage, lines: r.lines, route: r.route }) } });
}

async function prepare(db: Tx, actor: Actor, input: z.infer<typeof draftSchema>) {
  if (!actor.custodian && !accessAtLeast(await permissionFor(actor.tenantId, actor.role, "stock_requests"), "write")) fail(403, "Write access is required to create a request; reviewer assignment grants only review actions.");
  if (!accessAtLeast(await permissionForUser(actor, input.purpose === "sample" ? "samples" : "inventory"), "read")) fail(403, "You do not have access to this request purpose.");
  const territoryId = input.territoryId ?? null;
  if (!territoryId && (input.purpose === "sample" || (!actor.admin && !actor.custodian))) fail(400, "Select a mapped Headquarter.");
  const territories = actor.custodian ? null : await writableTerritoryIds(actor);
  if (territoryId && ((territories !== null && !territories.includes(territoryId)) || !await db.territory.findFirst({ where: { id: territoryId, tenantId: actor.tenantId } }))) fail(403, "Headquarter is outside your scope.");
  const beneficiary = input.requestedForUserId ?? actor.sub;
  if (beneficiary !== actor.sub) {
    const visible = actor.custodian ? null : await visibleRepIds(actor, { includeSelf: true });
    if (visible !== null && !visible.includes(beneficiary)) fail(403, "Beneficiary is outside your reporting scope.");
  }
  const user = await db.user.findFirst({ where: { id: beneficiary, tenantId: actor.tenantId, accountStatus: "ACTIVE" } });
  if (!user) fail(400, "Beneficiary is not active.");
  const beneficiaryTerritories = await writableTerritoryIds({ tenantId: actor.tenantId, sub: user.id, role: user.role });
  if (territoryId && beneficiaryTerritories !== null && !beneficiaryTerritories.includes(territoryId)) fail(400, "Beneficiary is not mapped to this Headquarter.");
  const ids = input.lines.flatMap(l => l.productId ? [l.productId] : []);
  if (new Set(ids).size !== ids.length) fail(400, "Select each catalogue product only once.");
  const proposedNames = input.lines.flatMap(l => l.requestedProduct ? [l.requestedProduct.name.trim().toLocaleLowerCase()] : []);
  if (new Set(proposedNames).size !== proposedNames.length) fail(400, "Request each new product only once.");
  const products = await db.product.findMany({ where: { tenantId: actor.tenantId, id: { in: ids } } });
  if (products.length !== ids.length) fail(400, "One or more products are unavailable.");
  const principalIds = input.lines.flatMap(l => l.requestedProduct?.principalId ? [l.requestedProduct.principalId] : []);
  if (principalIds.length) {
    const principals = await db.principal.findMany({ where: { tenantId: actor.tenantId, id: { in: [...new Set(principalIds)] } }, select: { id: true, name: true } });
    if (principals.length !== new Set(principalIds).size) fail(400, "One or more selected principals are unavailable.");
    for (const line of input.lines) if (line.requestedProduct?.principalId) line.requestedProduct.principalName = principals.find(p => p.id === line.requestedProduct!.principalId)?.name ?? null;
  }
  const lines: RequestLine[] = input.lines.map(l => {
    const p = l.productId ? products.find(product => product.id === l.productId)! : null;
    const proposal = l.requestedProduct;
    if (p) assertUnitVersion(l,p);
    return p
      ? { lineId: l.lineId ?? p.id, productId: p.id, name: p.name, unit: unitMetadata(p).quantityUnitPlural, unitSnapshot:unitSnapshot(p), requested: l.quantity, approved: 0, cancelled: 0, catalogStatus: "linked" }
      : { lineId: l.lineId ?? randomUUID(), productId: null, name: proposal!.name, unit: `Proposed inventory units (pack ${proposal!.packSize})`, requested: l.quantity, approved: 0, cancelled: 0, catalogStatus: "awaiting_product_setup", requestedProduct: proposal };
  });
  return { purpose: input.purpose, territoryId, requestedForUserId: beneficiary, receiverId: beneficiary, priority: input.priority, reason: input.reason,
    notes: input.notes, neededBy: input.neededBy ? new Date(`${input.neededBy}T12:00:00.000Z`) : null, lines: asJson(lines) };
}

export async function resolveRoute(db: Tx, actor: Actor, input: { purpose: string; territoryId: string | null; requestedForUserId: string }) {
  const policy = await db.stockRequestPolicy.findUnique({ where: { tenantId_scopeKey: { tenantId: actor.tenantId, scopeKey: `${input.purpose}:${input.territoryId ?? "company"}` } } });
  const territory = input.territoryId ? await db.territory.findFirst({ where: { id: input.territoryId, tenantId: actor.tenantId } }) : null;
  const headId = policy?.headId ?? territory?.managerId ?? null;
  const base = { headId, centralId: policy?.centralId ?? null, fulfilmentOwnerId: policy?.fulfilmentOwnerId ?? null };
  const problem = (resolutionReason: string) => ({ ...base, currentApproverId: null, stage: "manager", route: asJson([]), resolutionReason });
  if (!policy?.enabled) return problem("Stock request routing is not enabled for this destination. Ask an administrator to configure it.");
  const excluded = [actor.sub, input.requestedForUserId];
  if (!await eligible(db, actor.tenantId, policy.centralId, excluded, "central")) return problem("Final approver is unavailable or is the requester/beneficiary.");
  if (!input.territoryId) return { ...base, currentApproverId: policy.centralId, stage: "central", route: asJson([policy.centralId]), resolutionReason: null };
  if (!headId) return problem("Headquarter head is not configured.");
  const route: string[] = [];
  const seen = new Set<string>([actor.sub]);
  let current = actor.sub;
  // A head's own request requires their next manager's endorsement.
  const ownHead = excluded.includes(headId);
  for (let depth = 0; depth < 20; depth++) {
    const user = await db.user.findFirst({ where: { id: current, tenantId: actor.tenantId }, select: { managerId: true } });
    const next = user?.managerId;
    if (!next || seen.has(next)) return problem("Reporting chain is missing, cyclic, or does not reach the designated head.");
    if (!await eligible(db, actor.tenantId, next, excluded)) return problem("A required reporting manager is inactive or is the requester/beneficiary.");
    route.push(next); seen.add(next); current = next;
    if (next === headId || ownHead) return { ...base, headId: ownHead ? next : headId, currentApproverId: route[0]!, stage: route.length === 1 ? "head" : "manager", route: asJson([...route, policy.centralId]), resolutionReason: null };
  }
  return problem("Reporting chain exceeds the supported depth.");
}

async function idempotent(auth: AuthContext, key: string, payload: unknown, work: (db: Tx, actor: Actor) => Promise<unknown>) {
  const fingerprint = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  return transaction(async db => {
    const actor = await actorFor(db, auth);
    const receipt = await db.stockRequestMutation.findUnique({ where: { tenantId_userId_key: { tenantId: actor.tenantId, userId: actor.sub, key } } });
    if (receipt) { if (receipt.fingerprint !== fingerprint) fail(409, "This mutation ID was used for a different operation."); return receipt.response; }
    const response = await work(db, actor);
    await db.stockRequestMutation.create({ data: { tenantId: actor.tenantId, userId: actor.sub, key, fingerprint, response: asJson(response) } });
    return response;
  });
}

export async function createRequest(auth: AuthContext, input: z.infer<typeof draftSchema>, mutationId: string, submit = false) {
  return idempotent(auth, mutationId, { input, submit }, async (db, actor) => {
    const data = await prepare(db, actor, input);
    const year = new Date().getUTCFullYear();
    const sequence = await db.codeSequence.upsert({ where: { tenantId_entity: { tenantId: actor.tenantId, entity: `stock_request_${year}` } },
      create: { tenantId: actor.tenantId, entity: `stock_request_${year}`, counter: 1 }, update: { counter: { increment: 1 } } });
    const route = submit ? await resolveRoute(db, actor, data) : {};
    const r = await db.stockRequest.create({ data: { ...data, ...route, tenantId: actor.tenantId, createdById: actor.sub,
      reference: `SR-${year}-${String(sequence.counter).padStart(6, "0")}`, status: submit ? "pending" : "draft", submittedAt: submit ? new Date() : null } });
    await history(db, r, submit ? "submitted" : "draft_created", actor.sub, "");
    if (submit) await routingNotice(db, r, true);
    return { id: r.id, reference: r.reference, status: r.status, currentApproverId: r.currentApproverId, resolutionReason: r.resolutionReason, version: r.version };
  });
}

function draftLines(lines: RequestLine[]) {
  return lines.map(line => line.productId
    ? { lineId: line.lineId, productId: line.productId, quantity: line.requested, unitVersion: line.unitSnapshot?.unitVersion }
    : { lineId: line.lineId, requestedProduct: line.requestedProduct!, quantity: line.requested });
}

export async function detail(db: Tx, actor: Actor, id: string) {
  const r = await db.stockRequest.findFirst({ where: { AND: [{ id }, await scopeWhere(actor)] } });
  if (!r) fail(404, "Stock request not found or no longer accessible.");
  const route = Array.isArray(r.route) ? (r.route as string[]) : [];
  const users = await db.user.findMany({ where: { tenantId: actor.tenantId, id: { in: [...route, r.createdById, r.requestedForUserId, r.receiverId, r.currentApproverId, r.fulfilmentOwnerId, r.headId, r.centralId].filter((s): s is string => !!s) } }, select: { id: true, name: true } });
  const territory = r.territoryId ? await db.territory.findFirst({ where: { id: r.territoryId, tenantId: actor.tenantId }, select: { name: true } }) : null;
  const movements = await db.stockRequestMovement.findMany({ where: { tenantId: actor.tenantId, requestId: id }, orderBy: { createdAt: "asc" } });
  const products = await db.product.findMany({ where: { tenantId: actor.tenantId, id: { in: requestLines(r).flatMap(l => l.productId ? [l.productId] : []) } }, select: { id: true, stock: true } });
  const steps = await db.approvalStep.findMany({ where: { tenantId: actor.tenantId, entityType: "stock_request", entityId: id }, orderBy: { createdAt: "asc" } });
  const actors = await db.user.findMany({ where: { tenantId: actor.tenantId, id: { in: steps.map(s => s.actorId).filter((v): v is string => !!v) } }, select: { id: true, name: true } });
  const batchIds = [...new Set(movements.map(m => m.batchId))];
  const batches = await db.productBatch.findMany({ where: { tenantId: actor.tenantId, id: { in: batchIds } }, select: { id: true, batchNo: true, expiryDate: true } });
  const config = await db.hrmsIntegration.findUnique({ where: { tenantId: actor.tenantId }, select: { custodyDepartmentIds: true } });
  const departments = config?.custodyDepartmentIds.length ? await db.user.findMany({
    where: custodyUserWhere(actor.tenantId, config.custodyDepartmentIds),
    select: { departmentId: true, departmentName: true },
  }).then(rows => rows.filter(row => !!row.departmentId && config.custodyDepartmentIds.includes(row.departmentId))) : [];
  const holderName = r.currentApproverId ? users.find(user => user.id === r.currentApproverId)?.name ?? "Assigned reviewer" : null;
  const routeIndex = r.currentApproverId ? route.indexOf(r.currentApproverId) : -1;
  const nextId = routeIndex >= 0 ? route[routeIndex + 1] : null;
  const baseWorkflow = r.status === "pending" && r.currentApproverId ? {
    phase: "approval", stage: r.stage === "head" ? "territory_head" : r.stage === "central" ? "final_approver" : "manager",
    holder: { kind: "user", id: r.currentApproverId, name: holderName },
    nextHolder: nextId ? { kind: "user", id: nextId, name: users.find(user => user.id === nextId)?.name ?? "Next reviewer" } : null,
    reason: r.resolutionReason,
  } : r.status === "pending" ? {
    phase: "admin_resolution", stage: r.stage === "central" ? "final_approver" : r.stage,
    holder: { kind: "queue", id: null, name: "Admin resolution" }, nextHolder: null, reason: r.resolutionReason,
  } : r.status === "approved" && !["received", "closed_with_shortfall", "cancelled"].includes(r.fulfilmentStatus) ? {
    phase: "fulfilment", stage: "store_department",
    holder: { kind: "department", id: config?.custodyDepartmentIds.join(",") ?? null,
      name: [...new Set(departments.map(row => row.departmentName).filter((name): name is string => !!name))].join(", ") || "Warehouse staff" },
    nextHolder: null, reason: r.resolutionReason,
  } : { phase: "complete", stage: null, holder: null, nextHolder: null, reason: r.resolutionReason };
  const lines = requestLines(r);
  const approved = lines.reduce((sum, line) => sum + Math.max(0, line.approved - line.cancelled), 0);
  const activeCommitted = movements.filter(movement => !["released", "warehouse_supply"].includes(movement.state))
    .reduce((sum, movement) => sum + Math.max(0, movement.quantity - movement.reconciledQty), 0);
  const supplied = movements.filter(movement => movement.state === "warehouse_supply")
    .reduce((sum, movement) => sum + movement.quantity, 0);
  const received = movements.reduce((sum, movement) => sum + movement.receivedQty, 0);
  const hasReserved = movements.some(movement => movement.state === "reserved");
  const hasReleasedToTerritory = movements.some(movement => ["dispatched", "received", "discrepancy", "reconciled"].includes(movement.state));
  const terminal = ["received", "closed_with_shortfall", "cancelled"].includes(r.fulfilmentStatus);
  const rejected = ["rejected", "withdrawn"].includes(r.status);
  const approvalAt = [...steps].reverse().find(step => step.action === "approve")?.createdAt ?? null;
  const progressFacts = r.purpose === "sample" ? [
    { key: "approval", label: "Approval", completed: r.status === "approved", blocked: rejected ? `Request ${r.status}.` : null, completedAt: approvalAt },
    { key: "waiting", label: "Waiting for stock", completed: r.status === "approved" && (activeCommitted > 0 || supplied > 0), blocked: null, completedAt: movements.find(movement => ["warehouse_supply", "reserved"].includes(movement.state))?.createdAt ?? null },
    { key: "allocation", label: "Allocated", completed: r.status === "approved" && approved > 0 && activeCommitted >= approved, blocked: null, completedAt: movements.filter(movement => movement.state === "reserved").reduce<Date | null>((latest, movement) => !latest || movement.createdAt > latest ? movement.createdAt : latest, null) },
    { key: "released", label: "Released to Headquarter", completed: r.status === "approved" && approved > 0 && !hasReserved && hasReleasedToTerritory, blocked: null, completedAt: movements.filter(movement => movement.dispatchedAt).reduce<Date | null>((latest, movement) => movement.dispatchedAt && (!latest || movement.dispatchedAt > latest) ? movement.dispatchedAt : latest, null) },
    { key: "received", label: "Received", completed: terminal && received > 0, blocked: null, completedAt: movements.filter(movement => movement.receivedAt).reduce<Date | null>((latest, movement) => movement.receivedAt && (!latest || movement.receivedAt > latest) ? movement.receivedAt : latest, null) },
    { key: "completed", label: "Completed", completed: terminal, blocked: null, completedAt: terminal ? r.updatedAt : null },
  ] : [
    { key: "approval", label: "Approval", completed: r.status === "approved", blocked: rejected ? `Request ${r.status}.` : null, completedAt: approvalAt },
    { key: "waiting", label: "Waiting for stock", completed: r.status === "approved" && received > 0, blocked: null, completedAt: movements.find(movement => movement.state === "received")?.createdAt ?? null },
    { key: "warehouse_receipt", label: "Warehouse receipt", completed: terminal && received >= approved, blocked: null, completedAt: movements.filter(movement => movement.receivedAt).reduce<Date | null>((latest, movement) => movement.receivedAt && (!latest || movement.receivedAt > latest) ? movement.receivedAt : latest, null) },
    { key: "completed", label: "Completed", completed: terminal, blocked: null, completedAt: terminal ? r.updatedAt : null },
  ];
  let currentAssigned = false;
  const progressSteps = progressFacts.map((step, index) => {
    let state: "pending" | "current" | "completed" | "blocked" = "pending";
    if (step.completed) state = "completed";
    else if (step.blocked && progressFacts.slice(0, index).every(previous => previous.completed)) state = "blocked";
    else if (!currentAssigned && progressFacts.slice(0, index).every(previous => previous.completed)) { state = "current"; currentAssigned = true; }
    return { key: step.key, label: step.label, state, reason: state === "blocked" ? step.blocked : null, completedAt: step.completedAt };
  });
  const workflow = { ...baseWorkflow, steps: progressSteps, currentStep: progressSteps.find(step => step.state === "current")?.key ?? null };
  return { ...r, neededBy: r.neededBy?.toISOString().slice(0, 10) ?? null, expectedAt: r.expectedAt?.toISOString().slice(0, 10) ?? null, users, workflow, territoryName: territory?.name ?? "Company warehouse", movements: movements.map(m => ({ ...m, batch: batches.find(b => b.id === m.batchId) })),
    lines: lines.map(l => ({ ...l, available: l.productId ? products.find(p => p.id === l.productId)?.stock ?? 0 : 0,
      reserved: movements.filter(m => m.productId === l.productId && m.state === "reserved").reduce((n, m) => n + m.quantity, 0),
      dispatched: movements.filter(m => m.productId === l.productId && ["dispatched", "discrepancy", "received", "reconciled"].includes(m.state)).reduce((n, m) => n + m.quantity, 0),
      received: movements.filter(m => m.productId === l.productId).reduce((n, m) => n + m.receivedQty, 0) })),
    history: steps.map(s => ({ ...s, actorName: actors.find(a => a.id === s.actorId)?.name ?? "System", detail: s.comment ? JSON.parse(s.comment) : {} })),
    allowedActions: await allowedActions(actor, r, db) };
}

async function releaseFree(db: Tx, m: StockRequestMovement, actorId: string, mutationId: string, reason?: string) {
  try {
    await releaseBatchStock(db, { tenantId: m.tenantId, productId: m.productId, batchId: m.batchId, quantity: m.quantity,
      actorId, referenceType: "stock_request", referenceId: m.requestId, mutationId: `${mutationId}:${m.id}`, reason });
  } catch (error) {
    if (error instanceof InventoryControlError) throw error;
    throw error;
  }
}

export async function act(auth: AuthContext, id: string, action: string, input: ActionInput) {
  return idempotent(auth, input.mutationId, { id, action, input }, async (db, actor) => {
    let r = await db.stockRequest.findFirst({ where: { AND: [{ id }, await scopeWhere(actor)] } });
    if (!r) fail(404, "Request not found.");
    if (r.version !== input.version) fail(409, "This request changed. Reload before acting.");
    if (!(await allowedActions(actor, r, db)).includes(action)) fail(403, "This action is not permitted for your account or the current request state.");
    const previous = r.currentApproverId;
    const commentRequired = ["forward", "approve", "return", "reject", "resolve_product", "assign", "reset_all", "wait", "close", "reconcile", "release"];
    if (commentRequired.includes(action) && input.comment.length < 2) fail(400, "Enter a comment or reason of at least 2 characters.");
    let update: Prisma.StockRequestUpdateInput = { version: { increment: 1 }, lastReminderAt: null };
    if (actor.custodian && r.status === "approved" && r.resolutionReason?.startsWith("Fulfilment unavailable")) update.resolutionReason = null;
    let routeNotify = false;
    let lines = requestLines(r);

    if (action === "edit" || action === "submit") {
      if (input.draft) {
        update = { ...update, ...await prepare(db, actor, input.draft) }; lines = update.lines as unknown as RequestLine[];
      }
      // Revalidate saved drafts as well as new form data on every submission.
      const prepared = await prepare(db, actor, input.draft ?? { purpose: r.purpose as "sample" | "company", territoryId: r.territoryId, requestedForUserId: r.requestedForUserId,
        priority: r.priority as "normal" | "urgent", reason: r.reason, notes: r.notes, neededBy: r.neededBy?.toISOString(), lines: draftLines(lines) });
      update = { ...update, ...prepared, status: action === "submit" ? "pending" : "draft", revision: r.status === "draft" ? r.revision : r.revision + 1 };
      if (action === "submit") { update = { ...update, ...await resolveRoute(db, actor, prepared), submittedAt: new Date() }; routeNotify = true; }
    } else if (action === "withdraw" || action === "return" || action === "reject") {
      update.status = ({ withdraw: "withdrawn", return: "returned", reject: "rejected" })[action]; update.currentApproverId = null; update.resolutionReason = null;
    } else if (action === "forward") {
      const route = r.route as string[];
      const index = route.indexOf(r.currentApproverId!);
      const next = r.stage === "head" ? r.centralId : route[index + 1];
      const nextStage = r.stage === "head" ? "central" : next === r.headId ? "head" : "manager";
      const valid = await eligible(db, actor.tenantId, next ?? null, [r.createdById, r.requestedForUserId], nextStage === "central" ? "central" : "any");
      update.currentApproverId = valid ? next : null; update.stage = nextStage;
      update.resolutionReason = valid ? null : "The next required reviewer is unavailable or ineligible. Admin assignment is required."; routeNotify = true;
    } else if (action === "resolve_product") {
      if (r.stage !== "central" || (!actor.custodian && r.currentApproverId !== actor.sub)) fail(403, "Only store staff or the assigned final approver can link requested products.");
      if (!input.lineId || (!!input.existingProductId === (input.createProduct === true))) fail(400, "Choose one unresolved line and either link an existing product or create its Product Master record.");
      const line = lines.find(candidate => candidate.lineId === input.lineId);
      if (!line || line.productId) fail(400, "Choose an unresolved requested product.");
      let product;
      if (input.existingProductId) {
        product = await db.product.findFirst({ where: { tenantId: actor.tenantId, id: input.existingProductId } });
        if (!product) fail(400, "The selected Product Master record is unavailable.");
      } else {
        if (!actor.custodian && !(actor.admin && await permissionForUser(actor, "products") === "full")) fail(403, "Product Master administration is required to create a product. You may link an existing product instead.");
        const proposed = line.requestedProduct;
        if (!proposed) fail(409, "The submitted Product Master snapshot is missing. Return the request for correction.");
        const setup = { ...proposed, ...input.productDetails };
        if (!setup.mrp) fail(400, "MRP is required before creating a Product Master record. Linking an existing product does not require it.");
        if (setup.principalId && !await db.principal.findFirst({ where: { tenantId: actor.tenantId, id: setup.principalId } })) fail(400, "The selected principal is unavailable.");
        const duplicate = await db.product.findFirst({ where: { tenantId: actor.tenantId, name: { equals: proposed.name, mode: "insensitive" } } });
        if (duplicate) fail(409, `A Product Master record named ${duplicate.name} already exists. Link that product instead.`);
        product = await db.product.create({ data: { tenantId: actor.tenantId, name: proposed.name, category: proposed.category, mrp: setup.mrp,
          ...await productUnitChange(db,actor.tenantId,setup),wholePackSampling:!!setup.quantityUnit,
          packSize: proposed.packSize, principalId: setup.principalId ?? null, stock: 0 } });
        line.requestedProduct = setup;
      }
      if (lines.some(candidate => candidate.lineId !== line.lineId && candidate.productId === product.id)) fail(409, "That Product Master record is already present in this request. Return the request so the quantities can be combined.");
      lines = lines.map(candidate => candidate.lineId === line.lineId ? { ...candidate, productId: product.id, name: product.name,
        unit: unitMetadata(product).quantityUnitPlural,unitSnapshot:unitSnapshot(product), catalogStatus: "linked" as const, resolvedAt: new Date().toISOString(), resolvedById: actor.sub } : candidate);
      update.lines = asJson(lines);
    } else if (action === "approve") {
      if (r.stage !== "central" || r.currentApproverId !== actor.sub) fail(403, "Only the assigned final approver can approve.");
      if (lines.some(line => !line.productId)) fail(409, "Resolve every requested product in Product Master before approval.");
      const quantities = input.quantities ?? lines.map(l => ({ lineId: l.lineId, productId: l.productId ?? undefined, quantity: l.requested }));
      const quantityKeys = quantities.map(q => q.lineId ?? q.productId);
      if (quantities.length !== lines.length || new Set(quantityKeys).size !== lines.length) fail(400, "Provide one approved quantity per request line.");
      lines = lines.map(l => { const q = quantities.find(q => (q.lineId && q.lineId === l.lineId) || (!q.lineId && q.productId === l.productId))?.quantity;
        if (q == null || q > l.requested) fail(400, "Approved quantities cannot exceed the request.");
        if (q < l.requested && input.comment.length < 2) fail(400, "Explain any reduced approval quantity."); return { ...l, approved: q }; });
      if (!lines.some(l => l.approved > 0)) fail(400, "Approve at least one unit, or reject the request.");
      update = { ...update, lines: asJson(lines), status: "approved", currentApproverId: null, resolutionReason: null, fulfilmentStatus: "waiting_for_stock" };
      if (!(await custodianIds(actor.tenantId)).length) update.resolutionReason = "Fulfilment unavailable—administrator action required. Add people in Settings, Warehouse staff, or configure a store department in HRMS integration settings.";
    } else if (action === "assign") {
      if (!input.userId) fail(400, "Choose an owner.");
      const stage = input.stage ?? r.stage;
      if (!await eligible(db, actor.tenantId, input.userId, r.status === "pending" ? [r.createdById, r.requestedForUserId] : [], r.status === "approved" ? "fulfilment" : stage === "central" ? "central" : "any")) fail(400, "The chosen owner is not eligible.");
      update.resolutionReason = null;
      if (r.status === "approved") update.fulfilmentOwnerId = input.userId;
      else {
        update.currentApproverId = input.userId; update.stage = stage;
        if (stage === "head") update.headId = input.userId;
        if (stage === "central") update.centralId = input.userId;
        // Admin assignment is an explicit audited route override, not an implicit hierarchy rewrite.
        const tail = stage === "central" ? [] : stage === "head" ? [r.centralId] : [r.headId, r.centralId];
        update.route = asJson([input.userId, ...tail.filter((v): v is string => !!v && v !== input.userId)]); routeNotify = true;
      }
    } else if (action === "wait") {
      if (!input.expectedAt) fail(400, "Date required", { fieldErrors: { expectedAt: "Date required" } });
      const tenant = await db.tenant.findUnique({ where: { id: actor.tenantId }, select: { settings: true } });
      const settings = tenant?.settings as Record<string, unknown> | null;
      let timezone = typeof settings?.timezone === "string" ? settings.timezone : "Asia/Kolkata";
      try { new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date()); } catch { timezone = "Asia/Kolkata"; }
      const todayParts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
      const todayPart = (type: string) => todayParts.find(part => part.type === type)?.value ?? "";
      const today = `${todayPart("year")}-${todayPart("month")}-${todayPart("day")}`;
      if (input.expectedAt <= today) fail(400, "Choose a future date", { fieldErrors: { expectedAt: "Choose a future date" } });
      update.expectedAt = new Date(`${input.expectedAt}T12:00:00.000Z`);
    } else {
      const moves = await db.stockRequestMovement.findMany({ where: { tenantId: actor.tenantId, requestId: id } });
      const line = lines.find(l => l.productId && l.productId === input.productId);
      const movement = moves.find(m => m.id === input.movementId);
      if (action === "allocate" || action === "warehouse_receive") {
        if (!line?.productId || !input.quantity) fail(400, "Select a resolved request product and positive quantity.");
        const committed = moves.filter(m => m.productId === line.productId && !["released", "warehouse_supply"].includes(m.state)).reduce((n, m) => n + m.quantity - m.reconciledQty, 0);
        if ((action === "allocate" || r.purpose === "company") && input.quantity > line.approved - line.cancelled - committed) fail(400, "Quantity exceeds the approved outstanding balance.");
        if (action === "warehouse_receive" && r.purpose === "sample") {
          const supplied = moves.filter(m => m.productId === line.productId && m.state === "warehouse_supply").reduce((n, m) => n + m.quantity, 0);
          if (input.quantity > line.approved - line.cancelled - supplied) fail(400, "Request-linked warehouse receipts cannot exceed approved quantities. Receive unrelated replenishment through Inventory Hub.");
        }
        if (action === "allocate") {
          let allocation;
          try {
            allocation = await allocateBatchStock(db, {
              tenantId: actor.tenantId, productId: line.productId, quantity: input.quantity,
              actorId: actor.sub, referenceType: "stock_request", referenceId: id,
              mutationId: input.mutationId, requestedBatchId: input.batchId,
              override: input.overrideFefo, overrideReason: input.comment,
              overrideAuthorized: actor.custodian || actor.batchesFull,
              stockClass: r.purpose === "sample" ? "free_sample" : "saleable",
            });
          } catch (error) {
            if (error instanceof InventoryControlError) throw error;
            throw error;
          }
          for (const row of allocation.allocations) await db.stockRequestMovement.create({ data: {
            tenantId: actor.tenantId, requestId: id, productId: line.productId,
            batchId: row.batchId, quantity: row.quantity,
          } });
        } else {
          if (!input.batchNo || !input.expiryDate) fail(400, "Provide a batch number and expiry date.");
          let batch;
          try {
            batch = await receiveBatch(db, { tenantId: actor.tenantId, productId: line.productId,
              batchNo: input.batchNo, expiryDate: input.expiryDate, quantity: input.quantity,
              actorId: actor.sub, reason: input.comment || `Received for ${r.reference}`,
              referenceType: "stock_request_receipt", referenceId: id,
              idempotencyKey: `stock-request-receipt:${id}:${input.mutationId}`,
              stockClass: r.purpose === "sample" ? "free_sample" : "saleable" });
          } catch (error) {
            if (error instanceof InventoryControlError) throw error;
            throw error;
          }
          await db.stockRequestMovement.create({ data: { tenantId: actor.tenantId, requestId: id, productId: line.productId, batchId: batch.id, quantity: input.quantity,
            state: r.purpose === "company" ? "received" : "warehouse_supply", receivedQty: r.purpose === "company" ? input.quantity : 0, receivedAt: new Date(), tracking: input.tracking } });
        }
      } else if (action === "close") {
        if (moves.some(m => ["dispatched", "discrepancy"].includes(m.state))) fail(409, "Resolve shipments and discrepancies before closing the remainder.");
        for (const m of moves.filter(m => m.state === "reserved")) { await releaseFree(db, m, actor.sub, input.mutationId, input.comment); await db.stockRequestMovement.update({ where: { id: m.id }, data: { state: "released" } }); }
        lines = lines.map(l => ({ ...l, cancelled: l.approved - moves.filter(m => m.productId === l.productId).reduce((n, m) => n + m.receivedQty, 0) }));
        update.lines = asJson(lines);
      } else {
        if (!movement) fail(400, "Select a movement belonging to this request.");
        if (action === "release" || action === "dispatch") {
          if (movement.state !== "reserved") fail(409, "Only a current reservation can be released or dispatched.");
          if (action === "release") await releaseFree(db, movement, actor.sub, input.mutationId, input.comment);
          else {
            const batch = await db.productBatch.findFirst({ where: { tenantId: actor.tenantId, id: movement.batchId, status: "active", expiryDate: { gte: await usableExpiryFloor(db, actor.tenantId) } } });
            if (!batch) fail(409, "Reserved batch has expired or is no longer active. Release and reallocate it.");
            await recordBatchMovement(db, {
              tenantId: actor.tenantId, productId: movement.productId, batchId: movement.batchId,
              type: "dispatch", quantityDelta: 0, balanceAfter: batch.availableQty,
              idempotencyKey: `stock-request:${id}:${input.mutationId}:dispatch:${movement.id}`,
              actorId: actor.sub, referenceType: "stock_request_dispatch", referenceId: movement.id,
              metadata: { quantity: movement.quantity },
            });
          }
          await db.stockRequestMovement.update({ where: { id: movement.id }, data: { state: action === "release" ? "released" : "dispatched", dispatchedAt: action === "dispatch" ? new Date() : null, tracking: input.tracking } });
        } else if (action === "receive") {
          if (movement.state !== "dispatched" || input.acceptedQty == null || input.acceptedQty > movement.quantity) fail(400, "Enter the quantity accepted from this dispatched shipment.");
          if (input.acceptedQty < movement.quantity && input.comment.length < 2) fail(400, "Explain missing or damaged units.");
          const batch = await db.productBatch.findFirst({ where: { tenantId: actor.tenantId, id: movement.batchId, productId: movement.productId, status: "active", expiryDate: { gte: await usableExpiryFloor(db, actor.tenantId) } } });
          if (input.acceptedQty > 0 && !batch) fail(409, "Batch is no longer usable. Record zero accepted and explain the discrepancy.");
          if (!r.territoryId) fail(409, "Sample destination is missing.");
          if (input.acceptedQty > 0) {
            await db.territorySampleStock.upsert({ where: { territoryId_productId_batchId: { territoryId: r.territoryId, productId: movement.productId, batchId: movement.batchId } },
              create: { tenantId: actor.tenantId, territoryId: r.territoryId, productId: movement.productId, batchId: movement.batchId, onHand: input.acceptedQty }, update: { onHand: { increment: input.acceptedQty } } });
            await db.sampleStockTxn.create({ data: { tenantId: actor.tenantId, territoryId: r.territoryId, productId: movement.productId, batchId: movement.batchId, quantity: input.acceptedQty, unitSnapshot: unitSnapshot(lines.find(line => line.productId === movement.productId)?.unitSnapshot), type: "transfer_in", holderUserId: actor.sub, actorRole: actor.role, note: `${r.reference}; movement=${movement.id}; receipt=${input.mutationId}` } });
          }
          await db.stockRequestMovement.update({ where: { id: movement.id }, data: { receivedQty: input.acceptedQty, state: input.acceptedQty === movement.quantity ? "received" : "discrepancy", receivedAt: new Date() } });
        } else if (action === "reconcile") {
          if (movement.state !== "discrepancy" || !input.resolution) fail(400, "Choose return or write-off for the discrepancy.");
          const remainder = movement.quantity - movement.receivedQty;
          if (input.resolution === "return") await releaseFree(db, { ...movement, quantity: remainder }, actor.sub, input.mutationId, input.comment);
          await db.stockRequestMovement.update({ where: { id: movement.id }, data: { state: "reconciled", reconciledQty: remainder } });
        }
      }
      const after = await db.stockRequestMovement.findMany({ where: { tenantId: actor.tenantId, requestId: id } });
      update.fulfilmentStatus = fulfilmentState(lines, after);
    }
    r = await db.stockRequest.update({ where: { id }, data: update });
    await closeApprovalNotifications(db, actor.tenantId, "stock_request", id, previous);
    await history(db, r, action, actor.sub, JSON.stringify({
      text: input.comment,
      lineId: input.lineId,
      productId: input.productId ?? input.existingProductId,
      productSetup: action === "resolve_product"
        ? requestLines(r).find(line => line.lineId === input.lineId)?.requestedProduct ?? null
        : undefined,
      quantity: input.quantity,
      movementId: input.movementId,
      acceptedQty: input.acceptedQty,
      resolution: input.resolution,
    }), previous);
    if (routeNotify) await routingNotice(db, r, action === "submit");
    else if (action === "withdraw") await event(db, r, "withdrawn", [previous]);
    else if (action === "resolve_product") await event(db, r, "product_resolved", [r.createdById, r.requestedForUserId, r.currentApproverId]);
    else if (action !== "edit") {
      // On final approval the request becomes the warehouse's problem, so the
      // whole custody department is told — this is the "it reaches the
      // department once every level has signed off" alert. Addressed to
      // concrete ids, never a broadcast, so `visibleTo` shows it to each of
      // them whatever their role and no alert-type whitelist has to change.
      const custody = ["approve", "receive", "reconcile"].includes(action) ? await custodianIds(actor.tenantId) : [];
      await event(db, r, action, [r.createdById, r.requestedForUserId, ...custody, ...(action === "dispatch" ? [r.receiverId] : [])]);
      if (action === "approve" && r.resolutionReason) await routingNotice(db, r, false);
    }
    return { id: r.id, reference: r.reference, version: r.version, status: r.status, fulfilmentStatus: r.fulfilmentStatus };
  });
}
