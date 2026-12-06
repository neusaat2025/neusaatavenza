// Expense allowance rate cards — per-tenant, keyed by designation/role.
// Used to auto-calculate travel allowance (per-km) + daily allowance (DA) so
// reps don't hand-enter amounts. See AllowanceRate model.
import { prisma } from "../db.js";

export interface AllowanceComputation {
  designation: string;
  perKmRate: number;
  dailyAllowance: number;
  distanceKm: number;
  travelAmount: number;
  amount: number;
}

/** Look up the active rate card for a designation (case-insensitive). */
export async function getAllowanceRate(tenantId: string, designation: string) {
  const rate = await prisma.allowanceRate.findFirst({
    where: { tenantId, isActive: true, designation: { equals: designation, mode: "insensitive" } },
  });
  return rate;
}

/**
 * Compute the allowance for a field day.
 * amount = perKmRate * distanceKm + dailyAllowance.
 * Returns null when no rate card exists for the designation.
 */
export async function computeAllowance(
  tenantId: string,
  designation: string,
  distanceKm: number,
  includeDailyAllowance = true,
): Promise<AllowanceComputation | null> {
  const rate = await getAllowanceRate(tenantId, designation);
  if (!rate) return null;
  const perKmRate = Number(rate.perKmRate);
  const dailyAllowance = includeDailyAllowance ? Number(rate.dailyAllowance) : 0;
  const travelAmount = Math.round(perKmRate * distanceKm * 100) / 100;
  const amount = Math.round((travelAmount + dailyAllowance) * 100) / 100;
  return { designation, perKmRate, dailyAllowance, distanceKm, travelAmount, amount };
}
