/**
 * Product-wise and territory sales targets — the kinds beyond "rep · total ₹".
 *
 * | Kind                | Set on                     | Measured against                                  |
 * |---------------------|----------------------------|---------------------------------------------------|
 * | rep_total           | `SalesTarget`              | orders the rep booked (`buildTargetBoard`)         |
 * | rep_products        | `ProductSalesTarget` (rep) | order lines the rep booked, per product            |
 * | territory_total     | `TerritorySalesTarget`     | orders for customers in the territory              |
 * | territory_products  | `ProductSalesTarget` (ter) | order lines for customers in the territory         |
 *
 * ## A total made of products
 *
 * Once an owner has product targets for a period, their total ₹ target *is*
 * the sum of the product values. The total row is rewritten in the same
 * transaction as every product save and flagged `fromProducts`, and a typed
 * total for that owner is refused. Two numbers allowed to disagree eventually
 * do; this way there is only one.
 *
 * ## Territory means the customer's territory
 *
 * A territory target counts orders for doctors, chemists and farms in that
 * territory, whoever booked them — so a rep moving territory does not carry
 * the territory's sales with them. Orders whose customer has no territory are
 * reported as their own "unassigned customers" line rather than dropped.
 *
 * ## Line value
 *
 * `quantity × ptr × (1 − (discount + schemeDiscount) / 100)` — the same line
 * net `SecondaryOrder.totalValue` is built from, so a rep's product values add
 * up to their total. Units are the paid quantity; free units are not sales.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { UNIT_SELECT, unitMetadata, unitSnapshot, assertUnitVersion, quantityBreakdown, type UnitMetadata } from './product-units.js';
import { visibleRepIds } from "../lib/access-control.js";
import { achievementStatusFilter, primaryTerritory, targetSettings } from "./sales-target.service.js";
import { territoryChoices } from "./import-choices.js";
import {
  periodElapsedFraction, periodFor, periodFromKey, type TargetPeriod, type TargetPeriodType,
} from "./target-period.js";

type Db = Prisma.TransactionClient;
export type Actor = { sub: string; role: string; tenantId: string };

export const TARGET_KINDS = ["rep_total", "rep_products", "territory_total", "territory_products"] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];
export type OwnerType = "rep" | "territory";
export const ownerTypeOf = (kind: TargetKind): OwnerType => (kind.startsWith("rep") ? "rep" : "territory");
export const isProductKind = (kind: TargetKind) => kind.endsWith("_products");

/** The ceiling the rep grid already uses: ₹100 crore in one period is a slipped decimal point. */
export const MAX_TARGET_AMOUNT = 1_000_000_000;
export const MAX_TARGET_UNITS = 100_000_000;

const COUNTED: string[] = [...achievementStatusFilter.status.in];

export class TargetSaveError extends Error {
  constructor(message: string, readonly statusCode = 400) { super(message); }
}

const num = (value: unknown) => (value === null || value === undefined ? 0 : Number(String(value)));
const round2 = (value: number) => Math.round(value * 100) / 100;

/* ── Who may be given a target ────────────────────────────────────────────── */

export interface Owner { id: string; name: string; subtitle: string | null }

/**
 * Reps or territories the caller may see.
 *
 * Reps: active reps within `visibleRepIds`. Territories: all of them for an
 * unrestricted caller, otherwise those any visible rep is assigned to.
 */
export async function ownersInScope(db: Db, actor: Actor, ownerType: OwnerType): Promise<Owner[]> {
  const scopedIds = await visibleRepIds(actor as never, { includeSelf: true });
  if (ownerType === "rep") {
    const reps = await db.user.findMany({
      // scope-ok: limited to the caller's visible reps just above.
      where: { tenantId: actor.tenantId, role: "mr", accountStatus: "ACTIVE", ...(scopedIds ? { id: { in: scopedIds } } : {}) },
      select: {
        id: true, name: true, territoryId: true,
        territory: { select: { id: true, name: true } },
        territoryAssignments: { select: { territoryId: true, isPrimary: true, territory: { select: { id: true, name: true } } } },
      },
      orderBy: { name: "asc" },
    });
    return reps.map((r) => ({ id: r.id, name: r.name, subtitle: primaryTerritory(r).name }));
  }
  const territories = await territoryChoices(db, actor.tenantId);
  if (!scopedIds) return territories.map((t) => ({ id: t.id, name: t.label, subtitle: null }));
  const reps = await db.user.findMany({
    // scope-ok: only the caller's visible reps, to find their territories.
    where: { tenantId: actor.tenantId, id: { in: scopedIds } },
    select: { territoryId: true, territoryAssignments: { select: { territoryId: true } } },
  });
  const allowed = new Set(reps.flatMap((r) => [r.territoryId, ...r.territoryAssignments.map((a) => a.territoryId)]).filter(Boolean));
  return territories.filter((t) => allowed.has(t.id)).map((t) => ({ id: t.id, name: t.label, subtitle: null }));
}

/* ── Achievement ──────────────────────────────────────────────────────────── */

export interface Achieved { units: number; amount: number; unitBreakdown?: ReturnType<typeof quantityBreakdown> }

const LINE_VALUE = Prisma.sql`i."quantity" * i."ptr" * (1 - (i."discount" + i."schemeDiscount") / 100)`;

/** Orders in the window, each with its customer's territory. */
function customerTerritoryOrders(tenantId: string, period: TargetPeriod) {
  return Prisma.sql`
    SELECT o."id", o."totalValue",
      CASE o."customerType"
        WHEN 'doctor' THEN d."territoryId"
        WHEN 'farm' THEN f."territoryId"
        ELSE c."territoryId"
      END AS "territoryId"
    FROM "SecondaryOrder" o
    LEFT JOIN "Doctor" d ON o."customerType" = 'doctor' AND d."id" = o."customerId"
    LEFT JOIN "Farm" f ON o."customerType" = 'farm' AND f."id" = o."customerId"
    -- Older chemist orders carry only chemistId.
    LEFT JOIN "Chemist" c ON o."customerType" NOT IN ('doctor', 'farm') AND c."id" = COALESCE(o."customerId", o."chemistId")
    WHERE o."tenantId" = ${tenantId}
      AND o."orderDate" >= ${period.start} AND o."orderDate" < ${period.end}
      AND o."status"::text = ANY(${COUNTED})`;
}

/** Per owner: total ₹ and order count. Territory key `null` = customers with no territory. */
export async function totalAchievement(db: Db, tenantId: string, ownerType: OwnerType, period: TargetPeriod, ownerIds: string[] | null) {
  const out = new Map<string | null, { amount: number; orders: number }>();
  if (ownerType === "rep") {
    if (!ownerIds?.length) return out;
    const rows = await db.secondaryOrder.groupBy({
      by: ["repId"],
      // scope-ok: limited to reps already in the caller's scope.
      where: { tenantId, repId: { in: ownerIds }, orderDate: { gte: period.start, lt: period.end }, ...achievementStatusFilter },
      _sum: { totalValue: true },
      _count: { _all: true },
    });
    for (const r of rows) out.set(r.repId, { amount: num(r._sum.totalValue), orders: r._count._all });
    return out;
  }
  const rows = await db.$queryRaw<Array<{ territoryId: string | null; amount: unknown; orders: unknown }>>(Prisma.sql`
    SELECT s."territoryId", COALESCE(SUM(s."totalValue"), 0) AS amount, COUNT(*) AS orders
    FROM (${customerTerritoryOrders(tenantId, period)}) s
    GROUP BY s."territoryId"`);
  for (const r of rows) {
    if (ownerIds && r.territoryId !== null && !ownerIds.includes(r.territoryId)) continue;
    out.set(r.territoryId, { amount: round2(num(r.amount)), orders: num(r.orders) });
  }
  return out;
}

/** Per owner, per product: units and ₹. */
export async function productAchievement(db: Db, tenantId: string, ownerType: OwnerType, period: TargetPeriod, ownerIds: string[]) {
  const out = new Map<string, Map<string, Achieved>>();
  if (!ownerIds.length) return out;
  const rows = ownerType === "rep"
    ? await db.$queryRaw<Array<{ ownerId: string; productId: string; units: unknown; amount: unknown; unitSnapshot: UnitMetadata | null }>>(Prisma.sql`
        SELECT o."repId" AS "ownerId", i."productId", i."unitSnapshot", COALESCE(SUM(i."quantity"), 0) AS units, COALESCE(SUM(${LINE_VALUE}), 0) AS amount
        FROM "SecondaryOrderItem" i
        JOIN "SecondaryOrder" o ON o."id" = i."orderId"
        WHERE o."tenantId" = ${tenantId}
          AND o."orderDate" >= ${period.start} AND o."orderDate" < ${period.end}
          AND o."status"::text = ANY(${COUNTED})
          AND o."repId" = ANY(${ownerIds})
        GROUP BY 1, 2, 3`)
    : await db.$queryRaw<Array<{ ownerId: string; productId: string; units: unknown; amount: unknown; unitSnapshot: UnitMetadata | null }>>(Prisma.sql`
        SELECT s."territoryId" AS "ownerId", i."productId", i."unitSnapshot", COALESCE(SUM(i."quantity"), 0) AS units, COALESCE(SUM(${LINE_VALUE}), 0) AS amount
        FROM (${customerTerritoryOrders(tenantId, period)}) s
        JOIN "SecondaryOrderItem" i ON i."orderId" = s."id"
        WHERE s."territoryId" = ANY(${ownerIds})
        GROUP BY 1, 2, 3`);
  for (const r of rows) {
    const byProduct = out.get(r.ownerId) ?? new Map<string, Achieved>();
    const previous = byProduct.get(r.productId);
    byProduct.set(r.productId, {
      units: (previous?.units ?? 0) + num(r.units),
      amount: round2((previous?.amount ?? 0) + num(r.amount)),
      unitBreakdown: [...previous?.unitBreakdown ?? [], ...quantityBreakdown([{ quantity: num(r.units), product: r.unitSnapshot ?? undefined }])],
    });
    out.set(r.ownerId, byProduct);
  }
  return out;
}

/* ── Reading ──────────────────────────────────────────────────────────────── */

export async function resolvePeriod(db: Db, tenantId: string, periodType?: TargetPeriodType, periodKey?: string, now = new Date()) {
  const settings = await targetSettings(tenantId, db);
  const period = (periodKey ? periodFromKey(periodKey, settings.fiscalStartMonth) : null)
    ?? periodFor(periodType ?? settings.periodType, now, settings.fiscalStartMonth);
  return { period, settings };
}

export interface DetailOwner {
  ownerId: string | null;
  ownerName: string;
  subtitle: string | null;
  target: number;
  hasTarget: boolean;
  achieved: number;
  orders: number;
  /** The total is the sum of product targets and cannot be typed. */
  fromProducts: boolean;
  productCount: number;
}

export interface DetailLine extends UnitMetadata {
  productId: string;
  productName: string;
  ptr: number | null;
  target: { units: number | null; amount: number; fromPtr: boolean; unitSnapshot?: UnitMetadata } | null;
  achieved: Achieved;
}

export interface DetailBoard {
  kind: TargetKind;
  ownerType: OwnerType;
  period: { type: TargetPeriodType; key: string; label: string; start: Date; end: Date };
  elapsed: number;
  editable: boolean;
  owners: DetailOwner[];
  total: { target: number; achieved: number; owners: number };
  /** Territory kinds, unrestricted callers: orders for customers with no territory. */
  unassigned: { achieved: number; orders: number } | null;
  /** The product lines of one owner, when asked for. */
  owner: { ownerId: string; ownerName: string; lines: DetailLine[] } | null;
}

export async function buildDetailBoard(args: {
  actor: Actor;
  kind: TargetKind;
  periodType?: TargetPeriodType;
  periodKey?: string;
  ownerId?: string;
  editable: boolean;
  now?: Date;
  db?: Db;
}): Promise<DetailBoard> {
  const db = args.db ?? prisma;
  const tenantId = args.actor.tenantId;
  const now = args.now ?? new Date();
  const ownerType = ownerTypeOf(args.kind);
  const { period } = await resolvePeriod(db, tenantId, args.periodType, args.periodKey, now);
  const owners = await ownersInScope(db, args.actor, ownerType);
  const ids = owners.map((o) => o.id);
  const restricted = (await visibleRepIds(args.actor as never, { includeSelf: true })) !== null;

  const periodWhere = { tenantId, periodType: period.type, periodKey: period.key };
  const [totals, productCounts, achieved] = await Promise.all([
    ownerType === "rep"
      ? db.salesTarget.findMany({ where: { ...periodWhere, repId: { in: ids } }, select: { repId: true, amount: true, fromProducts: true } })
        .then((rows) => rows.map((r) => ({ ownerId: r.repId, amount: num(r.amount), fromProducts: r.fromProducts })))
      : db.territorySalesTarget.findMany({ where: { ...periodWhere, territoryId: { in: ids } }, select: { territoryId: true, amount: true, fromProducts: true } })
        .then((rows) => rows.map((r) => ({ ownerId: r.territoryId, amount: num(r.amount), fromProducts: r.fromProducts }))),
    db.productSalesTarget.groupBy({
      by: ["ownerId"],
      // scope-ok: owners already limited to the caller's scope.
      where: { ...periodWhere, ownerType, ownerId: { in: ids } },
      _count: { _all: true },
    }),
    totalAchievement(db, tenantId, ownerType, period, ids),
  ]);
  const totalBy = new Map(totals.map((t) => [t.ownerId, t]));
  const countBy = new Map(productCounts.map((c) => [c.ownerId, c._count._all]));

  const rows: DetailOwner[] = owners.map((o) => {
    const total = totalBy.get(o.id);
    const sale = achieved.get(o.id);
    return {
      ownerId: o.id, ownerName: o.name, subtitle: o.subtitle,
      target: total?.amount ?? 0, hasTarget: !!total,
      achieved: sale?.amount ?? 0, orders: sale?.orders ?? 0,
      fromProducts: total?.fromProducts ?? false,
      productCount: countBy.get(o.id) ?? 0,
    };
  });

  const unassignedSale = achieved.get(null);
  let owner: DetailBoard["owner"] = null;
  if (args.ownerId) {
    const found = owners.find((o) => o.id === args.ownerId);
    if (!found) throw new TargetSaveError("That rep or territory is not in your scope.", 404);
    owner = { ownerId: found.id, ownerName: found.name, lines: await ownerLines(db, tenantId, ownerType, found.id, period) };
  }

  return {
    kind: args.kind,
    ownerType,
    period: { type: period.type, key: period.key, label: period.label, start: period.start, end: period.end },
    elapsed: periodElapsedFraction(period, now),
    editable: args.editable,
    owners: rows,
    total: {
      target: round2(rows.reduce((s, r) => s + r.target, 0)),
      achieved: round2(rows.reduce((s, r) => s + r.achieved, 0)),
      owners: rows.length,
    },
    unassigned: ownerType === "territory" && !restricted
      ? { achieved: unassignedSale?.amount ?? 0, orders: unassignedSale?.orders ?? 0 }
      : null,
    owner,
  };
}

/** Every product, with this owner's target and what they have sold of it. */
async function ownerLines(db: Db, tenantId: string, ownerType: OwnerType, ownerId: string, period: TargetPeriod): Promise<DetailLine[]> {
  const [products, targets, sold] = await Promise.all([
    // scope-ok: the tenant's product master — targets can name any product.
    db.product.findMany({ where: { tenantId }, select: { id: true, name: true, ptr: true, ...UNIT_SELECT }, orderBy: { name: "asc" } }),
    db.productSalesTarget.findMany({
      // scope-ok: one owner the caller was just checked to see.
      where: { tenantId, ownerType, ownerId, periodType: period.type, periodKey: period.key },
      select: { productId: true, quantity: true, amount: true, amountFromPtr: true, unitSnapshot: true },
    }),
    productAchievement(db, tenantId, ownerType, period, [ownerId]),
  ]);
  const targetBy = new Map(targets.map((t) => [t.productId, t]));
  const soldBy = sold.get(ownerId) ?? new Map<string, Achieved>();
  return products.map((p) => {
    const t = targetBy.get(p.id);
    return {
      productId: p.id,
      productName: p.name,
      ...unitMetadata(p),
      ptr: p.ptr === null ? null : num(p.ptr),
      target: t ? { units: t.quantity, amount: num(t.amount), fromPtr: t.amountFromPtr, unitSnapshot: unitSnapshot(t.unitSnapshot as UnitMetadata | undefined) } : null,
      achieved: soldBy.get(p.id) ?? { units: 0, amount: 0 },
    };
  });
}

/* ── Writing ──────────────────────────────────────────────────────────────── */

export interface ProductLineInput { productId: string; quantity?: number | null; amount?: number | null; unitVersion?: number }
export interface ResolvedLine { productId: string; quantity: number | null; amount: number; fromPtr: boolean }

/**
 * Units, value, or both. A value left out is units × PTR; without a PTR it
 * has to be typed, because a product target worth ₹0 would quietly lower the
 * owner's total.
 */
export function resolveLine(line: ProductLineInput, ptr: number | null): ResolvedLine | { error: string } {
  const quantity = line.quantity ?? null;
  const amount = line.amount ?? null;
  if (quantity === null && amount === null) return { error: "Enter units, a value, or both" };
  if (quantity !== null && (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_TARGET_UNITS)) return { error: "Units must be a whole number of 0 or more" };
  if (amount !== null && (!Number.isFinite(amount) || amount < 0 || amount > MAX_TARGET_AMOUNT)) return { error: `Value must be between 0 and ${MAX_TARGET_AMOUNT.toLocaleString("en-IN")}` };
  if (amount !== null) return { productId: line.productId, quantity, amount: round2(amount), fromPtr: false };
  if (!ptr || ptr <= 0) return { error: "This product has no PTR in the product master — enter the value as well" };
  return { productId: line.productId, quantity, amount: round2(quantity! * ptr), fromPtr: true };
}

/**
 * Write product targets for one owner and period, then make their total the
 * sum. `replace` drops products not in `lines` (the grid sends the whole set);
 * `merge` keeps them (an upload names only some products).
 */
export async function writeProductTargets(db: Db, args: {
  tenantId: string; setById: string; ownerType: OwnerType; ownerId: string; period: TargetPeriod;
  lines: ResolvedLine[]; mode: "replace" | "merge";
}) {
  const { tenantId, ownerType, ownerId, period } = args;
  const key = { tenantId, ownerType, ownerId, periodType: period.type, periodKey: period.key };
  const products = await db.product.findMany({ where: { tenantId, id: { in: args.lines.map(line => line.productId) } }, select: { id: true, ...UNIT_SELECT } });
  const productsById = new Map(products.map(product => [product.id, product]));
  if (args.mode === "replace") {
    // scope-ok: the owner was checked against the caller's scope by the caller.
    await db.productSalesTarget.deleteMany({ where: { ...key, productId: { notIn: args.lines.map((l) => l.productId) } } });
  }
  for (const line of args.lines) {
    const values = {
      quantity: line.quantity, amount: new Prisma.Decimal(line.amount), amountFromPtr: line.fromPtr,
      setById: args.setById, periodStart: period.start, periodEnd: period.end,
    };
    await db.productSalesTarget.upsert({
      where: { tenantId_ownerType_ownerId_productId_periodType_periodKey: { ...key, productId: line.productId } },
      create: {
        ...key, productId: line.productId, ...values,
        unitSnapshot: unitSnapshot(productsById.get(line.productId)),
        ...(ownerType === "rep" ? { repId: ownerId } : { territoryId: ownerId }),
      },
      update: values,
    });
  }
  return syncOwnerTotal(db, { tenantId, setById: args.setById, ownerType, ownerId, period });
}

/** Total = sum of product values while any exist; unlocked again when none do. */
export async function syncOwnerTotal(db: Db, args: { tenantId: string; setById: string; ownerType: OwnerType; ownerId: string; period: TargetPeriod }) {
  const { tenantId, ownerType, ownerId, period } = args;
  const agg = await db.productSalesTarget.aggregate({
    // scope-ok: one owner, checked by the caller.
    where: { tenantId, ownerType, ownerId, periodType: period.type, periodKey: period.key },
    _sum: { amount: true },
    _count: { _all: true },
  });
  const count = agg._count._all;
  const amount = round2(num(agg._sum.amount));
  const window = { periodStart: period.start, periodEnd: period.end };
  if (ownerType === "rep") {
    const where = { tenantId_repId_periodType_periodKey: { tenantId, repId: ownerId, periodType: period.type, periodKey: period.key } };
    if (count > 0) {
      await db.salesTarget.upsert({
        where,
        create: { tenantId, repId: ownerId, periodType: period.type, periodKey: period.key, ...window, amount: new Prisma.Decimal(amount), fromProducts: true, setById: args.setById },
        update: { amount: new Prisma.Decimal(amount), fromProducts: true, setById: args.setById, ...window },
      });
    } else {
      // scope-ok: one owner, checked by the caller.
      await db.salesTarget.updateMany({ where: { tenantId, repId: ownerId, periodType: period.type, periodKey: period.key, fromProducts: true }, data: { fromProducts: false } });
    }
  } else {
    const where = { tenantId_territoryId_periodType_periodKey: { tenantId, territoryId: ownerId, periodType: period.type, periodKey: period.key } };
    if (count > 0) {
      await db.territorySalesTarget.upsert({
        where,
        create: { tenantId, territoryId: ownerId, periodType: period.type, periodKey: period.key, ...window, amount: new Prisma.Decimal(amount), fromProducts: true, setById: args.setById },
        update: { amount: new Prisma.Decimal(amount), fromProducts: true, setById: args.setById, ...window },
      });
    } else {
      // scope-ok: one owner, checked by the caller.
      await db.territorySalesTarget.updateMany({ where: { tenantId, territoryId: ownerId, periodType: period.type, periodKey: period.key, fromProducts: true }, data: { fromProducts: false } });
    }
  }
  return { total: amount, products: count };
}

/** The product grid's save: the owner's whole product set for one period. */
export async function saveProductTargets(args: {
  actor: Actor; ownerType: OwnerType; ownerId: string; periodType: TargetPeriodType; periodKey: string; lines: ProductLineInput[];
}) {
  const { actor } = args;
  const { period } = await resolvePeriod(prisma, actor.tenantId, args.periodType, args.periodKey);
  if (period.type !== args.periodType || period.key !== args.periodKey) throw new TargetSaveError("Unknown target period.");
  const owners = await ownersInScope(prisma, actor, args.ownerType);
  if (!owners.some((o) => o.id === args.ownerId)) throw new TargetSaveError("That rep or territory is not in your scope.", 404);
  const ids = args.lines.map((l) => l.productId);
  if (new Set(ids).size !== ids.length) throw new TargetSaveError("A product appears twice. Keep one line per product.");
  const products = await prisma.product.findMany({
    // scope-ok: the tenant's product master.
    where: { tenantId: actor.tenantId, id: { in: ids } },
    select: { id: true, name: true, ptr: true, ...UNIT_SELECT },
  });
  const byId = new Map(products.map((p) => [p.id, p]));
  const resolved: ResolvedLine[] = [];
  for (const line of args.lines) {
    const product = byId.get(line.productId);
    if (!product) throw new TargetSaveError("A product in this list no longer exists. Reload and try again.");
    assertUnitVersion(line, product);
    const result = resolveLine(line, product.ptr === null ? null : num(product.ptr));
    if ("error" in result) throw new TargetSaveError(`${product.name}: ${result.error}`);
    resolved.push(result);
  }
  const outcome = await prisma.$transaction((db) => writeProductTargets(db, {
    tenantId: actor.tenantId, setById: actor.sub, ownerType: args.ownerType, ownerId: args.ownerId, period, lines: resolved, mode: "replace",
  }));
  return { saved: resolved.length, total: outcome.total, period: { key: period.key, label: period.label } };
}

/** Territory totals typed in the grid. A total made of products is skipped, and said so. */
export async function saveTerritoryTotals(args: {
  actor: Actor; periodType: TargetPeriodType; periodKey: string; entries: Array<{ territoryId: string; amount: number }>;
}) {
  const { actor } = args;
  const { period } = await resolvePeriod(prisma, actor.tenantId, args.periodType, args.periodKey);
  if (period.type !== args.periodType || period.key !== args.periodKey) throw new TargetSaveError("Unknown target period.");
  const allowed = new Set((await ownersInScope(prisma, actor, "territory")).map((o) => o.id));
  const locked = new Set((await prisma.territorySalesTarget.findMany({
    // scope-ok: only to find which of the submitted territories are product-made.
    where: { tenantId: actor.tenantId, periodType: period.type, periodKey: period.key, fromProducts: true, territoryId: { in: args.entries.map((e) => e.territoryId) } },
    select: { territoryId: true },
  })).map((r) => r.territoryId));
  const writable = args.entries.filter((e) => allowed.has(e.territoryId) && !locked.has(e.territoryId));
  await prisma.$transaction(writable.map((entry) => prisma.territorySalesTarget.upsert({
    where: { tenantId_territoryId_periodType_periodKey: { tenantId: actor.tenantId, territoryId: entry.territoryId, periodType: period.type, periodKey: period.key } },
    create: {
      tenantId: actor.tenantId, territoryId: entry.territoryId, periodType: period.type, periodKey: period.key,
      periodStart: period.start, periodEnd: period.end, amount: new Prisma.Decimal(entry.amount), setById: actor.sub,
    },
    update: { amount: new Prisma.Decimal(entry.amount), setById: actor.sub, periodStart: period.start, periodEnd: period.end },
  })));
  const lockedCount = args.entries.filter((e) => locked.has(e.territoryId)).length;
  return {
    saved: writable.length,
    skipped: args.entries.length - writable.length,
    lockedByProducts: lockedCount,
    period: { key: period.key, label: period.label },
  };
}
