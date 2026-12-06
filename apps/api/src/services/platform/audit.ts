import type { Prisma } from "@prisma/client";

type Db = Pick<Prisma.TransactionClient, "platformAuditLog">;

export interface PlatformAuditEntry {
  adminId: string | null;
  tenantId?: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
}

/** Append one row to the platform audit log. Pass the transaction client when inside one. */
export async function recordPlatformAudit(db: Db, e: PlatformAuditEntry): Promise<void> {
  await db.platformAuditLog.create({
    data: {
      adminId: e.adminId,
      tenantId: e.tenantId ?? null,
      action: e.action,
      entity: e.entity,
      entityId: e.entityId ?? null,
      before: (e.before ?? undefined) as Prisma.InputJsonValue | undefined,
      after: (e.after ?? undefined) as Prisma.InputJsonValue | undefined,
      reason: e.reason ?? null,
    },
  });
}
