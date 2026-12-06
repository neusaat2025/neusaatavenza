/**
 * Monthly estimate for invoicing. Pure, so the platform console and any export
 * agree to the paisa. All money is in rupees, excluding GST unless named.
 */
export const GST_RATE = 0.18;

export interface BillingInput {
  /** Active users in the tenant today. */
  activeUsers: number;
  /** Of those, how many hold warehouse custody (candidates for the free seats). */
  warehouseUsers: number;
  minBillableUsers: number;
  freeWarehouseUsers: number;
  /** Tenant rate override, else the plan's list price. */
  rate: number;
}

export interface BillingEstimate {
  activeUsers: number;
  freeUsers: number;
  usedBillable: number;
  /** What the customer is invoiced for: the larger of used and the minimum. */
  billableUsers: number;
  atMinimum: boolean;
  rate: number;
  subtotal: number;
  gst: number;
  total: number;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function estimateMonthly(input: BillingInput): BillingEstimate {
  const freeUsers = Math.max(0, Math.min(input.warehouseUsers, input.freeWarehouseUsers, input.activeUsers));
  const usedBillable = Math.max(0, input.activeUsers - freeUsers);
  const billableUsers = Math.max(usedBillable, Math.max(0, input.minBillableUsers));
  const subtotal = round2(billableUsers * input.rate);
  const gst = round2(subtotal * GST_RATE);
  return {
    activeUsers: input.activeUsers,
    freeUsers,
    usedBillable,
    billableUsers,
    atMinimum: usedBillable < input.minBillableUsers,
    rate: input.rate,
    subtotal,
    gst,
    total: round2(subtotal + gst),
  };
}
