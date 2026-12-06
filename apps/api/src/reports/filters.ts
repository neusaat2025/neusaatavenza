import { z } from "zod";

import type { ReportFilters } from "./types.js";

/**
 * Turning query parameters into a normalised period.
 *
 * Two conventions from Indian pharma are encoded here rather than left to each
 * report:
 *
 * **Month leads.** The cycle is the month, so `?month=2026-08` is the primary
 * control and a free `from`/`to` range is the fallback. The existing report
 * endpoint offered only a range, which made the common case the awkward one.
 *
 * **"Year to date" means the financial year, 1 April – 31 March.** Not the
 * calendar year. This is the single most common way an Indian reporting module
 * goes quietly wrong: every number is individually plausible and the whole
 * report is answering a different question from the one asked.
 */

/** All day boundaries are UTC midnight, matching `dayBounds` in dcr-day.service. */
function utcDay(year: number, monthIndex: number, day: number): Date {
  return new Date(Date.UTC(year, monthIndex, day));
}

const DateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .transform((s) => {
    const [y, m, d] = s.split("-").map(Number);
    return utcDay(y!, m! - 1, d!);
  });

const CsvIds = z
  .string()
  .transform((s) => s.split(",").map((v) => v.trim()).filter(Boolean))
  .refine((ids) => ids.length > 0, "Provide at least one id");

export const ReportQuery = z
  .object({
    id: z.string().min(1),
    format: z.enum(["xlsx", "pdf", "csv"]).optional(),

    /** `YYYY-MM`. */
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use YYYY-MM").optional(),
    /** Financial year, given as its starting calendar year: `2026` is Apr 2026 – Mar 2027. */
    fy: z.coerce.number().int().min(2000).max(2100).optional(),
    from: DateOnly.optional(),
    to: DateOnly.optional(),

    repIds: CsvIds.optional(),
    territoryIds: CsvIds.optional(),
    productIds: CsvIds.optional(),
    batchIds: CsvIds.optional(),
    movementTypes: CsvIds.optional(),
    locationTypes: CsvIds.optional(),
    exceptionState: z.string().min(1).optional(),
    doctorIds: CsvIds.optional(),
    status: z.string().min(1).optional(),
    doctorClass: z.string().min(1).optional(),
    workType: z.string().min(1).optional(),
    workspace: z.enum(["standard", "warehouse"]).optional(),
  })
  .refine((q) => q.month || q.fy || (q.from && q.to), {
    message: "Give a month, a financial year, or both from and to",
    path: ["month"],
  })
  .refine((q) => !(q.from && q.to) || q.from <= q.to, {
    message: "`from` must be on or before `to`",
    path: ["to"],
  });

export type ReportQueryInput = z.infer<typeof ReportQuery>;

/**
 * The period, as a half-open `[from, to)` interval.
 *
 * Exclusive upper bound throughout, so no report has to reason about
 * end-of-day — the old endpoint did this with `setHours(23,59,59,999)`, which
 * silently drops anything recorded in the final millisecond and behaves
 * differently on a UTC server than on an IST one.
 */
export function periodFrom(query: ReportQueryInput): { from: Date; to: Date; month?: string } {
  if (query.month) {
    const [year, month] = query.month.split("-").map(Number);
    return {
      from: utcDay(year!, month! - 1, 1),
      to: utcDay(year!, month!, 1),
      month: query.month,
    };
  }

  if (query.fy) {
    // 1 April of the given year to 1 April of the next.
    return { from: utcDay(query.fy, 3, 1), to: utcDay(query.fy + 1, 3, 1) };
  }

  // `to` names the last day the caller wants included, so the exclusive bound is
  // the day after it.
  return {
    from: query.from!,
    to: new Date(query.to!.getTime() + 24 * 60 * 60 * 1000),
  };
}

export function filtersFrom(query: ReportQueryInput): ReportFilters {
  const period = periodFrom(query);
  return {
    ...period,
    repIds: query.repIds,
    territoryIds: query.territoryIds,
    productIds: query.productIds,
    batchIds: query.batchIds,
    movementTypes: query.movementTypes,
    locationTypes: query.locationTypes,
    exceptionState: query.exceptionState,
    doctorIds: query.doctorIds,
    status: query.status,
    doctorClass: query.doctorClass,
    workType: query.workType,
  };
}

/** A filename stem that says what the file is without needing the covering email. */
export function reportFilename(name: string, filters: ReportFilters, ext: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  const period = filters.month ?? `${iso(filters.from)}_to_${iso(lastIncludedDay(filters.to))}`;
  return `${slug}_${period}.${ext}`;
}

function iso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** `to` is exclusive, so the last day actually covered is one day back. */
function lastIncludedDay(to: Date): Date {
  return new Date(to.getTime() - 24 * 60 * 60 * 1000);
}
