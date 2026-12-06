import { z } from "zod";

/**
 * Incentive rules and the payout calculation. No database here, so every rule
 * can be tested on its own.
 *
 * A scheme pays reps for one sales-target period. It measures the same things
 * the Sales Targets board shows: secondary sales credited to the rep who booked
 * them, against that rep's sales target. Amounts are rupees.
 */

const money = z.number().min(0).max(10_000_000);
const pct = z.number().min(0).max(1000);

const Slab = z
  .object({
    /** Achievement at or above this percentage earns this slab. */
    fromPct: pct,
    /** A fixed amount… */
    amount: money.optional(),
    /** …or a percentage of the rep's sales for the period. */
    percentOfSales: z.number().min(0).max(100).optional(),
  })
  .strict()
  .refine((s) => (s.amount === undefined) !== (s.percentOfSales === undefined), { message: "Give each slab either an amount or a percentage of sales, not both" });

export const Component = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("achievement_slab"),
    label: z.string().trim().max(80).optional(),
    slabs: z.array(Slab).min(1).max(20),
  }).strict(),
  z.object({
    kind: z.literal("sales_commission"),
    label: z.string().trim().max(80).optional(),
    percent: z.number().min(0).max(100),
    /** Commission is paid only at or above this achievement. */
    minAchievementPct: pct.optional(),
  }).strict(),
  z.object({
    kind: z.literal("product_units"),
    label: z.string().trim().max(80).optional(),
    productId: z.string().min(1).max(64),
    perUnit: money,
    /** Paid only when at least this many units were sold, then on every unit. */
    minUnits: z.number().int().min(0).max(100_000_000).optional(),
  }).strict(),
]);
export type Component = z.infer<typeof Component>;

export const Rules = z
  .object({
    components: z.array(Component).min(1, "Add at least one way to earn").max(20),
    /** Below either qualifier, nothing is paid for the period. */
    qualifier: z.object({ minAchievementPct: pct.optional(), minCompletedVisits: z.number().int().min(0).max(100_000).optional() }).strict().optional(),
    /** The most one rep can earn from this scheme in the period. */
    cap: money.optional(),
    /** Empty means every rep. */
    eligibleRepIds: z.array(z.string().min(1).max(64)).max(5000).default([]),
  })
  .strict()
  .superRefine((r, ctx) => {
    r.components.forEach((c, i) => {
      if (c.kind !== "achievement_slab") return;
      const from = c.slabs.map((s) => s.fromPct);
      if (new Set(from).size !== from.length) ctx.addIssue({ code: "custom", path: ["components", i, "slabs"], message: "Two slabs start at the same percentage" });
    });
  });
export type Rules = z.infer<typeof Rules>;

/** What was measured for one rep in the period. */
export interface RepMeasures {
  target: number;
  sales: number;
  orders: number;
  completedVisits: number;
  /** Units sold per product id. */
  units: Map<string, number>;
}

export interface ComponentResult { kind: Component["kind"]; label: string; basis: string; payout: number }
export interface PayoutResult {
  /** Null when the rep has no sales target, so no percentage can be worked out. */
  achievementPct: number | null;
  qualified: boolean;
  /** Why nothing was paid, when that is the case. */
  reason: string | null;
  components: ComponentResult[];
  gross: number;
  capped: boolean;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const rupees = (n: number) => `₹${round2(n).toLocaleString("en-IN")}`;

/** Exact, never rounded: 79.999% must not reach an 80% slab. Rounded only for display. */
export function achievementOf(m: Pick<RepMeasures, "target" | "sales">): number | null {
  return m.target > 0 ? (m.sales / m.target) * 100 : null;
}
const shown = (p: number) => Math.floor(p * 100) / 100;

/**
 * The payout for one rep. Pure: the same measures and rules always give the
 * same answer, which is what makes a recomputation safe.
 */
export function computePayout(rules: Rules, m: RepMeasures, productName: (id: string) => string = (id) => id): PayoutResult {
  const achievementPct = achievementOf(m);
  const q = rules.qualifier;
  const fail = (reason: string): PayoutResult => ({ achievementPct: achievementPct === null ? null : shown(achievementPct), qualified: false, reason, components: [], gross: 0, capped: false });
  if (q?.minAchievementPct !== undefined) {
    if (achievementPct === null) return fail("No sales target is set for this period, so the achievement qualifier cannot be met.");
    if (achievementPct < q.minAchievementPct) return fail(`Achievement ${shown(achievementPct)}% is below the ${q.minAchievementPct}% qualifier.`);
  }
  if (q?.minCompletedVisits !== undefined && m.completedVisits < q.minCompletedVisits) {
    return fail(`${m.completedVisits} completed visits, below the ${q.minCompletedVisits} needed.`);
  }

  const components: ComponentResult[] = rules.components.map((c) => {
    if (c.kind === "achievement_slab") {
      const label = c.label || "Target achievement";
      if (achievementPct === null) return { kind: c.kind, label, basis: "No sales target set", payout: 0 };
      const slab = [...c.slabs].sort((a, b) => b.fromPct - a.fromPct).find((s) => achievementPct >= s.fromPct);
      if (!slab) return { kind: c.kind, label, basis: `${shown(achievementPct)}% achieved, below the first slab`, payout: 0 };
      const payout = slab.amount !== undefined ? slab.amount : (m.sales * slab.percentOfSales!) / 100;
      const how = slab.amount !== undefined ? rupees(slab.amount) : `${slab.percentOfSales}% of ${rupees(m.sales)} sales`;
      return { kind: c.kind, label, basis: `${shown(achievementPct)}% achieved, slab from ${slab.fromPct}%: ${how}`, payout: round2(payout) };
    }
    if (c.kind === "sales_commission") {
      const label = c.label || "Commission on sales";
      if (c.minAchievementPct !== undefined && (achievementPct === null || achievementPct < c.minAchievementPct)) {
        return { kind: c.kind, label, basis: `Paid from ${c.minAchievementPct}% achievement; ${achievementPct === null ? "no target set" : `${shown(achievementPct)}% achieved`}`, payout: 0 };
      }
      return { kind: c.kind, label, basis: `${c.percent}% of ${rupees(m.sales)} sales`, payout: round2((m.sales * c.percent) / 100) };
    }
    const units = m.units.get(c.productId) ?? 0;
    const label = c.label || `${productName(c.productId)} units`;
    if (c.minUnits !== undefined && units < c.minUnits) return { kind: c.kind, label, basis: `${units} units, below the ${c.minUnits} needed`, payout: 0 };
    return { kind: c.kind, label, basis: `${units} units × ${rupees(c.perUnit)}`, payout: round2(units * c.perUnit) };
  });

  const total = round2(components.reduce((n, c) => n + c.payout, 0));
  const capped = rules.cap !== undefined && total > rules.cap;
  return { achievementPct: achievementPct === null ? null : shown(achievementPct), qualified: true, reason: null, components, gross: capped ? rules.cap! : total, capped };
}
