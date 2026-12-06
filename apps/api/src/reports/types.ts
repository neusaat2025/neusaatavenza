import type { AuthContext } from "../lib/access-control.js";
import type { ReportScope, ScopeBy, ScopeColumns } from "./scope.js";

/**
 * A report is a declaration, not code in three places.
 *
 * Before this, adding one report meant editing `routes/reports.ts` (the wire
 * enum), `apps/web/app/(app)/reports/page.tsx` (the card list) and
 * `apps/mobile/lib/core/api/reports_api.dart` (the Dart enum) — three files in
 * three languages, which is why the catalogue stalled at five and why the API
 * ended up holding two divergent lists of its own.
 *
 * Everything a client needs to render a report — its name, category, search
 * keywords, which filter controls it takes, which formats it offers, who may run
 * it — lives on the definition and is served from `GET /reports/catalogue`. The
 * clients render whatever they are given. That endpoint is the shared contract,
 * which is also why this needs no `packages/shared` (there isn't one: the
 * workspace globs only `apps/*`, whatever CLAUDE.md says).
 */

export type ReportFormat = "xlsx" | "pdf" | "csv";

/** Who may run a report at all. Row-level visibility is [ReportScope]. */
export type Audience = "mr" | "manager" | "admin";

/**
 * A filter control a report needs. Both UIs render these generically, so a
 * report never ships its own filter code.
 *
 * `month` leads and `dateRange` is secondary: Indian pharma runs on monthly
 * cycles, and a report offering only a free date range makes the common case the
 * awkward one.
 */
export type FilterKind =
  | "month"
  | "dateRange"
  | "financialYear"
  | "reps"
  | "territories"
  | "orgUnits"
  | "products"
  | "batches"
  | "movementTypes"
  | "locations"
  | "exceptionState"
  | "doctors"
  | "chemists"
  | "stockists"
  | "doctorClass"
  | "speciality"
  | "status"
  | "workType"
  | "callType"
  | "employeeStatus";

export type ColumnType = "text" | "number" | "money" | "date" | "datetime" | "percent";

export interface ReportColumn {
  /** Key on the row object. */
  key: string;
  header: string;
  type?: ColumnType;
  /** Excel column width; the PDF renderer uses it as a relative weight. */
  width?: number;
}

export type ReportRow = Record<string, unknown>;

/** What the caller asked for, already validated and normalised. */
export interface ReportFilters {
  /** Always present. Derived from `month` when the caller sent one. */
  from: Date;
  /** Exclusive upper bound, so a report never has to reason about end-of-day. */
  to: Date;
  /** `YYYY-MM`, when the caller filtered by month rather than a range. */
  month?: string;
  repIds?: string[];
  territoryIds?: string[];
  productIds?: string[];
  batchIds?: string[];
  movementTypes?: string[];
  locationTypes?: string[];
  exceptionState?: string;
  doctorIds?: string[];
  status?: string;
  doctorClass?: string;
  workType?: string;
}

/**
 * Everything a report body is given.
 *
 * Note what is *not* here: a raw `tenantId` to remember to filter on. Use
 * [ReportContext.where], which folds in the tenant and the caller's scope
 * automatically — the two things a hand-written report reliably forgets.
 */
export interface ReportContext {
  user: AuthContext;
  scope: ReportScope;
  filters: ReportFilters;

  /**
   * The `where` for this report's main query.
   *
   * Merges the tenant, the caller's row scope, and whatever the report adds.
   * Always start from this rather than building a bare object.
   *
   * Generic in the caller's own filter type on purpose. Returning
   * `Record<string, unknown>` would silently switch **off** Prisma's checking of
   * the whole clause — a mistyped field name would compile and then fail at
   * query time — so the caller's type is passed straight through. Declare the
   * filter against the model to get that checking:
   *
   * ```ts
   * const filter: Prisma.VisitWhereInput = {
   *   scheduledAt: { gte: ctx.filters.from, lt: ctx.filters.to },
   * };
   * await prisma.visit.findMany({ where: ctx.where(filter) });
   * ```
   *
   * The `tenantId` and `AND` keys added at runtime are valid on every model this
   * is used with, so the returned object remains a legal `WhereInput`.
   *
   * The registry test asserts every report body calls it, because the failure
   * mode of not calling it is silent and serves other people's data.
   */
  where<W extends object>(extra?: W): W;

  /**
   * The same merge for a model whose scope columns sit behind a relation, e.g.
   * counting visits by `visit: { repId: ... }`. Returns just the scope fragment,
   * without the tenant, for nesting.
   */
  scopeFragment(columns?: ScopeColumns): Record<string, unknown>;
}

export interface ReportDefinition {
  /** Stable wire id. Changing one breaks saved links and the audit trail. */
  id: string;
  /** The name an Indian field manager would search for — "TP vs DCR", not "Adherence". */
  name: string;
  description: string;
  category: ReportCategory;
  /**
   * Extra search terms: abbreviations, older names, the words people actually
   * type. "POB", "RCPA", "TA DA", "call average", "DCA".
   */
  keywords: string[];

  formats: ReportFormat[];
  defaultFormat: ReportFormat;
  filters: FilterKind[];

  audience: Audience[];
  /** Standard catalogue, warehouse catalogue, or both. Defaults to standard. */
  workspace?: "standard" | "warehouse" | "both";
  /** Report-specific status choices rendered by both clients. */
  statusOptions?: Array<{ value: string; label: string }>;
  /** An MR running this sees only their own rows. Required for anything in the MR catalogue. */
  selfScoped?: boolean;

  /** How rows are keyed, and therefore how scope narrows them. */
  scopeBy: ScopeBy;
  /** Where the model names those columns differently, e.g. `mrId`. */
  scopeColumns?: ScopeColumns;

  /**
   * A relation to nest the scope clause under, where the scope columns are not
   * on the queried model.
   *
   * `Sample` is the case that needs it: it has no `repId`, because the rep is a
   * property of the visit the sample was handed over on. `scopePath: "visit"`
   * produces `{ visit: { repId: { in: [...] } } }`.
   *
   * Preferred over scoping `Sample.territoryId` directly, which looks simpler
   * and is wrong: that column is nullable and was never backfilled, so rows
   * predating territory stock would silently vanish from the report.
   */
  scopePath?: string;

  /** Route to the queue rather than streaming. Anything unbounded by a rep or a month. */
  heavy?: boolean;

  columns: ReportColumn[];
  run(ctx: ReportContext): Promise<ReportRow[]>;
}

export const REPORT_CATEGORIES = [
  "activity",
  "tour_plan",
  "coverage",
  "field_force",
  "samples",
  "sales",
  "market",
  "expenses",
  "compliance",
  "masters",
  "engagement",
  "warehouse",
] as const;

export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

/** Display names for the category tabs/chips, served with the catalogue. */
export const CATEGORY_LABELS: Record<ReportCategory, string> = {
  activity: "Daily Activity & Calls",
  tour_plan: "Tour Plan",
  coverage: "Coverage & Frequency",
  field_force: "Field Force & Attendance",
  samples: "Samples & Inputs",
  sales: "Sales",
  market: "Market Intelligence",
  expenses: "Expenses",
  compliance: "Compliance & Integrity",
  masters: "Master Data",
  engagement: "Campaigns, CME & Learning",
  warehouse: "Warehouse Operations",
};

/** What `GET /reports/catalogue` returns per report — the definition minus `run`. */
export interface CatalogueEntry {
  id: string;
  name: string;
  description: string;
  category: ReportCategory;
  categoryLabel: string;
  keywords: string[];
  formats: ReportFormat[];
  defaultFormat: ReportFormat;
  filters: FilterKind[];
  heavy: boolean;
  workspace: "standard" | "warehouse" | "both";
  statusOptions: Array<{ value: string; label: string }>;
}

export function toCatalogueEntry(d: ReportDefinition): CatalogueEntry {
  return {
    id: d.id,
    name: d.name,
    description: d.description,
    category: d.category,
    categoryLabel: CATEGORY_LABELS[d.category],
    keywords: d.keywords,
    formats: d.formats,
    defaultFormat: d.defaultFormat,
    filters: d.filters,
    heavy: d.heavy ?? false,
    workspace: d.workspace ?? "standard",
    statusOptions: d.statusOptions ?? [],
  };
}
