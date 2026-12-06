import { upsertDayDcr } from "./daily-dcr.service.js";
import { reportingApprovalSubjects, closeApprovalNotifications } from "./reporting-approval.service.js";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db.js";
import { type AuthContext, isTenantAdmin, visibleRepIds, writableTerritoryIds } from "../lib/access-control.js";
import { isCustodian, custodianIds, custodyDepartmentIds, custodyUserWhere } from "./inventory-custody.service.js";
import { accessAtLeast, permissionFor, permissionForUser } from "../routes/rbac.js";
import {
  allocateBatchStock, InventoryControlError, recordBatchMovement, recomputeProductStock, releaseBatchStock,
  usableExpiryFloor,
} from "./inventory-batches.service.js";
import { ensureDraftReservations } from "./primary-draft-reservation.service.js";
import { schemeRejection, tenantSchemeTimezone } from "./scheme.service.js";
import { legacyOrderReference } from "./order-number.service.js";

type Tx = Prisma.TransactionClient;
export const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));
export function orderFail(statusCode: number, message: string, code?: string): never { throw Object.assign(new Error(message), { statusCode, ...(code ? { code } : {}) }); }
function decimalNumber(value: unknown): number | null {
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
export const workflowInclude = {
  stockist: true,
  rep: { select: { name: true, email: true } },
  scheme: true,
  items: { include: { product: true } },
  allocations: true,
  shipments: true,
  payments: { orderBy: { createdAt: "desc" as const } },
} as const;
export type WorkflowOrder = Prisma.OrderGetPayload<{ include: typeof workflowInclude }>;

export async function orderActor(user: AuthContext) {
  const active = await prisma.user.findFirst({ where: { id: user.sub, tenantId: user.tenantId, accountStatus: "ACTIVE" }, select: { id: true } });
  if (!active) orderFail(403, "An active account is required.");
  const [store, access, fulfilmentAccess, batchAccess] = await Promise.all([
    isCustodian(user),
    permissionFor(user.tenantId, user.role, "orders"),
    permissionFor(user.tenantId, user.role, "order_fulfilment"),
    permissionForUser(user, "batches"),
  ]);
  return { ...user, admin: isTenantAdmin(user), store, access, fulfilmentAccess, batchAccess, approvalSubjects: await reportingApprovalSubjects(user.tenantId, user.sub, "orders") };
}
type Actor = Awaited<ReturnType<typeof orderActor>>;

/** A mobile retry and its original HTTP request use the same submission key.
 * The receipt commits with the order/balance, never in a later transaction. */
export async function orderWriteOnce<T>(user: AuthContext, key: unknown, resource: string, payload: unknown, write: (db: Tx) => Promise<T>): Promise<T> {
  const submissionKey = key == null ? null : z.string().min(8).max(150).parse(key);
  const fingerprint = createHash("sha256").update(JSON.stringify({ resource, payload })).digest("hex");
  return prisma.$transaction(async db => {
    if (submissionKey) {
      await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`order-write:${user.tenantId}:${user.sub}:${submissionKey}`}))`;
      const prior = await db.orderMutation.findUnique({ where: { tenantId_userId_key: { tenantId: user.tenantId, userId: user.sub, key: submissionKey } } });
      if (prior) {
        if (prior.fingerprint !== fingerprint) orderFail(409, "Submission key already used for different content.");
        return prior.response as T;
      }
    }
    const response = await write(db);
    if (submissionKey) await db.orderMutation.create({ data: { tenantId: user.tenantId, userId: user.sub, key: submissionKey, fingerprint, response: json(response) } });
    return response;
  }, { timeout: 30000 });
}

export async function orderScope(actor: Actor): Promise<Prisma.OrderWhereInput> {
  if (actor.admin && (actor.access !== "none" || actor.fulfilmentAccess !== "none")) return { tenantId: actor.tenantId };
  // An order writer always retains access to their own order. Fulfilment
  // permission adds team visibility; it must never replace the creator scope,
  // otherwise an MR with Orders Write but no fulfilment module cannot confirm,
  // cancel a draft, or request withdrawal of their own pending order.
  const reps = actor.fulfilmentAccess !== "none" && !actor.store
    ? await visibleRepIds(actor, { includeSelf: true })
    : [actor.sub];
  return { tenantId: actor.tenantId, OR: [
    ...(reps === null ? [{}] : reps.length ? [{ repId: { in: reps } }] : []),
    { currentApproverId: actor.sub },
    { repId: { in: actor.approvalSubjects ?? [] } },
    ...(actor.store ? [{ approvalStatus: "approved" }] : []),
  ] };
}

export async function assertOrderStockist(user: AuthContext, stockistId: string, db: Tx = prisma) {
  const ids = await writableTerritoryIds(user);
  const stockist = await db.stockist.findFirst({ where: { id: stockistId, tenantId: user.tenantId, isActive: true,
    territoryId: ids === null ? { not: null } : { in: ids } } });
  if (!stockist || !await db.territory.findFirst({ where: { id: stockist.territoryId!, tenantId: user.tenantId }, select: { id: true } })) {
    orderFail(403, "Select an active Stockist in an assigned territory with a valid territory mapping.");
  }
  return stockist;
}

import { unitSnapshot } from './product-units.js';

export function quantities(order: Pick<WorkflowOrder, "items" | "allocations">) {
  return order.items.map(line => {
    const moves = order.allocations.filter(a => a.lineId === line.id);
    const sum = (states: string[]) => moves.filter(a => states.includes(a.state)).reduce((n, a) => n + a.quantity, 0);
    const ordered = line.quantity + line.freeQty;
    const reserved = sum(["reserved"]), dispatched = sum(["dispatched", "delivered"]), delivered = sum(["delivered"]);
    return { unitSnapshot: line.unitSnapshot ?? unitSnapshot(), lineId: line.id, productId: line.productId, name: line.product.name, ordered, reserved, dispatched, delivered,
      outstanding: ordered - delivered, availableToAllocate: ordered - reserved - dispatched };
  });
}

export function orderActions(actor: Actor, order: Pick<WorkflowOrder, "repId" | "status" | "approvalStatus" | "currentApproverId" | "workflowVersion" | "items" | "allocations" | "shipments" | "cancellationReason" | "paidAmount" | "totalValue" | "totalValueWithGst">): string[] {
  if (order.status === "cancelled" || order.approvalStatus === "rejected") return [];
  const total = Number(order.totalValueWithGst ?? order.totalValue);
  const outstanding = Math.max(0, total - Number(order.paidAmount));
  const canRecordPayment = (actor.store || actor.admin && actor.access === "full") && outstanding > 0.009;
  if (order.workflowVersion < 2) return [
    ...(actor.admin && actor.fulfilmentAccess === "full" ? ["reconcile_legacy"] : []),
    ...(canRecordPayment ? ["record_payment"] : []),
  ];
  const actions: string[] = [];
  const writer = (!actor.store || actor.admin) && accessAtLeast(actor.access, "write") && (order.repId === actor.sub || actor.admin);
  if (writer && ["draft", "returned"].includes(order.approvalStatus)) actions.push("edit", "confirm");
  if (writer && order.status === "draft") actions.push("cancel_draft");
  if (order.approvalStatus === "pending" && (order.currentApproverId === actor.sub || actor.approvalSubjects?.includes(order.repId)) && order.repId !== actor.sub) actions.push(...(order.allocations.some(a => ["dispatched", "delivered"].includes(a.state)) ? ["approve"] : ["approve", "return", "reject"]));
  if (actor.admin && actor.fulfilmentAccess === "full" && ["pending", "admin_resolution"].includes(order.approvalStatus)) actions.push("assign");
  if (writer && order.status === "confirmed" && order.approvalStatus === "pending" && !order.cancellationReason) actions.push("request_cancellation");
  if (order.approvalStatus === "approved" && actor.store) {
    const lineQuantities = quantities(order);
    const reservations = order.allocations.filter(allocation => allocation.state === "reserved");
    const dispatchedShipments = order.shipments.filter(shipment => shipment.status === "dispatched");
    const deliverableShipments = order.shipments.filter(shipment => ["dispatched", "in_transit"].includes(shipment.status));
    if (lineQuantities.some(line => line.availableToAllocate > 0)) actions.push("allocate", "wait");
    if (reservations.length) actions.push("dispatch", "release");
    if (dispatchedShipments.length) actions.push("in_transit");
    if (deliverableShipments.length) actions.push("deliver", "discrepancy");
  }
  if ((actor.store || actor.admin && actor.fulfilmentAccess === "full") && !order.allocations.some(a => ["dispatched", "delivered"].includes(a.state))) actions.push("cancel");
  if (order.cancellationReason && (actor.store || actor.admin && actor.fulfilmentAccess === "full")) actions.push("decline_cancellation");
  if (canRecordPayment) actions.push("record_payment");
  return actions;
}

export async function workflowView(order: WorkflowOrder, actor: Actor) {
  const [holder, departments, history] = await Promise.all([
    order.currentApproverId ? prisma.user.findFirst({ where: { id: order.currentApproverId, tenantId: order.tenantId }, select: { id: true, name: true } }) : null,
    custodyDepartmentIds(order.tenantId),
    prisma.approvalStep.findMany({ where: { tenantId: order.tenantId, entityType: "primary_order", entityId: order.id }, orderBy: { createdAt: "asc" } }),
  ]);
  const members = await prisma.user.findMany({ where: custodyUserWhere(order.tenantId, departments), select: { departmentName: true } });
  const reason = order.workflowVersion < 2 ? "Legacy inventory reconciliation required before further fulfilment." : order.resolutionReason ?? (order.approvalStatus === "approved" && !members.length ? "Fulfilment unavailable: no active warehouse staff." : null);
  const complete = ["delivered", "cancelled"].includes(order.status) || order.approvalStatus === "rejected";
  const total = decimalNumber(order.totalValueWithGst ?? order.totalValue) ?? 0;
  const paid = decimalNumber(order.paidAmount) ?? 0;
  const canApplyCredit = (actor.store || actor.admin && actor.access === "full") && Number(order.stockist.creditBalance) > 0.009 && total - paid > 0.009;
  const lineQuantities = quantities(order);
  const hasUnallocated = lineQuantities.some(line => line.availableToAllocate > 0);
  const hasReserved = order.allocations.some(allocation => allocation.state === "reserved");
  const hasAnyShipment = order.shipments.some(shipment => ["dispatched", "in_transit", "delivered"].includes(shipment.status));
  const allDispatched = lineQuantities.length > 0 && lineQuantities.every(line => line.dispatched >= line.ordered);
  const allInTransit = hasAnyShipment && order.shipments
    .filter(shipment => ["dispatched", "in_transit", "delivered"].includes(shipment.status))
    .every(shipment => ["in_transit", "delivered"].includes(shipment.status));
  const allDelivered = lineQuantities.length > 0 && lineQuantities.every(line => line.delivered >= line.ordered);
  const allocationBlocked = order.approvalStatus !== "approved"
    ? "Manager approval is required before warehouse allocation."
    : hasUnallocated && !members.length
      ? "No active warehouse staff are available."
      : null;
  type StepState = "pending" | "current" | "completed" | "blocked";
  const stepFacts: Array<{ key: string; label: string; completed: boolean; blocked?: string | null; completedAt?: Date | null }> = [
    {
      key: "approval",
      label: "Manager approval",
      completed: order.approvalStatus === "approved",
      blocked: order.approvalStatus === "rejected" ? order.cancelReason ?? "Order was rejected." : null,
      completedAt: order.approvalStatus === "approved" ? [...history].reverse().find(step => step.action === "approve")?.createdAt ?? null : null,
    },
    {
      key: "allocation",
      label: "Stock allocation",
      completed: order.approvalStatus === "approved" && !hasUnallocated,
      blocked: order.approvalStatus === "approved" ? allocationBlocked : null,
      completedAt: !hasUnallocated && order.allocations.length ? order.allocations.reduce<Date | null>((latest, allocation) => !latest || allocation.createdAt > latest ? allocation.createdAt : latest, null) : null,
    },
    {
      key: "dispatch",
      label: "Dispatch",
      completed: order.approvalStatus === "approved" && allDispatched,
      blocked: order.approvalStatus === "approved" && !hasUnallocated && !hasReserved && !hasAnyShipment ? "No dispatchable reservation is available." : null,
      completedAt: order.shipments.reduce<Date | null>((latest, shipment) => shipment.dispatchedAt && (!latest || shipment.dispatchedAt > latest) ? shipment.dispatchedAt : latest, null),
    },
    {
      key: "transit",
      label: "In transit",
      completed: order.approvalStatus === "approved" && allInTransit,
      blocked: null,
      completedAt: null,
    },
    {
      key: "delivery",
      label: "Delivery",
      completed: order.approvalStatus === "approved" && allDelivered,
      blocked: null,
      completedAt: order.shipments.reduce<Date | null>((latest, shipment) => shipment.deliveredAt && (!latest || shipment.deliveredAt > latest) ? shipment.deliveredAt : latest, null),
    },
  ];
  // Progress is a dependency chain. The old implementation independently
  // evaluated every step, so a draft FEFO hold could make Dispatch current
  // while Manager approval was also current. Only the first incomplete,
  // unblocked step may be current.
  let currentAssigned = false;
  const steps = stepFacts.map((step, index) => {
    let state: StepState = "pending";
    let stepReason: string | null = null;
    if (step.completed) state = "completed";
    else if (step.blocked && stepFacts.slice(0, index).every(previous => previous.completed)) {
      state = "blocked";
      stepReason = step.blocked;
    } else if (!currentAssigned && stepFacts.slice(0, index).every(previous => previous.completed)) {
      state = "current";
      currentAssigned = true;
    }
    if (state === "pending") {
      stepReason = index === 1 ? "Manager approval is required first."
        : index === 2 ? "Complete stock allocation first."
        : index === 3 ? "Dispatch all approved quantities first."
        : index === 4 ? "Move dispatched shipments forward first."
        : null;
    }
    return { key: step.key, label: step.label, state, reason: stepReason, completedAt: step.completedAt ?? null };
  });
  return { ...order,
    orderNumber: order.orderNumber ?? legacyOrderReference(order.id),
    totalValue: decimalNumber(order.totalValue) ?? 0,
    taxableValue: decimalNumber(order.taxableValue),
    totalGst: decimalNumber(order.totalGst),
    totalValueWithGst: total,
    paidAmount: paid,
    outstandingAmount: Math.max(0, total - paid),
    paymentStatus: paid <= 0 ? "unpaid" : paid >= total - 0.01 ? "paid" : "partial",
    payments: order.payments.map(payment => ({
      id: payment.id,
      amount: Number(payment.amount),
      appliedAmount: Number(payment.appliedAmount ?? payment.amount),
      creditAmount: Number(payment.creditAmount ?? 0),
      source: payment.source,
      mode: payment.mode,
      collectionDate: payment.collectionDate,
      reference: payment.reference,
      proofAvailable: !!payment.proofKey,
      createdAt: payment.createdAt,
    })),
    stockist: { id: order.stockist.id, name: order.stockist.name, city: order.stockist.city, address: order.stockist.address, phone: order.stockist.phone, phone2: order.stockist.phone2, territoryId: order.stockist.territoryId, creditBalance: Number(order.stockist.creditBalance) },
    stockistCreditBalance: Number(order.stockist.creditBalance),
    batches: actor.store || actor.admin ? await prisma.productBatch.findMany({ where: { tenantId: order.tenantId, productId: { in: order.items.map(i => i.productId) }, stockClass: "saleable", ...(order.workflowVersion < 2 ? {} : { status: "active" as const, expiryDate: { gte: await prisma.$transaction(db => usableExpiryFloor(db, order.tenantId)) } }) }, select: { id: true, productId: true, batchNo: true, availableQty: true, expiryDate: true, firstReceivedAt: true }, orderBy: [{ expiryDate: "asc" }, { firstReceivedAt: "asc" }, { batchNo: "asc" }] }) : [],
    reviewers: actor.admin ? await prisma.user.findMany({ where: { tenantId: order.tenantId, accountStatus: "ACTIVE", id: { not: order.repId } }, select: { id: true, name: true }, orderBy: { name: "asc" } }) : [],
    items: order.items.map(i => ({
      ...i,
      unitPrice: decimalNumber(i.unitPrice) ?? 0,
      discount: decimalNumber(i.discount) ?? 0,
      schemeDiscount: decimalNumber(i.schemeDiscount) ?? 0,
      pts: decimalNumber(i.pts),
      gstPercent: decimalNumber(i.gstPercent),
      cgst: decimalNumber(i.cgst),
      sgst: decimalNumber(i.sgst),
    })),
    allowedActions: [...orderActions(actor, order), ...(canApplyCredit ? ["apply_credit"] : [])], quantities: lineQuantities, history,
    workflow: { phase: complete ? "complete" : reason ? "admin_resolution" : order.approvalStatus === "approved" ? "fulfilment" : "approval",
      stage: order.approvalStatus === "approved" ? "store_department" : "manager", holder: order.approvalStatus === "approved" ? { type: "department", name: [...new Set(members.map(m => m.departmentName).filter(Boolean))].join(", ") || "Store department", ids: departments } : holder, reason, steps },
  };
}

export async function primaryHistory(db: Tx, order: { id: string; tenantId: string }, action: string, actorId: string | null, comment?: string, toUserId?: string | null, fromUserId?: string | null) {
  await db.approvalStep.create({ data: { tenantId: order.tenantId, entityType: "primary_order", entityId: order.id, action, actorId, comment, toUserId, fromUserId } });
}
export async function primaryEvent(db: Tx, order: { id: string; tenantId: string; version: number; orderNumber?: string | null; repId?: string; stockist?: { name: string } }, action: string, users: Array<string | null>, actionable = false) {
  const warehouse = new Set(await custodianIds(order.tenantId));
  for (const userId of new Set(users.filter((id): id is string => !!id))) {
    const eventKey = `${order.id}:${order.version}:${action}:${userId}`;
    const title = `Order ${action.replaceAll("_", " ")}`;
    const visibleBody = `${order.stockist?.name ?? "Stockist order"} · ${order.orderNumber ?? legacyOrderReference(order.id)}`;
    const approvalAction = action === "approval_required";
    const warehouseAction = warehouse.has(userId) && ["approve", "wait", "allocate", "release", "dispatch", "in_transit", "deliver", "discrepancy", "cancel"].includes(action);
    const deepLink = approvalAction ? `/order-fulfilment?view=assigned&order=${order.id}` : warehouseAction ? `/order-fulfilment?view=fulfilment&order=${order.id}` : `/orders?order=${order.id}`;
    const workflowEvent = await db.orderWorkflowEvent.upsert({ where: { eventKey }, create: { tenantId: order.tenantId, orderId: order.id, userId, eventKey, title, body: visibleBody, actionable }, update: {} });
    await (db as any).notification?.upsert({
      where: { tenantId_userId_dedupeKey: { tenantId: order.tenantId, userId, dedupeKey: `order-event:${workflowEvent.id}` } },
      create: {
        id: workflowEvent.id, tenantId: order.tenantId, userId, type: "primary_order", category: "approval",
        severity: action.includes("reject") || action.includes("attention") ? "warning" : "info",
        title, body: visibleBody, deepLink,
        sourceType: "primary_order", sourceEntityId: order.id,
        dedupeKey: `order-event:${workflowEvent.id}`, pushRequired: false, pushStatus: "delegated",
      },
      update: {},
    });
  }
}
export async function orderAdmins(db: Tx, tenantId: string) {
  const candidates = await db.user.findMany({ where: { tenantId, accountStatus: "ACTIVE", role: { in: ["admin", "super_admin"] } }, select: { id: true, role: true } });
  const eligible = await Promise.all(candidates.map(async u => await permissionFor(tenantId, u.role, "orders") === "full" ? u.id : null));
  return eligible.filter((id): id is string => id !== null);
}

export async function confirmPrimary(db: Tx, order: WorkflowOrder, actor: Actor) {
  if (!orderActions(actor, order).includes("confirm")) orderFail(403, "You cannot confirm this order.");
  await assertOrderStockist(actor, order.stockistId, db);
  if (order.schemeId) {
    const scheme = await db.salesScheme.findFirst({ where: { id: order.schemeId, tenantId: order.tenantId }, include: { products: { select: { id: true } } } });
    if (!scheme) orderFail(422, "The selected scheme no longer exists. Refresh or remove it before confirming.", "scheme_changed");
    const timezone = await tenantSchemeTimezone(db, order.tenantId);
    const rejection = schemeRejection(scheme, { now: new Date(), timezone, orderKind: "primary" });
    if (rejection) orderFail(422, rejection, !scheme.isActive ? "scheme_inactive" : rejection.toLowerCase().includes("expired") ? "scheme_expired" : "scheme_not_applicable");
    if (order.schemeVersion == null || order.schemeVersion !== scheme.version || order.schemeSnapshot == null) {
      orderFail(409, "The selected scheme changed after this draft was priced. Refresh the draft and review its totals.", "scheme_changed");
    }
  }
  // Confirmation promotes the existing draft hold; it never deducts stock a
  // second time. An expired/unreserved legacy draft is re-reserved atomically.
  await ensureDraftReservations(db, order, actor.sub, `confirm:${order.version}`);
  const creator = await db.user.findFirst({ where: { id: order.repId, tenantId: order.tenantId, accountStatus: "ACTIVE" }, select: { managerId: true } });
  const manager = creator?.managerId && creator.managerId !== order.repId ? await db.user.findFirst({ where: { id: creator.managerId, tenantId: order.tenantId, accountStatus: "ACTIVE" }, select: { id: true, managerId: true } }) : null;
  // Detect cycles in the reporting chain before recording an assignment.
  const seen = new Set([order.repId]); let next: string | null | undefined = manager?.id; let valid = !!manager;
  for (let depth = 0; next; depth++) {
    if (depth >= 32 || seen.has(next)) { valid = false; break; }
    seen.add(next);
    next = (await db.user.findFirst({ where: { id: next, tenantId: order.tenantId }, select: { managerId: true } }))?.managerId;
  }
  const updated = await db.order.update({ where: { id: order.id }, data: { status: "confirmed", approvalStatus: valid ? "pending" : "admin_resolution", currentApproverId: valid ? manager!.id : null,
    resolutionReason: valid ? null : "An active independent reporting manager is required.", revision: { increment: 1 }, version: { increment: 1 }, confirmedSnapshot: json({ items: order.items, scheme: order.schemeSnapshot, stockist: { id: order.stockist.id, name: order.stockist.name, address: order.stockist.address, city: order.stockist.city, phone: order.stockist.phone }, totalValue: order.totalValue, totalValueWithGst: order.totalValueWithGst, confirmedAt: new Date() }) }, include: workflowInclude });
  await upsertDayDcr(db, { tenantId: order.tenantId, repId: order.repId, date: order.orderDate, orderReference: `primary:${order.id}` });
  await primaryHistory(db, updated, "submitted", actor.sub, JSON.stringify({ revision: updated.revision, snapshot: updated.confirmedSnapshot }), updated.currentApproverId);
  await primaryEvent(db, updated, valid ? "approval_required" : "routing_attention", valid ? [updated.currentApproverId] : [updated.repId, ...await orderAdmins(db, order.tenantId)], valid);
  return updated;
}

export const primaryActionSchema = z.object({
  version: z.number().int().nonnegative(), mutationId: z.string().min(8).max(150), reason: z.string().trim().max(2000).optional(),
  approverId: z.string().optional(), lineId: z.string().optional(), batchId: z.string().optional(), quantity: z.number().int().positive().optional(),
  allocationId: z.string().optional(), allocationIds: z.array(z.string()).min(1).max(200).optional(), releaseAll: z.boolean().optional(), shipmentId: z.string().optional(),
  shipmentItems: z.array(z.object({ allocationId: z.string(), quantity: z.number().int().positive() })).min(1).max(200).optional(),
  tracking: z.string().max(500).optional(), invoiceNo: z.string().max(100).optional(),
  overrideFefo: z.boolean().optional(),
  legacyAllocations: z.array(z.object({ lineId: z.string(), batchId: z.string(), quantity: z.number().int().positive(), openingState: z.enum(["reserved", "dispatched", "delivered"]).default("reserved"), batchAlreadyDeducted: z.boolean().default(false), stockistAlreadyCredited: z.boolean().optional() })).max(200).optional(),
});

export async function primaryAction(user: AuthContext, id: string, action: string, body: unknown) {
  const input = primaryActionSchema.parse(body); const actor = await orderActor(user);
  const fingerprint = createHash("sha256").update(JSON.stringify({ id, action, input })).digest("hex");
  return prisma.$transaction(async db => {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${user.tenantId}:${id}`}))`;
    const prior = await db.orderMutation.findUnique({ where: { tenantId_userId_key: { tenantId: user.tenantId, userId: user.sub, key: input.mutationId } } });
    if (prior) { if (prior.fingerprint !== fingerprint) orderFail(409, "Submission key already used for different content."); return prior.response; }
    const order = await db.order.findFirst({ where: { AND: [{ id }, await orderScope(actor)] }, include: workflowInclude });
    if (!order) orderFail(404, "Order not found.");
    if (order.version !== input.version) orderFail(409, "This order changed. Reload before continuing.");
    actor.approvalSubjects = await reportingApprovalSubjects(user.tenantId, user.sub, "orders", db);
    const visibleActions = orderActions(actor, order);
    // Keep the legacy allocation error contract for a crafted/stale client:
    // the UI no longer offers Allocate when every line is already covered,
    // but an authorized warehouse retry still receives the useful 400 line /
    // quantity validation below instead of a misleading permission failure.
    if (!visibleActions.includes(action) && !(action === "allocate" && actor.store && order.approvalStatus === "approved")) orderFail(403, "This action is not permitted at the current stage.");
    if (["return", "reject", "assign", "request_cancellation", "decline_cancellation", "cancel", "cancel_draft", "release", "discrepancy", "reconcile_legacy"].includes(action) && !input.reason) orderFail(400, "An audit reason is required.");
    const patch: Prisma.OrderUpdateInput = { version: { increment: 1 } };
    if (["approve", "return", "reject"].includes(action)) {
      if (action === "approve") {
        const creator = await db.user.findFirst({ where: { id: order.repId, tenantId: user.tenantId, accountStatus: "ACTIVE" }, select: { id: true, role: true } });
        if (!creator) orderFail(409, "The order creator is no longer active. Return or reject this order.");
        await assertOrderStockist({ sub: creator.id, tenantId: user.tenantId, role: creator.role }, order.stockistId, db);
      } else if (action === "return") {
        // Keep usable stock protected while the owner edits the returned
        // commercial revision. Editing the lines releases and rebuilds these
        // holds atomically through the draft reservation service.
        const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
        await db.orderAllocation.updateMany({
          where: { orderId: order.id, state: "reserved" },
          data: { reservationPhase: "draft_hold", expiresAt },
        });
        patch.reservationExpiresAt = expiresAt;
      } else {
        for (const a of order.allocations.filter(a => a.state === "reserved")) {
          await releaseBatchStock(db, { tenantId: order.tenantId, productId: a.productId, batchId: a.batchId,
            quantity: a.quantity, actorId: user.sub, referenceType: "primary_order", referenceId: order.id,
            mutationId: `${input.mutationId}:reject:${a.id}`, reason: input.reason });
          await db.orderAllocation.update({ where: { id: a.id }, data: { state: "released", expiresAt: null } });
        }
        patch.reservationExpiresAt = null;
      }
      patch.approvalStatus = action === "approve" ? "approved" : action === "return" ? "returned" : "rejected";
      patch.currentApproverId = null;
      patch.fulfilmentStatus = action === "approve" ? "waiting_for_stock" : "not_ready";
      if (action === "return") patch.status = "draft";
      if (action === "reject") {
        patch.status = "cancelled"; patch.cancelReason = input.reason;
        const owed = Number(order.totalValueWithGst ?? order.totalValue) - Number(order.paidAmount);
        if (owed > 0.01) await db.stockist.update({ where: { id: order.stockistId }, data: { outstandingBalance: { decrement: owed } } });
      }
      if (action === "approve" && !(await custodianIds(user.tenantId)).length) patch.resolutionReason = "Fulfilment unavailable: no active warehouse staff.";
    } else if (action === "assign") {
      const target = input.approverId && input.approverId !== order.repId ? await db.user.findFirst({ where: { id: input.approverId, tenantId: user.tenantId, accountStatus: "ACTIVE" } }) : null;
      if (!target) orderFail(400, "Select an active reviewer other than the order creator.");
      patch.currentApproverId = target.id; patch.approvalStatus = "pending"; patch.resolutionReason = null;
    } else if (action === "request_cancellation") {
      patch.cancellationReason = input.reason;
    } else if (action === "decline_cancellation") {
      patch.cancellationReason = null;
    } else if (action === "allocate") {
      if (order.cancellationReason) orderFail(409, "Resolve the cancellation request before allocation.");
      const line = quantities(order).find(l => l.lineId === input.lineId);
      if (!line || !input.quantity || input.quantity > line.availableToAllocate) orderFail(400, "Select a line and quantity within the outstanding approved amount.");
      let result;
      try {
        result = await allocateBatchStock(db, { tenantId: user.tenantId, productId: line.productId,
          quantity: input.quantity, actorId: user.sub, referenceType: "primary_order", referenceId: id,
          mutationId: input.mutationId, requestedBatchId: input.batchId,
          override: input.overrideFefo, overrideReason: input.reason,
          overrideAuthorized: actor.store || actor.batchAccess === "full" });
      } catch (error) {
        if (error instanceof InventoryControlError) throw error;
        throw error;
      }
      for (const row of result.allocations) await db.orderAllocation.create({ data: {
        tenantId: user.tenantId, orderId: id, lineId: line.lineId, productId: line.productId,
        batchId: row.batchId, quantity: row.quantity, actorId: user.sub,
      } });
    } else if (action === "release" || action === "cancel" || action === "cancel_draft") {
      const requestedReleaseIds = action === "release"
        ? input.releaseAll
          ? order.allocations.filter(a => a.state === "reserved").map(a => a.id)
          : [...new Set([...(input.allocationIds ?? []), ...(input.allocationId ? [input.allocationId] : [])])]
        : [];
      const reservations = order.allocations.filter(a => a.state === "reserved" && (action !== "release" || requestedReleaseIds.includes(a.id)));
      if (action === "release" && (!requestedReleaseIds.length || reservations.length !== requestedReleaseIds.length)) orderFail(409, "Choose current reservations to release.");
      if (action === "release" && !reservations.length) orderFail(409, "Reservation no longer available.");
      for (const a of reservations) {
        await releaseBatchStock(db, { tenantId: order.tenantId, productId: a.productId, batchId: a.batchId,
          quantity: a.quantity, actorId: user.sub, referenceType: "primary_order", referenceId: order.id,
          mutationId: `${input.mutationId}:release:${a.id}`, reason: input.reason });
        await db.orderAllocation.update({ where: { id: a.id }, data: { state: "released" } });
      }
      if (action !== "release") {
        patch.status = "cancelled"; patch.cancelReason = input.reason; patch.currentApproverId = null;
        const owed = Number(order.totalValueWithGst ?? order.totalValue) - Number(order.paidAmount);
        if (owed > 0.01) await db.stockist.update({ where: { id: order.stockistId }, data: { outstandingBalance: { decrement: owed } } });
      }
    } else if (action === "dispatch") {
      if (order.cancellationReason) orderFail(409, "Resolve the cancellation request before dispatch.");
      const ids = [...new Set(input.shipmentItems?.map(i => i.allocationId) ?? input.allocationIds ?? [])];
      if (input.shipmentItems && ids.length !== input.shipmentItems.length) orderFail(400, "Select each reservation only once.");
      const reservations = order.allocations.filter(a => ids.includes(a.id) && a.state === "reserved");
      if (!ids.length || ids.length !== reservations.length) orderFail(409, "Choose current reservations for this shipment.");
      for (const item of input.shipmentItems ?? []) if (item.quantity > reservations.find(a => a.id === item.allocationId)!.quantity) orderFail(400, "Dispatch quantity exceeds the reserved quantity.");
      const usable = await db.productBatch.count({ where: { id: { in: [...new Set(reservations.map(a => a.batchId))] }, tenantId: user.tenantId, status: "active", expiryDate: { gte: await usableExpiryFloor(db, user.tenantId) } } });
      if (usable !== new Set(reservations.map(a => a.batchId)).size) orderFail(409, "A batch is no longer usable. Release and allocate a different batch.");
      const shipment = await db.orderShipment.create({ data: { tenantId: user.tenantId, orderId: id, reference: `${order.orderNumber ?? legacyOrderReference(id)}-${order.shipments.length + 1}`, actorId: user.sub, tracking: input.tracking, invoiceNo: input.invoiceNo } });
      for (const a of reservations) {
        const quantity = input.shipmentItems?.find(i => i.allocationId === a.id)?.quantity ?? a.quantity;
        const balance = await db.productBatch.findUniqueOrThrow({ where: { id: a.batchId }, select: { availableQty: true } });
        await recordBatchMovement(db, { tenantId: user.tenantId, productId: a.productId, batchId: a.batchId,
          type: "dispatch", quantityDelta: 0, balanceAfter: balance.availableQty,
          idempotencyKey: `primary-order:${id}:${input.mutationId}:dispatch:${a.id}`,
          actorId: user.sub, referenceType: "primary_order_shipment", referenceId: shipment.id,
          metadata: { quantity } });
        if (quantity === a.quantity) await db.orderAllocation.update({ where: { id: a.id }, data: { state: "dispatched", shipmentId: shipment.id } });
        else {
          await db.orderAllocation.update({ where: { id: a.id }, data: { quantity: a.quantity - quantity } });
          await db.orderAllocation.create({ data: { tenantId: user.tenantId, orderId: id, lineId: a.lineId, productId: a.productId, batchId: a.batchId, quantity, state: "dispatched", shipmentId: shipment.id, actorId: user.sub } });
        }
      }
      patch.status = "dispatched";
    } else if (["in_transit", "deliver", "discrepancy"].includes(action)) {
      const shipment = order.shipments.find(s => s.id === input.shipmentId);
      const eligibleShipment = shipment && (action === "in_transit" ? shipment.status === "dispatched" : ["dispatched", "in_transit"].includes(shipment.status));
      if (!eligibleShipment) orderFail(409, action === "in_transit" ? "Select a dispatched shipment." : "Select a dispatched or in-transit shipment.");
      if (action === "deliver") {
        for (const a of order.allocations.filter(a => a.shipmentId === shipment.id && a.state === "dispatched")) {
          await db.stockistInventory.upsert({ where: { stockistId_productId_batchId: { stockistId: order.stockistId, productId: a.productId, batchId: a.batchId } },
            create: { tenantId: user.tenantId, stockistId: order.stockistId, productId: a.productId, batchId: a.batchId, quantity: a.quantity }, update: { quantity: { increment: a.quantity } } });
          await db.orderAllocation.update({ where: { id: a.id }, data: { state: "delivered" } });
        }
      }
      await db.orderShipment.update({ where: { id: shipment.id }, data: { status: action === "deliver" ? "delivered" : action, ...(action === "deliver" ? { deliveredAt: new Date() } : {}), note: input.reason, tracking: input.tracking } });
      if (action === "in_transit") patch.status = "in_transit";
    } else if (action === "wait") {
      if (!quantities(order).some(l => l.availableToAllocate > 0)) orderFail(409, "All approved quantities are already allocated or dispatched.");
      patch.fulfilmentStatus = "waiting_for_stock";
    }
    else if (action === "reconcile_legacy") {
      if (!input.legacyAllocations?.length || order.allocations.length) orderFail(400, "Provide the batch allocations for the quantities already deducted by the legacy order.");
      if (["dispatched", "in_transit"].includes(order.status) && !input.legacyAllocations.some(a => a.openingState !== "reserved")) orderFail(409, "Preserve the existing dispatch: record its actual shipped quantities and batches.");
      for (const line of order.items) {
        const allocations = input.legacyAllocations.filter(a => a.lineId === line.id);
        if (allocations.reduce((n, a) => n + a.quantity, 0) !== line.quantity) orderFail(400, "Legacy reconciliation must match the paid quantities previously deducted, for every line. Free units are allocated separately after approval.");
      }
      for (const a of input.legacyAllocations) {
        const line = order.items.find(l => l.id === a.lineId); if (!line) orderFail(400, "Unknown legacy order line.");
        if (a.batchAlreadyDeducted) {
          if (!await db.productBatch.count({ where: { id: a.batchId, tenantId: user.tenantId, productId: line.productId } })) orderFail(400, "The opening batch must belong to this product and tenant.");
        } else {
          const taken = await db.productBatch.updateMany({ where: { id: a.batchId, tenantId: user.tenantId, productId: line.productId, ...(a.openingState === "reserved" ? { status: "active", expiryDate: { gte: await usableExpiryFloor(db, user.tenantId) } } : {}), availableQty: { gte: a.quantity } }, data: { availableQty: { decrement: a.quantity } } });
          if (taken.count !== 1) orderFail(409, "Legacy batch availability requires correction before adoption. No company stock has been deducted again.");
        }
        const openingBatch = await db.productBatch.findUniqueOrThrow({ where: { id: a.batchId }, select: { availableQty: true } });
        await recordBatchMovement(db, { tenantId: user.tenantId, productId: line.productId, batchId: a.batchId,
          type: "legacy_opening_reservation", quantityDelta: a.batchAlreadyDeducted ? 0 : -a.quantity, balanceAfter: openingBatch.availableQty,
          idempotencyKey: `primary-order:${id}:${input.mutationId}:legacy:${a.batchId}:${a.lineId}`, actorId: user.sub,
          reason: input.reason, referenceType: "primary_order", referenceId: id, metadata: { openingState: a.openingState, batchAlreadyDeducted: a.batchAlreadyDeducted } });
        let shipmentId: string | null = null;
        if (a.openingState !== "reserved") {
          if (a.openingState === "delivered" && a.stockistAlreadyCredited === undefined) orderFail(400, "Explicitly confirm whether the delivered quantity is already in Stockist inventory.");
          const shipment = await db.orderShipment.create({ data: { tenantId: user.tenantId, orderId: id, reference: `${order.orderNumber ?? legacyOrderReference(id)}-LEGACY-${input.legacyAllocations.indexOf(a) + 1}`, actorId: user.sub, status: a.openingState, note: input.reason, dispatchedAt: order.orderDate, deliveredAt: a.openingState === "delivered" ? order.deliveryDate ?? new Date() : null } });
          shipmentId = shipment.id;
          if (a.openingState === "delivered" && !a.stockistAlreadyCredited) await db.stockistInventory.upsert({ where: { stockistId_productId_batchId: { stockistId: order.stockistId, productId: line.productId, batchId: a.batchId } }, create: { tenantId: user.tenantId, stockistId: order.stockistId, productId: line.productId, batchId: a.batchId, quantity: a.quantity }, update: { quantity: { increment: a.quantity } } });
        }
        await db.orderAllocation.create({ data: { lineId: a.lineId, batchId: a.batchId, quantity: a.quantity, state: a.openingState, shipmentId, tenantId: user.tenantId, orderId: id, productId: line.productId, actorId: user.sub } });
      }
      for (const productId of new Set(order.items.map(item => item.productId))) await recomputeProductStock(db, user.tenantId, productId);
      patch.workflowVersion = 2; patch.status = ["dispatched", "in_transit"].includes(order.status) ? order.status : "confirmed"; patch.approvalStatus = "admin_resolution"; patch.resolutionReason = "Legacy stock reconciled; assign an independent reviewer before new dispatches.";
    }
    const fresh = await db.order.findUniqueOrThrow({ where: { id }, include: workflowInclude });
    if ((order.approvalStatus === "approved" || action === "approve") && action !== "cancel") {
      const q = quantities(fresh);
      patch.fulfilmentStatus = fresh.shipments.some(s => s.status === "discrepancy") ? "discrepancy" : q.every(l => l.delivered === l.ordered) ? "delivered" : q.some(l => l.delivered > 0) ? "partially_delivered" : q.every(l => l.dispatched === l.ordered) ? "dispatched" : q.some(l => l.dispatched > 0) ? "partially_dispatched" : q.some(l => l.reserved > 0) ? "allocated" : "waiting_for_stock";
      if (patch.fulfilmentStatus === "dispatched" && fresh.shipments.some(s => s.status === "in_transit")) patch.fulfilmentStatus = "in_transit";
      if (action === "wait" && !fresh.shipments.some(s => s.status === "discrepancy")) patch.fulfilmentStatus = "waiting_for_stock";
      if (patch.fulfilmentStatus === "delivered") { patch.status = "delivered"; patch.deliveryDate = new Date(); }
    }
    const updated = await db.order.update({ where: { id }, data: patch, include: workflowInclude });
    await primaryHistory(db, updated, action, user.sub, [input.reason, ["allocate", "release", "dispatch", "deliver", "in_transit", "discrepancy", "reconcile_legacy"].includes(action) ? JSON.stringify({ lineId: input.lineId, batchId: input.batchId, quantity: input.quantity, allocationId: input.allocationId, allocationIds: input.allocationIds, releaseAll: input.releaseAll, shipmentItems: input.shipmentItems, shipmentId: input.shipmentId, legacyAllocations: input.legacyAllocations }) : null].filter(Boolean).join("\n"), input.approverId, order.currentApproverId);
    if (["approve", "reject", "return", "assign"].includes(action)) await closeApprovalNotifications(db, user.tenantId, "primary_order", id, order.currentApproverId);
    const pool = await custodianIds(user.tenantId);
    const recipients = action === "assign" ? [updated.currentApproverId, updated.repId] : action === "approve" ? [updated.repId, ...pool, ...(!pool.length ? await orderAdmins(db, user.tenantId) : [])] : [updated.repId, ...(["request_cancellation", "discrepancy", "deliver"].includes(action) ? pool : [])];
    await primaryEvent(db, updated, action, recipients);
    const response = json({ id, version: updated.version, status: updated.status, approvalStatus: updated.approvalStatus, fulfilmentStatus: updated.fulfilmentStatus });
    await db.orderMutation.create({ data: { tenantId: user.tenantId, userId: user.sub, key: input.mutationId, fingerprint, response } });
    return response;
  }, { timeout: 30000 });
}
