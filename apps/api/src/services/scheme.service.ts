import { SchemeType } from "@prisma/client";
import type { Prisma } from "@prisma/client";
import { calendarDateInZone, normalizeCalendarDate } from "./inventory-batches.service.js";

/**
 * The one place a sales scheme is turned into money off an order.
 *
 * Before this existed, the rule lived twice — inline in `POST /secondary-orders`
 * and again in `PATCH /secondary-orders/:id` — and the two copies had already
 * drifted (one computed `sgst` independently, the other reused `cgst`). Worse,
 * both copies implemented only two of the five `SchemeType` values, so a
 * `free_goods`, `value_slab` or `combo` scheme could be created, offered to the
 * rep, attached to the order and stored, while granting the chemist nothing at
 * all. That is the defect this module exists to make impossible: every type is
 * handled here, and both routes call the same function.
 *
 * Two rules the free-form `conditions` JSON does not make obvious, fixed here
 * so the two sides of the app agree:
 *
 *   - `minValue` is an **order** threshold. It used to be compared against a
 *     single line when applying but against the whole order when deciding what
 *     to offer, so a ₹500-minimum scheme on a ₹600 order of three ₹200 lines
 *     was offered to the rep and then discounted nothing.
 *   - `minQty` is a **line** threshold, because it counts units of one product.
 */

/** Only the scheme fields the engine reads. */
export type SchemeLike = {
  type: SchemeType;
  conditions: unknown;
  benefits: unknown;
  appliesTo: string;
  applicableTo: string;
  startDate: Date;
  endDate: Date;
  isActive: boolean;
  version?: number;
  /// Empty means the scheme covers the whole catalogue.
  products?: { id: string }[];
};

/** Only the line fields the engine reads. */
export type SchemeLine = {
  productId: string;
  quantity: number;
  ptr: number;
  /// The manually-entered discount percentage, applied before the scheme's.
  discount: number;
};

/** What the scheme grants one line. */
export type LineBenefit = {
  schemeDiscount: number;
  freeQty: number;
};

export type SchemeLinePreview = LineBenefit & {
  productId: string;
  payableSavings: number;
  freeGoodsValue: number;
  totalBenefit: number;
};

export type SchemeBenefitPreview = {
  payableSavings: number;
  freeGoodsValue: number;
  totalBenefit: number;
  lines: SchemeLinePreview[];
};

export type SchemeContext = {
  now: Date;
  timezone?: string;
  /// Which order flow is asking. A scheme scoped to the other one is refused.
  orderKind: "primary" | "secondary";
  /// `A` / `B` / `C`, for tier-restricted schemes. Null when unknown, which is
  /// treated as not matching a tier restriction — a restriction that cannot be
  /// checked must not silently pass.
  chemistTier?: string | null;
};

export type SchemeEffectiveStatus = "active" | "scheduled" | "expired" | "inactive" | "invalid";

export function normalizeSchemeDate(value: Date | string): Date {
  return normalizeCalendarDate(value);
}

export async function tenantSchemeTimezone(
  db: Pick<Prisma.TransactionClient, "tenant">,
  tenantId: string,
): Promise<string> {
  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } });
  const settings = tenant?.settings as Record<string, unknown> | null;
  const configured = typeof settings?.timezone === "string" ? settings.timezone : "Asia/Kolkata";
  try { new Intl.DateTimeFormat("en", { timeZone: configured }).format(); return configured; }
  catch { return "Asia/Kolkata"; }
}

function numbers(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const parsed = typeof value === "number" ? value : Number(value);
    // A bulk upload can put strings in here; anything non-numeric is not a
    // threshold and is dropped rather than silently becoming NaN.
    if (Number.isFinite(parsed)) out[key] = parsed;
  }
  return out;
}

export function schemeValidationIssues(scheme: SchemeLike): string[] {
  const issues: string[] = [];
  const start = normalizeSchemeDate(scheme.startDate).toISOString().slice(0, 10);
  const end = normalizeSchemeDate(scheme.endDate).toISOString().slice(0, 10);
  if (end < start) issues.push("End date must be on or after the start date.");
  if (!grantsAnything(scheme.type, scheme.benefits)) issues.push("The scheme does not grant a usable benefit.");

  const conditions = numbers(scheme.conditions);
  const benefits = numbers(scheme.benefits);
  for (const key of ["minQty", "minValue"] as const) {
    if (conditions[key] != null && conditions[key] < 0) issues.push(`${key} cannot be negative.`);
  }
  if (benefits.discountPct != null && (benefits.discountPct < 0 || benefits.discountPct > 100)) {
    issues.push("Discount must be between 0 and 100 percent.");
  }
  for (const key of ["freeQty", "bonusValue"] as const) {
    if (benefits[key] != null && benefits[key] < 0) issues.push(`${key} cannot be negative.`);
  }
  if (benefits.freeQty != null && !Number.isInteger(benefits.freeQty)) issues.push("Free units must be a whole number.");
  if (["primary", "both"].includes(scheme.appliesTo) && scheme.applicableTo !== "all") {
    issues.push("Primary and Both schemes must use the unrestricted audience.");
  }
  return [...new Set(issues)];
}

export function schemeLifecycle(
  scheme: SchemeLike,
  now = new Date(),
  timezone = "Asia/Kolkata",
): { effectiveStatus: SchemeEffectiveStatus; isApplicableNow: boolean; durationDays: number; validationIssues: string[] } {
  const start = normalizeSchemeDate(scheme.startDate).toISOString().slice(0, 10);
  const end = normalizeSchemeDate(scheme.endDate).toISOString().slice(0, 10);
  const today = calendarDateInZone(now, timezone);
  const durationDays = Math.max(0, Math.round((Date.parse(`${end}T00:00:00.000Z`) - Date.parse(`${start}T00:00:00.000Z`)) / 86400000) + 1);
  const validationIssues = schemeValidationIssues(scheme);
  const effectiveStatus: SchemeEffectiveStatus = !scheme.isActive
    ? "inactive"
    : validationIssues.length > 0
      ? "invalid"
      : today < start
        ? "scheduled"
        : today > end
          ? "expired"
          : "active";
  return { effectiveStatus, isApplicableNow: effectiveStatus === "active", durationDays, validationIssues };
}

/**
 * Which tier a scheme is restricted to, or null for "anyone".
 *
 * Unknown values read as unrestricted rather than as a restriction nothing can
 * satisfy: `applicableTo` is a free-form string column with existing rows in
 * it, and a typo there should not quietly switch a live scheme off.
 */
export function restrictedTier(applicableTo: string): string | null {
  const match = /^chemist_tier_([abc])$/i.exec(applicableTo?.trim() ?? "");
  return match ? match[1]!.toUpperCase() : null;
}

/**
 * Why this scheme cannot be used, as a message, or null when it can.
 *
 * Used both to decide what `/schemes/applicable` offers and to guard what
 * `POST /secondary-orders` accepts, so the rep is never offered something the
 * save will reject — and can never attach something the offer would have hidden.
 */
export function schemeRejection(scheme: SchemeLike, ctx: SchemeContext): string | null {
  if (!scheme.isActive) return "This scheme is switched off.";
  const lifecycle = schemeLifecycle(scheme, ctx.now, ctx.timezone);
  if (lifecycle.effectiveStatus === "invalid") return lifecycle.validationIssues[0] ?? "This scheme has an invalid configuration.";
  if (lifecycle.effectiveStatus === "scheduled") return "This scheme has not started yet.";
  if (lifecycle.effectiveStatus === "expired") return "This scheme has expired.";

  const scope = scheme.appliesTo ?? "secondary";
  if (scope !== "both" && scope !== ctx.orderKind) {
    return `This scheme applies to ${scope} orders only.`;
  }

  const tier = restrictedTier(scheme.applicableTo);
  if (tier && (ctx.chemistTier ?? "").toUpperCase() !== tier) {
    return `This scheme is for Category ${tier} chemists only.`;
  }

  return null;
}

export function combinedDiscountRejection(scheme: SchemeLike | null, lines: SchemeLine[]): string | null {
  if (!scheme) return null;
  const benefits = applyScheme(scheme, lines);
  const invalid = lines.findIndex((line, index) => line.discount + benefits[index]!.schemeDiscount > 100);
  return invalid >= 0 ? `Manual and scheme discounts exceed 100% on line ${invalid + 1}.` : null;
}

/** Gross value of a line before any scheme, after the rep's own discount. */
export function lineGross(line: SchemeLine): number {
  return line.quantity * line.ptr * (1 - (line.discount ?? 0) / 100);
}

/** Order value before any scheme — what every `minValue` threshold is measured against. */
export function orderGross(lines: SchemeLine[]): number {
  return lines.reduce((sum, l) => sum + lineGross(l), 0);
}

/**
 * True when the basket meets the scheme's order-level conditions.
 *
 * Separate from [applyScheme] because `/schemes/applicable` needs to answer it
 * without building line benefits.
 */
export function schemeQualifies(scheme: SchemeLike, lines: SchemeLine[]): boolean {
  const cond = numbers(scheme.conditions);
  if (cond.minValue != null && orderGross(coveredLines(scheme, lines)) < cond.minValue) return false;
  // A scoped scheme with nothing in the basket it covers grants nothing, so it
  // does not qualify.
  if ((scheme.products?.length ?? 0) > 0 && coveredLines(scheme, lines).length === 0) return false;
  // Quantity breaks are line-level. A basket that contains the right product
  // but whose real quantity grants zero benefit is not applicable and must not
  // appear merely because an older caller evaluated every line as quantity 1.
  return applyScheme(scheme, lines).some(benefit => benefit.schemeDiscount > 0 || benefit.freeQty > 0);
}

/**
 * The lines a scheme actually covers.
 *
 * A scheme with a product list applies only to those products. This was the
 * rule `/schemes/applicable` filtered on and the apply loop ignored entirely —
 * so a scheme scoped to one product discounted every other line in the order.
 */
export function coveredLines(scheme: SchemeLike, lines: SchemeLine[]): SchemeLine[] {
  const scoped = scheme.products ?? [];
  if (scoped.length === 0) return lines;
  const ids = new Set(scoped.map((p) => p.id));
  return lines.filter((l) => ids.has(l.productId));
}

/**
 * The benefit each line receives, in the order given.
 *
 * Lines the scheme does not cover come back with a zero benefit rather than
 * being omitted, so the caller can zip the result straight onto its own line
 * array without re-deriving which is which.
 */
export function applyScheme(scheme: SchemeLike, lines: SchemeLine[]): LineBenefit[] {
  const none: LineBenefit[] = lines.map(() => ({ schemeDiscount: 0, freeQty: 0 }));

  const cond = numbers(scheme.conditions);
  const bens = numbers(scheme.benefits);
  const covered = coveredLines(scheme, lines);
  const coveredIds = new Set(covered.map((l) => l.productId));

  // Order thresholds are measured against the part of the basket the scheme
  // covers — a ₹500 minimum on a scheme for one product should not be met by
  // ₹500 of products it has nothing to do with.
  const gross = orderGross(covered);
  const meetsValue = cond.minValue == null || gross >= cond.minValue;
  if (!meetsValue) return none;

  // `bonusValue` is a rupee benefit, and the order has no column for one. It is
  // expressed as the equivalent percentage of the covered basket instead, which
  // is exactly what it is worth and lands in the existing `schemeDiscount`
  // column rather than needing a schema change.
  const bonusPct = bens.bonusValue != null && gross > 0
    ? Math.min(100, (bens.bonusValue / gross) * 100)
    : 0;
  const discountPct = bens.discountPct ?? 0;
  const freeQty = bens.freeQty ?? 0;

  return lines.map((line, i) => {
    if (!coveredIds.has(line.productId)) return none[i]!;

    // Line thresholds count units of one product, so they are tested per line.
    const meetsQty = cond.minQty == null || line.quantity >= cond.minQty;

    switch (scheme.type) {
      case SchemeType.flat_discount:
        // Both thresholds may be set; the value one is already satisfied above.
        return meetsQty ? { schemeDiscount: discountPct, freeQty: 0 } : none[i]!;

      case SchemeType.quantity_break:
        // Grants whichever the scheme defines — web's field list offers both.
        return meetsQty ? { schemeDiscount: discountPct, freeQty } : none[i]!;

      case SchemeType.free_goods:
        // Bonus units only. A discount on a free-goods scheme is not a thing
        // the type means, so it is not granted even if the JSON carries one.
        return meetsQty ? { schemeDiscount: 0, freeQty } : none[i]!;

      case SchemeType.value_slab:
        // Purely order-value driven — no per-line quantity gate.
        return { schemeDiscount: Math.min(100, discountPct + bonusPct), freeQty: 0 };

      case SchemeType.combo:
        // Both gates: the order value (checked above) and the line quantity.
        return meetsQty
          ? { schemeDiscount: Math.min(100, discountPct + bonusPct), freeQty }
          : none[i]!;
    }
  });
}

const money = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/**
 * Monetary view of a scheme used by both the picker and automatic selection.
 *
 * Free units do not reduce the invoice, but they are still customer value and
 * must be considered when comparing a free-goods offer with a cash discount.
 */
export function schemeBenefitPreview(scheme: SchemeLike, lines: SchemeLine[]): SchemeBenefitPreview {
  const benefits = applyScheme(scheme, lines);
  const previewLines = lines.map((line, index): SchemeLinePreview => {
    const benefit = benefits[index]!;
    const payableSavings = money(line.quantity * line.ptr * benefit.schemeDiscount / 100);
    const freeGoodsValue = money(benefit.freeQty * line.ptr);
    return {
      productId: line.productId,
      ...benefit,
      payableSavings,
      freeGoodsValue,
      totalBenefit: money(payableSavings + freeGoodsValue),
    };
  });
  const payableSavings = money(previewLines.reduce((sum, line) => sum + line.payableSavings, 0));
  const freeGoodsValue = money(previewLines.reduce((sum, line) => sum + line.freeGoodsValue, 0));
  return { payableSavings, freeGoodsValue, totalBenefit: money(payableSavings + freeGoodsValue), lines: previewLines };
}

/** Rebuilds the commercial benefit from the immutable snapshot stored on an order. */
export function schemeBenefitFromSnapshot(snapshot: unknown, lines: SchemeLine[]): SchemeBenefitPreview | null {
  if (!snapshot || typeof snapshot !== "object") return null;
  const raw = snapshot as Record<string, unknown>;
  if (!Object.values(SchemeType).includes(raw.type as SchemeType)) return null;
  const startDate = new Date(String(raw.startDate ?? ""));
  const endDate = new Date(String(raw.endDate ?? ""));
  if (Number.isNaN(startDate.valueOf()) || Number.isNaN(endDate.valueOf())) return null;
  const productIds = Array.isArray(raw.productIds)
    ? raw.productIds.filter((id): id is string => typeof id === "string")
    : [];
  return schemeBenefitPreview({
    type: raw.type as SchemeType,
    conditions: raw.conditions,
    benefits: raw.benefits,
    appliesTo: typeof raw.appliesTo === "string" ? raw.appliesTo : "both",
    applicableTo: typeof raw.applicableTo === "string" ? raw.applicableTo : "all",
    startDate,
    endDate,
    isActive: true,
    version: typeof raw.version === "number" ? raw.version : undefined,
    products: productIds.map(id => ({ id })),
  }, lines);
}

type RankedScheme = SchemeLike & { id: string; startDate: Date; updatedAt: Date };

/** Highest customer value first, with stable commercial tie-breakers. */
export function rankSchemesByBenefit<T extends RankedScheme>(schemes: T[], lines: SchemeLine[]): Array<{ scheme: T; preview: SchemeBenefitPreview }> {
  return schemes
    .map(scheme => ({ scheme, preview: schemeBenefitPreview(scheme, lines) }))
    .sort((a, b) =>
      b.preview.totalBenefit - a.preview.totalBenefit ||
      b.preview.payableSavings - a.preview.payableSavings ||
      b.scheme.startDate.getTime() - a.scheme.startDate.getTime() ||
      b.scheme.updatedAt.getTime() - a.scheme.updatedAt.getTime() ||
      b.scheme.id.localeCompare(a.scheme.id));
}

/**
 * True when a scheme grants something this engine can actually apply.
 *
 * Guards creation, because the failure it prevents is silent: a scheme with no
 * usable benefit saves, appears in the list, is offered to the rep, is attached
 * to the order — and changes nothing about what the chemist pays.
 */
export function grantsAnything(type: SchemeType, benefits: unknown): boolean {
  const bens = numbers(benefits);
  const hasDiscount = (bens.discountPct ?? 0) > 0 || (bens.bonusValue ?? 0) > 0;
  const hasFree = (bens.freeQty ?? 0) > 0;
  switch (type) {
    case SchemeType.free_goods:
      return hasFree;
    case SchemeType.flat_discount:
    case SchemeType.value_slab:
      return hasDiscount;
    case SchemeType.quantity_break:
    case SchemeType.combo:
      return hasDiscount || hasFree;
  }
}
