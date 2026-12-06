/**
 * A record of what the HRMS integration did, kept so yesterday's failure is
 * still answerable today.
 *
 * A rejected configuration import used to leave nothing behind: the audit row
 * is written only after every validation passes, and the route had no catch, so
 * "I pressed Import and nothing changed" was unanswerable. Incidents cover a
 * source that threw; this covers the runs themselves.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../db.js';

export type EventKind = 'configuration_import' | 'sync_now' | 'daily_run' | 'delivery';
export type EventStatus = 'success' | 'partial' | 'failed';

/** Events older than this are trimmed by the daily run. */
export const EVENT_RETENTION_DAYS = 90;

/**
 * Never throws: an integration run must not fail because its own history could
 * not be written, and a swallowed write is better than a lost delivery.
 */
export async function recordPayrollEvent(input: {
  tenantId: string; connectionId?: string | null; kind: EventKind; status: EventStatus;
  message: string; detail?: Prisma.InputJsonValue; actorId?: string | null;
}) {
  try {
    await prisma.payrollIntegrationEvent.create({ data: {
      tenantId: input.tenantId, connectionId: input.connectionId ?? null, kind: input.kind,
      status: input.status, message: input.message.slice(0, 500),
      ...(input.detail === undefined ? {} : { detail: input.detail }),
      actorId: input.actorId ?? null,
    } });
  } catch {
    // Diagnostics must never break the thing they describe.
  }
}

/**
 * True while the table is still pending its migration.
 *
 * Diagnostics are what an administrator reaches for when the integration is
 * already misbehaving, so they must degrade rather than fail: an unguarded read
 * took the whole Connection health card down with a 500 on a server whose
 * migration had not been applied yet.
 */
function missingTable(error: unknown) {
  const code = (error as { code?: string })?.code;
  return code === 'P2021' || code === '42P01';
}

export async function trimPayrollEvents(tenantId: string, now = new Date()) {
  try {
    const { count } = await prisma.payrollIntegrationEvent.deleteMany({
      where: { tenantId, createdAt: { lt: new Date(+now - EVENT_RETENTION_DAYS * 86400000) } },
    });
    return count;
  } catch (error) {
    if (!missingTable(error)) throw error;
    return 0;
  }
}

/** The newest run of a kind, for "the last import failed on …". */
export async function lastPayrollEvent(tenantId: string, kind: EventKind, status?: EventStatus) {
  try {
    return await prisma.payrollIntegrationEvent.findFirst({
      where: { tenantId, kind, ...(status ? { status } : {}) },
      orderBy: { createdAt: 'desc' },
      select: { status: true, message: true, createdAt: true },
    });
  } catch (error) {
    if (!missingTable(error)) throw error;
    return null;
  }
}

export async function listPayrollEvents(tenantId: string, filter: { kind?: string; status?: string; page?: number }) {
  const page = Math.max(1, filter.page ?? 1);
  const where = { tenantId, ...(filter.kind ? { kind: filter.kind } : {}), ...(filter.status ? { status: filter.status } : {}) };
  try {
    const [items, total] = await Promise.all([
      prisma.payrollIntegrationEvent.findMany({ where, orderBy: { createdAt: 'desc' }, take: 50, skip: (page - 1) * 50 }),
      prisma.payrollIntegrationEvent.count({ where }),
    ]);
    return { items, total, pending: false };
  } catch (error) {
    if (!missingTable(error)) throw error;
    return { items: [], total: 0, pending: true };
  }
}
