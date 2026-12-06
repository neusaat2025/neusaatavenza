// Target service — monthly per-rep targets with pacing.
import { prisma } from '../db.js';

function monthKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function daysInMonth(d: Date): number {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
}

export interface TargetPacing {
  month: string;
  target: {
    visitTarget: number;
    tierATarget: number;
    dcrTarget: number;
    expenseBudget: number;
  } | null;
  actual: {
    visits: number;
    tierAVisits: number;
    dcrs: number;
    expenseAmount: number;
  };
  pacing: {
    visits: 'ahead' | 'on-track' | 'behind';
    dcrs: 'ahead' | 'on-track' | 'behind';
    expensesUtilizationPct: number;
    daysElapsed: number;
    daysTotal: number;
    expectedPct: number;
  };
}

function pacingFor(actual: number, target: number, expectedPct: number): 'ahead' | 'on-track' | 'behind' {
  if (target === 0) return 'on-track';
  const achievedPct = (actual / target) * 100;
  if (achievedPct >= expectedPct + 5) return 'ahead';
  if (achievedPct <= expectedPct - 10) return 'behind';
  return 'on-track';
}

export class TargetService {
  static async getMyTarget(tenantId: string, mrId: string, monthDate: Date = new Date()): Promise<TargetPacing> {
    const month = monthKey(monthDate);
    const monthStart = new Date(Date.UTC(monthDate.getUTCFullYear(), monthDate.getUTCMonth(), 1));
    const total = daysInMonth(monthDate);
    const today = monthDate.getUTCDate();
    const daysElapsed = Math.min(today, total);
    const expectedPct = (daysElapsed / total) * 100;

    const target = await prisma.repTarget.findUnique({
      where: { tenantId_mrId_month: { tenantId, mrId, month } },
    });

    const [visits, dcrs, expenses] = await Promise.all([
      prisma.visit.findMany({
        where: { tenantId, repId: mrId, scheduledAt: { gte: monthStart } },
        select: { status: true, doctor: { select: { tier: true } } },
      }),
      prisma.dcr.count({
        where: { tenantId, repId: mrId, createdAt: { gte: monthStart }, status: 'approved' },
      }),
      prisma.expense.aggregate({
        where: { tenantId, repId: mrId, createdAt: { gte: monthStart }, status: 'approved' },
        _sum: { amount: true },
      }),
    ]);

    const completed = visits.filter((v) => v.status === 'completed');
    const tierAVisits = completed.filter((v) => v.doctor?.tier === 'A').length;
    const expenseAmount = Number(expenses._sum.amount ?? 0);
    const expenseBudget = target?.expenseBudget ?? 0;

    return {
      month,
      target: target
        ? {
            visitTarget: target.visitTarget,
            tierATarget: target.tierATarget,
            dcrTarget: target.dcrTarget,
            expenseBudget: target.expenseBudget,
          }
        : null,
      actual: {
        visits: completed.length,
        tierAVisits,
        dcrs,
        expenseAmount,
      },
      pacing: {
        visits: pacingFor(completed.length, target?.visitTarget ?? 0, expectedPct),
        dcrs: pacingFor(dcrs, target?.dcrTarget ?? 0, expectedPct),
        expensesUtilizationPct:
          expenseBudget === 0 ? 0 : Math.round((expenseAmount / expenseBudget) * 100),
        daysElapsed,
        daysTotal: total,
        expectedPct: Math.round(expectedPct),
      },
    };
  }

  static async upsertTarget(opts: {
    tenantId: string;
    mrId: string;
    month: string;
    visitTarget: number;
    tierATarget: number;
    dcrTarget: number;
    expenseBudget: number;
    setBy: string;
  }) {
    return prisma.repTarget.upsert({
      where: {
        tenantId_mrId_month: { tenantId: opts.tenantId, mrId: opts.mrId, month: opts.month },
      },
      update: {
        visitTarget: opts.visitTarget,
        tierATarget: opts.tierATarget,
        dcrTarget: opts.dcrTarget,
        expenseBudget: opts.expenseBudget,
        setBy: opts.setBy,
      },
      create: opts,
    });
  }
}
