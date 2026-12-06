/** Date keys are business dates; timestamp windows are instants in the tenant zone. */
export type DashboardPeriod = 'today' | 'week' | 'month' | 'last_month' | 'custom';
const DAY = 86400000;
const formatters = new Map<string, Intl.DateTimeFormat>();
export function dateKey(now: Date, timezone: string) {
  let formatter = formatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
    if (formatters.size >= 32) formatters.delete(formatters.keys().next().value!);
    formatters.set(timezone, formatter);
  }
  return formatter.format(now);
}
function shift(key: string, days: number) { return new Date(Date.parse(`${key}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10); }
export function zonedMidnight(key: string, timezone: string) {
  let instant = Date.parse(`${key}T00:00:00Z`);
  for (let i = 0; i < 3; i++) {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(instant));
    const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
    const shown = Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!);
    const adjustment = Date.parse(`${key}T00:00:00Z`) - shown;
    instant += adjustment;
    if (!adjustment) break;
  }
  return new Date(instant);
}
export function dashboardPeriod(kind: DashboardPeriod, now: Date, timezone: string, from?: string, to?: string) {
  const today = dateKey(now, timezone), monthStart = `${today.slice(0, 7)}-01`;
  const previousMonthEnd = shift(monthStart, -1), previousMonthStart = `${previousMonthEnd.slice(0, 7)}-01`;
  let start = today, end = today, previousStart = shift(today, -1), previousEnd = previousStart;
  let partial = true, previousPartial = true;
  if (kind === 'week') {
    const weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
    start = shift(today, -weekday); previousStart = shift(start, -7); previousEnd = shift(today, -7);
  } else if (kind === 'month') {
    start = monthStart; previousStart = previousMonthStart;
    previousEnd = `${previousMonthStart.slice(0, 7)}-${String(Math.min(+today.slice(8), +previousMonthEnd.slice(8))).padStart(2, '0')}`;
    previousPartial = +today.slice(8) <= +previousMonthEnd.slice(8);
  } else if (kind === 'last_month') {
    start = previousMonthStart; end = previousMonthEnd;
    previousEnd = shift(start, -1); previousStart = `${previousEnd.slice(0, 7)}-01`; partial = previousPartial = false;
  } else if (kind === 'custom') {
    if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new Error('Choose valid start and end dates');
    if (new Date(`${from}T00:00:00Z`).toISOString().slice(0, 10) !== from || new Date(`${to}T00:00:00Z`).toISOString().slice(0, 10) !== to) throw new Error('Invalid calendar date');
    const days = (Date.parse(to) - Date.parse(from)) / DAY + 1;
    if (days < 1 || days > 366 || to > today) throw new Error('Choose up to 12 months ending today or earlier');
    start = from; end = to; previousStart = shift(from, -days); previousEnd = shift(from, -1); partial = previousPartial = false;
  }
  const elapsedToday = now.getTime() - zonedMidnight(today, timezone).getTime();
  const window = (a: string, b: string, throughNow: boolean) => ({
    from: a, to: b, start: zonedMidnight(a, timezone),
    end: throughNow ? new Date(zonedMidnight(b, timezone).getTime() + elapsedToday) : zonedMidnight(shift(b, 1), timezone),
    dateStart: new Date(`${a}T00:00:00Z`), dateEnd: new Date(`${shift(b, 1)}T00:00:00Z`),
  });
  return { kind, timezone, current: window(start, end, partial), previous: window(previousStart, previousEnd, previousPartial), partial };
}
export function comparison(current: number, previous: number) {
  return { current, previous, change: current - previous, percent: previous === 0 ? null : Math.round((current - previous) / previous * 1000) / 10 };
}
export function branchMembers(root: string, users: Array<{ id: string; managerId: string | null }>) {
  const seen = new Set([root]); let frontier = [root];
  while (frontier.length) {
    const next = users.filter(u => u.managerId && frontier.includes(u.managerId) && !seen.has(u.id)).map(u => u.id);
    next.forEach(id => seen.add(id)); frontier = next;
  }
  return [...seen];
}
