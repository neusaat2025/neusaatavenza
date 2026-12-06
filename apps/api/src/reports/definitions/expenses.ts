import type { ExpenseStatus, Prisma } from "@prisma/client";

import { prisma } from "../../db.js";
import type { ReportDefinition, ReportRow } from "../types.js";

/**
 * Expenses — TA/DA.
 *
 * The statement here is a settlement document: it goes to accounts, and a rep is
 * paid from it. That drives two choices — PDF with a signature block for the
 * claim itself, and Excel for everything accounts pivots.
 *
 * Two schema limits are worked around rather than hidden, and both are called
 * out in the plan as worth fixing:
 *
 * - **`Expense.category` is free text** with no master behind it, so grouping by
 *   head is only ever as good as what was typed. The summary report normalises
 *   case and whitespace so "Travel", "travel" and " Travel " stop appearing as
 *   three heads, but it cannot invent a taxonomy that was never enforced.
 * - **There is no `approvedById` or `approvedAt`.** The status is known; who
 *   decided it, and when, is not recorded anywhere. The approval report is
 *   honest about that rather than showing a blank column that looks like a bug.
 */

/**
 * Prisma returns `Decimal` for money columns, and a `Decimal` reaches Excel as
 * an object — which renders as `[object Object]` and makes the column unusable.
 * Every money value goes through here.
 */
function money(value: Prisma.Decimal | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  return typeof value === "number" ? value : Number(value);
}

/** A stable head for a free-text category. */
function head(category: string): string {
  const trimmed = category.trim();
  if (!trimmed) return "Unspecified";
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase();
}

export const expenseStatement: ReportDefinition = {
  id: "expense_statement",
  name: "TA/DA Expense Statement",
  description:
    "Line-by-line travel and daily allowance claim for the period, for approval and settlement.",
  category: "expenses",
  keywords: ["TA DA", "TADA", "expense", "claim", "travel allowance", "daily allowance", "settlement"],
  // Signed by the rep, countersigned by the manager, filed by accounts.
  formats: ["xlsx", "pdf"],
  defaultFormat: "pdf",
  filters: ["month", "dateRange", "reps", "territories", "status"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  columns: [
    { key: "date", header: "Date", type: "date", width: 14 },
    { key: "rep", header: "Representative", width: 22 },
    { key: "head", header: "Head", width: 16 },
    { key: "kind", header: "Kind", width: 12 },
    { key: "distanceKm", header: "Km", type: "number", width: 9 },
    { key: "ratePerKm", header: "Rate/Km", type: "money", width: 11 },
    { key: "amount", header: "Amount", type: "money", width: 14 },
    { key: "status", header: "Status", width: 11 },
    { key: "notes", header: "Particulars", width: 38 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.ExpenseWhereInput = {
      date: { gte: ctx.filters.from, lt: ctx.filters.to },
      ...(ctx.filters.status ? { status: ctx.filters.status as ExpenseStatus } : {}),
    };

    const expenses = await prisma.expense.findMany({
      where: ctx.where(filter),
      select: {
        date: true,
        category: true,
        amount: true,
        status: true,
        isAllowance: true,
        distanceKm: true,
        ratePerKm: true,
        notes: true,
        rep: { select: { name: true } },
      },
      orderBy: [{ date: "asc" }],
    });

    return expenses.map((e) => ({
      date: e.date,
      rep: e.rep?.name ?? "—",
      head: head(e.category),
      // The only TA/DA-ish distinction the schema carries: a system-computed
      // standard allowance versus something the rep entered by hand.
      kind: e.isAllowance ? "Allowance" : "Claim",
      distanceKm: e.distanceKm,
      ratePerKm: money(e.ratePerKm),
      amount: money(e.amount),
      status: e.status,
      notes: e.notes,
    }));
  },
};

export const expenseSummaryByHead: ReportDefinition = {
  id: "expense_summary_by_head",
  name: "Expense Summary by Head",
  description: "Totals per expense head and representative, with claim counts.",
  category: "expenses",
  keywords: ["expense summary", "head", "category", "consolidated expense"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories", "status"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  columns: [
    { key: "rep", header: "Representative", width: 24 },
    { key: "head", header: "Head", width: 18 },
    { key: "claims", header: "Claims", type: "number", width: 10 },
    { key: "allowance", header: "Allowance", type: "money", width: 14 },
    { key: "manual", header: "Manual Claim", type: "money", width: 14 },
    { key: "total", header: "Total", type: "money", width: 14 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.ExpenseWhereInput = {
      date: { gte: ctx.filters.from, lt: ctx.filters.to },
      ...(ctx.filters.status ? { status: ctx.filters.status as ExpenseStatus } : {}),
    };

    const expenses = await prisma.expense.findMany({
      where: ctx.where(filter),
      select: {
        category: true,
        amount: true,
        isAllowance: true,
        rep: { select: { id: true, name: true } },
      },
    });

    type Bucket = {
      rep: string;
      head: string;
      claims: number;
      allowance: number;
      manual: number;
    }
    const buckets = new Map<string, Bucket>();

    for (const e of expenses) {
      const repName = e.rep?.name ?? "—";
      const h = head(e.category);
      const key = `${e.rep?.id ?? "?"}|${h}`;
      const bucket =
        buckets.get(key) ?? { rep: repName, head: h, claims: 0, allowance: 0, manual: 0 };

      const value = money(e.amount) ?? 0;
      bucket.claims += 1;
      if (e.isAllowance) bucket.allowance += value;
      else bucket.manual += value;
      buckets.set(key, bucket);
    }

    return [...buckets.values()]
      .map((b) => ({ ...b, total: b.allowance + b.manual }))
      .sort((a, b) => a.rep.localeCompare(b.rep) || a.head.localeCompare(b.head));
  },
};

export const expenseApprovalStatus: ReportDefinition = {
  id: "expense_approval_status",
  name: "Expense Approval Status",
  description: "Pending, approved and rejected claim value per representative.",
  category: "expenses",
  keywords: ["pending expense", "approval", "outstanding claim", "exception"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  columns: [
    { key: "rep", header: "Representative", width: 24 },
    { key: "pendingCount", header: "Pending", type: "number", width: 10 },
    { key: "pendingValue", header: "Pending Value", type: "money", width: 15 },
    { key: "approvedCount", header: "Approved", type: "number", width: 11 },
    { key: "approvedValue", header: "Approved Value", type: "money", width: 15 },
    { key: "rejectedCount", header: "Rejected", type: "number", width: 10 },
    { key: "rejectedValue", header: "Rejected Value", type: "money", width: 15 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    // No `approvedById` or `approvedAt` exists on `Expense`, so this reports
    // *what* the decision was and not who made it or when. Showing an empty
    // approver column would read as a bug rather than a gap in the schema.
    const filter: Prisma.ExpenseWhereInput = {
      date: { gte: ctx.filters.from, lt: ctx.filters.to },
    };

    const expenses = await prisma.expense.findMany({
      where: ctx.where(filter),
      select: { status: true, amount: true, rep: { select: { id: true, name: true } } },
    });

    type Row = {
      rep: string;
      pendingCount: number;
      pendingValue: number;
      approvedCount: number;
      approvedValue: number;
      rejectedCount: number;
      rejectedValue: number;
    }
    const byRep = new Map<string, Row>();

    for (const e of expenses) {
      const id = e.rep?.id ?? "?";
      const row =
        byRep.get(id) ??
        {
          rep: e.rep?.name ?? "—",
          pendingCount: 0,
          pendingValue: 0,
          approvedCount: 0,
          approvedValue: 0,
          rejectedCount: 0,
          rejectedValue: 0,
        };

      const value = money(e.amount) ?? 0;
      if (e.status === "pending") {
        row.pendingCount += 1;
        row.pendingValue += value;
      } else if (e.status === "approved") {
        row.approvedCount += 1;
        row.approvedValue += value;
      } else {
        row.rejectedCount += 1;
        row.rejectedValue += value;
      }
      byRep.set(id, row);
    }

    // Spread into plain objects: a declared interface has no index signature and
    // so is not a `ReportRow`, which the renderer indexes by column key.
    return [...byRep.values()].sort((a, b) => a.rep.localeCompare(b.rep)).map((r) => ({ ...r }));
  },
};

export const expenseBudgetVsActual: ReportDefinition = {
  id: "expense_budget_vs_actual",
  name: "Expense Budget vs Actual",
  description: "Approved spend against each representative's monthly expense budget.",
  category: "expenses",
  keywords: ["budget", "variance", "overspend", "expense budget", "target"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  // Budgets are set per calendar month, so this is a month-grain report only.
  filters: ["month", "reps", "territories"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  columns: [
    { key: "rep", header: "Representative", width: 24 },
    { key: "month", header: "Month", width: 12 },
    { key: "budget", header: "Budget", type: "money", width: 14 },
    { key: "actual", header: "Approved Spend", type: "money", width: 15 },
    { key: "variance", header: "Variance", type: "money", width: 14 },
    { key: "usedPct", header: "Budget Used", type: "percent", width: 13 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    // `RepTarget.month` is a "YYYY-MM" string; derive it from the period so a
    // date-range request still lands on the right budget row.
    const month =
      ctx.filters.month ?? `${ctx.filters.from.getUTCFullYear()}-${String(ctx.filters.from.getUTCMonth() + 1).padStart(2, "0")}`;

    const filter: Prisma.ExpenseWhereInput = {
      date: { gte: ctx.filters.from, lt: ctx.filters.to },
      status: "approved",
    };

    const expenses = await prisma.expense.findMany({
      where: ctx.where(filter),
      select: { amount: true, repId: true, rep: { select: { name: true } } },
    });

    const spendByRep = new Map<string, { name: string; actual: number }>();
    for (const e of expenses) {
      const entry = spendByRep.get(e.repId) ?? { name: e.rep?.name ?? "—", actual: 0 };
      entry.actual += money(e.amount) ?? 0;
      spendByRep.set(e.repId, entry);
    }

    // `RepTarget` carries no relation to `User` — `mrId` is a bare column — so
    // the budgets are fetched separately and joined here.
    // scope-ok: a secondary lookup, keyed by rep ids that came out of the
    // already-scoped query above, so it cannot widen what this report returns.
    const targets = await prisma.repTarget.findMany({
      where: {
        tenantId: ctx.user.tenantId,
        month,
        ...(spendByRep.size ? { mrId: { in: [...spendByRep.keys()] } } : {}),
      },
      select: { mrId: true, expenseBudget: true },
    });
    const budgetByRep = new Map(targets.map((t) => [t.mrId, t.expenseBudget]));

    return [...spendByRep.entries()]
      .map(([repId, entry]) => {
        const budget = budgetByRep.get(repId) ?? 0;
        return {
          rep: entry.name,
          month,
          budget,
          actual: entry.actual,
          variance: budget - entry.actual,
          // Left null rather than shown as 0% or ∞ where no budget was set —
          // "no budget" and "nothing spent against it" are different statements.
          usedPct: budget > 0 ? entry.actual / budget : null,
        };
      })
      .sort((a, b) => a.rep.localeCompare(b.rep));
  },
};

export const allowanceRateCard: ReportDefinition = {
  id: "allowance_rate_card",
  name: "Allowance Rate Card",
  description: "The per-km and daily allowance rates in force, by designation.",
  category: "expenses",
  keywords: ["rate card", "per km", "DA rate", "allowance rate", "policy"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: [],
  audience: ["manager", "admin"],
  // A rate card belongs to the company, not to a rep or a territory — there is
  // no narrower answer, so the tenant clause is the whole of the boundary.
  scopeBy: "tenant",
  columns: [
    { key: "designation", header: "Designation", width: 22 },
    { key: "perKmRate", header: "Rate per Km", type: "money", width: 14 },
    { key: "dailyAllowance", header: "DA per Field Day", type: "money", width: 17 },
    { key: "active", header: "In Force", width: 11 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const rates = await prisma.allowanceRate.findMany({
      where: ctx.where<Prisma.AllowanceRateWhereInput>(),
      select: { designation: true, perKmRate: true, dailyAllowance: true, isActive: true },
      orderBy: [{ designation: "asc" }],
    });

    return rates.map((r) => ({
      designation: r.designation,
      perKmRate: money(r.perKmRate),
      dailyAllowance: money(r.dailyAllowance),
      active: r.isActive ? "Yes" : "No",
    }));
  },
};

export const expenseReports: ReportDefinition[] = [
  expenseStatement,
  expenseSummaryByHead,
  expenseApprovalStatus,
  expenseBudgetVsActual,
  allowanceRateCard,
];
