import { describe, expect, it } from 'vitest';
import { branchMembers, comparison, dashboardPeriod, zonedMidnight } from './dashboard-period.js';

describe('dashboard comparison windows', () => {
  it('compares today through the same tenant-local time yesterday', () => {
    const result = dashboardPeriod('today', new Date('2026-10-29T04:30:00Z'), 'Asia/Kolkata');
    expect(result.current.start.toISOString()).toBe('2026-10-28T18:30:00.000Z');
    expect(result.previous.end.toISOString()).toBe('2026-10-28T04:30:00.000Z');
  });
  it('compares elapsed weekdays, not an entire previous week', () => {
    const result = dashboardPeriod('week', new Date('2026-10-29T04:30:00Z'), 'Asia/Kolkata');
    expect(result.current.from).toBe('2026-10-26');
    expect(result.previous.from).toBe('2026-10-19');
    expect(result.previous.to).toBe('2026-10-22');
  });
  it('clamps short previous months without overflowing March', () => {
    const result = dashboardPeriod('month', new Date('2026-03-31T04:30:00Z'), 'Asia/Kolkata');
    expect(result.previous.to).toBe('2026-02-28');
    expect(result.previous.end.toISOString()).toBe('2026-02-28T18:30:00.000Z');
  });
  it('uses complete months for last-month comparison', () => {
    const result = dashboardPeriod('last_month', new Date('2026-03-31T04:30:00Z'), 'Asia/Kolkata');
    expect(result.current.from).toBe('2026-02-01');
    expect(result.previous.to).toBe('2026-01-31');
    expect(result.partial).toBe(false);
  });
  it('uses equal-length preceding custom periods', () => {
    const result = dashboardPeriod('custom', new Date('2026-10-29T04:30:00Z'), 'Asia/Kolkata', '2026-10-03', '2026-10-05');
    expect(result.previous.from).toBe('2026-09-30');
    expect(result.previous.to).toBe('2026-10-02');
  });
  it.each([['2026-02-30', '2026-03-01'], ['2024-01-01', '2026-10-01'], ['2026-11-01', '2026-11-02'], ['2026-10-05', '2026-10-01']])('rejects invalid custom window %s %s', (from, to) => {
    expect(() => dashboardPeriod('custom', new Date('2026-10-29T04:30:00Z'), 'Asia/Kolkata', from, to)).toThrow();
  });
  it('handles tenant midnight independently of server timezone', () => {
    expect(zonedMidnight('2026-10-29', 'America/New_York').toISOString()).toBe('2026-10-29T04:00:00.000Z');
  });
  it('does not manufacture growth from a zero baseline', () => {
    expect(comparison(20, 0)).toEqual({ current: 20, previous: 0, change: 20, percent: null });
    expect(comparison(15, 10).percent).toBe(50);
  });
  it('counts a multilevel branch once and terminates on cycles', () => {
    expect(branchMembers('manager', [{ id: 'manager', managerId: 'rep' }, { id: 'junior', managerId: 'manager' }, { id: 'rep', managerId: 'junior' }, { id: 'other', managerId: null }])).toEqual(['manager', 'junior', 'rep']);
  });
});
