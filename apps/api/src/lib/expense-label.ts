const LABELS: Record<string, string> = {
  travel_fares: "Travel tickets & fares",
  meals: "Meals",
  lodging: "Lodging",
  samples: "Samples",
  entertainment: "Entertainment",
  misc: "Other",
};

/** The words shown for an expense category code. */
export function expenseCategoryLabel(code: string): string {
  const key = code.trim().toLowerCase();
  if (LABELS[key]) return LABELS[key]!;
  const words = key.replace(/_/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : "Other";
}

/** "Other claim of ₹350.00 for 6 Dec 2026": how people refer to a claim. */
export function expenseDescription(e: { category?: string | null; amount?: unknown; date?: Date | string | null }): string {
  const label = e.category ? `${expenseCategoryLabel(e.category)} claim` : "expense claim";
  const amount = Number(e.amount);
  const date = e.date ? new Date(e.date) : null;
  const day = date && !Number.isNaN(date.getTime())
    ? date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })
    : null;
  return [label, Number.isFinite(amount) ? `of ₹${amount.toFixed(2)}` : null, day ? `for ${day}` : null]
    .filter(Boolean).join(" ");
}
