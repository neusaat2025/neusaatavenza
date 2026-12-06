// Sample budget allocation service.
// Allocates monthly per-product sample budgets to each rep per doctor based on
// doctor tier and historical visit cadence. Runs on the 1st of each month via cron.
import { prisma } from '../db.js';
import { unitSnapshot, UNIT_SELECT, quantityBreakdown, type UnitMetadata } from './product-units.js';
import { repTerritoryIds } from './coverage-universe.service.js';

const TIER_MULTIPLIER: Record<string, number> = { A: 2.0, B: 1.0, C: 0.5 };

function monthKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export class SampleBudgetService {
  /**
   * Operational sample position for a representative. Unlike the generated
   * doctor budget, every number here comes from an approved plan, an actual
   * issue, or stock on a territory the representative holds.
   */
  static async getPlanUsageForRep(tenantId: string, repId: string, month = monthKey(new Date())) {
    const match = /^(\d{4})-(\d{2})$/.exec(month);
    if (!match) throw new Error('invalid_month');
    const year = Number(match[1]);
    const monthIndex = Number(match[2]) - 1;
    const from = new Date(Date.UTC(year, monthIndex, 1));
    const to = new Date(Date.UTC(year, monthIndex + 1, 1));
    const today = new Date();
    const todayUtc = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    const territories = await repTerritoryIds(tenantId, repId);
    const territoryIds = territories.map((territory) => territory.id);

    const [plans, given, shelf, reservedOnShelves] = await Promise.all([
      prisma.samplePlan.findMany({
        where: {
          tenantId,
          repId,
          plannedDate: { gte: from, lt: to },
          tourPlan: { status: 'approved' },
        },
        select: {
          productId: true,
          plannedQty: true,
          fulfilledAt: true,
          plannedDate: true,
          unitSnapshot: true,
          product: { select: { name: true } },
        },
      }),
      prisma.sample.groupBy({
        by: ['productId', 'unitSnapshot'],
        where: {
          tenantId,
          createdAt: { gte: from, lt: to },
          visit: { repId },
        },
        _sum: { quantity: true },
      }),
      territoryIds.length === 0
        ? Promise.resolve([])
        : prisma.territorySampleStock.groupBy({
            by: ['productId'],
            where: { tenantId, territoryId: { in: territoryIds } },
            _sum: { onHand: true },
          }),
      territoryIds.length === 0
        ? Promise.resolve([])
        : prisma.samplePlan.groupBy({
            by: ['productId'],
            where: {
              tenantId,
              territoryId: { in: territoryIds },
              fulfilledAt: null,
              plannedDate: { gte: todayUtc },
              tourPlan: { status: 'approved' },
            },
            _sum: { plannedQty: true },
          }),
    ]);

    const byProduct = new Map<string, {
      productId: string;
      productName: string;
      approvedPlanned: number;
      upcomingReserved: number;
      samplesGiven: number;
      remainingApprovedPlan: number;
      usableTerritoryBalance: number;
    }>();
    for (const plan of plans) {
      const row = byProduct.get(plan.productId) ?? {
        productId: plan.productId,
        productName: plan.product.name,
        approvedPlanned: 0,
        upcomingReserved: 0,
        samplesGiven: 0,
        remainingApprovedPlan: 0,
        usableTerritoryBalance: 0,
      };
      row.approvedPlanned += plan.plannedQty;
      if (!plan.fulfilledAt) row.remainingApprovedPlan += plan.plannedQty;
      if (!plan.fulfilledAt && plan.plannedDate >= todayUtc) row.upcomingReserved += plan.plannedQty;
      byProduct.set(plan.productId, row);
    }

    const productIds = new Set<string>([
      ...byProduct.keys(),
      ...given.map((row) => row.productId),
      ...shelf.map((row) => row.productId),
    ]);
    const products = productIds.size === 0 ? [] : await prisma.product.findMany({
      where: { tenantId, id: { in: [...productIds] } },
      select: { id: true, name: true, ...UNIT_SELECT },
    });
    const names = new Map(products.map((product) => [product.id, product.name]));
    for (const productId of productIds) {
      byProduct.set(productId, byProduct.get(productId) ?? {
        productId,
        productName: names.get(productId) ?? 'Unknown product',
        approvedPlanned: 0,
        upcomingReserved: 0,
        samplesGiven: 0,
        remainingApprovedPlan: 0,
        usableTerritoryBalance: 0,
      });
    }
    for (const row of given) byProduct.get(row.productId)!.samplesGiven += row._sum.quantity ?? 0;
    const reserved = new Map(reservedOnShelves.map((row) => [row.productId, row._sum.plannedQty ?? 0]));
    for (const row of shelf) {
      byProduct.get(row.productId)!.usableTerritoryBalance = Math.max(
        0,
        (row._sum.onHand ?? 0) - (reserved.get(row.productId) ?? 0),
      );
    }

    return {
      month,
      territoryCount: territoryIds.length,
      territories: territories.map((territory) => ({
        id: territory.id,
        name: territory.name,
        city: territory.city,
        isPrimary: territory.isPrimary,
      })),
      items: [...byProduct.values()].sort((a, b) => a.productName.localeCompare(b.productName)).map(row => {
        const productPlans = plans.filter(p => p.productId === row.productId);
        const breakdown = (entries: typeof plans) => quantityBreakdown(entries.map(p => ({quantity:p.plannedQty, product:p.unitSnapshot as UnitMetadata | undefined})));
        return {...row, ...unitSnapshot(products.find(p => p.id === row.productId)),
          approvedBreakdown: breakdown(productPlans),
          reservedBreakdown: breakdown(productPlans.filter(p => !p.fulfilledAt && p.plannedDate >= todayUtc)),
          remainingBreakdown: breakdown(productPlans.filter(p => !p.fulfilledAt)),
          givenBreakdown: quantityBreakdown(given.filter(s => s.productId === row.productId).map(s => ({quantity:s._sum.quantity ?? 0,product:s.unitSnapshot as UnitMetadata | undefined}))),
        };
      }),
    };
  }

  /** Allocate budgets for the given month across all tenants. */
  static async allocateAllTenants(monthDate: Date = new Date()): Promise<number> {
    const month = monthKey(monthDate);
    const tenants = await prisma.tenant.findMany({ select: { id: true } });
    let total = 0;
    for (const t of tenants) {
      total += await this.allocateForTenant(t.id, month);
    }
    return total;
  }

  static async allocateForTenant(tenantId: string, month: string): Promise<number> {
    // Only products given as samples get a budget.
    const products = await prisma.product.findMany({ where: { tenantId, sampleEnabled: true } });
    if (products.length === 0) return 0;

    // Compute (mr, doctor) pairs from last 60 days as the candidate set.
    // Sample budgets are doctor-specific — chemist/stockist/farm visits don't apply.
    const since = new Date(Date.now() - 60 * 86400000);
    const pairs = (
      await prisma.visit.groupBy({
        by: ['repId', 'doctorId'],
        where: { tenantId, doctorId: { not: null }, scheduledAt: { gte: since } },
        _count: { _all: true },
      })
    ).filter((p): p is typeof p & { doctorId: string } => p.doctorId !== null);
    if (pairs.length === 0) return 0;

    const doctorIds = [...new Set(pairs.map((p) => p.doctorId))];
    const doctors = await prisma.doctor.findMany({
      where: { id: { in: doctorIds } },
      select: { id: true, tier: true },
    });
    const tierById = new Map(doctors.map((d) => [d.id, d.tier ?? 'B']));

    let written = 0;
    for (const p of pairs) {
      const tier = tierById.get(p.doctorId) ?? 'B';
      const mult = TIER_MULTIPLIER[tier] ?? 1;
      for (const product of products) {
        const base = 6; // base monthly units per product per (rep, doctor)
        const allocated = Math.max(1, Math.round(base * mult));
        await prisma.sampleAllocation.upsert({
          where: {
            tenantId_mrId_doctorId_month_productId: {
              tenantId,
              mrId: p.repId,
              doctorId: p.doctorId,
              month,
              productId: product.id,
            },
          },
          update: { allocatedUnits: allocated },
          create: {
            tenantId,
            mrId: p.repId,
            doctorId: p.doctorId,
            month,
            productId: product.id,
            allocatedUnits: allocated,
            usedUnits: 0,
            unitSnapshot: unitSnapshot(product),
          },
        });
        written += 1;
      }
    }
    return written;
  }

  /** Get current month budget for an MR with usage. */
  /**
   * This month's allocations for one rep, with doctor and product names.
   *
   * `SampleAllocation` has no Prisma relation to either — it stores bare ids —
   * so the names are joined here rather than in each client. Web was rendering
   * `Doctor {id.slice(0, 8)}` and `Product {id.slice(0, 8)}`, and mobile was
   * resolving them from two other lists it happened to have loaded. Doing it
   * once on the server means neither client has to, and a client that has not
   * loaded the doctor list still shows a name.
   */
  static async getBudgetForRep(tenantId: string, mrId: string, monthDate: Date = new Date()) {
    const month = monthKey(monthDate);
    const allocations = await prisma.sampleAllocation.findMany({
      where: { tenantId, mrId, month },
      orderBy: [{ doctorId: 'asc' }, { productId: 'asc' }],
    });
    if (allocations.length === 0) return [];

    const [doctors, products] = await Promise.all([
      prisma.doctor.findMany({
        where: { tenantId, id: { in: [...new Set(allocations.map((a) => a.doctorId))] } },
        select: {
          id: true,
          name: true,
          territoryId: true,
          territoryRef: { select: { name: true } },
        },
      }),
      prisma.product.findMany({
        where: { tenantId, id: { in: [...new Set(allocations.map((a) => a.productId))] } },
        select: { id: true, name: true },
      }),
    ]);
    const doctorById = new Map(doctors.map((doctor) => [doctor.id, doctor]));
    const productName = new Map(products.map((p) => [p.id, p.name]));

    return allocations.map((allocation) => ({
      ...allocation,
      // Null rather than a placeholder: a deleted doctor should read as
      // "Unknown" in the UI's own words, not as a name the server invented.
      doctorName: doctorById.get(allocation.doctorId)?.name ?? null,
      productName: productName.get(allocation.productId) ?? null,
      territoryId: doctorById.get(allocation.doctorId)?.territoryId ?? null,
      territoryName:
        doctorById.get(allocation.doctorId)?.territoryRef?.name ?? null,
    }));
  }

  static async getBudgetForTerritories(
    tenantId: string,
    territoryIds: string[] | null,
    monthDate: Date = new Date(),
  ) {
    const month = monthKey(monthDate);
    const doctors = await prisma.doctor.findMany({
      where: {
        tenantId,
        territoryId: { not: null, ...(territoryIds === null ? {} : { in: territoryIds }) },
      },
      select: { id: true, name: true, territoryId: true, territoryRef: { select: { name: true } } },
    });
    if (!doctors.length) return [];
    const allocations = await prisma.sampleAllocation.findMany({
      where: { tenantId, month, doctorId: { in: doctors.map((doctor) => doctor.id) } },
      orderBy: [{ doctorId: 'asc' }, { mrId: 'asc' }, { productId: 'asc' }],
    });
    const [products, reps] = await Promise.all([
      prisma.product.findMany({ where: { tenantId, id: { in: [...new Set(allocations.map((row) => row.productId))] } }, select: { id: true, name: true } }),
      prisma.user.findMany({ where: { tenantId, id: { in: [...new Set(allocations.map((row) => row.mrId))] } }, select: { id: true, name: true } }),
    ]);
    const doctorBy = new Map(doctors.map((doctor) => [doctor.id, doctor]));
    const productBy = new Map(products.map((product) => [product.id, product.name]));
    const repBy = new Map(reps.map((rep) => [rep.id, rep.name]));
    return allocations.map((allocation) => {
      const doctor = doctorBy.get(allocation.doctorId);
      return {
        ...allocation,
        doctorName: doctor?.name ?? null,
        productName: productBy.get(allocation.productId) ?? null,
        repName: repBy.get(allocation.mrId) ?? null,
        territoryId: doctor?.territoryId ?? null,
        territoryName: doctor?.territoryRef?.name ?? null,
      };
    });
  }

  /** Increment usage when a sample is recorded against a visit. */
  static async recordUsage(opts: {
    tenantId: string;
    mrId: string;
    doctorId: string;
    productId: string;
    quantity: number;
    when?: Date;
  }) {
    const month = monthKey(opts.when ?? new Date());
    await prisma.sampleAllocation.updateMany({
      where: {
        tenantId: opts.tenantId,
        mrId: opts.mrId,
        doctorId: opts.doctorId,
        productId: opts.productId,
        month,
      },
      data: { usedUnits: { increment: opts.quantity } },
    });
  }
}
