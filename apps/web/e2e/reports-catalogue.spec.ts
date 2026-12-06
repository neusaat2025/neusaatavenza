/**
 * The reports page must not know the name of a single report.
 *
 * The catalogue used to be declared three times — a `ReportType` union in
 * `lib/api.ts`, a `REPORTS: ReportDef[]` array in the page, and a `ReportType`
 * enum in the mobile Dart client. Adding one report meant three edits in three
 * languages, and that is the whole reason the section stalled at five reports
 * while the schema grew to ninety tables.
 *
 * `GET /reports/catalogue` is now the contract. This guards the property that
 * makes that worth having: nothing client-side may reintroduce a hardcoded list,
 * because the moment one exists it starts drifting from the server's.
 *
 * Reads files only — no browser and no dev server:
 *   PLAYWRIGHT_NO_SERVER=1 npx playwright test e2e/reports-catalogue.spec.ts
 */
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..");
const PAGE = join(ROOT, "app", "(app)", "reports", "page.tsx");
const FILTERS = join(ROOT, "app", "(app)", "reports", "ReportFilters.tsx");
const API = join(ROOT, "lib", "api.ts");

const read = (path: string) => readFileSync(path, "utf8");

/** Wire ids of reports that exist on the server. None should appear client-side. */
const SERVER_REPORT_IDS = [
  "visit_register",
  "dcr_statement",
  "missed_call_report",
  "sample_accountability",
  "expense_statement",
  "tp_vs_dcr",
  "coverage_analysis",
  "primary_sales_register",
  "rcpa_report",
  "doctor_master",
];

test.describe("the catalogue is server-driven", () => {
  test("the page hardcodes no report id", () => {
    const source = read(PAGE);
    const found = SERVER_REPORT_IDS.filter((id) => source.includes(`"${id}"`));

    expect(
      found,
      `The page names these reports directly: ${found.join(", ")}. Render them from ` +
        "the catalogue instead — a second list drifts from the server's.",
    ).toEqual([]);
  });

  test("the API client declares no report union", () => {
    // `export type ReportType = "visit_summary" | …` was the original of the
    // three copies.
    const source = read(API);

    expect(source).not.toMatch(/export type ReportType\s*=/);
  });

  test("the page fetches the catalogue", () => {
    expect(read(PAGE)).toContain("fetchReportCatalogue");
  });

  test("the client asks the server for the catalogue", () => {
    expect(read(API)).toContain("/reports/catalogue");
  });
});

test.describe("finding a report", () => {
  test("search matches keywords, not only the name", () => {
    // The reason keywords exist: a manager types "TP vs DCR" or "TA DA", not
    // "tour plan adherence". Searching names alone would miss every one of them.
    const source = read(PAGE);

    expect(source).toMatch(/r\.keywords/);
  });

  test("search covers the description too", () => {
    const source = read(PAGE);
    const searchBlock = source.slice(source.indexOf("const visible"), source.indexOf("const grouped"));

    expect(searchBlock).toContain("r.name");
    expect(searchBlock).toContain("r.description");
  });

  test("an empty search result is distinguishable from an empty catalogue", () => {
    // "No reports available" when a query simply matched nothing reads as a
    // broken screen, and hides the fact that clearing the search would fix it.
    const source = read(PAGE);

    expect(source).toContain("No report matches that");
    expect(source).toContain("Clear search");
  });

  test("categories are rendered from the server's list", () => {
    const source = read(PAGE);

    expect(source).toContain("catalogue.data?.categories");
    // No local label table: the server already sends `categoryLabel`.
    expect(source).not.toMatch(/const CATEGORY_LABELS/);
  });
});

test.describe("filters", () => {
  test("are rendered from what each report declares", () => {
    const source = read(FILTERS);

    expect(source).toContain('report.filters.includes("month")');
    expect(source).toContain('report.filters.includes("dateRange")');
  });

  test("lead with month rather than a date range", () => {
    // Indian pharma runs on monthly cycles; the previous screen offered only a
    // free from/to pair, which made the common case the awkward one.
    const source = read(FILTERS);

    expect(source).toMatch(/useState<PeriodMode>\(hasMonth \? "month" : "range"\)/);
  });

  test("refuse a backwards date range", () => {
    const source = read(FILTERS);

    expect(source).toContain("rangeInvalid");
    expect(source).toContain("must be on or before");
  });

  test("offer only the formats the report supports", () => {
    const source = read(FILTERS);

    expect(source).toContain("report.formats.map");
    expect(source).toContain("report.defaultFormat");
  });
});

test.describe("queued reports", () => {
  test("heavy reports are queued rather than streamed", () => {
    const source = read(PAGE);

    expect(source).toContain("report.heavy");
    expect(source).toContain("queueReport");
  });

  test("polling stops once nothing is building", () => {
    // A tab left open on a finished list should not keep hitting the API every
    // few seconds for the rest of the day.
    const source = read(PAGE);

    expect(source).toMatch(/refetchInterval/);
    expect(source).toContain('j.status === "generating"');
  });

  test("a failed job shows its reason rather than a bare failure", () => {
    // "column does not exist" and "the period is too large" need different
    // actions from the person reading it.
    const source = read(PAGE);

    expect(source).toContain("job.error");
  });
});

test.describe("access", () => {
  test("gates on the RBAC matrix, not on a raw role string", () => {
    // The previous page compared `role === "manager" || …` directly, so the
    // permission matrix an admin edited in Access Control had no effect here.
    const source = read(PAGE);

    expect(source).toContain('can("reports", "read")');
    expect(source).not.toMatch(/role === "(manager|admin|super_admin)"/);
  });
});
