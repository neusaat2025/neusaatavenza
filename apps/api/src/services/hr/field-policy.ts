import type { Prisma } from "@prisma/client";
import { prisma } from "../../db.js";
import { isFeatureEnabled } from "../entitlements/entitlements.service.js";

/** Small on purpose: the workday calculation uses it too. */

type Db = Prisma.TransactionClient | typeof prisma;

export const FIELD_FEATURE = "hrms.attendance.field";

/** Whether the company turns field days on this date into attendance here. */
export async function fieldAttendanceOn(db: Db, tenantId: string, workDate: Date): Promise<boolean> {
  const settings = await db.hrSettings.findUnique({ where: { tenantId }, select: { fieldAttendanceFrom: true } });
  return !!settings?.fieldAttendanceFrom && settings.fieldAttendanceFrom <= workDate && isFeatureEnabled(tenantId, FIELD_FEATURE);
}

/** Linked to a separate HRMS on that date. Its days go there, never to both. */
export async function usesExternalHrms(db: Db, tenantId: string, userId: string, workDate: Date): Promise<boolean> {
  return !!(await db.hrmsPayrollEnrollment.findFirst({
    where: { tenantId, repId: userId, effectiveFrom: { lte: workDate }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: workDate } }] },
    select: { id: true },
  }));
}

/** Used when something else about the day changed. The worker checks it again within minutes. */
export const RECHECK = new Date(0);

/**
 * Call this before changing the day's attendance. The check locks these rows
 * first as well, so a change made during a check is never missed, and the two
 * cannot block each other.
 */
export function recheckFieldDay(tx: Prisma.TransactionClient, tenantId: string, userId: string, date: Date) {
  return tx.hrFieldDay.updateMany({ where: { tenantId, userId, date }, data: { calculatedAt: RECHECK } });
}
