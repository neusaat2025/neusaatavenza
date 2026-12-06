/** User-facing label; API compatibility keeps the `office` wire value. */
export function workTypeLabel(value: string | null | undefined): string {
  if (!value) return "Workday";
  if (value === "office") return "Admin Activity";
  return value.charAt(0).toUpperCase() + value.slice(1);
}
