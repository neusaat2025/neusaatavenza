import type { FastifyPluginAsync } from "fastify";
import { createHash } from "node:crypto";
import { z } from "zod";
import { assertUnitVersion, unitSnapshot, type UnitMetadata } from '../services/product-units.js';
import { prisma } from "../db.js";
import { enqueueAudit } from "../queues.js";
import { repScopeWhere } from "../lib/access-control.js";
import { PaymentMode, OrderStatus, Prisma } from "@prisma/client";
import { notifyOrderStatus } from "../services/order-notify.service.js";
import {
  cancelOrderOtps,
  checkOrderOtp,
  consumeOrderOtp,
  isGatedTransition,
  liveChallenge,
  orderOtpEnabled,
  otpPrerequisiteError,
  sendOrderOtp,
  view as otpView,
} from "../services/order-otp.service.js";
import { rl } from "../plugins/rate-limit.js";
import { assertOrderStockist, confirmPrimary, orderActor, orderActions, orderScope, workflowInclude, workflowView, primaryAction, orderFail, primaryEvent, orderAdmins } from "../services/order-workflow.service.js";
import { orderWriteOnce } from "../services/order-workflow.service.js";
import { orderOptions } from "../services/order-customer.service.js";
import { quantities } from "../services/order-workflow.service.js";
import { InventoryControlError } from "../services/inventory-batches.service.js";
import { refreshDraftReservations, releaseDraftReservations, reserveDraftOrder } from "../services/primary-draft-reservation.service.js";
import { allocatePrimaryOrderNumber, legacyOrderReference } from "../services/order-number.service.js";
import { splitOrderPayment } from "../services/order-payment.service.js";
import {
  applyScheme, combinedDiscountRejection, rankSchemesByBenefit, schemeBenefitFromSnapshot, schemeQualifies, schemeRejection,
  tenantSchemeTimezone, type SchemeLine,
} from "../services/scheme.service.js";

/**
 * Thrown when a confirmation code was already spent by a concurrent request.
 *
 * A class rather than a string so the catch cannot swallow an unrelated failure
 * and report it as a double submission.
 */
class OtpAlreadySpent extends Error {}

/// Statuses a customer can meaningfully be told about.
///
/// A draft has not been placed with anyone yet, so "the customer has not been
/// told" is not a backlog item — it is the normal state of a draft.
const SHAREABLE_STATUSES = Object.values(OrderStatus).filter((s) => s !== OrderStatus.draft);

const OrderItemInput = z.object({
  productId: z.string(),
  quantity:  z.number().int().positive(),
  unitVersion: z.number().int().nonnegative().optional(),
  freeQty:   z.number().int().min(0).default(0),
  // Kept optional for compatibility with older app builds. The server never
  // trusts this value: primary orders are always priced from Product.pts.
  unitPrice: z.number().positive().optional(),
  discount:  z.number().min(0).max(100).default(0),
});

const CreateOrder = z.object({
  stockistId:   z.string(),
  schemeMode:   z.enum(["best", "specific"]).optional(),
  schemeId:     z.string().nullable().optional(),
  sourceVisitId: z.string().optional(),
  orderDate:    z.coerce.date().optional(),
  deliveryDate: z.coerce.date().optional(),
  notes:        z.string().optional(),
  items:        z.array(OrderItemInput).min(1),
}).refine(value => value.schemeMode !== "specific" || !!value.schemeId, {
  path: ["schemeId"], message: "Select a scheme",
});

const UpdateOrderStatus = z.object({
  status:       z.enum(["draft", "submitted", "confirmed", "billed", "dispatched", "in_transit", "delivered", "cancelled"]),
  invoiceNo:    z.string().optional(),
  notes:        z.string().optional(),
  cancelReason: z.string().optional(),
  /**
   * The code the customer read back, when the tenant requires one to leave draft.
   *
   * Carried on the transition itself rather than verified by its own endpoint, so
   * this route stays the only place an order's status changes. A separate
   * "verify" call would have to either advance the order itself — two writers,
   * free to drift — or leave a spent approval lying around waiting to be
   * redeemed.
   */
  otp:          z.string().min(4).max(10).optional(),
});

const RecordPayment = z.object({
  amount:     z.number().positive(),
  mode:       z.nativeEnum(PaymentMode),
  date:       z.coerce.date(),
  ref:        z.string().optional(),
  proofKey:   z.string().trim().min(1).max(500).optional(),
  mutationId: z.string().min(8).max(150),
});

const ApplyStockistCredit = z.object({
  amount: z.number().positive(),
  reason: z.string().trim().min(1).max(2000),
  mutationId: z.string().min(8).max(150),
});

const UpdateOrderItems = z.object({
  notes:        z.string().optional(),
  orderDate:    z.coerce.date().optional(),
  schemeMode:   z.enum(["best", "specific"]).optional(),
  schemeId:     z.string().nullable().optional(),
  items:        z.array(OrderItemInput).min(1),
}).refine(value => value.schemeMode !== "specific" || !!value.schemeId, {
  path: ["schemeId"], message: "Select a scheme",
});

const ListQuery = z.object({
  page:       z.coerce.number().int().min(1).default(1),
  limit:      z.coerce.number().int().min(1).max(100).default(20),
  status:     z.enum(["draft", "submitted", "confirmed", "billed", "dispatched", "in_transit", "delivered", "cancelled"]).optional(),
  repId:      z.string().optional(),
  stockistId: z.string().optional(),
  from:       z.coerce.date().optional(),
  to:         z.coerce.date().optional(),
  q:          z.string().optional(),
  /// Only orders whose customer has not been told the current status.
  needsShare: z.coerce.boolean().optional(),
  /// Derived from `paidAmount` against `totalValueWithGst`, so it can be
  /// expressed in SQL rather than filtered out of a page after the fact.
  paymentStatus: z.enum(["unpaid", "partial", "paid"]).optional(),
});

const PRIMARY_STATUS_MACHINE: Record<string, string[]> = {
  draft:      ["submitted", "confirmed", "cancelled"],
  submitted:  ["confirmed", "billed", "cancelled"],
  confirmed:  ["billed", "dispatched", "cancelled"],
  billed:     ["dispatched", "cancelled"],
  dispatched: ["in_transit", "delivered", "cancelled"],
  in_transit: ["delivered", "cancelled"],
  delivered:  [],
  cancelled:  [],
};

function toNum(v: { toNumber: () => number } | number | null | undefined) {
  if (v == null) return null;
  return typeof v === "number" ? v : v.toNumber();
}

/// What a cancelled or deleted order still counts against the stockist's
/// outstanding balance — the full value, less whatever was already paid.
///
/// `outstandingBalance` is incremented by the order's full value at creation
/// and only ever reduced by a recorded payment; nothing reversed it when an
/// order stopped being live. That left every cancelled order's value stuck in
/// the stockist's balance permanently — inflating "amount owed" reporting and,
/// because order creation checks `outstanding + newOrderValue > creditLimit`
/// against this same field, capable of blocking a real new order against a
/// limit the stockist had not actually approached.
function amountStillOwed(order: {
  totalValueWithGst?: { toNumber: () => number } | number | null;
  totalValue: { toNumber: () => number } | number;
  paidAmount?: { toNumber: () => number } | number;
}): number {
  const total = toNum(order.totalValueWithGst) ?? toNum(order.totalValue) ?? 0;
  const paid  = toNum(order.paidAmount) ?? 0;
  return total - paid;
}

function derivePaymentStatus(paidAmount: number, totalWithGst: number | null) {
  const total = totalWithGst ?? 0;
  if (paidAmount <= 0)           return "unpaid";
  if (paidAmount >= total - 0.01) return "paid";
  return "partial";
}

type PrimaryScheme = Prisma.SalesSchemeGetPayload<{ include: { products: { select: { id: true } } } }>;

function schemeFailure(code: string, message: string): never {
  throw Object.assign(new Error(message), { statusCode: 422, code });
}

async function loadPrimaryScheme(schemeId: string | null | undefined, tenantId: string): Promise<PrimaryScheme | null> {
  if (!schemeId) return null;
  const scheme = await prisma.salesScheme.findFirst({
    where: { id: schemeId, tenantId },
    include: { products: { select: { id: true } } },
  });
  if (!scheme) schemeFailure("scheme_not_found", "Scheme not found.");
  const timezone = await tenantSchemeTimezone(prisma, tenantId);
  const rejection = schemeRejection(scheme, { now: new Date(), timezone, orderKind: "primary" });
  if (rejection) {
    const code = !scheme.isActive ? "scheme_inactive"
      : rejection.toLowerCase().includes("expired") ? "scheme_expired"
      : "scheme_not_applicable";
    schemeFailure(code, rejection);
  }
  return scheme;
}

async function selectPrimaryScheme(input: {
  schemeMode?: "best" | "specific";
  schemeId?: string | null;
  tenantId: string;
  basket: SchemeLine[];
}): Promise<PrimaryScheme | null> {
  // Omitted mode is a legacy request and receives the authoritative best
  // offer. Only `specific` may pin another eligible scheme.
  const explicitId = input.schemeMode === "specific" ? input.schemeId : null;
  if (explicitId) {
    const scheme = await loadPrimaryScheme(explicitId, input.tenantId);
    if (!scheme || !schemeQualifies(scheme, input.basket)) schemeFailure("scheme_not_applicable", "The order does not meet this scheme's conditions.");
    const discountError = combinedDiscountRejection(scheme, input.basket);
    if (discountError) schemeFailure("scheme_discount_invalid", discountError);
    return scheme;
  }

  const [timezone, schemes] = await Promise.all([
    tenantSchemeTimezone(prisma, input.tenantId),
    prisma.salesScheme.findMany({
      where: { tenantId: input.tenantId, isActive: true, appliesTo: { in: ["primary", "both"] } },
      include: { products: { select: { id: true } } },
    }),
  ]);
  const applicable = schemes.filter(scheme =>
    !schemeRejection(scheme, { now: new Date(), timezone, orderKind: "primary" }) &&
    schemeQualifies(scheme, input.basket) &&
    !combinedDiscountRejection(scheme, input.basket));
  return rankSchemesByBenefit(applicable, input.basket)[0]?.scheme ?? null;
}

function primarySchemeSnapshot(scheme: PrimaryScheme | null): Prisma.InputJsonValue | undefined {
  if (!scheme) return undefined;
  return JSON.parse(JSON.stringify({
    id: scheme.id, name: scheme.name, type: scheme.type, version: scheme.version,
    appliesTo: scheme.appliesTo, applicableTo: scheme.applicableTo,
    startDate: scheme.startDate, endDate: scheme.endDate,
    conditions: scheme.conditions, benefits: scheme.benefits,
    productIds: scheme.products.map(product => product.id),
  }));
}

function pricePrimaryItems(
  items: z.infer<typeof OrderItemInput>[],
  products: Array<UnitMetadata & { id: string; pts: unknown; gstPercent: unknown }>,
  scheme: PrimaryScheme | null,
) {
  const productMap = new Map(products.map(product => [product.id, product]));
  const basket: SchemeLine[] = items.map(item => ({
    productId: item.productId, quantity: item.quantity,
    ptr: Number(productMap.get(item.productId)!.pts), discount: item.discount,
  }));
  if (scheme && !schemeQualifies(scheme, basket)) schemeFailure("scheme_not_applicable", "The order does not meet this scheme's conditions.");
  const discountError = combinedDiscountRejection(scheme, basket);
  if (discountError) schemeFailure("scheme_discount_invalid", discountError);
  const benefits = scheme ? applyScheme(scheme, basket) : items.map(() => ({ schemeDiscount: 0, freeQty: 0 }));
  let taxableValue = 0; let totalGst = 0;
  const lineItems = items.map((item, index) => {
    const product = productMap.get(item.productId)!;
    assertUnitVersion(item,product);
    const benefit = benefits[index]!;
    const unitPrice = Number(product.pts);
    const gstPercent = product.gstPercent ? Number(product.gstPercent) : null;
    const freeQty = benefit.freeQty > 0 ? benefit.freeQty : item.freeQty;
    const lineNet = item.quantity * unitPrice * (1 - (item.discount + benefit.schemeDiscount) / 100);
    const cgst = gstPercent != null ? Math.round(lineNet * gstPercent / 2 / 100 * 100) / 100 : null;
    const sgst = cgst;
    taxableValue += lineNet;
    if (cgst != null && sgst != null) totalGst += cgst + sgst;
    return { productId: item.productId, unitSnapshot:unitSnapshot(product), quantity: item.quantity, freeQty, unitPrice, discount: item.discount,
      schemeDiscount: benefit.schemeDiscount, schemeId: scheme?.id ?? null,
      pts: unitPrice, gstPercent, cgst, sgst };
  });
  return { lineItems, taxableValue, totalGst, totalValueWithGst: taxableValue + totalGst };
}

function orderRow(o: {
  id: string; orderNumber?: string | null; orderDate: Date; deliveryDate?: Date | null; status: string;
  version?: number;
  approvalStatus?: string; fulfilmentStatus?: string; currentApproverId?: string | null; resolutionReason?: string | null;
  invoiceNo: string | null; notes: string | null; cancelReason?: string | null;
  totalValue: { toNumber: () => number } | number;
  taxableValue?: { toNumber: () => number } | number | null;
  totalGst?: { toNumber: () => number } | number | null;
  totalValueWithGst?: { toNumber: () => number } | number | null;
  paidAmount?: { toNumber: () => number } | number;
  paymentMode?: PaymentMode | null;
  paymentDate?: Date | null;
  paymentRef?: string | null;
  createdAt: Date; repId: string;
  schemeId?: string | null;
  schemeVersion?: number | null;
  schemeSnapshot?: unknown;
  scheme?: { id: string; name: string; version: number } | null;
  sourceVisitId?: string | null;
  reservationExpiresAt?: Date | null;
  lastSharedAt?: Date | null;
  lastSharedStatus?: string | null;
  lastSharedVia?: string | null;
  rep: { name: string; email: string };
  stockist: { id: string; name: string; city: string | null; phone?: string | null; phone2?: string | null; creditBalance?: { toNumber: () => number } | number };
  payments?: Array<{ id: string; amount: { toNumber: () => number } | number; appliedAmount: { toNumber: () => number } | number; creditAmount: { toNumber: () => number } | number; source: string; mode: PaymentMode; collectionDate: Date; reference: string | null; proofKey?: string | null; createdAt: Date }>;
  items: Array<{
    id: string; quantity: number; unitSnapshot?: unknown;
    unitPrice: { toNumber: () => number } | number;
    discount:  { toNumber: () => number } | number;
    schemeDiscount?: { toNumber: () => number } | number;
    pts?:      { toNumber: () => number } | number | null;
    gstPercent?:{ toNumber: () => number } | number | null;
    cgst?:     { toNumber: () => number } | number | null;
    sgst?:     { toNumber: () => number } | number | null;
    freeQty?: number;
    product: { id: string; name: string; category: string };
  }>;
}) {
  const paidAmt      = toNum(o.paidAmount) ?? 0;
  const totalWithGst = toNum(o.totalValueWithGst);
  const schemeBenefit = o.schemeId ? schemeBenefitFromSnapshot(o.schemeSnapshot, o.items.map(item => ({
    productId: item.product.id,
    quantity: item.quantity,
    ptr: toNum(item.unitPrice) ?? 0,
    discount: toNum(item.discount) ?? 0,
  }))) : null;
  return {
    id: o.id,
    orderNumber: o.orderNumber ?? legacyOrderReference(o.id),
    version: o.version ?? 0,
    orderDate: o.orderDate,
    deliveryDate: o.deliveryDate ?? null,
    status: o.status,
    invoiceNo: o.invoiceNo,
    notes: o.notes,
    cancelReason: o.cancelReason ?? null,
    totalValue:     toNum(o.totalValue)     ?? 0,
    taxableValue:   toNum(o.taxableValue),
    totalGst:       toNum(o.totalGst),
    totalValueWithGst: totalWithGst,
    paidAmount:     paidAmt,
    paymentStatus:  derivePaymentStatus(paidAmt, totalWithGst),
    outstandingAmount: Math.max(0, (totalWithGst ?? toNum(o.totalValue) ?? 0) - paidAmt),
    approvalStatus: o.approvalStatus ?? "draft",
    fulfilmentStatus: o.fulfilmentStatus ?? "not_ready",
    currentApproverId: o.currentApproverId ?? null,
    resolutionReason: o.resolutionReason ?? null,
    paymentMode:    o.paymentMode ?? null,
    paymentDate:    o.paymentDate ?? null,
    paymentRef:     o.paymentRef  ?? null,
    repId: o.repId,
    schemeId: o.schemeId ?? null,
    schemeVersion: o.schemeVersion ?? null,
    schemeSnapshot: o.schemeSnapshot ?? null,
    scheme: o.scheme ?? null,
    schemeBenefit,
    sourceVisitId: o.sourceVisitId ?? null,
    reservationExpiresAt: o.reservationExpiresAt ?? null,
    repName: o.rep.name,
    repEmail: o.rep.email,
    stockist: { ...o.stockist, creditBalance: toNum(o.stockist.creditBalance) ?? 0 },
    stockistCreditBalance: toNum(o.stockist.creditBalance) ?? 0,
    payments: o.payments?.map(payment => ({
      id: payment.id,
      amount: toNum(payment.amount) ?? 0,
      appliedAmount: toNum(payment.appliedAmount) ?? 0,
      creditAmount: toNum(payment.creditAmount) ?? 0,
      source: payment.source,
      mode: payment.mode,
      collectionDate: payment.collectionDate,
      reference: payment.reference,
      proofAvailable: !!payment.proofKey,
      createdAt: payment.createdAt,
    })) ?? [],
    lastSharedAt: o.lastSharedAt ?? null,
    lastSharedStatus: o.lastSharedStatus ?? null,
    lastSharedVia: o.lastSharedVia ?? null,
    // Derived here so both clients ask the same question the same way:
    // does the customer know where this order currently stands? Drafts are
    // never outstanding — see SHAREABLE_STATUSES — and the same exclusion is
    // applied to the `needsShare` filter, so the banner's count and the rows
    // behind "Show only these" describe one set rather than two.
    needsShare: o.status !== OrderStatus.draft && o.lastSharedStatus !== o.status,
    items: o.items.map((it) => ({
      unitSnapshot:it.unitSnapshot ?? unitSnapshot(),
      id: it.id,
      quantity: it.quantity,
      unitPrice:  toNum(it.unitPrice)  ?? 0,
      discount:   toNum(it.discount)   ?? 0,
      schemeDiscount: toNum(it.schemeDiscount) ?? 0,
      pts:        toNum(it.pts),
      gstPercent: toNum(it.gstPercent),
      cgst:       toNum(it.cgst),
      sgst:       toNum(it.sgst),
      freeQty: it.freeQty ?? 0,
      product: it.product,
    })),
    createdAt: o.createdAt,
  };
}

const orderInclude = {
  rep:      { select: { name: true, email: true } },
  // `phone` is what a share actually needs. Without it the app can compose a
  // message but has nowhere to send it, so it is fetched with the order
  // rather than as a second call per card.
  stockist: { select: { id: true, name: true, city: true, phone: true, phone2: true, creditBalance: true } },
  payments: { orderBy: { createdAt: "desc" as const } },
  scheme: { select: { id: true, name: true, version: true } },
  items: {
    include: { product: { select: { id: true, name: true, category: true } } },
  },
} as const;

export const orderRoutes: FastifyPluginAsync = async (app) => {
  app.addHook("preHandler", app.authenticate);
  app.addHook("preHandler", async (req, reply) => {
    const actor = await orderActor(req.user);
    const path = req.url.split("?")[0] ?? "";
    const workflowRequest = path.endsWith("/workflow") || path.endsWith("/workflow/report") || /\/orders\/[^/]+\/actions\/[^/]+$/.test(path);
    const paymentRequest = (path.endsWith("/payment") || path.endsWith("/payments/apply-credit")) && (actor.store || actor.admin && actor.access === "full");
    if (actor.access === "none" && !workflowRequest && !paymentRequest) return reply.code(403).send({ error: "Order module access is required. Assigned reviews are available in Order Fulfilment." });
    const id = (req.params as { id?: string }).id;
    if (id && !await prisma.order.findFirst({ where: paymentRequest ? { id, tenantId: actor.tenantId } : { AND: [{ id }, await orderScope(actor)] }, select: { id: true } })) return reply.code(404).send({ error: "Order not found" });
  });
  app.get("/workflow", async req => {
    const actor = await orderActor(req.user);
    const q = z.object({
      view: z.enum(["mine", "assigned", "fulfilment", "history", "legacy", "team"]).default("mine"),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
      state: z.string().optional(),
      q: z.string().trim().max(100).optional(),
      sort: z.enum(["newest", "oldest"]).default("newest"),
      status: z.enum(["draft", "awaiting_approval", "approved", "allocated", "partially_dispatched", "dispatched", "in_transit", "partially_delivered", "delivered", "cancelled_rejected"]).optional(),
    }).parse(req.query);
    const scope = await orderScope(actor);
    const viewWhere = (view: typeof q.view): Prisma.OrderWhereInput => view === "mine"
      ? { repId: actor.sub }
      : view === "assigned"
        ? { OR: [{ currentApproverId: actor.sub }, { repId: { in: actor.approvalSubjects ?? [] } }], approvalStatus: "pending" }
        : view === "fulfilment"
          ? { approvalStatus: "approved", status: { notIn: ["cancelled", "delivered"] } }
          : view === "legacy"
            ? { workflowVersion: 1, status: { notIn: ["cancelled", "delivered"] } }
            : view === "history"
              ? { OR: [{ status: { in: ["cancelled", "delivered"] } }, { approvalStatus: "rejected" }] }
              : {};
    const statusWhere: Record<NonNullable<typeof q.status>, Prisma.OrderWhereInput> = {
      draft: { status: "draft", approvalStatus: { in: ["draft", "returned"] } },
      awaiting_approval: { approvalStatus: { in: ["pending", "admin_resolution"] } },
      approved: { approvalStatus: "approved", fulfilmentStatus: "waiting_for_stock" },
      allocated: { approvalStatus: "approved", fulfilmentStatus: "allocated" },
      partially_dispatched: { fulfilmentStatus: "partially_dispatched" },
      dispatched: { fulfilmentStatus: "dispatched" },
      in_transit: { fulfilmentStatus: "in_transit" },
      partially_delivered: { fulfilmentStatus: "partially_delivered" },
      delivered: { fulfilmentStatus: "delivered" },
      cancelled_rejected: { OR: [{ status: "cancelled" }, { approvalStatus: "rejected" }] },
    };
    const searchWhere: Prisma.OrderWhereInput | null = q.q ? { OR: [
      { orderNumber: { contains: q.q, mode: "insensitive" } },
      ...(q.q.toUpperCase().startsWith("ORD-") ? [{ id: { endsWith: q.q.slice(4), mode: "insensitive" as const } }] : []),
      { stockist: { name: { contains: q.q, mode: "insensitive" } } },
      { rep: { name: { contains: q.q, mode: "insensitive" } } },
      { invoiceNo: { contains: q.q, mode: "insensitive" } },
    ] } : null;
    const where: Prisma.OrderWhereInput = { AND: [scope, viewWhere(q.view),
      ...(q.state ? [{ fulfilmentStatus: q.state }] : []),
      ...(q.status ? [statusWhere[q.status]] : []),
      ...(searchWhere ? [searchWhere] : [])] };
    const views = ["mine", "assigned", "team", "fulfilment", "history", "legacy"] as const;
    const [items, total, ...counts] = await Promise.all([
      prisma.order.findMany({ where, include: workflowInclude, orderBy: [{ updatedAt: q.sort === "newest" ? "desc" : "asc" }, { id: q.sort === "newest" ? "desc" : "asc" }], skip: (q.page - 1) * q.limit, take: q.limit }),
      prisma.order.count({ where }),
      ...views.map(view => prisma.order.count({ where: { AND: [scope, viewWhere(view)] } })),
    ]);
    const queueCounts = Object.fromEntries(views.map((view, index) => [view, counts[index] ?? 0]));
    return { items: await Promise.all(items.map(o => workflowView(o, actor))), total, page: q.page, limit: q.limit, totalPages: Math.ceil(total / q.limit), resultFrom: total ? (q.page - 1) * q.limit + 1 : 0, resultTo: Math.min(q.page * q.limit, total), queueCounts };
  });
  app.get("/options", async req => {
    const actor = await orderActor(req.user);
    if (actor.access === "none" || actor.store && !actor.admin) orderFail(403, "Order booking access is required.");
    const q = z.object({ q: z.string().default(""), page: z.coerce.number().int().positive().default(1), limit: z.coerce.number().int().min(1).max(100).default(50) }).parse(req.query);
    return orderOptions(req.user, "stockist", q.q, q.page, q.limit);
  });
  app.get("/:id/workflow", async req => {
    const actor = await orderActor(req.user);
    return workflowView(await prisma.order.findFirstOrThrow({ where: { AND: [{ id: (req.params as { id: string }).id }, await orderScope(actor)] }, include: workflowInclude }), actor);
  });
  // Legacy CSV compatibility for older clients. Current web/mobile clients use
  // Warehouse Reports so users can select dates, statuses and Excel/PDF output.
  app.get("/workflow/report", async (req, reply) => {
    const actor = await orderActor(req.user);
    const q = z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional() }).parse(req.query);
    const to = q.to ?? new Date(); const from = q.from ?? new Date(to.getTime() - 31 * 86400000);
    if (from > to || to.getTime() - from.getTime() > 366 * 86400000) orderFail(400, "Select a date range of at most one year.");
    const records = await prisma.order.findMany({ where: { AND: [await orderScope(actor), { orderDate: { gte: from, lte: to } }] }, include: workflowInclude, orderBy: { orderDate: "asc" }, take: 5001 });
    if (records.length > 5000) orderFail(422, "Too many orders. Select a smaller date range; no partial report was generated.");
    const columns = ["Order", "Stockist", "Representative", "Order date", "Approval", "Fulfilment", "Last progress", "Ageing hours", "Product", "Ordered incl free", "Reserved", "Dispatched", "Delivered", "Outstanding", "Shipments"];
    const rows = records.flatMap(o => quantities(o).map(l => [o.orderNumber ?? legacyOrderReference(o.id), o.stockist.name, o.rep.name, o.orderDate.toISOString(), o.approvalStatus, o.fulfilmentStatus, o.updatedAt.toISOString(), Math.floor((Date.now() - o.updatedAt.getTime()) / 3600000), l.name, l.ordered, l.reserved, l.dispatched, l.delivered, l.outstanding, o.shipments.map(s => `${s.reference}: ${s.status}`).join("; ")]));
    const cell = (v: unknown) => '"' + String(v ?? "").replace(/^[=+@-]/, "'$&").replaceAll('"', '""') + '"';
    return reply.type("text/csv; charset=utf-8").header("Cache-Control", "private, no-store").header("Content-Disposition", 'attachment; filename="order-fulfilment.csv"').send("\uFEFF" + [columns, ...rows].map(row => row.map(cell).join(",")).join("\r\n"));
  });
  app.post("/:id/actions/:action", async (req, reply) => {
    const { id, action } = req.params as { id: string; action: string };
    try {
      await primaryAction(req.user, id, action, req.body);
      const actor = await orderActor(req.user);
      return workflowView(await prisma.order.findFirstOrThrow({ where: { AND: [{ id }, await orderScope(actor)] }, include: workflowInclude }), actor);
    }
    catch (error) {
      if (error instanceof InventoryControlError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, details: error.details });
      throw error;
    }
  });
  /* ---- Outstanding (unpaid/partial primary orders) ---- */
  app.get("/outstanding", { preHandler: app.requireRole(["admin", "super_admin", "manager"]) }, async (req, reply) => {
    const { tenantId } = req.user;
    const scope = await repScopeWhere(req.user);
    if (!scope.ok) return reply.code(403).send({ error: "Forbidden" });

    const orders = await prisma.order.findMany({
      where: {
        tenantId,
        ...scope.where,
        status: { in: [OrderStatus.delivered, OrderStatus.dispatched] },
      },
      include: orderInclude,
    });

    const outstanding = orders.filter(o => {
      const total = toNum(o.totalValueWithGst) ?? toNum(o.totalValue) ?? 0;
      return (toNum(o.paidAmount) ?? 0) < total - 0.01;
    });

    const totalOutstanding = outstanding.reduce((s, o) => {
      const total = toNum(o.totalValueWithGst) ?? toNum(o.totalValue) ?? 0;
      return s + (total - (toNum(o.paidAmount) ?? 0));
    }, 0);

    return { items: outstanding.map(orderRow), totalOutstanding: Math.round(totalOutstanding * 100) / 100 };
  });

  /* ---- List ---- */
  app.get("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId } = req.user;
    const { page, limit, status, repId, stockistId, from, to, q, needsShare, paymentStatus } = parsed.data;

    const scope = await repScopeWhere(req.user, repId);
    if (!scope.ok) return reply.code(403).send({ error: "Forbidden" });

    // Search and the needs-share test each contribute their own `OR`, and a
    // second `OR` key would overwrite the first — so they are collected here.
    const and: Record<string, unknown>[] = [];
    if (q) {
      and.push({
        OR: [
          { stockist: { name: { contains: q, mode: "insensitive" as const } } },
          { orderNumber: { contains: q, mode: "insensitive" as const } },
          { invoiceNo:   { contains: q, mode: "insensitive" as const } },
          { rep: { name: { contains: q, mode: "insensitive" as const } } },
        ],
      });
    }
    if (needsShare) {
      // "The customer does not know the current status", spelled out one status
      // at a time rather than as a column-to-column comparison.
      //
      // Enumerating the enum keeps this to plain equality filters, which every
      // Prisma client understands whatever state its generated types are in. It
      // also stays index-friendly, and the null arm — an order never shared at
      // all — is explicit, which matters because in SQL `NULL <> 'draft'` is
      // NULL rather than true and would otherwise drop those rows silently.
      and.push({
        OR: [
          { lastSharedStatus: null },
          ...SHAREABLE_STATUSES.map((s) => ({
            status: s,
            lastSharedStatus: { not: s },
          })),
        ],
      });
      // Drafts are excluded here as well as in `needsShare` above, so the count
      // on the banner and the rows behind "Show only these" are the same set.
      and.push({ status: { not: OrderStatus.draft } });
    }

    // Mirrors `derivePaymentStatus`, which both clients used to reimplement on
    // whatever page happened to be loaded — so filtering to "unpaid" searched
    // twenty rows out of two hundred and called the rest paid.
    if (paymentStatus === "unpaid") {
      and.push({ paidAmount: { lte: 0 } });
    } else if (paymentStatus === "paid") {
      and.push({ paidAmount: { gte: prisma.order.fields.totalValueWithGst } });
    } else if (paymentStatus === "partial") {
      and.push({
        AND: [
          { paidAmount: { gt: 0 } },
          { paidAmount: { lt: prisma.order.fields.totalValueWithGst } },
        ],
      });
    }

    const where = {
      tenantId,
      ...scope.where,
      ...(status      ? { status }                                             : {}),
      ...(stockistId  ? { stockistId }                                         : {}),
      ...(from || to  ? { orderDate: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
      ...(and.length ? { AND: and } : {}),
    };

    const actor = await orderActor(req.user);
    const [items, total] = await Promise.all([
      prisma.order.findMany({ where, orderBy: [{ orderDate: "desc" }, { updatedAt: "desc" }, { id: "desc" }], skip: (page - 1) * limit, take: limit, include: workflowInclude }),
      prisma.order.count({ where }),
    ]);

    return { items: await Promise.all(items.map(item => workflowView(item, actor))), page, limit, total, totalPages: Math.ceil(total / limit) };
  });

  /* ---- Summary ---- */
  app.get("/summary", { preHandler: app.authenticate }, async (req, reply) => {
    const { tenantId } = req.user;
    const scope = await repScopeWhere(req.user, undefined);
    if (!scope.ok) return reply.code(403).send({ error: "Forbidden" });

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

    const [totalOrders, monthOrders, statusBreakdown, outstandingAgg] = await Promise.all([
      prisma.order.count({ where: { tenantId, ...scope.where } }),
      prisma.order.count({ where: { tenantId, ...scope.where, orderDate: { gte: monthStart } } }),
      prisma.order.groupBy({ by: ["status"], where: { tenantId, ...scope.where }, _count: { id: true }, _sum: { totalValue: true } }),
      prisma.order.aggregate({ where: { tenantId, ...scope.where, status: { in: [OrderStatus.delivered, OrderStatus.dispatched] } }, _sum: { totalValueWithGst: true, paidAmount: true } }),
    ]);

    const totalValue         = statusBreakdown.reduce((s, r) => s + (r._sum.totalValue?.toNumber() ?? 0), 0);
    const totalBilled        = outstandingAgg._sum.totalValueWithGst?.toNumber() ?? 0;
    const totalPaid          = outstandingAgg._sum.paidAmount?.toNumber() ?? 0;
    const totalOutstanding   = Math.max(0, totalBilled - totalPaid);

    return {
      totalOrders,
      monthOrders,
      totalValue,
      totalOutstanding,
      statusBreakdown: statusBreakdown.map((r) => ({ status: r.status, count: r._count.id, value: r._sum.totalValue?.toNumber() ?? 0 })),
    };
  });

  /* ---- Detail ---- */
  app.get("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const actor = await orderActor(req.user);
    const o = await prisma.order.findFirst({ where: { AND: [{ id }, await orderScope(actor)] }, include: workflowInclude });
    if (!o) return reply.code(404).send({ error: "Not found" });
    return workflowView(o, actor);
  });

  app.post("/:id/reservations/refresh", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = z.object({ version: z.number().int().nonnegative(), mutationId: z.string().min(8).max(150) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { id } = req.params as { id: string };
    let refreshed;
    try {
      refreshed = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${req.user.tenantId}:${id}`}))`;
        const order = await tx.order.findFirst({ where: { id, tenantId: req.user.tenantId }, include: workflowInclude });
        if (!order) orderFail(404, "Order not found.");
        if (order.repId !== req.user.sub && !["admin", "super_admin"].includes(req.user.role)) orderFail(403, "Only the draft owner can refresh this reservation.");
        if (order.status !== "draft" || order.version !== parsed.data.version) orderFail(409, "This draft changed. Reload before refreshing stock.");
        const expiresAt = await refreshDraftReservations(tx, order, req.user.sub, parsed.data.mutationId);
        return tx.order.update({ where: { id }, data: { version: { increment: 1 }, reservationExpiresAt: expiresAt }, include: workflowInclude });
      }, { timeout: 30000 });
    } catch (error) {
      if (error instanceof InventoryControlError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, details: error.details });
      throw error;
    }
    return workflowView(refreshed, await orderActor(req.user));
  });

  /* ---- Create (with GST + credit limit enforcement) ---- */
  app.post("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = CreateOrder.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const { stockistId, sourceVisitId, schemeMode, schemeId, orderDate, deliveryDate, notes, items } = parsed.data;
    const { tenantId, sub: userId } = req.user;

    const actor = await orderActor(req.user);
    if ((actor.store && !actor.admin) || !["write", "full"].includes(actor.access)) orderFail(403, "Order write access is required.");
    const stockist = await assertOrderStockist(req.user, stockistId);
    if (!stockist) return reply.code(400).send({ error: "Stockist not found" });
    if (sourceVisitId) {
      const visit = await prisma.visit.findFirst({ where: { id: sourceVisitId, tenantId, repId: userId, visitType: "stockist", stockistId }, select: { id: true } });
      if (!visit) return reply.code(422).send({ error: "source_visit_mismatch", message: "The source visit must belong to you and match this Stockist." });
    }

    const productIds = [...new Set(items.map((i) => i.productId))];
    const products   = await prisma.product.findMany({ where: { id: { in: productIds }, tenantId } });
    if (products.length !== productIds.length) return reply.code(400).send({ error: "One or more products not found" });

    const unpriced = products.filter((product) => product.pts == null);
    if (unpriced.length > 0) {
      return reply.code(422).send({
        error: "PRICE_NOT_CONFIGURED",
        priceType: "PTS",
        productIds: unpriced.map((product) => product.id),
        message: "PTS must be configured in the product master before placing a primary order.",
      });
    }

    const productMap = new Map(products.map(product => [product.id, product]));
    const basket: SchemeLine[] = items.map(item => ({
      productId: item.productId,
      quantity: item.quantity,
      ptr: Number(productMap.get(item.productId)!.pts),
      discount: item.discount,
    }));
    const scheme = await selectPrimaryScheme({ schemeMode, schemeId, tenantId, basket });
    const { lineItems, taxableValue, totalGst, totalValueWithGst } = pricePrimaryItems(items, products, scheme);

    // The draft and balance update are atomic. Inventory is not reserved here.
    let order;
    try {
      order = await orderWriteOnce(req.user, req.headers["x-client-mutation-id"] ?? req.headers["idempotency-key"], "primary-create", parsed.data, async (tx) => {
        // Run the credit check after the idempotency receipt and serialize
        // different orders for the same Stockist against the current balance.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`stockist-credit:${tenantId}:${stockistId}`}))`;
        const currentStockist = await tx.stockist.findFirst({ where: { id: stockistId, tenantId } });
        if (!currentStockist) orderFail(404, "Stockist not found.");
        const orderNumber = await allocatePrimaryOrderNumber(tx, tenantId);
        const creditLimit = currentStockist.creditLimit == null ? null : Number(currentStockist.creditLimit);
        const outstanding = Number(currentStockist.outstandingBalance);
        if (creditLimit !== null && outstanding + totalValueWithGst > creditLimit) throw Object.assign(new Error("CREDIT_LIMIT_EXCEEDED"), { creditFailure: { error: "CREDIT_LIMIT_EXCEEDED", creditLimit, outstanding, orderValue: totalValueWithGst, available: Math.max(0, creditLimit - outstanding) } });
        const created = await tx.order.create({
          data: {
            tenantId,
            orderNumber,
            stockistId,
            repId: userId,
            schemeId: scheme?.id ?? null,
            schemeVersion: scheme?.version ?? null,
            schemeSnapshot: scheme ? primarySchemeSnapshot(scheme) : Prisma.JsonNull,
            sourceVisitId: sourceVisitId ?? null,
            orderDate:         orderDate ?? new Date(),
            deliveryDate:      deliveryDate ?? null,
            notes,
            totalValue:        taxableValue,
            taxableValue,
            totalGst,
            totalValueWithGst,
            items: { create: lineItems },
          },
          include: orderInclude,
        });

        await reserveDraftOrder(tx, created, userId, `create:${created.id}`);

        await tx.stockist.update({
          where: { id: stockistId },
          data: { outstandingBalance: { increment: totalValueWithGst } },
        });

        return orderRow(await tx.order.findUniqueOrThrow({ where: { id: created.id }, include: orderInclude }));
      });
    } catch (error) {
      if (error && typeof error === "object" && "creditFailure" in error) return reply.code(422).send(error.creditFailure);
      if (error instanceof InventoryControlError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, details: error.details });
      throw error;
    }

    await enqueueAudit({ tenantId, userId, action: "create", entityType: "Order", entityId: order.id });
    return reply.code(201).send(order);
  });

  /* ---- Edit draft order (items + notes + orderDate) ---- */
  app.patch("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = UpdateOrderItems.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const existing = await prisma.order.findUnique({
      where: { id },
      include: workflowInclude,
    });
    if (!existing || existing.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    if (existing.status !== "draft") return reply.code(400).send({ error: "Only draft orders can be edited" });
    if (existing.workflowVersion < 2) return reply.code(409).send({ error: "legacy_reconciliation_required", message: "Reconcile legacy stock before editing this order." });
    if (req.user.role === "mr" && existing.repId !== req.user.sub) return reply.code(403).send({ error: "Forbidden" });

    const { items, notes, orderDate, schemeMode, schemeId } = parsed.data;
    const editingActor = await orderActor(req.user);
    if ((editingActor.store && !editingActor.admin) || !orderActions(editingActor, existing).includes("edit")) orderFail(403, "You cannot edit this order.");
    await assertOrderStockist(req.user, existing.stockistId);
    const productIds = [...new Set(items.map(i => i.productId))];
    const products   = await prisma.product.findMany({ where: { id: { in: productIds }, tenantId: req.user.tenantId } });
    if (products.length !== productIds.length) return reply.code(400).send({ error: "One or more products not found" });

    const unpriced = products.filter((product) => product.pts == null);
    if (unpriced.length > 0) {
      return reply.code(422).send({
        error: "PRICE_NOT_CONFIGURED",
        priceType: "PTS",
        productIds: unpriced.map((product) => product.id),
        message: "PTS must be configured in the product master before placing a primary order.",
      });
    }

    const productMap = new Map(products.map(product => [product.id, product]));
    const basket: SchemeLine[] = items.map(item => ({
      productId: item.productId,
      quantity: item.quantity,
      ptr: Number(productMap.get(item.productId)!.pts),
      discount: item.discount,
    }));
    const scheme = await selectPrimaryScheme({
      schemeMode,
      schemeId,
      tenantId: req.user.tenantId,
      basket,
    });
    const { lineItems, taxableValue, totalGst, totalValueWithGst } = pricePrimaryItems(items, products, scheme);
    const prevTotal = toNum(existing.totalValueWithGst) ?? toNum(existing.totalValue) ?? 0;

    // Draft edits affect commercial terms only; allocation owns stock movements.
    let updated;
    try {
      updated = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${req.user.tenantId}:${id}`}))`;
        const current = await tx.order.findUniqueOrThrow({ where: { id } });
        if (current.version !== existing.version || current.status !== "draft") orderFail(409, "Order changed. Reload before editing.");
        await releaseDraftReservations(tx, existing, req.user.sub, `edit:${id}:${existing.version}`, "Draft quantities changed");
        const result = await tx.order.update({
          where: { id },
          data: {
            ...(notes !== undefined     ? { notes }     : {}),
            ...(orderDate !== undefined ? { orderDate }  : {}),
            schemeId: scheme?.id ?? null,
            schemeVersion: scheme?.version ?? null,
            schemeSnapshot: scheme ? primarySchemeSnapshot(scheme) : Prisma.JsonNull,
            totalValue: taxableValue,
            taxableValue,
            totalGst,
            totalValueWithGst,
            version: { increment: 1 },
            items: { deleteMany: {}, create: lineItems },
          },
          include: orderInclude,
        });
        await reserveDraftOrder(tx, result, req.user.sub, `edit:${id}:${existing.version + 1}`);

        // Adjust stockist outstanding if total changed
        const diff = totalValueWithGst - prevTotal;
        if (Math.abs(diff) > 0.01) {
          await tx.stockist.update({
            where: { id: existing.stockistId },
            data: { outstandingBalance: { increment: diff } },
          });
        }

        // Any confirmation code outstanding for this order is now void.
        //
        // The customer approved a particular order — these line items, this
        // total. A code obtained for six lines must not confirm the eight the
        // order has after this edit, and the rep who edited it is exactly the
        // person who would benefit from it doing so.
        await cancelOrderOtps(tx, req.user.tenantId, "primary", id);

        return tx.order.findUniqueOrThrow({ where: { id }, include: orderInclude });
      });
    } catch (error) {
      if (error instanceof InventoryControlError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, details: error.details });
      throw error;
    }

    await enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "update", entityType: "Order", entityId: id });
    return orderRow(updated);
  });

  /* ---- Status transition (with machine enforcement) ---- */
  /**
   * Send the customer the code that lets this order leave draft.
   *
   * Separate from the transition so an SMS is never a side effect of a tap that
   * was meant to advance an order, and so it carries its own rate limit — each
   * call costs money and rings a real customer's phone.
   *
   * The destination is resolved from the stockist master record here, and never
   * accepted from the caller. A number a rep can supply is a number a rep can
   * own, and then the code comes back to the person it was meant to constrain.
   */
  app.post("/:id/otp", { preHandler: app.authenticate, config: rl("otpSend") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = z
      .object({ status: z.enum(["submitted", "confirmed"]) })
      .safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const order = await prisma.order.findUnique({
      where: { id },
      include: { stockist: { select: { name: true, phone: true, phone2: true } } },
    });
    if (!order || order.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    if (req.user.role === "mr" && order.repId !== req.user.sub) return reply.code(403).send({ error: "Forbidden" });

    if (!await orderOtpEnabled(req.user.tenantId)) {
      // Not an error the rep caused, and worth saying plainly: the client should
      // advance the order directly rather than showing a code prompt.
      return reply.code(409).send({
        error: "otp_not_required",
        message: "Customer confirmation is switched off for this company.",
      });
    }
    if (!isGatedTransition("primary", order.status, parsed.data.status)) {
      return reply.code(409).send({
        error: "otp_not_required",
        message: `An order in '${order.status}' does not need a confirmation code to become '${parsed.data.status}'.`,
      });
    }

    const tenant = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: { name: true, settings: true },
    });
    const branding = (tenant?.settings as Record<string, unknown> | null)?.branding as
      | Record<string, unknown>
      | undefined;
    const companyName =
      (typeof branding?.title === "string" && branding.title.trim()) || tenant?.name?.trim() || "your supplier";

    const result = await sendOrderOtp({
      tenantId: req.user.tenantId,
      requestedById: req.user.sub,
      kind: "primary",
      orderId: id,
      // The same reference the status notifications use, so a customer holding
      // both messages sees one order, not two.
      orderReference: order.invoiceNo ?? order.id.slice(-6).toUpperCase(),
      targetStatus: parsed.data.status,
      target: {
        customerName: order.stockist?.name ?? "The customer",
        phone: order.stockist?.phone ?? null,
        phone2: order.stockist?.phone2 ?? null,
      },
      companyName,
    });

    if (!result.ok) {
      // 429 for a cooldown so a client can honour Retry-After; 422 for anything
      // the rep has to fix, like a missing phone number.
      const code = result.code === "cooldown" || result.code === "resend_limit" ? 429 : 422;
      if (result.retryAfterSeconds) reply.header("Retry-After", String(result.retryAfterSeconds));
      return reply.code(code).send({ error: result.code, message: result.message });
    }
    return { challenge: result.challenge };
  });

  /**
   * What the rep is currently waiting on, if anything.
   *
   * Lets a reopened screen pick up a live challenge — its masked destination, how
   * long it has left, how many attempts remain — instead of sending a second SMS
   * because the first one is invisible after a reload.
   */
  app.get("/:id/otp", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const targetStatus = (req.query as { status?: string }).status ?? "confirmed";
    const order = await prisma.order.findUnique({
      where: { id },
      select: { tenantId: true, repId: true, stockist: { select: { name: true } } },
    });
    if (!order || order.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    if (req.user.role === "mr" && order.repId !== req.user.sub) return reply.code(403).send({ error: "Forbidden" });

    const challenge = await liveChallenge(req.user.tenantId, "primary", id, targetStatus);
    if (!challenge) return { challenge: null };
    return { challenge: otpView(challenge, order.stockist?.name ?? "The customer") };
  });

  app.patch("/:id/status", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = UpdateOrderStatus.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const existing = await prisma.order.findUnique({
      where: { id },
      include: {
        items: { select: { productId: true, quantity: true } },
        // Named in the "waiting for confirmation" message, so the rep knows whose
        // phone to expect the code on.
        stockist: { select: { name: true, phone: true, phone2: true } },
      },
    });
    if (!existing || existing.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    if (req.user.role === "mr" && existing.repId !== req.user.sub) return reply.code(403).send({ error: "Forbidden" });

    const { status, invoiceNo, notes, cancelReason, otp } = parsed.data;
    const statusActor = await orderActor(req.user);
    if (existing.workflowVersion < 2) orderFail(409, "Legacy inventory reconciliation is required before changing this order.");
    if (statusActor.store || !["write", "full"].includes(statusActor.access) || (existing.repId !== req.user.sub && !statusActor.admin)) orderFail(403, "You cannot change this order.");
    if (!["submitted", "confirmed", "cancelled"].includes(status) || (status === "cancelled" && existing.status !== "draft")) orderFail(403, "Use the assigned approval or warehouse action. Reps may advance only through confirmation.");
    const allowed = PRIMARY_STATUS_MACHINE[existing.status] ?? [];
    if (!allowed.includes(status)) {
      return reply.code(422).send({ error: `Cannot transition from '${existing.status}' to '${status}'` });
    }
    // The customer's confirmation, when this tenant asks for one.
    //
    // Only on the way out of draft, and never on a cancellation — see
    // `isGatedTransition`. The check happens here, before the transaction, and
    // the challenge is spent inside it.
    let otpChallengeId: string | null = null;
    if (isGatedTransition("primary", existing.status, status) && await orderOtpEnabled(req.user.tenantId)) {
      if (!otp) {
        const blocked = otpPrerequisiteError();
        return reply.code(428).send({
          error: "otp_required",
          // Machine-readable, because a client that cannot send SMS at all needs
          // to say something different from one that simply has no code yet.
          reason: blocked ? "not_configured" : "code_needed",
          message: blocked ??
            `${existing.stockist?.name ?? "The customer"} must confirm this order with the code sent to their mobile.`,
        });
      }
      const check = await checkOrderOtp({
        tenantId: req.user.tenantId,
        kind: "primary",
        orderId: id,
        targetStatus: status,
        submitted: otp,
        actorId: req.user.sub,
      });
      if (!check.ok) {
        return reply.code(422).send({
          error: "otp_invalid",
          message: check.message,
          attemptsRemaining: check.attemptsRemaining,
        });
      }
      otpChallengeId = check.challengeId;
    }

    let updated;
    try {
      updated = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${req.user.tenantId}:${id}`}))`;
        const current = await tx.order.findUniqueOrThrow({ where: { id }, include: workflowInclude });
        if (current.version !== existing.version) orderFail(409, "Order changed. Reload before continuing.");
      // Spent first, and conditionally. Two requests racing one code would
      // otherwise both advance the order; the loser matches no row here and takes
      // the whole transaction down with it.
      if (otpChallengeId && !(await consumeOrderOtp(tx, otpChallengeId))) {
        throw new OtpAlreadySpent();
      }
      if (status === "confirmed") return confirmPrimary(tx, current, statusActor);
      const result = await tx.order.update({
        where: { id },
        data: {
          status,
          version: { increment: 1 },
          ...(invoiceNo    !== undefined ? { invoiceNo }    : {}),
          ...(notes        !== undefined ? { notes }        : {}),
          ...(cancelReason !== undefined ? { cancelReason } : {}),
          ...(status === "delivered" ? { deliveryDate: existing.deliveryDate ?? new Date() } : {}),
        },
        include: orderInclude,
      });

      // Only drafts reach this compatibility path; drafts have no reservations.
      if (status === "cancelled") {
        // New drafts hold no stock. Confirmed cancellation uses the workflow service.

        // The stockist no longer owes anything for a cancelled order. Only
        // the *unpaid* remainder is reversed — an advance payment already
        // taken stays on the order as a record of what was collected; getting
        // that money back to the stockist is a refund, which this app does
        // not model, not a balance adjustment.
        const owed = amountStillOwed(existing);
        if (owed > 0.01) {
          await tx.stockist.update({
            where: { id: existing.stockistId },
            data: { outstandingBalance: { decrement: owed } },
          });
        }
      }

        return result;
      }).catch((error: unknown) => {
        if (error instanceof OtpAlreadySpent) return null;
        throw error;
      });
    } catch (error) {
      if (error instanceof InventoryControlError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, details: error.details });
      throw error;
    }

    if (updated === null) {
      return reply.code(409).send({
        error: "otp_already_used",
        message: "That code has already been used. Reload the order to see its current state.",
      });
    }

    await enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "update", entityType: "Order", entityId: id, diff: { status } });

    // Best-effort WhatsApp status notification to the stockist.
    //
    // On success this records the share against the same fields the manual
    // path writes, so the two never disagree: an order the API already told the
    // customer about does not also appear in the rep's "needs update" list.
    const stockist = await prisma.stockist.findUnique({ where: { id: updated.stockistId }, select: { name: true, phone: true } });
    void notifyOrderStatus({
      tenantId: req.user.tenantId,
      to: stockist?.phone,
      partyName: stockist?.name ?? "Customer",
      orderRef: updated.invoiceNo ?? updated.id.slice(-6).toUpperCase(),
      status,
      kind: "primary",
    }).then(async (sent) => {
      if (!sent) return;
      await prisma.order.update({
        where: { id },
        data: { lastSharedAt: new Date(), lastSharedStatus: status, lastSharedVia: "auto" },
      }).catch(() => {
        // The message went out; failing to record it must not surface as an
        // error on a status change that already succeeded.
      });
    });

    return orderRow(updated);
  });

  /* ---- Mark the customer as told ---- */
  //
  // Called when the rep confirms they sent the message. Deliberately a separate
  // step from opening WhatsApp: a deep link only tells us the share sheet
  // opened, never that anything was sent, so recording it on open would log
  // messages that were never delivered. The rep confirms on return instead.
  //
  // Not gated behind the payment role check — telling a customer where their
  // order stands is ordinary rep work, so `orders:write` is the right bar.
  app.post("/:id/mark-shared", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId } = req.user;

    const scope = await repScopeWhere(req.user);
    if (!scope.ok) return reply.code(403).send({ error: "Forbidden" });

    const existing = await prisma.order.findFirst({
      where: { id, tenantId, ...scope.where },
      select: { id: true, status: true },
    });
    if (!existing) return reply.code(404).send({ error: "Not found" });

    const updated = await prisma.order.update({
      where: { id },
      data: {
        lastSharedAt: new Date(),
        // The status *at the moment of sharing*. Storing the status rather than
        // a flag is what makes a later status change reopen the order for
        // sharing without any extra bookkeeping.
        lastSharedStatus: existing.status,
        lastSharedVia: "manual",
      },
      include: orderInclude,
    });

    await enqueueAudit({
      tenantId, userId: req.user.sub, action: "share",
      entityType: "Order", entityId: id, diff: { status: existing.status, via: "manual" },
    });

    return orderRow(updated);
  });

  /* ---- Record payment ---- */
  app.post("/:id/payment", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = RecordPayment.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const actor = await orderActor(req.user);
    if (!(actor.store || actor.admin && actor.access === "full")) {
      return reply.code(403).send({ error: "Only warehouse custodians or administrators with Full Orders access can record payments." });
    }
    const existing = await prisma.order.findUnique({ where: { id } });
    if (!existing || existing.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });

    const { amount, mode, date, ref, proofKey, mutationId } = parsed.data;
    const fingerprint = createHash("sha256").update(JSON.stringify({ id, amount, mode, date: date.toISOString(), ref: ref ?? null, proofKey: proofKey ?? null })).digest("hex");
    let paymentCreated = false;
    const updated = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${req.user.tenantId}:${id}`}))`;
      const duplicate = await tx.orderPayment.findUnique({
        where: { tenantId_actorId_idempotencyKey: { tenantId: req.user.tenantId, actorId: req.user.sub, idempotencyKey: mutationId } },
      });
      if (duplicate) {
        if (duplicate.fingerprint !== fingerprint || duplicate.orderId !== id) orderFail(409, "Payment submission key was already used for different details.");
        return tx.order.findUniqueOrThrow({ where: { id }, include: workflowInclude });
      }
      const current = await tx.order.findUniqueOrThrow({ where: { id }, include: { rep: { select: { managerId: true } } } });
      if (current.status === "cancelled" || current.approvalStatus === "rejected") orderFail(409, "A cancelled or rejected order cannot accept a new collection.");
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${req.user.tenantId}:stockist-credit:${current.stockistId}`}))`;
      const prevPaid = toNum(current.paidAmount) ?? 0;
      const totalDue = toNum(current.totalValueWithGst) ?? toNum(current.totalValue) ?? 0;
      const outstanding = Math.max(0, totalDue - prevPaid);
      const { appliedAmount, creditAmount } = splitOrderPayment(amount, outstanding);
      const newPaid = prevPaid + appliedAmount;
      const stockist = await tx.stockist.findFirstOrThrow({ where: { id: current.stockistId, tenantId: req.user.tenantId } });
      const newCreditBalance = Number(stockist.creditBalance) + creditAmount;
      const payment = await tx.orderPayment.create({ data: {
        tenantId: req.user.tenantId, orderId: id, actorId: req.user.sub,
        amount, appliedAmount, creditAmount, source: "collection", mode, collectionDate: date, reference: ref ?? null,
        proofKey: proofKey ?? null, idempotencyKey: mutationId, fingerprint,
      } });
      if (creditAmount > 0) await tx.stockistCreditMovement.create({ data: {
        tenantId: req.user.tenantId, stockistId: current.stockistId, orderId: id,
        paymentId: payment.id, actorId: req.user.sub, type: "overpayment_credit",
        amountDelta: creditAmount, balanceAfter: newCreditBalance,
        reason: `Excess received against ${current.orderNumber ?? legacyOrderReference(current.id)}`,
        idempotencyKey: `overpayment:${mutationId}`,
      } });
      paymentCreated = true;
      const result = await tx.order.update({
        where: { id },
        data: { paidAmount: newPaid, paymentMode: mode, paymentDate: date, paymentRef: ref ?? null, version: { increment: 1 } },
        include: workflowInclude,
      });
      await tx.stockist.update({
        where: { id: current.stockistId },
        data: { outstandingBalance: Math.max(0, Number(stockist.outstandingBalance) - appliedAmount), creditBalance: newCreditBalance },
      });
      const activeManager = current.rep.managerId
        ? await tx.user.findFirst({ where: { id: current.rep.managerId, tenantId: req.user.tenantId, accountStatus: "ACTIVE" }, select: { id: true } })
        : null;
      const recipients = [activeManager?.id, ...await orderAdmins(tx, req.user.tenantId)]
        .filter((recipient): recipient is string => !!recipient && recipient !== req.user.sub);
      await primaryEvent(tx, result, "payment_recorded", recipients);
      const recorder = await tx.user.findUnique({ where: { id: req.user.sub }, select: { name: true } });
      const paymentTitle = `Payment recorded · ${result.orderNumber ?? legacyOrderReference(result.id)}`;
      const paymentBody = `₹${amount.toFixed(2)} received · ₹${appliedAmount.toFixed(2)} applied${creditAmount > 0 ? ` · ₹${creditAmount.toFixed(2)} added to Stockist credit` : ""} · ${result.stockist.name} · recorded by ${recorder?.name ?? "Warehouse"}`;
      for (const userId of new Set(recipients)) {
        const eventKey = `${result.id}:${result.version}:payment_recorded:${userId}`;
        const event = await tx.orderWorkflowEvent.update({ where: { eventKey }, data: { title: paymentTitle, body: paymentBody } });
        await tx.notification.updateMany({ where: { id: event.id, tenantId: req.user.tenantId, userId }, data: { title: paymentTitle, body: paymentBody } });
      }
      return result;
    });

    if (paymentCreated) await enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "record_payment", entityType: "Order", entityId: id, diff: { amount, mode, date, reference: ref ?? null } });
    return workflowView(updated, actor);
  });

  /* ---- Apply existing Stockist credit to this order ---- */
  app.post("/:id/payments/apply-credit", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = ApplyStockistCredit.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const actor = await orderActor(req.user);
    if (!(actor.store || actor.admin && actor.access === "full")) {
      return reply.code(403).send({ error: "Only warehouse custodians or administrators with Full Orders access can apply Stockist credit." });
    }
    const { amount, reason, mutationId } = parsed.data;
    const fingerprint = createHash("sha256").update(JSON.stringify({ id, amount, reason })).digest("hex");
    let creditApplied = false;
    const updated = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${req.user.tenantId}:${id}`}))`;
      const duplicate = await tx.orderPayment.findUnique({ where: {
        tenantId_actorId_idempotencyKey: { tenantId: req.user.tenantId, actorId: req.user.sub, idempotencyKey: mutationId },
      } });
      if (duplicate) {
        if (duplicate.fingerprint !== fingerprint || duplicate.orderId !== id || duplicate.source !== "stockist_credit") orderFail(409, "Credit submission key was already used for different details.");
        return tx.order.findUniqueOrThrow({ where: { id }, include: workflowInclude });
      }
      const current = await tx.order.findFirst({ where: { id, tenantId: req.user.tenantId }, include: { rep: { select: { managerId: true } } } });
      if (!current) orderFail(404, "Order not found.");
      if (current.status === "cancelled" || current.approvalStatus === "rejected") orderFail(409, "A cancelled or rejected order cannot accept credit.");
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${req.user.tenantId}:stockist-credit:${current.stockistId}`}))`;
      const stockist = await tx.stockist.findFirstOrThrow({ where: { id: current.stockistId, tenantId: req.user.tenantId } });
      const availableCredit = Number(stockist.creditBalance);
      const previousPaid = Number(current.paidAmount);
      const total = Number(current.totalValueWithGst ?? current.totalValue);
      const outstanding = Math.max(0, total - previousPaid);
      if (amount > availableCredit + 0.009) orderFail(422, `Only ₹${availableCredit.toFixed(2)} Stockist credit is available.`);
      if (amount > outstanding + 0.009) orderFail(422, `Only ₹${outstanding.toFixed(2)} remains outstanding on this order.`);
      const date = new Date();
      const payment = await tx.orderPayment.create({ data: {
        tenantId: req.user.tenantId, orderId: id, actorId: req.user.sub,
        amount, appliedAmount: amount, creditAmount: 0, source: "stockist_credit",
        mode: "credit_note", collectionDate: date, reference: "Stockist credit",
        idempotencyKey: mutationId, fingerprint,
      } });
      const balanceAfter = availableCredit - amount;
      await tx.stockistCreditMovement.create({ data: {
        tenantId: req.user.tenantId, stockistId: current.stockistId, orderId: id,
        paymentId: payment.id, actorId: req.user.sub, type: "credit_applied",
        amountDelta: -amount, balanceAfter, reason, idempotencyKey: `apply:${mutationId}`,
      } });
      await tx.stockist.update({ where: { id: current.stockistId }, data: {
        creditBalance: balanceAfter,
        outstandingBalance: Math.max(0, Number(stockist.outstandingBalance) - amount),
      } });
      creditApplied = true;
      const result = await tx.order.update({ where: { id }, data: {
        paidAmount: previousPaid + amount, paymentMode: "credit_note", paymentDate: date,
        paymentRef: "Stockist credit", version: { increment: 1 },
      }, include: workflowInclude });
      const activeManager = current.rep.managerId ? await tx.user.findFirst({ where: { id: current.rep.managerId, tenantId: req.user.tenantId, accountStatus: "ACTIVE" }, select: { id: true } }) : null;
      const recipients = [activeManager?.id, ...await orderAdmins(tx, req.user.tenantId)].filter((recipient): recipient is string => !!recipient && recipient !== req.user.sub);
      await primaryEvent(tx, result, "payment_recorded", recipients);
      return result;
    });
    if (creditApplied) await enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "apply_stockist_credit", entityType: "Order", entityId: id, diff: { amount, reason } });
    return workflowView(updated, actor);
  });

  /* ---- Delete (draft only) ---- */
  app.delete("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await prisma.order.findUnique({
      where: { id },
      include: { items: true, allocations: true },
    });
    if (!existing || existing.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    if (existing.status !== "draft") return reply.code(400).send({ error: "Only draft orders can be deleted" });
    if (Number(existing.paidAmount) > 0) return reply.code(409).send({ error: "A draft with recorded payments cannot be deleted. Cancel it to preserve the financial history." });
    if (req.user.role === "mr" && existing.repId !== req.user.sub) return reply.code(403).send({ error: "Forbidden" });

    // New drafts hold no stock. Reverse only the existing unpaid balance.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${req.user.tenantId}:${id}`}))`;
      const current = await tx.order.findUniqueOrThrow({ where: { id } });
      if (current.status !== "draft" || current.version !== existing.version) orderFail(409, "Order changed. Reload before deleting.");
      if (existing.workflowVersion < 2) orderFail(409, "Reconcile legacy inventory before deleting this draft.");
      await releaseDraftReservations(
        tx,
        existing,
        req.user.sub,
        `delete:${id}:${existing.version}`,
        "Draft order deleted",
      );
      const owed = amountStillOwed(existing);
      if (owed > 0.01) {
        await tx.stockist.update({
          where: { id: existing.stockistId },
          data: { outstandingBalance: { decrement: owed } },
        });
      }
      await tx.order.delete({ where: { id } });
    });
    await enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "delete", entityType: "Order", entityId: id });
    return { ok: true };
  });
};
