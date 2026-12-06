import { prisma } from '../src/db.js';
import { upsertDayDcr } from '../src/services/daily-dcr.service.js';
import { approvedWorkdayPlan } from '../src/services/payroll/approved-workday-plan.js';

// Preview by default. Explicit tenant and date bounds avoid an unbounded production scan.
const args = process.argv.slice(2);
const value = (key: string) => args[args.indexOf(key) + 1];
async function main() {
  for (const key of ['--tenant', '--from', '--to']) if (!args.includes(key)) throw new Error(`Required: ${key}`);
  const tenantId = value('--tenant');
  const start = new Date(`${value('--from')}T00:00:00Z`), end = new Date(`${value('--to')}T00:00:00Z`);
  if (!Number.isFinite(+start) || !Number.isFinite(+end) || end <= start || +end - +start > 31 * 86400000) throw new Error('Use a valid exclusive date range of at most 31 days.');
  const [visits, primary, secondary] = await Promise.all([
    prisma.visit.findMany({ where: { tenantId, status: { in: ['completed', 'missed'] }, scheduledAt: { gte: start, lt: end } }, take: 501, select: { repId: true, scheduledAt: true } }),
    prisma.order.findMany({ where: { tenantId, status: { not: 'draft' }, orderDate: { gte: start, lt: end } }, take: 501, select: { repId: true, orderDate: true } }),
    prisma.secondaryOrder.findMany({ where: { tenantId, status: { not: 'draft' }, orderDate: { gte: start, lt: end } }, take: 501, select: { repId: true, orderDate: true } }),
  ]);
  if ([visits, primary, secondary].some(rows => rows.length > 500)) throw new Error('Range exceeds 500 activities per type; narrow the dates. Nothing was changed.');
  const days = new Map<string, { repId: string; date: Date }>();
  for (const row of [...visits.map(v => ({ repId: v.repId, date: v.scheduledAt })), ...primary.map(o => ({ repId: o.repId, date: o.orderDate })), ...secondary.map(o => ({ repId: o.repId, date: o.orderDate }))]) {
    const date = new Date(`${row.date.toISOString().slice(0, 10)}T00:00:00Z`);
    days.set(`${row.repId}:${date.toISOString()}`, { repId: row.repId, date });
  }
  for (const day of days.values()) await prisma.$transaction(async tx => {
    const existing = await tx.dcr.findUnique({ where: { tenantId_repId_date: { tenantId, ...day } } });
    if (existing) return;
    const plan = await approvedWorkdayPlan(tx, tenantId, day.repId, day.date);
    if ('workType' in plan && plan.workType !== 'field') return;
    const next = new Date(+day.date + 86400000);
    const counts = await tx.visit.groupBy({ by: ['status'], where: { tenantId, repId: day.repId, scheduledAt: { gte: day.date, lt: next } }, _count: true });
    console.log(JSON.stringify({ action: args.includes('--apply') ? 'create' : 'preview', ...day }));
    if (args.includes('--apply')) await upsertDayDcr(tx, { tenantId, ...day,
      completedDelta: counts.find(c => c.status === 'completed')?._count ?? 0,
      missedDelta: counts.find(c => c.status === 'missed')?._count ?? 0 });
  }, { isolationLevel: 'Serializable' });
}
main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => prisma.$disconnect());
