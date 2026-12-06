import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { z } from "zod";
import { assertUnitVersion, UNIT_SELECT, unitSnapshot, type UnitMetadata } from '../services/product-units.js';
import { upsertDayDcr } from "../services/daily-dcr.service.js";
import { prisma } from "../db.js";
import { Prisma, SecondaryOrderStatus, SchemeType } from "@prisma/client";
import { enqueueAudit } from "../queues.js";
import { notifyOrderStatus } from "../services/order-notify.service.js";
import {
  applyScheme, combinedDiscountRejection, rankSchemesByBenefit, schemeBenefitFromSnapshot, schemeQualifies, schemeRejection, tenantSchemeTimezone,
  type SchemeLine,
} from "../services/scheme.service.js";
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
import { assertOrderStockist, json, orderFail } from "../services/order-workflow.service.js";
import { orderWriteOnce } from "../services/order-workflow.service.js";
import { loadOrderCustomer, orderOptions, type CustomerSnapshot } from "../services/order-customer.service.js";
import { visibleRepIds, type AuthContext } from "../lib/access-control.js";
import { permissionForUser, accessAtLeast } from "./rbac.js";
import { bookingPages, bookingPdf, bookingPng, shareEvent, type BookingDocument } from "../services/order-documents.service.js";
import { orderDocumentHeader } from "../services/order-branding.service.js";
import { allocateSecondaryOrderNumber, legacySecondaryOrderReference } from "../services/order-number.service.js";

/** Thrown when a confirmation code was already spent by a concurrent request. */
class OtpAlreadySpent extends Error {}

const ItemInput = z.object({
  productId:     z.string(),
  quantity:      z.number().int().positive(),
  unitVersion: z.number().int().nonnegative().optional(),
  // Legacy clients may still send PTR, but pricing is authoritative from the
  // product master and this value is deliberately ignored.
  ptr:           z.number().positive().optional(),
  discount:      z.number().min(0).max(100).default(0),
  freeQty:       z.number().int().min(0).default(0),
});

const CreateOrder = z.object({
  chemistId:    z.string().optional(),
  customerType: z.enum(["doctor", "chemist", "farm"]).default("chemist"),
  customerId: z.string().optional(),
  sourceVisitId: z.string().optional(),
  customLines: z.array(z.object({ name: z.string().trim().min(1).max(200), pack: z.string().trim().min(1).max(100), quantity: z.number().int().positive(), manufacturer: z.string().trim().max(200).optional(), notes: z.string().trim().max(1000).optional() })).max(100).default([]),
  replacesOrderId: z.string().optional(),
  stockistId:   z.string().optional(),
  orderDate:    z.coerce.date().optional(),
  deliveryDate: z.coerce.date().optional(),
  schemeMode:   z.enum(["best", "specific"]).optional(),
  schemeId:     z.string().nullable().optional(),
  notes:        z.string().optional(),
  items:        z.array(ItemInput).max(200).default([]),
}).refine(v => !!(v.customerId || v.chemistId), "Select a customer")
  .refine(v => !v.chemistId || (v.customerType === "chemist" && (!v.customerId || v.customerId === v.chemistId)), "Select exactly one customer")
  .refine(v => v.schemeMode !== "specific" || !!v.schemeId, { path: ["schemeId"], message: "Select a scheme" })
  .refine(v => v.items.length + v.customLines.length > 0, "Add at least one product");

const UpdateStatus = z.object({
  status:     z.nativeEnum(SecondaryOrderStatus),
  invoiceNo:  z.string().optional(),
  notes:      z.string().optional(),
  cancelReason: z.string().optional(),
  /** The code the chemist read back, when the tenant requires one to leave draft. */
  otp:        z.string().min(4).max(10).optional(),
});

const ListQuery = z.object({
  customerType: z.enum(["doctor", "chemist", "farm"]).optional(),
  chemistId:  z.string().optional(),
  stockistId: z.string().optional(),
  repId:      z.string().optional(),
  status:     z.nativeEnum(SecondaryOrderStatus).optional(),
  from:       z.coerce.date().optional(),
  to:         z.coerce.date().optional(),
  /// Free text across the names a rep would actually search by.
  q:          z.string().optional(),
  /// Only orders whose customer has not been told the current status.
  needsShare: z.coerce.boolean().optional(),
  page:       z.coerce.number().int().min(1).default(1),
  limit:      z.coerce.number().int().min(1).max(100).default(20),
});

/// Statuses a chemist can meaningfully be told about — mirrors the primary
/// order rule. A draft has not been placed with anyone yet, so "not told" is
/// its normal state rather than a backlog item.
const SHAREABLE_STATUSES = Object.values(SecondaryOrderStatus)
  .filter((s) => s !== SecondaryOrderStatus.draft);

const STATUS_MACHINE: Record<string, string[]> = {
  draft:      ["submitted", "booked",     "cancelled"],
  submitted:  ["booked",    "invoiced",   "billed",     "cancelled"],
  booked:     ["invoiced",  "billed",     "cancelled"],
  invoiced:   ["billed",    "dispatched", "cancelled"],
  billed:     ["dispatched","cancelled"],
  dispatched: ["in_transit","delivered",  "returned"],
  in_transit: ["delivered", "returned"],
  delivered:  [],
  returned:   [],
  cancelled:  [],
};

function orderRow(o: {
  id: string; orderNumber?: string | null; orderDate: Date; deliveryDate: Date | null; status: SecondaryOrderStatus;
  invoiceNo: string | null; notes: string | null; cancelReason: string | null;
  totalValue: { toNumber: () => number } | number;
  totalGst:   { toNumber: () => number } | number | null;
  schemeId: string | null;
  schemeVersion?: number | null;
  schemeSnapshot?: unknown;
  createdAt: Date; repId: string;
  sourceVisitId?: string | null;
  lastSharedAt?: Date | null;
  lastSharedStatus?: string | null;
  lastSharedVia?: string | null;
  rep:     { name: string; phone?: string | null };
  chemist: { id: string; name: string; city: string | null; tier: string; phone?: string | null } | null;
  customerType?: string; customerId?: string | null; customerSnapshot?: unknown; customLines?: unknown; confirmedSnapshot?: unknown;
  revision?: number; version?: number; stockistSharedRevision?: number | null; stockistSharedStatus?: string | null;
  stockist:{ id: string; name: string; city: string | null };
  scheme?: { id: string; name: string; type: SchemeType } | null;
  items: Array<{
    id: string; quantity: number; freeQty: number; unitSnapshot?:unknown;
    ptr: { toNumber: () => number } | number;
    discount: { toNumber: () => number } | number;
    schemeDiscount: { toNumber: () => number } | number;
    gstPercent: { toNumber: () => number } | number | null;
    cgst: { toNumber: () => number } | number | null;
    sgst: { toNumber: () => number } | number | null;
    product: { id: string; name: string; category: string | null };
  }>;
}) {
  const toNum = (v: { toNumber: () => number } | number | null) =>
    v == null ? null : typeof v === "number" ? v : v.toNumber();
  const customer = (o.customerSnapshot as CustomerSnapshot | null) ?? o.chemist;
  const schemeBenefit = o.schemeId ? schemeBenefitFromSnapshot(o.schemeSnapshot, o.items.map(item => ({
    productId: item.product.id,
    quantity: item.quantity,
    ptr: toNum(item.ptr) ?? 0,
    discount: toNum(item.discount) ?? 0,
  }))) : null;
  return {
    id: o.id,
    orderNumber: o.orderNumber ?? legacySecondaryOrderReference(o.id),
    orderDate: o.orderDate,
    deliveryDate: o.deliveryDate,
    status: o.status,
    invoiceNo: o.invoiceNo,
    notes: o.notes,
    cancelReason: o.cancelReason,
    totalValue: toNum(o.totalValue) ?? 0,
    totalGst:   toNum(o.totalGst),
    schemeId: o.schemeId,
    schemeVersion: o.schemeVersion ?? null,
    schemeSnapshot: o.schemeSnapshot ?? null,
    scheme: o.scheme ?? null,
    schemeBenefit,
    repId: o.repId,
    sourceVisitId: o.sourceVisitId ?? null,
    repName: o.rep.name,
    repPhone: o.rep.phone ?? null,
    chemist: o.chemist ?? customer,
    customer, customerType: o.customerType ?? "chemist", customerId: o.customerId ?? customer?.id,
    customLines: o.customLines ?? [], revision: o.revision ?? 0, version: o.version ?? 0,
    hasUnpricedLines: Array.isArray(o.customLines) && o.customLines.length > 0,
    documentAvailable: !!o.confirmedSnapshot,
    needsStockistShare: !!o.confirmedSnapshot && (o.stockistSharedRevision !== o.revision || o.stockistSharedStatus !== o.status),
    stockist: o.stockist,
    // Flattened alongside the nested objects, matching `chemistRow`'s
    // `stockistName`. Clients that render a flat row — the mobile module
    // screen reads scalar keys and shows nested values as their own sections —
    // otherwise have no name to put in the title.
    chemistId: o.chemist?.id ?? null,
    chemistName: customer?.name ?? "Customer",
    chemistCity: customer?.city ?? "",
    stockistId: o.stockist.id,
    stockistName: o.stockist.name,
    schemeName: o.scheme?.name ?? null,
    lastSharedAt: o.lastSharedAt ?? null,
    lastSharedStatus: o.lastSharedStatus ?? null,
    lastSharedVia: o.lastSharedVia ?? null,
    // Derived here so both clients ask the same question the same way: does
    // the chemist know where this order currently stands? Drafts are never
    // outstanding, and the `needsShare` filter applies the same exclusion, so
    // the banner's count and the rows behind it describe one set.
    needsShare: o.status !== SecondaryOrderStatus.draft && o.lastSharedStatus !== o.status,
    items: o.items.map(it => ({
      unitSnapshot:it.unitSnapshot ?? unitSnapshot(),
      id: it.id,
      quantity: it.quantity,
      freeQty: it.freeQty,
      ptr: toNum(it.ptr) ?? 0,
      discount: toNum(it.discount) ?? 0,
      schemeDiscount: toNum(it.schemeDiscount) ?? 0,
      gstPercent: toNum(it.gstPercent),
      cgst: toNum(it.cgst),
      sgst: toNum(it.sgst),
      product: it.product,
    })),
    createdAt: o.createdAt,
  };
}

const orderInclude = {
  rep:     { select: { name: true, phone: true } },
  // `phone` is what a share actually needs. Without it the app can compose a
  // message but has nowhere to send it, so it is fetched with the order rather
  // than as a second call per card.
  // `phone2` joined here too: the confirmation code falls back to it when the
  // primary number is unusable, and it was previously selected for stockists but
  // not chemists for no reason anyone recorded.
  chemist: { select: { id: true, name: true, city: true, tier: true, phone: true, phone2: true } },
  stockist:{ select: { id: true, name: true, city: true, phone: true, phone2: true, address: true } },
  scheme:  { select: { id: true, name: true, type: true } },
  items: {
    include: { product: { select: { id: true, name: true, category: true, packSize: true } } },
  },
} as const;

async function secondaryView(row: ReturnType<typeof orderRow>, user: AuthContext) {
  const write = accessAtLeast(await permissionForUser(user, "secondary_orders"), "write");
  const owner = row.repId === user.sub || ["admin", "super_admin"].includes(user.role);
  return { ...row, allowedActions: [
    ...(write && owner && row.status === "draft" ? ["edit", "confirm", "delete", "cancel"] : []),
    ...(write && owner && row.status === "submitted" ? ["confirm", "cancel"] : []),
    ...(write && owner && row.status === "booked" ? ["cancel"] : []),
    ...(write && owner && row.status === "cancelled" ? ["replace"] : []),
    ...(row.documentAvailable ? ["download", ...(write ? ["share"] : [])] : []),
  ], workflow: { phase: row.status === "draft" || row.status === "submitted" ? "booking" : "complete", holder: row.status === "booked" ? row.stockist : null, reason: row.status === "cancelled" && row.needsStockistShare ? "Send the Stockist a cancellation update." : null } };
}

/// Sentinel meaning "the reply has already been sent". Distinct from `null`,
/// which is the ordinary "no scheme was asked for".
const REJECTED = Symbol("scheme-rejected");

type LoadedScheme = NonNullable<Awaited<ReturnType<typeof prisma.salesScheme.findFirst>>> & {
  products: { id: string }[];
};

function secondarySchemeSnapshot(scheme: LoadedScheme | null) {
  return scheme ? {
    id: scheme.id,
    name: scheme.name,
    type: scheme.type,
    version: scheme.version,
    appliesTo: scheme.appliesTo,
    applicableTo: scheme.applicableTo,
    conditions: scheme.conditions,
    benefits: scheme.benefits,
    productIds: scheme.products.map(product => product.id),
  } : null;
}

/**
 * Loads the scheme an order asked for and refuses it for the same reasons
 * `/schemes/applicable` would have hidden it.
 *
 * Both routes used to check only `isActive` and the date window, so a scheme
 * restricted to primary orders or to a different chemist tier could be attached
 * to any secondary order by anything that knew its id — while the picker that
 * offered schemes filtered on rules the save never enforced.
 */
async function loadSchemeForOrder(
  schemeId: string | undefined,
  tenantId: string,
  chemistTier: string | null | undefined,
  reply: FastifyReply,
): Promise<LoadedScheme | null | typeof REJECTED> {
  if (!schemeId) return null;

  const scheme = await prisma.salesScheme.findFirst({
    where: { id: schemeId, tenantId },
    include: { products: { select: { id: true } } },
  });
  if (!scheme) {
    reply.code(404).send({ error: "Scheme not found" });
    return REJECTED;
  }

  const timezone = await tenantSchemeTimezone(prisma, tenantId);
  const rejection = schemeRejection(scheme, {
    now: new Date(),
    timezone,
    orderKind: "secondary",
    chemistTier,
  });
  if (rejection) {
    // The server's own sentence, not a generic refusal: the rep needs to know
    // whether to pick a different scheme or none at all.
    reply.code(422).send({ error: "SCHEME_NOT_APPLICABLE", message: rejection });
    return REJECTED;
  }

  return scheme as LoadedScheme;
}

async function selectSecondaryScheme(input: {
  schemeMode?: "best" | "specific";
  schemeId?: string | null;
  tenantId: string;
  chemistTier?: string | null;
  basket: SchemeLine[];
  reply: FastifyReply;
}): Promise<LoadedScheme | null | typeof REJECTED> {
  // Legacy requests omit mode and receive the server-selected best offer.
  // Pinning another eligible offer is intentionally opt-in.
  const explicitId = input.schemeMode === "specific" ? input.schemeId : null;
  if (explicitId) {
    const scheme = await loadSchemeForOrder(explicitId, input.tenantId, input.chemistTier, input.reply);
    if (scheme === REJECTED) return REJECTED;
    if (!scheme || !schemeQualifies(scheme, input.basket)) {
      input.reply.code(422).send({ error: "SCHEME_NOT_APPLICABLE", message: "The order does not meet this scheme's conditions." });
      return REJECTED;
    }
    const discountError = combinedDiscountRejection(scheme, input.basket);
    if (discountError) {
      input.reply.code(422).send({ error: "DISCOUNT_EXCEEDS_100", message: discountError });
      return REJECTED;
    }
    return scheme;
  }

  const [timezone, schemes] = await Promise.all([
    tenantSchemeTimezone(prisma, input.tenantId),
    prisma.salesScheme.findMany({
      where: { tenantId: input.tenantId, isActive: true, appliesTo: { in: ["secondary", "both"] } },
      include: { products: { select: { id: true } } },
    }),
  ]);
  const applicable = schemes.filter(scheme =>
    !schemeRejection(scheme, { now: new Date(), timezone, orderKind: "secondary", chemistTier: input.chemistTier }) &&
    schemeQualifies(scheme, input.basket) &&
    !combinedDiscountRejection(scheme, input.basket));
  return rankSchemesByBenefit(applicable, input.basket)[0]?.scheme ?? null;
}

async function secondaryProductPricing(
  rawItems: Array<{ productId: string; quantity: number; ptr?: number; discount: number; freeQty: number }>,
  tenantId: string,
) {
  const products = await prisma.product.findMany({
    where: { id: { in: [...new Set(rawItems.map((i) => i.productId))] }, tenantId },
    select: { id: true, gstPercent: true, ptr: true, ...UNIT_SELECT },
  });
  const byId = new Map(products.map((p) => [p.id, p]));
  for (const item of rawItems) {
    if (!byId.has(item.productId)) {
      throw Object.assign(new Error(`Product ${item.productId} not found`), { statusCode: 404 });
    }
  }

  const unpriced = products.filter((product) => product.ptr == null);
  if (unpriced.length > 0) {
    throw Object.assign(new Error("PTR must be configured in the product master before placing a secondary order."), {
      statusCode: 422,
      code: "PRICE_NOT_CONFIGURED",
      priceType: "PTR",
      productIds: unpriced.map((product) => product.id),
    });
  }
  const basket: SchemeLine[] = rawItems.map((item) => ({
    productId: item.productId,
    quantity: item.quantity,
    ptr: Number(byId.get(item.productId)!.ptr),
    discount: item.discount,
  }));
  return { byId, basket };
}

/**
 * Prices every line, with the scheme's benefit folded in.
 *
 * Two passes are unavoidable: an order-level `minValue` cannot be tested until
 * every line is known, so the scheme is applied to the whole basket at once
 * rather than line by line as it used to be.
 */
function buildOrderItems(
  rawItems: Array<{ productId: string; quantity: number; ptr?: number; discount: number; freeQty: number }>,
  byId: Map<string, UnitMetadata & { id: string; gstPercent: unknown; ptr: unknown }>,
  lines: SchemeLine[],
  scheme: LoadedScheme | null,
) {
  if (scheme && !schemeQualifies(scheme, lines)) {
    throw Object.assign(new Error("The order does not meet this scheme's conditions."), { statusCode: 422, code: "SCHEME_NOT_APPLICABLE" });
  }
  const benefits = scheme
    ? applyScheme(scheme, lines)
    : rawItems.map(() => ({ schemeDiscount: 0, freeQty: 0 }));
  const discountError = combinedDiscountRejection(scheme, lines);
  if (discountError) {
    throw Object.assign(new Error(discountError), { statusCode: 422, code: "DISCOUNT_EXCEEDS_100" });
  }

  return rawItems.map((item, i) => {
    assertUnitVersion(item as {unitVersion?:number},byId.get(item.productId)!);
    const benefit = benefits[i]!;
    const ptr = Number(byId.get(item.productId)!.ptr);
    const gstPercent = byId.get(item.productId)!.gstPercent
      ? Number(byId.get(item.productId)!.gstPercent)
      : 12;
    const lineNet = item.quantity * ptr * (1 - (item.discount + benefit.schemeDiscount) / 100);
    const cgst = Math.round((lineNet * gstPercent) / 2 / 100 * 100) / 100;
    return {
      productId: item.productId,
      unitSnapshot:unitSnapshot(byId.get(item.productId)),
      quantity: item.quantity,
      // A scheme's free units replace the manually-entered ones only when it
      // actually grants some; otherwise what the rep typed stands.
      freeQty: benefit.freeQty > 0 ? benefit.freeQty : item.freeQty,
      ptr,
      discount: item.discount,
      schemeDiscount: benefit.schemeDiscount,
      gstPercent,
      cgst,
      sgst: cgst,
      lineNet,
    };
  });
}

export const secondaryOrderRoutes: FastifyPluginAsync = async (app) => {
  app.addHook("preHandler", app.authenticate);
  app.addHook("preHandler", async (req, reply) => {
    if (await permissionForUser(req.user, "secondary_orders") === "none") return reply.code(403).send({ error: "Secondary order access is required" });
    const id = (req.params as { id?: string }).id;
    if (id) {
      const reps = await visibleRepIds(req.user, { includeSelf: true });
      if (!await prisma.secondaryOrder.findFirst({ where: { id, tenantId: req.user.tenantId, ...(reps === null ? {} : { repId: { in: reps } }) }, select: { id: true } })) return reply.code(404).send({ error: "Order not found" });
    }
  });
  app.get("/options", async req => {
    const q = z.object({ kind: z.enum(["doctor", "chemist", "farm", "stockist"]), q: z.string().default(""), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(50), territoryId: z.string().optional() }).parse(req.query);
    return orderOptions(req.user, q.kind, q.q, q.page, q.limit, q.territoryId);
  });
  app.get("/:id/document", async (req, reply) => {
    const { format, page } = z.object({ format: z.enum(["pdf", "png", "info"]).default("pdf"), page: z.coerce.number().int().positive().default(1) }).parse(req.query);
    const order = await prisma.secondaryOrder.findFirstOrThrow({ where: { id: (req.params as { id: string }).id, tenantId: req.user.tenantId } });
    if (!order.confirmedSnapshot) orderFail(409, "Confirm the order before generating its copy.");
    const orderNumber = order.orderNumber ?? legacySecondaryOrderReference(order.id);
    const snapshot = { ...(order.confirmedSnapshot as unknown as BookingDocument), orderNumber, cancelled: order.status === "cancelled", cancellationReason: order.cancelReason };
    const pageCount = bookingPages(snapshot).length;
    if (format === "info") {
      const filenameBase = `Avenza-SO-${orderNumber.replace(/[^A-Za-z0-9_-]+/g, "-")}-r${order.revision}`;
      return {
      pages: pageCount,
      pageCount,
      revision: order.revision,
      status: order.status,
      orderNumber,
      filenameBase,
      generatedAt: new Date().toISOString(),
      mimeTypes: { pdf: "application/pdf", png: "image/png" },
      suggestedFilenames: {
        pdf: `${orderNumber}-booking-copy-r${order.revision}.pdf`,
        images: Array.from({ length: pageCount }, (_, index) => `${orderNumber}-booking-copy-r${order.revision}-p${index + 1}.png`),
      },
      };
    }
    const bytes = format === "pdf" ? await bookingPdf(snapshot) : await bookingPng(snapshot, page);
    await shareEvent(order.tenantId, order.id, req.user.sub, "downloaded", format);
    return reply.header("Cache-Control", "private, no-store").header("Content-Disposition", `attachment; filename="${orderNumber}-booking-copy-r${order.revision}${format === "png" ? `-p${page}` : ""}.${format}"`).type(format === "pdf" ? "application/pdf" : "image/png").send(bytes);
  });
  app.post("/:id/share-events", async req => {
    const { action, format } = z.object({ action: z.enum(["share_opened", "marked_shared"]), format: z.enum(["pdf", "png", "whatsapp"]).optional() }).parse(req.body);
    return shareEvent(req.user.tenantId, (req.params as { id: string }).id, req.user.sub, action, format);
  });
  app.get("/:id/history", async req => {
    const orderId = (req.params as { id: string }).id;
    const [sharing, decisions] = await Promise.all([
      prisma.orderShareEvent.findMany({ where: { tenantId: req.user.tenantId, orderId }, orderBy: { createdAt: "desc" }, take: 100 }),
      prisma.approvalStep.findMany({ where: { tenantId: req.user.tenantId, entityType: "secondary_order", entityId: orderId }, orderBy: { createdAt: "desc" }, take: 100 }),
    ]);
    const actors = await prisma.user.findMany({ where: { tenantId: req.user.tenantId, id: { in: [...new Set([...sharing.map(e => e.actorId), ...decisions.map(e => e.actorId).filter((id): id is string => !!id)])] } }, select: { id: true, name: true } });
    return { items: [...sharing, ...decisions].map(e => ({ ...e, actorName: actors.find(a => a.id === e.actorId)?.name ?? "Former user" })).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 100) };
  });
  /* ---- Summary KPIs ---- */
  app.get("/summary", { preHandler: app.authenticate }, async (req, reply) => {
    const { tenantId } = req.user;
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

    // Scoped exactly as the list is. Without this an MR — whose list is
    // narrowed to `repId: sub` a few lines down — read tenant-wide totals in
    // the KPIs above their own orders, so the header and the rows beneath it
    // described two different sets of data.
    const scope: Record<string, unknown> = { tenantId };
    const summaryReps = await visibleRepIds(req.user, { includeSelf: true });
    if (summaryReps !== null) scope.repId = { in: summaryReps };

    const [total, monthTotal, draftCount, statusRows, monthValue] = await Promise.all([
      prisma.secondaryOrder.count({ where: scope }),
      prisma.secondaryOrder.count({ where: { ...scope, orderDate: { gte: monthStart } } }),
      prisma.secondaryOrder.count({ where: { ...scope, status: SecondaryOrderStatus.draft } }),
      prisma.secondaryOrder.groupBy({ by: ["status"], where: scope, _count: true, _sum: { totalValue: true } }),
      prisma.secondaryOrder.aggregate({
        where: { ...scope, orderDate: { gte: monthStart } },
        _sum: { totalValue: true },
      }),
    ]);

    return {
      totalOrders: total,
      monthOrders: monthTotal,
      totalMonthValue: Number(monthValue._sum.totalValue ?? 0),
      pendingBooking: draftCount,
      statusBreakdown: Object.fromEntries(statusRows.map(r => [r.status, r._count])),
      // Value per status as well as count, so the status pipeline can show what
      // each stage is worth rather than only how many orders sit in it.
      statusValue: Object.fromEntries(statusRows.map(r => [r.status, Number(r._sum.totalValue ?? 0)])),
      totalValue: statusRows.reduce((s, r) => s + Number(r._sum.totalValue ?? 0), 0),
    };
  });

  /* ---- List ---- */
  app.get("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const { tenantId } = req.user;
    const { chemistId, stockistId, repId, status, from, to, q, needsShare, page, limit } = parsed.data;

    const where: Record<string, unknown> = { tenantId };
    if (parsed.data.customerType) where.customerType = parsed.data.customerType;
    if (chemistId)  where.chemistId  = chemistId;
    if (stockistId) where.stockistId = stockistId;
    if (status)     where.status     = status;
    const reps = await visibleRepIds(req.user, { includeSelf: true });
    if (repId && reps !== null && !reps.includes(repId)) return reply.code(403).send({ error: "Forbidden" });
    if (repId) where.repId = repId;
    else if (reps !== null) where.repId = { in: reps };
    if (from || to) where.orderDate  = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };

    // Search and the needs-share test each contribute their own `OR`, and a
    // second `OR` key on `where` would overwrite the first — so they are
    // collected into `AND` instead.
    const and: Record<string, unknown>[] = [];
    if (q) {
      const contains = { contains: q, mode: "insensitive" as const };
      and.push({
        OR: [
          { chemist:  { name: contains } },
          { customerSnapshot: { path: ["name"], string_contains: q, mode: "insensitive" } },
          { stockist: { name: contains } },
          { rep:      { name: contains } },
          { invoiceNo: contains },
          { orderNumber: contains },
          ...(q.toUpperCase().startsWith("SO-") ? [{ id: { endsWith: q.slice(3), mode: "insensitive" as const } }] : []),
        ],
      });
    }
    if (needsShare) {
      // Spelled out one status at a time rather than as a column-to-column
      // comparison: plain equality works whatever state a deployed Prisma
      // client's generated types are in. The null arm — never shared at all —
      // is explicit because in SQL `NULL <> 'booked'` is NULL, not true.
      and.push({
        OR: [
          { lastSharedStatus: null },
          ...SHAREABLE_STATUSES.map((s) => ({ status: s, lastSharedStatus: { not: s } })),
        ],
      });
      and.push({ status: { not: SecondaryOrderStatus.draft } });
    }
    if (and.length) where.AND = and;

    const [items, total] = await Promise.all([
      prisma.secondaryOrder.findMany({
        where,
        orderBy: { orderDate: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        include: orderInclude,
      }),
      prisma.secondaryOrder.count({ where }),
    ]);

    return { items: await Promise.all(items.map(o => secondaryView(orderRow(o), req.user))), page, limit, total, totalPages: Math.ceil(total / limit) };
  });

  /* ---- Detail ---- */
  app.get("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const o = await prisma.secondaryOrder.findUnique({ where: { id }, include: orderInclude });
    if (!o || o.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    if (req.user.role === "mr" && o.repId !== req.user.sub) return reply.code(403).send({ error: "Forbidden" });
    return secondaryView(orderRow(o), req.user);
  });

  /* ---- Create ---- */
  app.post("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = CreateOrder.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const { tenantId } = req.user;
    const { chemistId, stockistId, orderDate, deliveryDate, schemeMode, schemeId, notes, items: rawItems } = parsed.data;

    const customer = await loadOrderCustomer(req.user, parsed.data.customerType, parsed.data.customerId ?? chemistId!);
    if (parsed.data.sourceVisitId) {
      const visitTarget = customer.type === "doctor" ? { visitType: "doctor" as const, doctorId: customer.id }
        : customer.type === "chemist" ? { visitType: "chemist" as const, chemistId: customer.id }
        : { visitType: "farm" as const, farmId: customer.id };
      const visit = await prisma.visit.findFirst({ where: { id: parsed.data.sourceVisitId, tenantId, repId: req.user.sub, ...visitTarget }, select: { id: true } });
      if (!visit) return reply.code(422).send({ error: "source_visit_mismatch", message: "The source visit must belong to you and match this customer." });
    }
    if (parsed.data.replacesOrderId) {
      const reps = await visibleRepIds(req.user, { includeSelf: true });
      const original = await prisma.secondaryOrder.findFirst({ where: { id: parsed.data.replacesOrderId, tenantId, status: "cancelled", ...(reps === null ? {} : { repId: { in: reps } }) } });
      if (!original) orderFail(400, "Replacement must reference an accessible cancelled order.");
    }
    const resolvedStockistId = stockistId || customer.stockistId;
    if (!resolvedStockistId) {
      return reply.code(422).send({ error: "no_stockist", message: "No stockist found for this Headquarter. Please select a stockist." });
    }
    const stockist = await assertOrderStockist(req.user, resolvedStockistId);
    if (!stockist) return reply.code(404).send({ error: "Stockist not found" });

    const pricing = await secondaryProductPricing(rawItems, tenantId);
    const scheme = await selectSecondaryScheme({
      schemeMode, schemeId, tenantId, chemistTier: customer.tier,
      basket: pricing.basket, reply,
    });
    if (scheme === REJECTED) return reply;

    const items = buildOrderItems(rawItems, pricing.byId, pricing.basket, scheme);
    const totalValue = items.reduce((s, i) => s + i.lineNet, 0);
    const totalGst   = items.reduce((s, i) => s + i.cgst + i.sgst, 0);

    const order = await orderWriteOnce(req.user, req.headers["x-client-mutation-id"] ?? req.headers["idempotency-key"], "secondary-create", parsed.data, async tx => {
      const effectiveOrderDate = orderDate ?? new Date();
      const orderNumber = await allocateSecondaryOrderNumber(tx, tenantId, new Date());
      return orderRow(await tx.secondaryOrder.create({
      data: {
        orderNumber,
        tenantId,
        chemistId: customer.type === "chemist" ? customer.id : null,
        customerType: customer.type, customerId: customer.id, customerSnapshot: json(customer), customLines: json(parsed.data.customLines), replacesOrderId: parsed.data.replacesOrderId,
        stockistId: resolvedStockistId,
        repId: req.user.sub,
        sourceVisitId: parsed.data.sourceVisitId ?? null,
        schemeId: scheme?.id ?? null,
        schemeVersion: scheme?.version ?? null,
        schemeSnapshot: scheme ? json(secondarySchemeSnapshot(scheme)) : Prisma.JsonNull,
        orderDate: effectiveOrderDate,
        deliveryDate: deliveryDate ?? null,
        notes: notes ?? null,
        totalValue: Math.round(totalValue * 100) / 100,
        totalGst:   Math.round(totalGst   * 100) / 100,
        items: { create: items.map(({ lineNet: _lineNet, ...item }) => item) },
      },
      include: orderInclude,
    }));
    });

    await enqueueAudit({ tenantId, userId: req.user.sub, action: "create", entityType: "SecondaryOrder", entityId: order.id });
    return reply.code(201).send(await secondaryView(order, req.user));
  });

  /* ---- Edit draft ---- */
  app.patch("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = CreateOrder.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const o = await prisma.secondaryOrder.findUnique({ where: { id } });
    if (!o || o.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    if (o.status !== SecondaryOrderStatus.draft) return reply.code(422).send({ error: "Only draft orders can be edited" });

    const isOwner = o.repId === req.user.sub;
    const isAdmin = ["admin", "super_admin"].includes(req.user.role);
    if (!isOwner && !isAdmin) return reply.code(403).send({ error: "Forbidden" });

    const { tenantId } = req.user;
    const { chemistId, stockistId, orderDate, deliveryDate, schemeMode, schemeId, notes, items: rawItems } = parsed.data;

    const customer = await loadOrderCustomer(req.user, parsed.data.customerType, parsed.data.customerId ?? chemistId!);
    const resolvedStockistId = stockistId || customer.stockistId;
    if (!resolvedStockistId) {
      return reply.code(422).send({ error: "no_stockist", message: "No stockist found for this Headquarter. Please select a stockist." });
    }
    const stockist = await assertOrderStockist(req.user, resolvedStockistId);
    if (!stockist) return reply.code(404).send({ error: "Stockist not found" });

    const pricing = await secondaryProductPricing(rawItems, tenantId);
    const scheme = await selectSecondaryScheme({
      schemeMode, schemeId, tenantId,
      chemistTier: customer.tier, basket: pricing.basket, reply,
    });
    if (scheme === REJECTED) return reply;

    const items = buildOrderItems(rawItems, pricing.byId, pricing.basket, scheme);
    const totalValue = items.reduce((s, i) => s + i.lineNet, 0);
    const totalGst   = items.reduce((s, i) => s + i.cgst + i.sgst, 0);

    const updated = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:secondary:${id}`}))`;
      const latest = await tx.secondaryOrder.findUniqueOrThrow({ where: { id } });
      if (latest.version !== o.version || latest.status !== "draft") orderFail(409, "Order changed. Reload before editing.");
      const saved = await tx.secondaryOrder.update({
      where: { id },
      data: {
        chemistId: customer.type === "chemist" ? customer.id : null, stockistId: resolvedStockistId,
        customerType: customer.type, customerId: customer.id, customerSnapshot: json(customer), customLines: json(parsed.data.customLines), version: { increment: 1 },
        schemeId: scheme?.id ?? null,
        schemeVersion: scheme?.version ?? null,
        schemeSnapshot: scheme ? json(secondarySchemeSnapshot(scheme)) : Prisma.JsonNull,
        orderDate: orderDate ?? o.orderDate,
        deliveryDate: deliveryDate ?? null,
        notes: notes ?? null,
        totalValue: Math.round(totalValue * 100) / 100,
        totalGst:   Math.round(totalGst   * 100) / 100,
        items: { deleteMany: {}, create: items.map(({ lineNet: _lineNet, ...item }) => item) },
      },
      include: orderInclude,
      });
      await cancelOrderOtps(tx, tenantId, "secondary", id);
      return saved;
    });

    await enqueueAudit({ tenantId, userId: req.user.sub, action: "update", entityType: "SecondaryOrder", entityId: id });
    return secondaryView(orderRow(updated), req.user);
  });

  /* ---- Status transition ---- */
  /**
   * Send the chemist the code that lets this order leave draft.
   *
   * The mirror of the primary-order route. The destination comes from the chemist
   * master record and never from the caller — see that route's note for why.
   */
  app.post("/:id/otp", { preHandler: app.authenticate, config: rl("otpSend") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = z
      .object({ status: z.enum(["submitted", "booked"]) })
      .safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const order = await prisma.secondaryOrder.findUnique({
      where: { id },
      include: { chemist: { select: { name: true, phone: true, phone2: true } } },
    });
    if (!order || order.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    if (req.user.role === "mr" && order.repId !== req.user.sub) return reply.code(403).send({ error: "Forbidden" });

    if (!await orderOtpEnabled(req.user.tenantId)) {
      return reply.code(409).send({
        error: "otp_not_required",
        message: "Customer confirmation is switched off for this company.",
      });
    }
    if (!isGatedTransition("secondary", order.status, parsed.data.status)) {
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

    const customer = await loadOrderCustomer(req.user, order.customerType as "doctor" | "chemist" | "farm", order.customerId ?? order.chemistId!);
    const result = await sendOrderOtp({
      tenantId: req.user.tenantId,
      requestedById: req.user.sub,
      kind: "secondary",
      orderId: id,
      orderReference: order.invoiceNo ?? order.id.slice(-6).toUpperCase(),
      targetStatus: parsed.data.status,
      target: {
        customerName: customer.name,
        phone: customer.phone,
        phone2: customer.phone2,
      },
      companyName,
    });

    if (!result.ok) {
      const code = result.code === "cooldown" || result.code === "resend_limit" ? 429 : 422;
      if (result.retryAfterSeconds) reply.header("Retry-After", String(result.retryAfterSeconds));
      return reply.code(code).send({ error: result.code, message: result.message });
    }
    return { challenge: result.challenge };
  });

  /** What the rep is currently waiting on, if anything. */
  app.get("/:id/otp", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const targetStatus = (req.query as { status?: string }).status ?? "booked";
    const order = await prisma.secondaryOrder.findUnique({
      where: { id },
      select: { tenantId: true, repId: true, customerSnapshot: true, chemist: { select: { name: true } } },
    });
    if (!order || order.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    if (req.user.role === "mr" && order.repId !== req.user.sub) return reply.code(403).send({ error: "Forbidden" });

    const challenge = await liveChallenge(req.user.tenantId, "secondary", id, targetStatus);
    if (!challenge) return { challenge: null };
    return { challenge: otpView(challenge, (order.customerSnapshot as CustomerSnapshot | null)?.name ?? order.chemist?.name ?? "The customer") };
  });

  app.patch("/:id/status", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = UpdateStatus.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const o = await prisma.secondaryOrder.findUnique({ where: { id }, include: orderInclude });
    if (!o || o.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });

    const { status, invoiceNo, notes, cancelReason, otp } = parsed.data;
    if (o.repId !== req.user.sub && !["admin", "super_admin"].includes(req.user.role)) orderFail(403, "Only the creator or an administrator can confirm or cancel this booking.");
    if (!["submitted", "booked", "cancelled"].includes(status)) return reply.code(403).send({ error: "Secondary booking ends at confirmation; delivery is managed by the Stockist." });
    if (!["draft", "submitted"].includes(o.status) && status !== "cancelled") return reply.code(409).send({ error: "Confirmed orders are immutable. Cancel and create a replacement." });
    let customer = (o.customerSnapshot as CustomerSnapshot | null);
    if (status !== "cancelled") {
      customer = await loadOrderCustomer(req.user, o.customerType as "doctor" | "chemist" | "farm", o.customerId ?? o.chemistId!);
      await assertOrderStockist(req.user, o.stockistId);
    }
    if (status === "booked" && o.schemeId) {
      const currentScheme = await prisma.salesScheme.findFirst({
        where: { id: o.schemeId, tenantId: o.tenantId },
        include: { products: { select: { id: true } } },
      });
      if (!currentScheme) {
        return reply.code(409).send({ error: "scheme_changed", message: "The selected scheme no longer exists. Refresh or remove it before confirming." });
      }
      const timezone = await tenantSchemeTimezone(prisma, o.tenantId);
      const rejection = schemeRejection(currentScheme, { now: new Date(), timezone, orderKind: "secondary", chemistTier: customer?.tier });
      if (rejection) {
        const code = !currentScheme.isActive ? "scheme_inactive" : rejection.toLowerCase().includes("expired") ? "scheme_expired" : "scheme_not_applicable";
        return reply.code(422).send({ error: code, message: rejection });
      }
      if (o.schemeVersion == null || o.schemeVersion !== currentScheme.version || o.schemeSnapshot == null) {
        return reply.code(409).send({ error: "scheme_changed", message: "The selected scheme changed after this draft was priced. Refresh the draft and review its totals." });
      }
    }
    const allowed = STATUS_MACHINE[o.status] ?? [];
    if (!allowed.includes(status)) {
      return reply.code(422).send({ error: `Cannot transition from '${o.status}' to '${status}'` });
    }

    // MRs can only submit/book an order; admins/managers can advance further.
    if (req.user.role === "mr" && status !== SecondaryOrderStatus.submitted && status !== SecondaryOrderStatus.booked && status !== SecondaryOrderStatus.cancelled) {
      return reply.code(403).send({ error: "MRs can only advance to submitted or booked" });
    }

    if (status === SecondaryOrderStatus.cancelled && !cancelReason) {
      return reply.code(400).send({ error: "cancelReason required when cancelling" });
    }

    // The chemist's confirmation, when this tenant asks for one. Only on the way
    // out of draft, and never on a cancellation — see `isGatedTransition`.
    let otpChallengeId: string | null = null;
    if (isGatedTransition("secondary", o.status, status) && await orderOtpEnabled(req.user.tenantId)) {
      if (!otp) {
        const blocked = otpPrerequisiteError();
        return reply.code(428).send({
          error: "otp_required",
          reason: blocked ? "not_configured" : "code_needed",
          message: blocked ??
            `${o.chemist?.name ?? "The customer"} must confirm this order with the code sent to their mobile.`,
        });
      }
      const check = await checkOrderOtp({
        tenantId: req.user.tenantId,
        kind: "secondary",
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

    // A transaction now, where it used to be a bare update: the code has to be
    // spent and the status moved together, or a request that lost the race would
    // advance the order on a code another request already redeemed.
    const updated = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${req.user.tenantId}:secondary:${id}`}))`;
      const latest = await tx.secondaryOrder.findUniqueOrThrow({ where: { id } });
      if (latest.version !== o.version) orderFail(409, "Order changed. Reload before continuing.");
      if (otpChallengeId && !(await consumeOrderOtp(tx, otpChallengeId))) {
        throw new OtpAlreadySpent();
      }
      const tenant = status === "booked" ? await tx.tenant.findUnique({ where: { id: o.tenantId }, select: { name: true, settings: true } }) : null;
      const branding = (tenant?.settings as Record<string, unknown> | null)?.branding as Record<string, unknown> | undefined;
      const company = typeof branding?.title === "string" && branding.title.trim() ? branding.title.trim() : tenant?.name;
      const result = await tx.secondaryOrder.update({
        where: { id },
        data: {
          status,
          version: { increment: 1 },
          ...(status === "booked" ? { revision: { increment: 1 }, customerSnapshot: json(customer), confirmedSnapshot: json({ ...orderRow(o), notes: notes ?? o.notes, company, orderHeader: orderDocumentHeader(tenant), customer, confirmedAt: new Date(), revision: o.revision + 1 }) } : {}),
          invoiceNo: invoiceNo ?? o.invoiceNo,
          notes: notes ?? o.notes,
          cancelReason: cancelReason ?? null,
          deliveryDate: status === SecondaryOrderStatus.delivered ? (o.deliveryDate ?? new Date()) : o.deliveryDate,
        },
        include: orderInclude,
      });
      if (o.status === "draft" && (status === "submitted" || status === "booked")) await upsertDayDcr(tx, { tenantId: result.tenantId, repId: result.repId, date: result.orderDate, orderReference: `secondary:${result.id}` });
      await tx.approvalStep.create({ data: { tenantId: req.user.tenantId, entityType: "secondary_order", entityId: id, actorId: req.user.sub, action: status, comment: cancelReason ?? (status === "booked" ? `Confirmed revision ${result.revision}` : null) } });
      return result;
    }).catch((error: unknown) => {
      if (error instanceof OtpAlreadySpent) return null;
      throw error;
    });

    if (updated === null) {
      return reply.code(409).send({
        error: "otp_already_used",
        message: "That code has already been used. Reload the order to see its current state.",
      });
    }

    await enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "update", entityType: "SecondaryOrder", entityId: id });

    // Best-effort WhatsApp status notification to the chemist.
    //
    // On success this records the share against the same two columns the
    // manual path writes, so the two never disagree: an order the API already
    // told the chemist about does not also sit in the rep's "needs update"
    // list waiting to be sent by hand.
    const chemist = (updated.customerSnapshot as CustomerSnapshot | null) ?? (updated.chemistId ? await prisma.chemist.findUnique({ where: { id: updated.chemistId }, select: { name: true, phone: true } }) : null);
    void notifyOrderStatus({
      tenantId: req.user.tenantId,
      to: chemist?.phone,
      partyName: chemist?.name ?? "Customer",
      orderRef: updated.invoiceNo ?? updated.id.slice(-6).toUpperCase(),
      status,
      kind: "secondary",
    }).then(async (sent) => {
      if (!sent) return;
      await prisma.secondaryOrder.update({
        where: { id },
        data: { lastSharedAt: new Date(), lastSharedStatus: status, lastSharedVia: "auto" },
      }).catch(() => {
        // The message went out; failing to record it must not surface as an
        // error on a status change that already succeeded.
      });
    });

    return secondaryView(orderRow(updated), req.user);
  });

  /* ---- Mark the chemist as told ---- */
  //
  // Called when the rep confirms they sent the message. Deliberately separate
  // from opening WhatsApp: a deep link only reports that the share sheet
  // opened, never that anything was sent, so recording on open would log
  // messages that were never delivered.
  app.post("/:id/mark-shared", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId } = req.user;

    const existing = await prisma.secondaryOrder.findFirst({
      where: {
        id,
        tenantId,
        // Same visibility rule the list applies, so a rep cannot mark an order
        // they are not allowed to see.
        ...(req.user.role === "mr" ? { repId: req.user.sub } : {}),
      },
      select: { id: true, status: true },
    });
    if (!existing) return reply.code(404).send({ error: "Not found" });

    const updated = await prisma.secondaryOrder.update({
      where: { id },
      data: {
        lastSharedAt: new Date(),
        // The status *at the moment of sharing*. Storing the status rather
        // than a flag is what makes a later status change reopen the order for
        // sharing with no extra bookkeeping.
        lastSharedStatus: existing.status,
        lastSharedVia: "manual",
      },
      include: orderInclude,
    });

    await enqueueAudit({
      tenantId, userId: req.user.sub, action: "share",
      entityType: "SecondaryOrder", entityId: id,
      diff: { status: existing.status, via: "manual" },
    });

    return secondaryView(orderRow(updated), req.user);
  });

  /* ---- Delete (draft only) ---- */
  app.delete("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const o = await prisma.secondaryOrder.findUnique({ where: { id } });
    if (!o || o.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });

    const isOwner = o.repId === req.user.sub;
    const isAdmin = ["admin", "super_admin"].includes(req.user.role);
    if (!isOwner && !isAdmin) return reply.code(403).send({ error: "Forbidden" });
    if (o.status !== SecondaryOrderStatus.draft) return reply.code(422).send({ error: "Only draft orders can be deleted" });

    await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${req.user.tenantId}:secondary:${id}`}))`;
      const latest = await tx.secondaryOrder.findUniqueOrThrow({ where: { id } });
      if (latest.status !== "draft" || latest.version !== o.version) orderFail(409, "Order changed. Reload before deleting.");
      await tx.secondaryOrder.delete({ where: { id } });
    });
    return { ok: true };
  });
};
