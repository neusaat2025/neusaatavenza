import { describe, expect, it, vi } from 'vitest';
import { reconcileVisitStops } from './visit-stop-reconciliation.service.js';
describe('Quick Visit reconciliation', () => {
  it('matches a pending stop once, preserving skipped stops and avoiding arrival evidence', async () => {
    const stops = [
      { id: 'skipped', sessionId: 's', entityType: 'doctor', entityId: 'd', status: 'skipped', visitId: null },
      { id: 'first', sessionId: 's', entityType: 'doctor', entityId: 'd', status: 'planned', visitId: null },
      { id: 'second', sessionId: 's', entityType: 'doctor', entityId: 'd', status: 'planned', visitId: null },
    ];
    const visit = { id: 'visit', doctorId: 'd', visitType: 'doctor', scheduledAt: new Date('2026-10-28T10:00:00Z'), completedAt: new Date('2026-10-28T10:05:00Z') };
    const tx = { $executeRaw: vi.fn(), fieldDayStop: { findMany: vi.fn(async () => stops), updateMany: vi.fn(async (_args: any) => ({ count: 1 })) },
      visit: { findMany: vi.fn(async () => [visit]) }, fieldDayEvent: { create: vi.fn() } };
    await reconcileVisitStops(tx as never, 'tenant', 'rep', new Date('2026-10-28T00:00:00Z'));
    await reconcileVisitStops(tx as never, 'tenant', 'rep', new Date('2026-10-28T00:00:00Z'));
    expect(tx.fieldDayStop.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.fieldDayStop.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'first', status: 'planned', visitId: null } }));
    expect(tx.fieldDayStop.updateMany.mock.calls[0]![0].data).not.toHaveProperty('arrivedAt');
    expect(tx.fieldDayEvent.create).toHaveBeenCalledTimes(1);
    expect(tx.fieldDayStop.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { session: { tenantId: 'tenant', mrId: 'rep', workDate: new Date('2026-10-28T00:00:00Z') } } }));
  });
  it('does not create a field-day session when there are no stops', async () => {
    const tx = { $executeRaw: vi.fn(), fieldDayStop: { findMany: vi.fn(async () => []) }, visit: { findMany: vi.fn() } };
    await reconcileVisitStops(tx as never, 't', 'r', new Date('2026-10-28T00:00:00Z'));
    expect(tx.visit.findMany).not.toHaveBeenCalled();
  });
});
