/**
 * Shared by the bulk uploads (clients, sample transfers): the territory list,
 * matching typed names to it, and the narrowing Excel dropdown.
 *
 * Kept apart from `client-import.service.ts`, which sits in an import cycle
 * with the client routes; importing these from there broke module loading
 * whenever the samples routes happened to load first.
 */
import type ExcelJS from "exceljs";
import type { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;

export type ImportRow = { row: number; values: Record<string, string> };
export type RowResult = {
  row: number;
  status: "ready" | "error" | "duplicate";
  name: string;
  errors: Array<{ column: string; message: string }>;
  duplicateOf?: { code: string | null; name: string };
};

/**
 * The territory names admins pick from. A name shared by two territories gets
 * its city appended, so every label in the dropdown resolves to exactly one.
 */
export async function territoryChoices(db: Tx, tenantId: string) {
  const rows = await db.territory.findMany({
    // scope-ok: tenant's own territory master, for an admin-only template.
    where: { tenantId },
    select: { id: true, name: true, city: true },
    orderBy: { name: "asc" },
  });
  const counts = new Map<string, number>();
  for (const t of rows) counts.set(t.name.trim().toLowerCase(), (counts.get(t.name.trim().toLowerCase()) ?? 0) + 1);
  return rows.map((t) => ({
    id: t.id,
    name: t.name,
    label: (counts.get(t.name.trim().toLowerCase()) ?? 0) > 1 ? `${t.name} (${t.city ?? "—"})` : t.name,
  }));
}

/**
 * Match what was typed in a dropdown column to one option.
 *
 * Excel's dropdown only searches as you type in Microsoft 365 and Excel for the
 * web; in Excel 2016–2021 you can only scroll. So the template accepts typed
 * text (warning, not stop) and the upload resolves it: the exact label or name
 * first, then — if exactly one option contains what was typed — that one.
 * Anything ambiguous is reported with the candidates, never guessed.
 */
export function matchChoice<T extends { id: string; name: string; label: string }>(text: string, options: T[]) {
  const typed = text.trim().toLowerCase();
  const unique = (list: T[]) => [...new Map(list.map((o) => [o.id, o])).values()];
  const exact = unique(options.filter((o) => o.label.toLowerCase() === typed || o.name.toLowerCase() === typed));
  if (exact.length === 1) return { match: exact[0]!, candidates: exact };
  if (exact.length > 1) return { match: undefined, candidates: exact };
  const partial = unique(options.filter((o) => o.label.toLowerCase().includes(typed)));
  return { match: partial.length === 1 ? partial[0]! : undefined, candidates: partial };
}

/** "… is not in the list" or "… matches several: A, B, C — pick one". */
export function choiceProblem(text: string, candidates: Array<{ label: string }>, what: string) {
  if (!candidates.length) return `"${text}" is not in the ${what} list`;
  const shown = candidates.slice(0, 4).map((c) => c.label).join(", ");
  return `"${text}" matches more than one ${what}: ${shown}${candidates.length > 4 ? ", …" : ""} — type more of the name or pick it from the list`;
}

/**
 * Sorted A–Z, ignoring case, so every name starting with the same letters sits
 * together — the narrowing dropdown below depends on it.
 */
export function sortedLabels(labels: string[]) {
  return [...labels].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0));
}

/**
 * A dropdown that narrows to what was typed, in every Excel version: type the
 * first letters, press Enter, open the arrow, and only the names starting with
 * them are listed. An empty cell (or letters that match nothing) lists all.
 * `listName` is a defined name over a sorted list; `anchor` is the cell above it.
 */
export function narrowingList(listName: string, anchor: string, cell: string, title: string): ExcelJS.DataValidation {
  const typed = `${cell}&"*"`;
  return {
    type: "list", allowBlank: true,
    formulae: [`IF(COUNTIF(${listName},${typed})=0,${listName},OFFSET(${anchor},MATCH(${typed},${listName},0),0,COUNTIF(${listName},${typed}),1))`],
    showInputMessage: true, promptTitle: title,
    prompt: "Type the first letters, press Enter, then open the arrow: only matching names are listed.",
    // No error alert: partly typed text must be allowed to stay in the cell
    // so the list can narrow; the upload matches whatever is left.
    showErrorMessage: false,
  };
}

/** The name alone, so typing it matches; the ID is added only when two share a name. */
export function labelledChoices<T extends { id: string; name: string }>(items: T[]) {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item.name.trim().toLowerCase(), (counts.get(item.name.trim().toLowerCase()) ?? 0) + 1);
  return items.map((item) => ({ ...item, label: (counts.get(item.name.trim().toLowerCase()) ?? 0) > 1 ? `${item.name} [ID: ${item.id}]` : item.name }));
}

/** An `[ID: …]` suffix, as the dropdown writes it for names that repeat. */
export function idFromLabel(text: string): string | undefined {
  return /\[ID:\s*([^\]]+)\]\s*$/.exec(text)?.[1]?.trim();
}
