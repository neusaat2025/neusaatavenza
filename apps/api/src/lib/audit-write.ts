import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import type { AuditPayload } from "../queues.js";

/**
 * Write one audit row, at most once per `payload.id`.
 *
 * Both the queue worker and the direct fallback use this. When Redis is slow the
 * same record can arrive by both routes, and a retried job can arrive twice.
 * `skipDuplicates` (ON CONFLICT DO NOTHING) makes the second write a no-op in
 * the database, so there is no check-then-insert race.
 *
 * `id` is optional only for jobs queued before ids were assigned up front.
 */
export async function writeAudit(payload: AuditPayload & { id?: string }): Promise<void> {
  await prisma.auditLog.createMany({
    data: [
      {
        ...(payload.id ? { id: payload.id } : {}),
        tenantId: payload.tenantId,
        userId: payload.userId ?? null,
        action: payload.action,
        entityType: payload.entityType,
        entityId: payload.entityId,
        diff: payload.diff ? (payload.diff as Prisma.InputJsonValue) : Prisma.JsonNull,
        ip: payload.ip ?? null,
      },
    ],
    skipDuplicates: true,
  });
}
