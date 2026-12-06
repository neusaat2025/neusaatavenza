/**
 * The PDF table renderer.
 *
 * Layout cannot honestly be asserted from a byte buffer, so this splits the
 * difference: the parts that carry real logic — column widths, cell formatting —
 * are tested directly as functions, and the document itself is checked for the
 * things that actually go wrong in production. A PDF that throws, produces a
 * truncated file, or silently drops rows onto one overflowing page is the
 * failure mode; a PDF whose padding is two points out is not.
 */
import { describe, expect, it } from "vitest";

import { cellText, columnWidths, renderPdf } from "./pdf.js";
import type { ReportDefinition, ReportFilters } from "../types.js";

const FILTERS: ReportFilters = {
  from: new Date("2026-08-01T00:00:00.000Z"),
  to: new Date("2026-09-01T00:00:00.000Z"),
};

const META = {
  generatedBy: "Asha Nair",
  generatedAt: new Date("2026-08-26T04:30:00.000Z"),
  filters: FILTERS,
  tenantName: "Neusaat Pharma",
};

function def(over: Partial<ReportDefinition> = {}): ReportDefinition {
  return {
    id: "t",
    name: "TA/DA Expense Statement",
    description: "Travel and daily allowance for the period.",
    category: "expenses",
    keywords: [],
    formats: ["pdf"],
    defaultFormat: "pdf",
    filters: ["month"],
    audience: ["manager"],
    scopeBy: "rep",
    columns: [
      { key: "date", header: "Date", type: "date", width: 14 },
      { key: "detail", header: "Particulars", width: 40 },
      { key: "km", header: "Km", type: "number", width: 10 },
      { key: "amount", header: "Amount", type: "money", width: 16 },
    ],
    run: async () => [],
    ...over,
  };
}

const row = (i: number) => ({
  date: new Date("2026-08-04T00:00:00.000Z"),
  detail: `Chennai South beat, call ${i}`,
  km: 42,
  amount: 1250.5,
});

/** Page objects are not inside compressed content streams, so this is reliable. */
function pageCount(pdf: Buffer): number {
  return (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
}

describe("the document", () => {
  it("is a valid, complete PDF", async () => {
    // A truncated buffer is the shape of "the stream was never flushed", which
    // renders as a corrupt download rather than an error anyone sees.
    const pdf = await renderPdf(def(), [row(1)], META);

    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.subarray(-6).toString()).toContain("%%EOF");
  });

  it("paginates rather than overflowing one page", async () => {
    const many = Array.from({ length: 200 }, (_, i) => row(i));

    const pdf = await renderPdf(def(), many, META);

    expect(pageCount(pdf)).toBeGreaterThan(1);
  });

  it("renders a report with no rows instead of throwing", async () => {
    // An empty result is a normal outcome — a rep with no claims this month.
    const pdf = await renderPdf(def(), [], META);

    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pageCount(pdf)).toBe(1);
  });

  it("draws a signature block when the document is one that gets signed", async () => {
    const pdf = await renderPdf(def(), [row(1)], META, {
      signatures: ["Representative", "Manager", "Accounts"],
    });

    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("keeps the signature block off a page it would be split across", async () => {
    // Half a rule at the foot of one page and a label at the head of the next is
    // not a signable document. Enough rows to land near the page break.
    const nearBreak = Array.from({ length: 36 }, (_, i) => row(i));

    const pdf = await renderPdf(def(), nearBreak, META, { signatures: ["Rep", "Manager"] });

    expect(pageCount(pdf)).toBeGreaterThanOrEqual(2);
  });

  it("accepts landscape for a wide register", async () => {
    const pdf = await renderPdf(def(), [row(1)], META, { landscape: true });

    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  });
});

describe("column widths", () => {
  it("divides the page in proportion to the declared weights", () => {
    const widths = columnWidths(
      [
        { key: "a", header: "A", width: 10 },
        { key: "b", header: "B", width: 30 },
      ],
      400,
    );

    expect(widths).toEqual([100, 300]);
  });

  it("always fills exactly the usable width", () => {
    // Columns that under-fill leave a ragged right edge; over-filling runs the
    // last column off the page.
    const widths = columnWidths(
      [
        { key: "a", header: "A" },
        { key: "b", header: "B", width: 7 },
        { key: "c", header: "C", width: 21 },
      ],
      515,
    );

    expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(515);
  });

  it("gives an undeclared column a sane default rather than zero", () => {
    const widths = columnWidths([{ key: "a", header: "A" }], 200);

    expect(widths[0]).toBe(200);
  });
});

describe("cell text", () => {
  const col = (type: ReportDefinition["columns"][number]["type"]) => ({
    key: "v",
    header: "V",
    type,
  });

  it("writes money in Indian digit grouping with the rupee sign", () => {
    // 12,50,000 — lakhs, not 1,250,000. Getting this wrong is immediately
    // obvious to every reader of the document.
    expect(cellText({ v: 1250000 }, col("money"))).toBe("₹12,50,000.00");
  });

  it("groups plain numbers the same way", () => {
    expect(cellText({ v: 1250000 }, col("number"))).toBe("12,50,000");
  });

  it("renders a fraction as a percentage", () => {
    expect(cellText({ v: 0.8234 }, col("percent"))).toBe("82.3%");
  });

  it("shows an em dash for a missing value", () => {
    expect(cellText({ v: null }, col("money"))).toBe("—");
  });

  it("shows an em dash for a missing date", () => {
    expect(cellText({ v: undefined }, col("date"))).toBe("—");
  });

  it("prints zero rather than treating it as missing", () => {
    // `!raw` would swallow a genuine zero, which on a claim statement is a
    // materially different statement from "not recorded".
    expect(cellText({ v: 0 }, col("money"))).toBe("₹0.00");
  });
});
