import type { Prisma } from '@prisma/client';

/** Reconcile accepted visits only; never manufacture arrival or attendance evidence. */
export async function reconcileVisitStops(tx: Prisma.TransactionClient, tenantId: string, repId: string, workDate: Date, explicit?: { visitId: string; stopId: string }) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`visit-stops:${tenantId}:${repId}:${workDate.toISOString()}`}))`;
  const end = new Date(workDate.getTime() + 86400000);
  const stops = await tx.fieldDayStop.findMany({ where: { session: { tenantId, mrId: repId, workDate } }, orderBy: { order: 'asc' } });
  if (!stops.length) {
    if (explicit) throw Object.assign(new Error('The selected stop is unavailable for this workday.'), { statusCode: 409 });
    return;
  }
  const visits = await tx.visit.findMany({ where: { tenantId, repId, status: 'completed', scheduledAt: { gte: workDate, lt: end } }, orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }] });
  if (explicit) {
    const visit = visits.find(v => v.id === explicit.visitId);
    const stop = stops.find(s => s.id === explicit.stopId);
    const target = visit && (visit.doctorId ?? visit.chemistId ?? visit.stockistId ?? visit.farmId);
    if (!visit || !stop || stop.entityType !== visit.visitType || stop.entityId !== target || stop.visitId && stop.visitId !== visit.id
      || !['planned', 'arrived', 'checked_in'].includes(stop.status) && stop.visitId !== visit.id) throw Object.assign(new Error('The selected stop does not match this visit.'), { statusCode: 409 });
    visits.sort((a, b) => a.id === explicit.visitId ? -1 : b.id === explicit.visitId ? 1 : 0);
    stops.sort((a, b) => a.id === explicit.stopId ? -1 : b.id === explicit.stopId ? 1 : 0);
  }
  const used = new Set(stops.map(stop => stop.visitId).filter(Boolean));
  for (const visit of visits) {
    if (used.has(visit.id)) continue;
    const entityId = visit.doctorId ?? visit.chemistId ?? visit.stockistId ?? visit.farmId;
    const stop = stops.find(stop => !stop.visitId && ['planned', 'arrived', 'checked_in'].includes(stop.status) && stop.entityType === visit.visitType && stop.entityId === entityId);
    if (!stop) continue;
    const changed = await tx.fieldDayStop.updateMany({ where: { id: stop.id, status: stop.status, visitId: null }, data: {
      status: 'completed', visitId: visit.id, completedAt: visit.completedAt, departedAt: visit.completedAt,
    } });
    if (!changed.count) continue;
    await tx.fieldDayEvent.create({ data: { sessionId: stop.sessionId, stopId: stop.id, type: 'stop_complete',
      clientMutationId: `visit:${visit.id}`, occurredAt: visit.completedAt ?? visit.scheduledAt, trusted: false,
      payload: { visitId: visit.id, source: 'visit_reconciliation' },
    } });
    stop.visitId = visit.id; stop.status = 'completed'; used.add(visit.id);
  }
}
