import { describe, expect, it } from "vitest";
import { Rules, achievementOf, computePayout, type RepMeasures } from "./incentive-rules.js";

const m = (over: Partial<RepMeasures> = {}): RepMeasures => ({ target: 100_000, sales: 95_000, orders: 12, completedVisits: 180, units: new Map(), ...over });
const rules = (r: unknown) => Rules.parse(r);

const slabs = { kind: "achievement_slab", slabs: [{ fromPct: 80, amount: 2000 }, { fromPct: 100, amount: 5000 }, { fromPct: 120, percentOfSales: 5 }] };

describe("achievement", () => {
  it("is sales over target, exact rather than rounded, and unknown without a target", () => {
    expect(achievementOf({ target: 100_000, sales: 79_999 })).toBeLessThan(80);
    expect(achievementOf({ target: 200_000, sales: 150_000 })).toBe(75);
    expect(achievementOf({ target: 0, sales: 10 })).toBeNull();
  });
});

describe("slabs", () => {
  it("pays the highest slab reached, whatever order they were entered in", () => {
    const r = rules({ components: [{ ...slabs, slabs: [...slabs.slabs].reverse() }] });
    expect(computePayout(r, m({ sales: 79_999 })).gross).toBe(0);
    expect(computePayout(r, m({ sales: 80_000 })).gross).toBe(2000); // exactly on the line counts
    expect(computePayout(r, m({ sales: 119_000 })).gross).toBe(5000);
    expect(computePayout(r, m({ sales: 130_000 })).gross).toBe(6500); // 5% of sales above 120%
  });

  it("pays nothing from slabs without a target, but says so", () => {
    const res = computePayout(rules({ components: [slabs] }), m({ target: 0 }));
    expect(res).toMatchObject({ achievementPct: null, qualified: true, gross: 0 });
    expect(res.components[0]!.basis).toBe("No sales target set");
  });

  it("refuses slabs that are unclear", () => {
    expect(() => rules({ components: [{ kind: "achievement_slab", slabs: [{ fromPct: 80, amount: 1, percentOfSales: 2 }] }] })).toThrow();
    expect(() => rules({ components: [{ kind: "achievement_slab", slabs: [{ fromPct: 80 }] }] })).toThrow();
    expect(() => rules({ components: [{ kind: "achievement_slab", slabs: [{ fromPct: 80, amount: 1 }, { fromPct: 80, amount: 2 }] }] })).toThrow(/same percentage/);
    expect(() => rules({ components: [] })).toThrow();
  });
});

describe("commission and product units", () => {
  it("pays commission, from a minimum achievement when one is set", () => {
    const r = rules({ components: [{ kind: "sales_commission", percent: 2, minAchievementPct: 90 }] });
    expect(computePayout(r, m({ sales: 95_000 })).gross).toBe(1900);
    expect(computePayout(r, m({ sales: 85_000 })).gross).toBe(0);
    expect(computePayout(rules({ components: [{ kind: "sales_commission", percent: 2 }] }), m({ target: 0, sales: 50_000 })).gross).toBe(1000);
  });

  it("pays per unit, only once the minimum is reached, then on every unit", () => {
    const r = rules({ components: [{ kind: "product_units", productId: "p1", perUnit: 12.5, minUnits: 100 }] });
    expect(computePayout(r, m({ units: new Map([["p1", 99]]) })).gross).toBe(0);
    const res = computePayout(r, m({ units: new Map([["p1", 240]]) }), () => "Calcium");
    expect(res.gross).toBe(3000);
    expect(res.components[0]).toMatchObject({ label: "Calcium units", basis: "240 units × ₹12.5" });
  });
});

describe("qualifiers and cap", () => {
  const r = rules({ components: [slabs, { kind: "sales_commission", percent: 1 }], qualifier: { minAchievementPct: 80, minCompletedVisits: 150 }, cap: 4000 });

  it("pays nothing below a qualifier, with the reason", () => {
    expect(computePayout(r, m({ sales: 70_000 }))).toMatchObject({ qualified: false, gross: 0, reason: expect.stringMatching(/70% is below the 80%/) });
    expect(computePayout(r, m({ completedVisits: 149 }))).toMatchObject({ qualified: false, reason: expect.stringMatching(/149 completed visits/) });
    expect(computePayout(r, m({ target: 0 }))).toMatchObject({ qualified: false, reason: expect.stringMatching(/No sales target/) });
  });

  it("adds the parts up and holds them to the cap", () => {
    const res = computePayout(r, m({ sales: 95_000 })); // 2000 + 950
    expect(res).toMatchObject({ gross: 2950, capped: false });
    const big = computePayout(r, m({ sales: 110_000 })); // 5000 + 1100, capped
    expect(big).toMatchObject({ gross: 4000, capped: true });
    expect(big.components.map((c) => c.payout)).toEqual([5000, 1100]);
  });

  it("gives the same answer every time, so recomputing is safe", () => {
    expect(computePayout(r, m())).toEqual(computePayout(r, m()));
  });
});
