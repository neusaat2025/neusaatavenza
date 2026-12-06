import type { Prisma } from "@prisma/client";
import { HrError } from "../employees.service.js";

/**
 * Once payroll is approved, the days it paid for cannot change.
 *
 * Anything that changes a day shares the person's lock and then looks for an
 * approved payslip. Payroll takes the same lock for itself while it reads the
 * days and saves. So a change is either in the payslip or refused, never lost
 * between the two. Take it after `lockEmployee` and `recheckFieldDay`. For many
 * people, go in `inLockOrder`.
 */

type Tx = Prisma.TransactionClient;

export const inLockOrder = (a: string, b: string) => a.localeCompare(b);
const key = (userId: string) => `${userId}:hr-pay`;

/** For payroll itself. */
export const lockPay = (tx: Tx, userId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key(userId)}))`;

/**
 * The approved payslip, or approved wage register entry, that covers any of
 * these days, or null. Shares the lock until the change is saved. The wage
 * register takes the same lock.
 */
export async function approvedPayslip(tx: Tx, tenantId: string, userId: string, from: Date, to: Date = from): Promise<{ month: number; year: number; wages?: true } | null> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${key(userId)}))`;
  const covering = { tenantId, userId, periodStart: { lte: to }, periodEnd: { gte: from } };
  const order = [{ year: "asc" as const }, { month: "asc" as const }];
  const payslip = await tx.hrPayroll.findFirst({ where: { ...covering, status: { in: ["processed", "paid"] } }, select: { month: true, year: true }, orderBy: order });
  if (payslip) return payslip;
  const wages = await tx.hrWageRegister.findFirst({ where: { ...covering, status: { in: ["approved", "paid"] } }, select: { month: true, year: true }, orderBy: order });
  return wages && { ...wages, wages: true };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthName = (p: { month: number; year: number }) => `${MONTHS[p.month - 1]} ${p.year}`;
export const payLockedMessage = (p: { month: number; year: number; wages?: true }) => p.wages
  ? `Wages for ${monthName(p)} are already approved or paid, so this cannot change. An approved wage entry can be reopened first. A paid one cannot.`
  : `Payroll for ${monthName(p)} is already approved, so this cannot change. The payroll approver must reopen that payslip first.`;

export async function assertPayOpen(tx: Tx, tenantId: string, userId: string, from: Date, to: Date = from) {
  const approved = await approvedPayslip(tx, tenantId, userId, from, to);
  if (approved) throw new HrError(409, "PAYROLL_APPROVED", payLockedMessage(approved), { month: approved.month, year: approved.year });
}
