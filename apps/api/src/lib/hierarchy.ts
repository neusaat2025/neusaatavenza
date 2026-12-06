/**
 * The reporting line, and the two different questions asked of it.
 *
 * **Visibility** is "whose work may I look at" and reaches the whole sub-tree: a
 * zonal head reviewing their region needs to see the reps three levels down, or
 * every list and report they open is empty.
 *
 * **Authority** is "whose work may I act on" and reaches exactly one level. An
 * approval sits with the immediate manager until they decide it, or decide to
 * pass it up. Nobody skips a level by accident.
 *
 * Conflating those two is what the previous code did, and it went wrong in both
 * directions at once. `visibleRepIds` walked one level and additionally filtered
 * to `role: "mr"`, so a manager-of-managers saw **nobody** — their direct reports
 * were all managers and were excluded, taking every rep beneath them along. And
 * five routes hand-rolled their own copy of that query with different rules
 * about self-inclusion, which is how the same person could appear in one screen
 * and not another.
 *
 * The graph comes from HRMS and is treated as untrusted. HRMS guards cycles only
 * in application code on its update path, that guard's recursive query filters to
 * active employees — so a cycle routed through an inactive one is invisible to it
 * — and it uses `UNION ALL`, which would not terminate on a real cycle. Every
 * walk here is guarded.
 */

import { prisma } from "../db.js";
import type { Prisma } from "@prisma/client";

/**
 * Everyone reporting directly to this user, whatever their role.
 *
 * The absence of a role filter is the point. Filtering to `role: "mr"` — as the
 * old `visibleRepIds` did — silently drops a junior manager, and with them
 * everyone beneath. `reports/scope.ts:161-162` already documented avoiding the
 * shared helper for exactly this reason rather than fixing it.
 */
export async function directReportIds(tenantId: string, userId: string): Promise<string[]> {
  const reports = await prisma.user.findMany({
    where: { tenantId, managerId: userId },
    select: { id: true },
  });
  return reports.map((r) => r.id);
}

/**
 * Everyone at or beneath this user in the reporting line.
 *
 * Breadth-first, one query per level rather than one per person, and guarded by
 * a `seen` set so a cycle terminates instead of hanging. `maxDepth` is a second
 * belt: an org deeper than this is a data error, and the walk should stop rather
 * than grind.
 */
export async function subtreeUserIds(
  tenantId: string,
  userId: string,
  options: { includeSelf?: boolean; maxDepth?: number; db?: Prisma.TransactionClient } = {},
): Promise<string[]> {
  const includeSelf = options.includeSelf ?? true;
  const maxDepth = options.maxDepth ?? 12;

  const seen = new Set<string>([userId]);
  let frontier = [userId];
  let depth = 0;

  while (frontier.length > 0 && depth < maxDepth) {
    const next = await (options.db ?? prisma).user.findMany({
      where: { tenantId, managerId: { in: frontier } },
      select: { id: true },
    });

    frontier = [];
    for (const row of next) {
      // Already seen means either a diamond or a cycle. Both are handled the
      // same way: count the person once and do not walk them again.
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      frontier.push(row.id);
    }
    depth += 1;
  }

  if (!includeSelf) seen.delete(userId);
  return [...seen];
}

/**
 * The one person who may act on this user's submissions.
 *
 * Their immediate manager, and nobody else. An approval reaching two people at
 * once is an approval nobody owns.
 *
 * Null means the top of the chain — for whom there is nobody to escalate to, and
 * a caller should say so rather than silently dropping the request.
 */
export async function approverFor(tenantId: string, userId: string): Promise<string | null> {
  const user = await prisma.user.findFirst({
    where: { id: userId, tenantId },
    select: { managerId: true },
  });
  return user?.managerId ?? null;
}

/**
 * The chain above this user, nearest first.
 *
 * Used for manual escalation — an approval moves exactly one step along it each
 * time somebody pushes it up — and to replace the alert fallbacks that currently
 * broadcast to every manager in the tenant when they cannot resolve a recipient.
 *
 * Guarded and depth-capped for the same reason as the sub-tree walk.
 */
export async function escalationChain(
  tenantId: string,
  userId: string,
  options: { maxDepth?: number } = {},
): Promise<string[]> {
  const maxDepth = options.maxDepth ?? 12;
  const chain: string[] = [];
  const seen = new Set<string>([userId]);

  let cursor = await approverFor(tenantId, userId);
  while (cursor && chain.length < maxDepth) {
    if (seen.has(cursor)) break;
    seen.add(cursor);
    chain.push(cursor);
    cursor = await approverFor(tenantId, cursor);
  }
  return chain;
}

/**
 * Whether `actorId` is the person who may act on `subjectId`'s work.
 *
 * The authority test, and deliberately not the visibility one: a manager two
 * levels up can *see* the item and still not be the one to decide it. They get
 * it when the person below them escalates.
 */
export async function isDirectApprover(
  tenantId: string,
  actorId: string,
  subjectId: string,
): Promise<boolean> {
  if (actorId === subjectId) return false;
  return (await approverFor(tenantId, subjectId)) === actorId;
}

export type JointWorker = {
  id: string;
  name: string;
  role: string;
  relationship: "ancestor" | "report";
  depth: number;
};

/** Reporting-connected people who may be recorded as joint-working. */
export async function jointWorkers(
  tenantId: string,
  userId: string,
  options: { maxDepth?: number } = {},
): Promise<JointWorker[]> {
  const maxDepth = options.maxDepth ?? 12;
  const results = new Map<string, JointWorker>();
  const seen = new Set<string>([userId]);

  let cursor = await prisma.user.findFirst({
    where: { id: userId, tenantId },
    select: { managerId: true },
  });
  for (let depth = 1; cursor?.managerId && depth <= maxDepth; depth++) {
    if (seen.has(cursor.managerId)) break;
    seen.add(cursor.managerId);
    const manager = await prisma.user.findFirst({
      where: { id: cursor.managerId, tenantId },
      select: { id: true, name: true, role: true, managerId: true, accountStatus: true, hrmsEmployeeId: true, hrmsStatus: true },
    });
    if (!manager) break;
    if (manager.accountStatus === "ACTIVE" && (!manager.hrmsEmployeeId || manager.hrmsStatus === "active")) {
      results.set(manager.id, { id: manager.id, name: manager.name, role: manager.role, relationship: "ancestor", depth });
    }
    cursor = manager;
  }

  let frontier = [userId];
  for (let depth = 1; frontier.length && depth <= maxDepth; depth++) {
    const rows = await prisma.user.findMany({
      where: {
        tenantId,
        managerId: { in: frontier },
        accountStatus: "ACTIVE",
        OR: [{ hrmsEmployeeId: null }, { hrmsStatus: "active" }],
      },
      select: { id: true, name: true, role: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    frontier = [];
    for (const row of rows) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      frontier.push(row.id);
      results.set(row.id, { ...row, relationship: "report", depth });
    }
  }

  return [...results.values()].sort((a, b) =>
    (a.relationship === b.relationship ? 0 : a.relationship === "ancestor" ? -1 : 1)
      || a.depth - b.depth || a.name.localeCompare(b.name));
}

export async function canJointWork(tenantId: string, userId: string, candidateId: string): Promise<boolean> {
  return (await jointWorkers(tenantId, userId)).some((row) => row.id === candidateId);
}
