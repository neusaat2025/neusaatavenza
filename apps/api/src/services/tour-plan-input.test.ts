import { describe, expect, it, vi } from 'vitest';
vi.mock('../db.js', () => ({ prisma: {} }));
import { tourPlanInput, validateHistoricalDays } from './tour-plan-input.js';
const input = (workType = 'field', date = '2026-09-15') => ({ month: '2026-09', days: [{ date, workType }] });
describe('tour-plan activity inputs', () => {
  it.each(['field', 'office', 'meeting', 'training', 'travel'])('accepts %s', workType => {
    expect(tourPlanInput.safeParse(input(workType)).success).toBe(true);
  });
  it.each(['2026-02-30', '2026-09-31', '2026-09-00', '2026-10-01', '2026-09-15T01:00:00.000Z'])('rejects invalid or out-of-month calendar date %s', date => {
    expect(tourPlanInput.safeParse(input('field', date)).success).toBe(false);
  });
  it('accepts existing ISO-midnight clients without shifting the date', () => {
    const parsed = tourPlanInput.parse(input('field', '2026-09-15T00:00:00.000Z'));
    expect(parsed.days[0]!.date.toISOString()).toBe('2026-09-15T00:00:00.000Z');
  });
  it('distinguishes a legacy omitted sample snapshot from an explicit clear', () => {
    expect(tourPlanInput.parse(input()).days[0]!.sampleSelections).toBeUndefined();
    const modern = tourPlanInput.parse({
      month: '2026-09',
      days: [{ date: '2026-09-15', workType: 'field', sampleSelections: [] }],
    });
    expect(modern.days[0]!.sampleSelections).toEqual([]);
  });
  it('distinguishes legacy omitted detailing from an explicit clear', () => {
    expect(tourPlanInput.parse(input()).days[0]!.detailingSelections).toBeUndefined();
    const modern = tourPlanInput.parse({
      month: '2026-09',
      detailingSnapshotVersion: 1,
      days: [{ date: '2026-09-15', workType: 'field', detailingSelections: [] }],
    });
    expect(modern.days[0]!.detailingSelections).toEqual([]);
  });
  it('accepts detailing only for a selected client and rejects duplicates', () => {
    const selection = { targetType: 'doctor', targetId: 'doctor-1', assetId: 'asset-1' };
    expect(tourPlanInput.safeParse({ month: '2026-09', detailingSnapshotVersion: 1, days: [{
      date: '2026-09-15', workType: 'field', doctorIds: ['doctor-1'], detailingSelections: [selection],
    }] }).success).toBe(true);
    expect(tourPlanInput.safeParse({ month: '2026-09', detailingSnapshotVersion: 1, days: [{
      date: '2026-09-15', workType: 'field', doctorIds: ['doctor-1'], detailingSelections: [selection, selection],
    }] }).success).toBe(false);
    expect(tourPlanInput.safeParse({ month: '2026-09', detailingSnapshotVersion: 1, days: [{
      date: '2026-09-15', workType: 'field', doctorIds: [], detailingSelections: [selection],
    }] }).success).toBe(false);
  });
  it('rejects duplicate dates', () => {
    const draft = input();
    draft.days.push(draft.days[0]!);
    expect(tourPlanInput.safeParse(draft).success).toBe(false);
  });
  it.each(['leave', 'holiday'])('cannot introduce new %s from an older client', workType => {
    expect(() => validateHistoricalDays(tourPlanInput.parse(input(workType)).days, [])).toThrow('read-only');
  });
  it('round-trips unchanged legacy days but rejects removal or modification', () => {
    const days = tourPlanInput.parse(input('leave')).days;
    expect(() => validateHistoricalDays(days, days)).not.toThrow();
    expect(() => validateHistoricalDays([], days)).toThrow('retained');
    expect(() => validateHistoricalDays([{ ...days[0]!, notes: 'changed' }], days)).toThrow('read-only');
    expect(() => validateHistoricalDays([{ ...days[0]!, workType: 'field' }], days)).toThrow('read-only');
  });
});
