import type { Prisma } from "@prisma/client";

/**
 * Helpers shared across report definitions.
 */

/**
 * A money column as a number.
 *
 * Prisma returns `Decimal` for `@db.Decimal` columns, and a `Decimal` reaching
 * the renderer serialises as `[object Object]` — the column looks corrupt and
 * every total in the sheet is unusable. Every money field goes through here.
 *
 * Null is preserved rather than coerced to zero: on a claim or an invoice,
 * "not recorded" and "zero" are materially different statements.
 */
export function money(value: Prisma.Decimal | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  return typeof value === "number" ? value : Number(value);
}

/** The same, but for arithmetic, where a missing value should not poison a sum. */
export function amount(value: Prisma.Decimal | number | null | undefined): number {
  return money(value) ?? 0;
}

/**
 * A stable grouping key for a free-text column.
 *
 * `Expense.category` has no master behind it, so "Travel", "travel" and
 * " Travel " arrive as three distinct heads. This collapses them. It cannot
 * invent a taxonomy that was never enforced — only stop the same word appearing
 * three times.
 */
export function normaliseLabel(value: string | null | undefined, fallback = "Unspecified"): string {
  const trimmed = value?.trim();
  if (!trimmed) return fallback;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase();
}

/** `"YYYY-MM"` for the period, for models keyed by month string. */
export function monthKeyOf(filters: { month?: string; from: Date }): string {
  if (filters.month) return filters.month;
  const y = filters.from.getUTCFullYear();
  const m = String(filters.from.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}
