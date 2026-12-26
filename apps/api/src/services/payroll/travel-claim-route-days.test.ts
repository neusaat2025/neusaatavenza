import { describe, it, expect } from 'vitest';
import { computeRouteDays, fareOn, reuseSubmittedRouteDays, type RouteDayInput } from './travel-claim-route-days.js';
import { claimCalendar, type ClaimWorkday } from './travel-claim-calendar.js';

const date = '2026-12-03', span = { start: date, end: date };
const workday = (over: Partial<ClaimWorkday> = {}): ClaimWorkday => ({ id: 'w', date, sessionId: 's', revision: 1, verifiedMetres: 38200, reasons: [], attendanceStatus: 'eligible', reviewStatus: null, ...over });
const calendar = (workdays = [workday()], period = span) => claimCalendar(period, workdays, [{ from: '2026-01-01', to: null }]);
const T = { routeId: 'tambaram', name: 'Tambaram' }, C = { routeId: 'chengalpattu', name: 'Chengalpattu' };
const fares = [
  { id: 'ft', routeId: T.routeId, amount: '250.00', effectiveFrom: '2026-01-01' },
  { id: 'fc', routeId: C.routeId, amount: '400.00', effectiveFrom: '2026-01-01' },
];
const call = (visitId: string, client = 'doctor:d1') => ({ visitId, client });
const run = (over: Partial<RouteDayInput> = {}) => computeRouteDays({
  days: calendar(), calls: new Map([[date, [call('v1')]]]), fares,
  placements: new Map([['doctor:d1', T], ['doctor:d2', C], ['chemist:c1', T]]), names: new Map([['doctor:d9', 'Dr Nine']]), ...over,
})[0]!;

describe('route fare day rules', () => {
  it('pays the single Route visited', () => {
    expect(run()).toMatchObject({ paidBy: 'route', reason: null, fare: { fareId: 'ft', routeId: 'tambaram', routeName: 'Tambaram', amount: '250.00', calls: 1 } });
  });
  it('pays only the highest fare when several Routes were visited', () => {
    const day = run({ calls: new Map([[date, [call('v1'), call('v2', 'chemist:c1'), call('v3', 'doctor:d2')]]]) });
    expect(day.fare).toMatchObject({ routeId: 'chengalpattu', amount: '400.00', calls: 1 });
    expect(day.routes.map(r => [r.name, r.calls, r.amount])).toEqual([['Chengalpattu', 1, '400.00'], ['Tambaram', 2, '250.00']]);
  });
  it('compares amounts as money, not text', () => {
    const day = run({ calls: new Map([[date, [call('v1'), call('v3', 'doctor:d2')]]]), fares: [{ ...fares[0]!, amount: '1000.00' }, { ...fares[1]!, amount: '99.50' }] });
    expect(day.fare?.amount).toBe('1000.00');
  });
  it('breaks a tie by most calls, then by a stable id', () => {
    const equal = fares.map(f => ({ ...f, amount: '300.00' }));
    expect(run({ fares: equal, calls: new Map([[date, [call('v1'), call('v2', 'chemist:c1'), call('v3', 'doctor:d2')]]]) }).fare?.routeId).toBe('tambaram');
    expect(run({ fares: equal, calls: new Map([[date, [call('v1'), call('v3', 'doctor:d2')]]]) }).fare?.routeId).toBe('chengalpattu');
  });
  it('falls back to kilometres with a reason', () => {
    expect(run({ calls: new Map() })).toMatchObject({ paidBy: 'km', reason: 'no_verified_calls', fare: null });
    expect(run({ calls: new Map([[date, [call('v', 'doctor:d9')]]]) })).toMatchObject({ paidBy: 'km', reason: 'client_without_route', clientsWithoutRoute: ['Dr Nine'] });
    expect(run({ fares: [] })).toMatchObject({ paidBy: 'km', reason: 'route_without_fare' });
  });
  it('still pays a fare when one of the clients has no Route', () => {
    expect(run({ calls: new Map([[date, [call('v1'), call('v2', 'doctor:d9')]]]) })).toMatchObject({ paidBy: 'route', clientsWithoutRoute: ['Dr Nine'] });
  });
  it('uses the fare effective on the date, and zero ends it', () => {
    const history = [...fares, { id: 'new', routeId: T.routeId, amount: '300.00', effectiveFrom: '2026-12-04' }, { id: 'end', routeId: T.routeId, amount: '0.00', effectiveFrom: '2026-12-10' }];
    expect(fareOn(history, T.routeId, '2026-12-03')?.id).toBe('ft');
    expect(fareOn(history, T.routeId, '2026-12-04')?.id).toBe('new');
    expect(fareOn(history, T.routeId, '2026-12-10')).toBeNull();
    expect(fareOn(history, T.routeId, '2025-12-31')).toBeNull();
  });
  it('counts unplanned calls and lists planned Routes that were not visited', () => {
    const day = run({ calls: new Map([[date, [call('v1'), call('v2', 'chemist:c1')]]]), plans: new Map([[date, { workType: 'field', clients: ['doctor:d1', 'doctor:d2'] }]]) });
    expect(day.calls).toEqual({ total: 2, planned: 1, additional: 1 });
    expect(day.plannedRoutesWithoutCalls).toEqual(['Chengalpattu']);
    expect(day.paidBy).toBe('route');
  });
  it('pays an additional call with no plan at all', () => expect(run()).toMatchObject({ paidBy: 'route', calls: { total: 1, planned: null, additional: null } }));
  it('reports calls left out without letting them earn a fare', () => {
    const day = run({ calls: new Map(), excluded: new Map([[date, [{ client: 'Dr Two', reason: 'visit_late_review' }]]]) });
    expect(day).toMatchObject({ paidBy: 'km', excludedCalls: [{ client: 'Dr Two', reason: 'visit_late_review' }] });
  });
  it('pays the fare even when the recorded distance is zero', () => expect(run({ days: calendar([workday({ verifiedMetres: 0 })]) }).paidBy).toBe('route'));
  it('pays one fare for two sessions and counts a shared visit once', () => {
    const day = run({ days: calendar([workday(), workday({ id: 'w2', sessionId: 's2' })]), calls: new Map([[date, [call('v1'), call('v1'), call('v2')]]]) });
    expect(day.fare).toMatchObject({ amount: '250.00', calls: 2 });
  });
  it('decides nothing for an unresolved or missing day', () => {
    expect(run({ days: calendar([workday({ attendanceStatus: 'review' })]) })).toMatchObject({ paidBy: null, reason: null, fare: null });
    expect(run({ days: calendar([]), calls: new Map() })).toMatchObject({ paidBy: null, reason: null });
  });
});

describe('fares frozen while a claim is in review', () => {
  it('ignores later fare and placement edits', () => {
    const submitted = JSON.parse(JSON.stringify([run()]));
    const later = run({ fares: [{ ...fares[0]!, id: 'edited', amount: '900.00' }] });
    expect(reuseSubmittedRouteDays([later], submitted)[0]).toEqual(submitted[0]);
    expect(reuseSubmittedRouteDays([run({ placements: new Map() })], submitted)[0]!.paidBy).toBe('route');
  });
  it('recomputes a day whose workday evidence changed', () => {
    const changed = run({ days: calendar([workday({ revision: 2, id: 'w-new' })]), fares: [{ ...fares[0]!, amount: '900.00' }] });
    expect(reuseSubmittedRouteDays([changed], [run()])[0]!.fare?.amount).toBe('900.00');
  });
  it('uses current values when nothing was saved', () => expect(reuseSubmittedRouteDays([run()], undefined)).toEqual([run()]));
});
