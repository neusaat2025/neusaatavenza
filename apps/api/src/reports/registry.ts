import type { AuthContext } from "../lib/access-control.js";
import type { Audience, CatalogueEntry, ReportDefinition } from "./types.js";
import { toCatalogueEntry } from "./types.js";

/**
 * The one place a report is declared.
 *
 * Registration is explicit rather than filesystem-scanned: a mis-named file
 * silently disappearing from the catalogue is a worse failure than an import
 * someone has to remember, and an explicit list is greppable.
 */
const REGISTRY = new Map<string, ReportDefinition>();

export function register(...definitions: ReportDefinition[]): void {
  for (const d of definitions) {
    const existing = REGISTRY.get(d.id);
    if (existing) {
      // Two reports sharing an id means one silently shadows the other, and
      // which one wins depends on import order.
      throw new Error(`Duplicate report id "${d.id}" (${existing.name} vs ${d.name})`);
    }
    REGISTRY.set(d.id, d);
  }
}

/** Only for tests that register fixtures. */
export function resetRegistry(): void {
  REGISTRY.clear();
}

export function allReports(): ReportDefinition[] {
  return [...REGISTRY.values()];
}

export function getReport(id: string): ReportDefinition | undefined {
  return REGISTRY.get(id);
}

/** The audience tier a role belongs to. */
export function audienceFor(role: AuthContext["role"]): Audience {
  if (role === "super_admin" || role === "admin") return "admin";
  if (role === "manager") return "manager";
  return "mr";
}

/**
 * Whether this user may run this report at all.
 *
 * Two independent gates, and both must pass:
 *
 * - the report lists their tier in `audience`;
 * - if they are an MR, the report is `selfScoped`.
 *
 * The second is belt and braces. An MR's [ReportScope] already pins them to
 * their own rows, so a non-`selfScoped` report would not leak — but it would
 * return a near-empty sheet built for a manager's question, which reads as a
 * broken report rather than one that was never meant for them.
 */
export function canRun(user: AuthContext, d: ReportDefinition, workspace: "standard" | "warehouse" = "standard"): boolean {
  const available = d.workspace ?? "standard";
  if (workspace === "warehouse" ? !["warehouse", "both"].includes(available) : !["standard", "both"].includes(available)) return false;
  const tier = audienceFor(user.role);
  if (!d.audience.includes(tier)) return false;
  if (tier === "mr" && !d.selfScoped) return false;
  return true;
}

/**
 * The catalogue this user should see, optionally narrowed by a search term.
 *
 * Filtered by permission *before* search, so an MR never searches into results
 * they cannot open.
 *
 * Search covers name, description and keywords. Keywords carry the field
 * vocabulary — "TP vs DCR", "DCA", "TA DA", "POB" — so the abbreviation a
 * manager actually types finds the report whose formal name spells it out.
 */
export function catalogueFor(user: AuthContext, query?: string, workspace: "standard" | "warehouse" = "standard"): CatalogueEntry[] {
  const entries = allReports()
    .filter((d) => canRun(user, d, workspace))
    .map(toCatalogueEntry);

  const q = query?.trim().toLowerCase();
  const matched = !q
    ? entries
    : entries.filter((e) =>
        [e.name, e.description, ...e.keywords].some((s) => s.toLowerCase().includes(q)),
      );

  return matched.sort(
    (a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name),
  );
}
