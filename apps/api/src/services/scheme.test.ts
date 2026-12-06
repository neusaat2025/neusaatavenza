/**
 * What a sales scheme actually grants.
 *
 * Every case here was verified against the previous implementation before being
 * written, and four of them failed:
 *
 *   - `free_goods`, `value_slab` and `combo` had no branch at all, so a scheme
 *     of those types attached to an order and granted nothing. The order stored
 *     the schemeId and the card showed the scheme badge; the chemist got the
 *     list price.
 *   - A scheme scoped to specific products discounted every line in the order,
 *     including products it did not cover.
 *   - `minValue` was tested against a single line when applying but against the
 *     whole order when deciding what to offer, so a ₹500-minimum scheme on a
 *     ₹600 order of three ₹200 lines was offered and then discounted nothing.
 *   - `applicableTo` (the chemist tier) was read by nothing anywhere, while both
 *     clients rendered it as a rule.
 */
import { SchemeType } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  applyScheme, combinedDiscountRejection, grantsAnything, orderGross, restrictedTier, schemeLifecycle,
  rankSchemesByBenefit, schemeBenefitFromSnapshot, schemeBenefitPreview, schemeQualifies, schemeRejection, schemeValidationIssues, type SchemeLike, type SchemeLine,
} from "./scheme.service.js";

const NOW = new Date("2026-08-16T10:00:00.000Z");

function scheme(over: Partial<SchemeLike> = {}): SchemeLike {
  return {
    type: SchemeType.flat_discount,
    conditions: {},
    benefits: { discountPct: 10 },
    appliesTo: "secondary",
    applicableTo: "all",
    startDate: new Date("2026-01-01"),
    endDate: new Date("2027-01-01"),
    isActive: true,
    products: [],
    ...over,
  };
}

const line = (over: Partial<SchemeLine> = {}): SchemeLine =>
  ({ productId: "p1", quantity: 10, ptr: 100, discount: 0, ...over });

describe("every scheme type grants what it says", () => {
  it("flat_discount takes a percentage off", () => {
    const [benefit] = applyScheme(scheme({ benefits: { discountPct: 12 } }), [line()]);
    expect(benefit).toEqual({ schemeDiscount: 12, freeQty: 0 });
  });

  it("quantity_break grants once the line reaches its minimum", () => {
    const s = scheme({
      type: SchemeType.quantity_break,
      conditions: { minQty: 10 },
      benefits: { freeQty: 2 },
    });
    expect(applyScheme(s, [line({ quantity: 10 })])[0]!.freeQty).toBe(2);
    expect(applyScheme(s, [line({ quantity: 9 })])[0]!.freeQty).toBe(0);
  });

  it("free_goods grants bonus units — it used to grant nothing", () => {
    const s = scheme({
      type: SchemeType.free_goods,
      conditions: { minQty: 5 },
      benefits: { freeQty: 2 },
    });
    expect(applyScheme(s, [line({ quantity: 10 })])[0]).toEqual({ schemeDiscount: 0, freeQty: 2 });
  });

  it("free_goods grants no discount, whatever the JSON carries", () => {
    // The type means bonus units. A discount stored against it is not something
    // the rep was shown, so granting it would be inventing a benefit.
    const s = scheme({
      type: SchemeType.free_goods,
      conditions: {},
      benefits: { freeQty: 1, discountPct: 50 },
    });
    expect(applyScheme(s, [line()])[0]!.schemeDiscount).toBe(0);
  });

  it("value_slab discounts on order value alone — it used to grant nothing", () => {
    const s = scheme({
      type: SchemeType.value_slab,
      conditions: { minValue: 500 },
      benefits: { discountPct: 8 },
    });
    // 10 x 100 = 1000, over the 500 threshold.
    expect(applyScheme(s, [line()])[0]!.schemeDiscount).toBe(8);
  });

  it("value_slab has no per-line quantity gate", () => {
    const s = scheme({
      type: SchemeType.value_slab,
      conditions: { minValue: 100 },
      benefits: { discountPct: 8 },
    });
    const benefits = applyScheme(s, [line({ quantity: 1 }), line({ productId: "p2", quantity: 50 })]);
    expect(benefits.every((b) => b.schemeDiscount === 8)).toBe(true);
  });

  it("combo needs both the order value and the line quantity", () => {
    const s = scheme({
      type: SchemeType.combo,
      conditions: { minQty: 10, minValue: 500 },
      benefits: { discountPct: 15 },
    });
    expect(applyScheme(s, [line({ quantity: 10 })])[0]!.schemeDiscount).toBe(15);
    // Order value met (20 x 100), line quantity not.
    expect(applyScheme(s, [line({ quantity: 5 }), line({ productId: "p2", quantity: 15 })])[0]!.schemeDiscount).toBe(0);
  });

  it("a value threshold the basket misses grants nothing at all", () => {
    const s = scheme({ conditions: { minValue: 5000 }, benefits: { discountPct: 10 } });
    expect(applyScheme(s, [line()])[0]!.schemeDiscount).toBe(0);
  });
});

describe("bonusValue, which has no column of its own", () => {
  it("becomes the percentage it is worth against the basket", () => {
    // ₹200 off a ₹1000 basket is 20%.
    const s = scheme({
      type: SchemeType.value_slab,
      conditions: {},
      benefits: { bonusValue: 200 },
    });
    expect(applyScheme(s, [line()])[0]!.schemeDiscount).toBe(20);
  });

  it("never exceeds the order — a bonus larger than the basket is 100%, not more", () => {
    const s = scheme({
      type: SchemeType.value_slab,
      conditions: {},
      benefits: { bonusValue: 99999 },
    });
    expect(applyScheme(s, [line()])[0]!.schemeDiscount).toBe(100);
  });

  it("adds to an explicit discount rather than replacing it", () => {
    const s = scheme({
      type: SchemeType.value_slab,
      conditions: {},
      benefits: { discountPct: 5, bonusValue: 100 },
    });
    // 5% + (100/1000 = 10%) = 15%.
    expect(applyScheme(s, [line()])[0]!.schemeDiscount).toBe(15);
  });
});

describe("a scoped scheme touches only the products it covers", () => {
  const scoped = scheme({ products: [{ id: "covered" }], benefits: { discountPct: 10 } });

  it("discounts the covered line", () => {
    const benefits = applyScheme(scoped, [line({ productId: "covered" })]);
    expect(benefits[0]!.schemeDiscount).toBe(10);
  });

  it("leaves an uncovered line alone — it used to discount everything", () => {
    const benefits = applyScheme(scoped, [
      line({ productId: "covered" }),
      line({ productId: "other" }),
    ]);
    expect(benefits[0]!.schemeDiscount).toBe(10);
    expect(benefits[1]!.schemeDiscount).toBe(0);
  });

  it("measures its value threshold against only what it covers", () => {
    // ₹500 minimum. The basket totals ₹1500, but only ₹300 of it is covered.
    const s = scheme({
      products: [{ id: "covered" }],
      conditions: { minValue: 500 },
      benefits: { discountPct: 10 },
    });
    const benefits = applyScheme(s, [
      line({ productId: "covered", quantity: 3, ptr: 100 }),
      line({ productId: "other", quantity: 12, ptr: 100 }),
    ]);
    expect(benefits[0]!.schemeDiscount).toBe(0);
  });

  it("an unscoped scheme covers the whole basket", () => {
    const benefits = applyScheme(scheme(), [line({ productId: "a" }), line({ productId: "b" })]);
    expect(benefits.every((b) => b.schemeDiscount === 10)).toBe(true);
  });

  it("returns one benefit per line, in order, so the caller can zip them", () => {
    const benefits = applyScheme(scoped, [line({ productId: "x" }), line({ productId: "covered" })]);
    expect(benefits).toHaveLength(2);
    expect(benefits[1]!.schemeDiscount).toBe(10);
  });
});

describe("minValue is an order threshold, not a line one", () => {
  it("a basket that clears it in total qualifies, however it is split", () => {
    // The exact case that used to be offered and then grant nothing: ₹600 of
    // ₹200 lines against a ₹500 minimum.
    const s = scheme({ conditions: { minValue: 500 }, benefits: { discountPct: 10 } });
    const lines = [
      line({ productId: "a", quantity: 1, ptr: 200 }),
      line({ productId: "b", quantity: 1, ptr: 200 }),
      line({ productId: "c", quantity: 1, ptr: 200 }),
    ];
    expect(applyScheme(s, lines).every((b) => b.schemeDiscount === 10)).toBe(true);
  });

  it("is measured after the rep's own discount", () => {
    const s = scheme({ conditions: { minValue: 1000 }, benefits: { discountPct: 10 } });
    // 10 x 100 less 50% = 500, under the threshold.
    expect(applyScheme(s, [line({ discount: 50 })])[0]!.schemeDiscount).toBe(0);
  });

  it("orderGross sums the basket net of manual discounts", () => {
    expect(orderGross([line({ quantity: 2, ptr: 100, discount: 10 })])).toBe(180);
  });
});

describe("eligibility, which the offer and the save now share", () => {
  const ctx = { now: NOW, orderKind: "secondary" as const, chemistTier: "A" };

  it("accepts a live, in-window scheme", () => {
    expect(schemeRejection(scheme(), ctx)).toBeNull();
  });

  it("refuses one switched off", () => {
    expect(schemeRejection(scheme({ isActive: false }), ctx)).toMatch(/switched off/i);
  });

  it("refuses one that has not started", () => {
    expect(schemeRejection(scheme({ startDate: new Date("2027-01-01") }), ctx)).toMatch(/not started/i);
  });

  it("refuses one that has expired — no flag needed", () => {
    // Auto-expiry: the end date alone takes it out of play.
    expect(schemeRejection(scheme({ endDate: new Date("2026-01-01") }), ctx)).toMatch(/expired/i);
  });

  it("refuses a primary-only scheme on a secondary order", () => {
    expect(schemeRejection(scheme({ appliesTo: "primary" }), ctx)).toMatch(/primary/i);
  });

  it("accepts a both-ways scheme on either", () => {
    expect(schemeRejection(scheme({ appliesTo: "both" }), ctx)).toBeNull();
    expect(schemeRejection(scheme({ appliesTo: "both" }), { ...ctx, orderKind: "primary" })).toBeNull();
  });

  it("enforces the chemist tier, which nothing used to read", () => {
    const tierA = scheme({ applicableTo: "chemist_tier_a" });
    expect(schemeRejection(tierA, { ...ctx, chemistTier: "A" })).toBeNull();
    expect(schemeRejection(tierA, { ...ctx, chemistTier: "B" })).toMatch(/Category A/i);
  });

  it("refuses a tier-restricted scheme when the tier is unknown", () => {
    // A restriction that cannot be checked must not quietly pass.
    expect(schemeRejection(scheme({ applicableTo: "chemist_tier_a" }), { ...ctx, chemistTier: null }))
      .toMatch(/Category A/i);
  });

  it("treats an unrecognised audience as unrestricted", () => {
    // `applicableTo` is a free-form column with existing rows; a typo there
    // should not switch a live scheme off for everyone.
    expect(restrictedTier("all")).toBeNull();
    expect(restrictedTier("something_else")).toBeNull();
    expect(restrictedTier("chemist_tier_c")).toBe("C");
    expect(schemeRejection(scheme({ applicableTo: "whatever" }), ctx)).toBeNull();
  });
});

describe("tenant-calendar lifecycle", () => {
  it("keeps a one-day scheme active for the complete India calendar day", () => {
    const oneDay = scheme({ startDate: new Date("2026-09-22"), endDate: new Date("2026-09-22") });
    expect(schemeLifecycle(oneDay, new Date("2026-09-21T20:00:00.000Z"), "Asia/Kolkata")).toMatchObject({
      effectiveStatus: "active", durationDays: 1, isApplicableNow: true,
    });
    expect(schemeLifecycle(oneDay, new Date("2026-09-22T18:29:59.000Z"), "Asia/Kolkata").effectiveStatus).toBe("active");
    expect(schemeLifecycle(oneDay, new Date("2026-09-22T18:30:00.000Z"), "Asia/Kolkata").effectiveStatus).toBe("expired");
  });

  it("uses disabled and invalid precedence before calendar status", () => {
    const reversed = scheme({ startDate: new Date("2026-10-02"), endDate: new Date("2026-10-01") });
    expect(schemeLifecycle(reversed, NOW).effectiveStatus).toBe("invalid");
    expect(schemeLifecycle({ ...reversed, isActive: false }, NOW).effectiveStatus).toBe("inactive");
  });

  it("reports scheduled and invalid benefit configurations", () => {
    expect(schemeLifecycle(scheme({ startDate: new Date("2027-01-01") }), NOW).effectiveStatus).toBe("scheduled");
    expect(schemeValidationIssues(scheme({ benefits: {} }))).toContain("The scheme does not grant a usable benefit.");
  });

  it("rejects combined manual and scheme discounts above 100 percent", () => {
    expect(combinedDiscountRejection(scheme({ benefits: { discountPct: 60 } }), [line({ discount: 50 })])).toMatch(/exceed 100/i);
  });

  it("forbids Chemist-tier audiences on Primary and Both schemes", () => {
    expect(schemeValidationIssues(scheme({ appliesTo: "primary", applicableTo: "chemist_tier_a" }))).toContain(
      "Primary and Both schemes must use the unrestricted audience.",
    );
  });
});

describe("schemeQualifies, for deciding what to offer", () => {
  it("rejects a basket under the value threshold", () => {
    const s = scheme({ conditions: { minValue: 5000 } });
    expect(schemeQualifies(s, [line()])).toBe(false);
  });

  it("rejects a scoped scheme when the basket holds none of its products", () => {
    const s = scheme({ products: [{ id: "covered" }] });
    expect(schemeQualifies(s, [line({ productId: "other" })])).toBe(false);
    expect(schemeQualifies(s, [line({ productId: "covered" })])).toBe(true);
  });
});

describe("a scheme must grant something", () => {
  it("free_goods needs free units", () => {
    expect(grantsAnything(SchemeType.free_goods, { freeQty: 1 })).toBe(true);
    expect(grantsAnything(SchemeType.free_goods, { discountPct: 10 })).toBe(false);
  });

  it("flat_discount and value_slab need a discount or a bonus", () => {
    expect(grantsAnything(SchemeType.flat_discount, { discountPct: 5 })).toBe(true);
    expect(grantsAnything(SchemeType.value_slab, { bonusValue: 100 })).toBe(true);
    expect(grantsAnything(SchemeType.flat_discount, { freeQty: 3 })).toBe(false);
  });

  it("quantity_break and combo accept either", () => {
    expect(grantsAnything(SchemeType.quantity_break, { freeQty: 1 })).toBe(true);
    expect(grantsAnything(SchemeType.combo, { discountPct: 5 })).toBe(true);
  });

  it("an empty benefit grants nothing, for every type", () => {
    for (const type of Object.values(SchemeType)) {
      expect(grantsAnything(type, {}), type).toBe(false);
      expect(grantsAnything(type, { discountPct: 0, freeQty: 0 }), type).toBe(false);
    }
  });

  it("a value arriving as a string from a bulk upload still counts", () => {
    expect(grantsAnything(SchemeType.flat_discount, { discountPct: "10" })).toBe(true);
  });

  it("a non-numeric value is dropped rather than becoming NaN", () => {
    expect(grantsAnything(SchemeType.flat_discount, { discountPct: "ten" })).toBe(false);
    expect(applyScheme(scheme({ benefits: { discountPct: "ten" } }), [line()])[0]!.schemeDiscount).toBe(0);
  });
});

describe("best-value automatic selection", () => {
  it("calculates the reported Diwali Primary Order savings", () => {
    const diwali = scheme({
      appliesTo: "primary",
      conditions: { minQty: 2 },
      benefits: { discountPct: 10 },
      products: [{ id: "cardiomax" }],
    });
    const preview = schemeBenefitPreview(diwali, [
      line({ productId: "cardiomax", quantity: 20, ptr: 224 }),
      line({ productId: "diabefix", quantity: 20, ptr: 156 }),
    ]);
    expect(preview).toMatchObject({ payableSavings: 448, freeGoodsValue: 0, totalBenefit: 448 });
    const taxable = 20 * 224 + 20 * 156 - preview.payableSavings;
    expect(taxable).toBe(7152);
    expect(taxable * 0.12).toBeCloseTo(858.24, 2);
    expect(taxable * 1.12).toBeCloseTo(8010.24, 2);
  });

  it("reconstructs the same benefit from a saved order snapshot", () => {
    const snapshot = {
      id: "diwali",
      name: "Diwali",
      type: SchemeType.flat_discount,
      version: 3,
      appliesTo: "primary",
      applicableTo: "all",
      startDate: "2026-09-26T00:00:00.000Z",
      endDate: "2026-09-28T00:00:00.000Z",
      conditions: { minQty: 2 },
      benefits: { discountPct: 10 },
      productIds: ["cardiomax"],
    };
    expect(schemeBenefitFromSnapshot(snapshot, [
      line({ productId: "cardiomax", quantity: 20, ptr: 224 }),
      line({ productId: "diabefix", quantity: 20, ptr: 156 }),
    ])).toMatchObject({ payableSavings: 448, totalBenefit: 448 });
  });

  it("compares discounts and free goods by total customer value", () => {
    const dated = { startDate: new Date("2026-01-01"), endDate: new Date("2027-01-01"), updatedAt: new Date("2026-01-01") };
    const discount = { ...scheme({ benefits: { discountPct: 10 } }), ...dated, id: "discount" };
    const freeGoods = { ...scheme({ type: SchemeType.free_goods, benefits: { freeQty: 2 } }), ...dated, id: "free" };
    const ranked = rankSchemesByBenefit([discount, freeGoods], [line({ quantity: 10, ptr: 100 })]);
    expect(ranked.map(result => result.scheme.id)).toEqual(["free", "discount"]);
    expect(ranked[0]!.preview.totalBenefit).toBe(200);
  });

  it("prefers payable savings when total benefit ties", () => {
    const dated = { startDate: new Date("2026-01-01"), endDate: new Date("2027-01-01"), updatedAt: new Date("2026-01-01") };
    const discount = { ...scheme({ benefits: { discountPct: 10 } }), ...dated, id: "discount" };
    const freeGoods = { ...scheme({ type: SchemeType.free_goods, benefits: { freeQty: 1 } }), ...dated, id: "free" };
    expect(rankSchemesByBenefit([freeGoods, discount], [line({ quantity: 10, ptr: 100 })])[0]!.scheme.id).toBe("discount");
  });
});
