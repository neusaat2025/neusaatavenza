import { describe, expect, it, vi } from 'vitest';
vi.mock('../../db.js', () => ({ prisma: {} }));
const { diagnose, askHrms } = await import('./connection-health.js');

const base = { integrationEnabled: true, syncEnabled: true, liveSyncEnabled: false, saved: { externalId: 'conn-1', mode: 'shadow' }, enrollments: [] as any[],
  hrms: { reachable: true, httpStatus: 200, connectionId: 'conn-1', mode: 'shadow', postingEnabled: false } };
const codes = (input: any) => diagnose({ ...base, ...input }).map(p => p.code);

describe('why nothing reaches HRMS', () => {
  it('is healthy when everything matches', () => expect(codes({})).toEqual([]));

  // The failure that made HRMS look like it wanted a second approval: HRMS takes
  // the manager's approval, but a configuration imported before that is recorded
  // carries no capability, so the approval is dropped and the day stays held.
  it('says to import again when the saved configuration cannot carry an approval', () => {
    const accepting = { hrms: { ...base.hrms, capabilities: ['workday-manager-approval-v1'] } };
    const problem = diagnose({ ...base, ...accepting, storedConfiguration: { capabilities: [] } })[0]!;
    expect(problem.code).toBe('approval_capability_missing');
    expect(problem.fix).toBe('reimport');
    expect(problem.message).toContain('days the manager has already approved');
    expect(codes({ ...accepting, storedConfiguration: { capabilities: ['workday-manager-approval-v1'] } })).toEqual([]);
    // An HRMS that cannot take approvals is not asked to; nothing to report.
    expect(codes({ storedConfiguration: null })).toEqual([]);
  });
  it('names a changed connection ID or mode as a blocker with the fix', () => {
    expect(codes({ hrms: { ...base.hrms, connectionId: 'other' } })).toEqual(['identity_mismatch']);
    const mode = diagnose({ ...base, hrms: { ...base.hrms, mode: 'live' } });
    expect(mode.map(p => p.code)).toContain('mode_mismatch');
    expect(mode[0]!.fix).toBe('reimport');
  });
  it('warns that a live connection is silent without the live flag', () => {
    const live = { saved: { externalId: 'conn-1', mode: 'live' }, hrms: { ...base.hrms, mode: 'live', postingEnabled: true } };
    // The shadow flag does nothing for a live connection: the worker skips it.
    expect(codes({ ...live, syncEnabled: true, liveSyncEnabled: false })).toEqual(['live_sync_off']);
    expect(codes({ ...live, syncEnabled: true, liveSyncEnabled: true })).toEqual([]);
  });

  it('tells you to set the live flag before importing, not after', () => {
    const switched = { hrms: { ...base.hrms, mode: 'live', postingEnabled: true } };
    const blocked = diagnose({ ...base, ...switched, liveSyncEnabled: false })[0]!;
    expect(blocked.code).toBe('mode_mismatch');
    expect(blocked.message).toMatch(/First: Set HRMS_PAYROLL_SYNC_ENABLED=true/);
    expect(blocked.message).toMatch(/refused until that flag is set/);
    const ready = diagnose({ ...base, ...switched, liveSyncEnabled: true })[0]!;
    expect(ready.message).toMatch(/Import the HRMS configuration again/);
  });

  it('names the employees whose enrollment blocks every import', () => {
    // "2 enrolled employee(s) are not mapped" was the whole message, so nobody
    // could tell which two, and the import failed again on the next attempt.
    const out = diagnose({ ...base, unmapped: [
      { id: 'u1', label: 'System Administrator (EMP-0001)' }, { id: 'u2', label: 'Admin Admin (EMP-0002)' }] });
    expect(out[0]).toMatchObject({ code: 'unmapped_employees', level: 'warning' });
    expect(out[0]!.message).toContain('System Administrator (EMP-0001), Admin Admin (EMP-0002)');
    // Skipped, not blocking — but still named, so a missing field rep is visible.
    expect(out[0]!.message).toMatch(/skipped on import/);
    expect(out[0]!.message).toMatch(/If any of them is a field rep/);
  });

  it('spots that Avenza is running on an older configuration, and why', () => {
    const out = diagnose({ ...base, hrmsPeriods: 9, storedPeriods: 3,
      lastImport: { status: 'failed', message: '2 HRMS employee(s) have no Avenza user', createdAt: new Date('2026-10-04T12:41:00Z') } });
    const stale = out.find(p => p.code === 'import_stale')!;
    expect(stale.message).toContain('HRMS reports 9 enrollment periods but Avenza has 3');
    expect(stale.message).toContain('The last import failed on 2026-10-04 12:41');
    // Matching counts are not a problem worth reporting.
    expect(diagnose({ ...base, hrmsPeriods: 3, storedPeriods: 3 })).toEqual([]);
  });

  it('reports a switched-off sync and integration', () => {
    expect(codes({ syncEnabled: false })).toEqual(['sync_off']);
    expect(codes({ integrationEnabled: false })).toEqual(['integration_disabled']);
  });
  it('reports unreachable HRMS and refused keys', () => {
    expect(codes({ hrms: { reachable: false, error: 'unreachable' } })).toEqual(['unreachable']);
    expect(codes({ hrms: { reachable: true, httpStatus: 403 } })).toEqual(['http_403']);
  });
  it('says which rep stopped being sent, and to add the next period rather than edit', () => {
    const out = diagnose({ ...base, enrollments: [{ repId: 'r', repName: 'Kumar u', from: '2026-09-16', to: '2026-09-30', ended: true, endingSoon: false }] });
    expect(out[0]).toMatchObject({ code: 'enrollment_ended' });
    expect(out[0]!.message).toContain('Kumar u');
    // HRMS cannot edit a period, and editing one blocks the next import.
    expect(out[0]!.message).toContain('enrol them again from 2026-10-01');
    expect(out[0]!.message).not.toMatch(/extend/i);
  });

  it('warns before an enrollment lapses, while there is still time to act', () => {
    const ending = diagnose({ ...base, enrollments: [{ repId: 'r', repName: 'Kavi K', from: '2026-09-16', to: '2026-10-10', ended: false, endingSoon: true }] });
    expect(ending[0]).toMatchObject({ code: 'enrollment_ending' });
    expect(ending[0]!.message).toContain('from 2026-10-11');
    // A period with months left is not worth a warning.
    expect(diagnose({ ...base, enrollments: [{ repId: 'r', repName: 'Kavi K', from: '2026-09-16', to: '2027-01-01', ended: false, endingSoon: false }] })).toEqual([]);
  });
  it('asks HRMS the way the sender does, and never throws', async () => {
    const ok = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ connectionId: 'c', mode: 'shadow' }) });
    expect(await askHrms('https://hrms.example.com', 'key', ok as any)).toMatchObject({ reachable: true, connectionId: 'c' });
    expect(await askHrms('https://hrms.example.com', 'key', vi.fn().mockRejectedValue(new Error('x')) as any)).toMatchObject({ reachable: false });
    expect(await askHrms('http://hrms.example.com', 'key')).toMatchObject({ reachable: false, error: 'secure_hrms_url_required' });
  });
});
