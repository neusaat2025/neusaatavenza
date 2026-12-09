import type { TourPlanSampleSelection } from "@/lib/api";

type Line = Pick<TourPlanSampleSelection, "doctorId" | "productId" | "quantity"> & Partial<TourPlanSampleSelection>;

/**
 * Most a rep can plan of one product for one doctor: what is free on the
 * Headquarter shelf plus what this plan already reserves for that doctor
 * (an edit must not count its own reservation against itself).
 */
export function maxPlannable(product: { productId: string; available: number }, current: Line[], doctorId: string): number {
  const held = current.find((row) => row.doctorId === doctorId && row.productId === product.productId)?.quantity ?? 0;
  return Math.max(0, product.available) + held;
}

/** Set one doctor's quantity of one product; zero removes the line. */
export function setPlannedQuantity<T extends Line>(rows: T[], doctorId: string, product: { productId: string; productName?: string }, quantity: number): T[] {
  const qty = Math.max(0, Math.floor(quantity));
  const matches = (row: T) => row.doctorId === doctorId && row.productId === product.productId;
  const existing = rows.find(matches);
  if (qty === 0) return rows.filter((row) => !matches(row));
  // Automatic FEFO: the server picks the batches. Earlier batch choices no
  // longer match a changed quantity, so they are dropped.
  if (existing) return rows.map((row) => matches(row)
    ? { ...row, quantity: qty, allocations: row.quantity === qty ? row.allocations : undefined }
    : row);
  return [...rows, { doctorId, productId: product.productId, ...(product.productName ? { productName: product.productName } : {}), quantity: qty } as T];
}
