/** User-facing label; persisted/wire values intentionally remain unchanged. */
export function workTypeLabel(value: string | null | undefined): string {
  if (!value) return "Workday";
  if (value === "office") return "Admin Activity";
  return value.charAt(0).toUpperCase() + value.slice(1);
}
