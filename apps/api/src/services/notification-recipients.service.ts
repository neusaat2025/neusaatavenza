import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";

type Db = Prisma.TransactionClient | typeof prisma;

type RecipientRequest = {
  tenantId: string;
  db?: Db;
  subjectUserId?: string | null;
  explicitUserIds?: Array<string | null | undefined>;
  includeSubject?: boolean;
  includeDirectManager?: boolean;
  administrators?: "never" | "fallback" | "always";
};

/**
 * Resolve concrete, active recipients. Manager authority is exactly one
 * reporting edge; subtree visibility never turns into notification ownership.
 */
export async function resolveNotificationRecipients(input: RecipientRequest): Promise<string[]> {
  const db = input.db ?? prisma;
  const requested = new Set((input.explicitUserIds ?? []).filter((id): id is string => Boolean(id)));
  if (input.includeSubject && input.subjectUserId) requested.add(input.subjectUserId);

  if (input.includeDirectManager && input.subjectUserId) {
    const subject = await db.user.findFirst({
      where: { id: input.subjectUserId, tenantId: input.tenantId },
      select: { managerId: true },
    });
    if (subject?.managerId && subject.managerId !== input.subjectUserId) requested.add(subject.managerId);
  }

  let active = requested.size
    ? (await db.user.findMany({
        where: { tenantId: input.tenantId, id: { in: [...requested] }, accountStatus: "ACTIVE" },
        select: { id: true },
      })).map(row => row.id)
    : [];

  const adminMode = input.administrators ?? "never";
  if (adminMode === "always" || (adminMode === "fallback" && active.length === 0)) {
    const admins = await db.user.findMany({
      where: { tenantId: input.tenantId, accountStatus: "ACTIVE", role: { in: ["admin", "super_admin"] } },
      select: { id: true },
    });
    active = [...active, ...admins.map(row => row.id)];
  }
  return [...new Set(active)];
}

/** Recheck a direct-manager notification immediately before push delivery. */
export async function isCurrentDirectManager(tenantId: string, managerId: string, subjectUserId: string): Promise<boolean> {
  const subject = await prisma.user.findFirst({
    where: { id: subjectUserId, tenantId, accountStatus: "ACTIVE", managerId },
    select: { id: true },
  });
  if (!subject) return false;
  return await prisma.user.findFirst({
    where: { id: managerId, tenantId, accountStatus: "ACTIVE" }, select: { id: true },
  }) !== null;
}
