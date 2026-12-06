import type { Prisma } from "@prisma/client";

/**
 * Leave that needs somebody's decision: new requests, and approved leave the
 * person has asked to take back. In its own file so that employee records and
 * leave can both use it without importing each other.
 */
export const WAITING_LEAVE: Prisma.HrLeaveRequestWhereInput = {
  OR: [{ status: "pending" }, { status: "approved", revocations: { some: { status: "pending" } } }],
};

/** Waiting items for one manager's direct reports, so a replacement can be told about them. */
export function countWaitingForReports(tx: Prisma.TransactionClient, tenantId: string, managerId: string) {
  return tx.hrLeaveRequest.count({ where: { tenantId, user: { managerId }, ...WAITING_LEAVE } });
}
