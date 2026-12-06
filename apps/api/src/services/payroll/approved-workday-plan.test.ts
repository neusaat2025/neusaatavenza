import type { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { approvedWorkdayPlan } from './approved-workday-plan.js';
import { sourceHash } from './source-contract.js';
const db = { $queryRaw: vi.fn(), tourPlan: { findFirst: vi.fn() }, approvedTourPlanRevision: { findUnique: vi.fn() } };
const plan = { id: 'plan', version: 4, approvedRevision: 1, status: 'approved' };
const snapshot = { protocolVersion: 1, days: [{ date: '2026-09-15', workType: 'field' }] };
const revision = { id: 'revision', repId: 'rep', month: '2026-09', revision: 1, snapshot, payloadHash: sourceHash(snapshot) };
const resolve = () => approvedWorkdayPlan(db as unknown as Prisma.TransactionClient, 'tenant', 'rep', new Date('2026-09-15'));
beforeEach(() => {
  vi.resetAllMocks(); db.tourPlan.findFirst.mockResolvedValue(plan); db.approvedTourPlanRevision.findUnique.mockResolvedValue(revision);
});
describe('payroll approved-day reference', () => {
  it('returns immutable revision identity, scoped to tenant, employee and month', async () => {
    expect(await resolve()).toMatchObject({ eligible: true, approvedRevisionId: 'revision', workType: 'field' });
    expect(db.tourPlan.findFirst).toHaveBeenCalledWith({ where: { tenantId: 'tenant', repId: 'rep', month: '2026-09' } });
  });
  it.each(['draft', 'submitted', 'revision_requested', 'revising', 'rejected'])('holds %s even with an older approved snapshot', async status => {
    db.tourPlan.findFirst.mockResolvedValue({ ...plan, status });
    expect(await resolve()).toMatchObject({ eligible: false, reason: 'plan_not_approved' });
    expect(db.approvedTourPlanRevision.findUnique).not.toHaveBeenCalled();
  });
  it('does not backfill legacy approved plans from mutable days', async () => {
    db.tourPlan.findFirst.mockResolvedValue({ ...plan, approvedRevision: 0 });
    expect(await resolve()).toMatchObject({ eligible: false, reason: 'approved_plan_revision_required' });
  });
  it('holds a corrupt snapshot', async () => {
    db.approvedTourPlanRevision.findUnique.mockResolvedValue({ ...revision, payloadHash: 'changed' });
    expect(await resolve()).toMatchObject({ eligible: false, reason: 'approved_plan_snapshot_invalid' });
  });
  it('rejects another employee snapshot', async () => {
    db.approvedTourPlanRevision.findUnique.mockResolvedValue({ ...revision, repId: 'other-rep' });
    expect((await resolve()).eligible).toBe(false);
  });
  it.each(['leave', 'holiday'])('does not issue attendance for historical %s', async workType => {
    const other = { protocolVersion: 1, days: [{ date: '2026-09-15', workType }] };
    db.approvedTourPlanRevision.findUnique.mockResolvedValue({ ...revision, snapshot: other, payloadHash: sourceHash(other) });
    expect(await resolve()).toMatchObject({ eligible: false, reason: 'hrms_leave_holiday_day' });
  });
  it.each(['office', 'meeting', 'training', 'travel'])('recognizes approved %s without assuming completed attendance', async workType => {
    const other = { protocolVersion: 1, days: [{ date: '2026-09-15', workType }] };
    db.approvedTourPlanRevision.findUnique.mockResolvedValue({ ...revision, snapshot: other, payloadHash: sourceHash(other) });
    const result = await resolve();
    expect(result).toMatchObject({ eligible: true, workType });
    expect(result).not.toHaveProperty('attendanceStatus');
  });
});
