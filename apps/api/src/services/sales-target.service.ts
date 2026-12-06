import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { visibleRepIds } from "../lib/access-control.js";
import {
  DEFAULT_FISCAL_START_MONTH,
  TARGET_PERIOD_TYPES,
  periodFor,
  periodFromKey,
  periodElapsedFraction,
  type TargetPeriod,
  type TargetPeriodType,
} from "./target-period.js";

/**
 * Sales targets: setting them, and measuring them against secondary sales.
 *
 * ## Only reps carry a number
 *
 * A manager's target is the live sum of their reports', and a territory's is the
 * sum of the reps working it. Neither is stored. That is the whole reason the
 * levels can never disagree: correcting one rep's figure instantly corrects
 * every total above it, and there is no second number to go stale. The cost is
 * that a manager cannot be given a stretch figure above the sum of their team —
 * a deliberate trade, made because two numbers that are allowed to disagree
 * always eventually do.
 *
 * ## A rep belongs to exactly one territory here
 *
 * `repTerritories` unions `RepTerritoryAssignment` with the legacy
 * `User.territoryId`, and a rep can hold several. For coverage that is correct.
 * For a roll-up it would be a disaster: a rep working two territories would have
 * their whole number counted in both, and the company total would exceed the sum
 * of what anyone was actually asked to sell. So grouping picks **one** territory
 * per rep — the primary assignment, then the legacy column, then "Unassigned" —
 * and every rep appears exactly once.
 *
 * ## Achievement is attributed by rep, not by the customer's territory
 *
 * A secondary order carries `repId` but no territory; the chemist has one. Since
 * the target belongs to a rep, crediting the rep who booked the order is the
 * only attribution that cannot double-count, and it matches what the rest of the
 * platform already means by "sales in territory X" (`reports/runner.ts` resolves
 * a territory filter to the reps assigned there). A rep who sells to a chemist
 * outside their own territory still gets the credit, which is the behaviour a
 * field force expects.
 */

/** Orders that count toward achievement. */
const COUNTED_STATUSES = ["submitted", "booked", "invoiced", "billed", "dispatched", "in_transit", "delivered"] as const;

/**
 * Drafts, cancellations and returns are excluded.
 *
 * A draft is not a sale — it is a rep's notepad. A cancelled or returned order
 * stopped being one. Because achievement is computed live rather than
 * accumulated, an order cancelled next week correctly disappears from this
 * week's number; the alternative, a stored running total, would need a reversal
 * path for every status change and would drift the first time one was missed.
 */
export const achievementStatusFilter = { status: { in: [...COUNTED_STATUSES] } };

export interface TargetSettings {
  periodType: TargetPeriodType;
  fiscalStartMonth: number;
}

/**
 * The tenant's target cadence.
 *
 * Monthly by default — the shortest useful cycle, and the one a field force
 * already thinks in. The fiscal start is April unless a tenant says otherwise.
 */
export function readTargetSettings(settings: Prisma.JsonValue | null | undefined): TargetSettings {
  const root = asObject(settings);
  const section = asObject(root.salesTargets);
  const periodType = TARGET_PERIOD_TYPES.includes(section.periodType as TargetPeriodType)
    ? (section.periodType as TargetPeriodType)
    : "monthly";
  const month = Number(section.fiscalStartMonth);
  const fiscalStartMonth =
    Number.isInteger(month) && month >= 1 && month <= 12 ? month : DEFAULT_FISCAL_START_MONTH;
  return { periodType, fiscalStartMonth };
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

export async function targetSettings(tenantId: string, db: Prisma.TransactionClient = prisma): Promise<TargetSettings> {
  const tenant = await db.tenant.findUnique({
    where: { id: tenantId },
    select: { settings: true },
  });
  return readTargetSettings(tenant?.settings);
}

/* ── The board ────────────────────────────────────────────────────────────── */

export interface RepRow {
  repId: string;
  repName: string;
  target: number;
  achieved: number;
  /** Orders counted, so a rep can tell a big month from a lucky order. */
  orders: number;
  /** The target is the sum of the rep's product targets and cannot be typed. */
  fromProducts: boolean;
}

export interface ManagerGroup {
  /** Null for reps whose reporting manager is not set. */
  managerId: string | null;
  managerName: string;
  reps: RepRow[];
  target: number;
  achieved: number;
}

export interface TerritoryGroup {
  /** Null for the bucket holding reps with no territory. */
  territoryId: string | null;
  territoryName: string;
  managers: ManagerGroup[];
  target: number;
  achieved: number;
  /**
   * The territory's own target, when one is set (Territory · total ₹). Not the
   * same as `target`, which sums the reps grouped here.
   */
  ownTarget: number | null;
}

export interface TargetBoard {
  period: { type: TargetPeriodType; key: string; label: string; start: Date; end: Date };
  /** How far through the period we are, 0–1 — what makes a mid-period % readable. */
  elapsed: number;
  territories: TerritoryGroup[];
  total: { target: number; achieved: number; reps: number };
  /** Whether this caller may write numbers, so the client need not guess. */
  editable: boolean;
}

/**
 * Assemble the whole picture for one period: who, what they were asked for, and
 * what they have sold.
 *
 * One query per concern rather than per rep. The existing `/targets/team`
 * endpoint loops `getMyTarget` over every rep — four queries each, so a manager
 * with forty reps costs about a hundred and sixty round trips. This is five,
 * regardless of size.
 */
export async function buildTargetBoard(args: {
  tenantId: string;
  user: { sub: string; role: string; tenantId: string };
  periodType?: TargetPeriodType;
  periodKey?: string;
  editable: boolean;
  now?: Date;
  /** Allow bulk validation to read the same transactional snapshot it writes. */
  db?: Prisma.TransactionClient;
  scopedIds?: string[] | null;
}): Promise<TargetBoard> {
  const db = args.db ?? prisma;
  const settings = await targetSettings(args.tenantId, db);
  const type = args.periodType ?? settings.periodType;
  const now = args.now ?? new Date();
  const period =
    (args.periodKey ? periodFromKey(args.periodKey, settings.fiscalStartMonth) : null) ??
    periodFor(type, now, settings.fiscalStartMonth);

  // Who this caller may see. `null` is unrestricted (admin); anything else is an
  // allow-list, and an empty allow-list must match nobody rather than everybody.
  const scopedIds = args.scopedIds !== undefined ? args.scopedIds : await visibleRepIds(args.user as never, { includeSelf: true });

  const reps = await db.user.findMany({
    where: {
      tenantId: args.tenantId,
      role: "mr",
      accountStatus: "ACTIVE",
      ...(scopedIds ? { id: { in: scopedIds } } : {}),
    },
    select: {
      id: true,
      name: true,
      managerId: true,
      territoryId: true,
      manager: { select: { id: true, name: true } },
      territory: { select: { id: true, name: true } },
      territoryAssignments: {
        select: { territoryId: true, isPrimary: true, territory: { select: { id: true, name: true } } },
      },
    },
    orderBy: { name: "asc" },
  });

  const repIds = reps.map((r) => r.id);
  if (repIds.length === 0) {
    return {
      period: { type: period.type, key: period.key, label: period.label, start: period.start, end: period.end },
      elapsed: periodElapsedFraction(period, now),
      territories: [],
      total: { target: 0, achieved: 0, reps: 0 },
      editable: args.editable,
    };
  }

  const [targets, sales, territoryTargets] = await Promise.all([
    db.salesTarget.findMany({
      where: {
        tenantId: args.tenantId,
        periodType: period.type,
        periodKey: period.key,
        repId: { in: repIds },
      },
      select: { repId: true, amount: true, fromProducts: true },
    }),
    db.secondaryOrder.groupBy({
      by: ["repId"],
      where: {
        tenantId: args.tenantId,
        repId: { in: repIds },
        // Half-open, matching the period's own promise.
        orderDate: { gte: period.start, lt: period.end },
        ...achievementStatusFilter,
      },
      _sum: { totalValue: true },
      _count: { _all: true },
    }),
    db.territorySalesTarget.findMany({
      where: { tenantId: args.tenantId, periodType: period.type, periodKey: period.key },
      select: { territoryId: true, amount: true },
    }),
  ]);

  const targetByRep = new Map(targets.map((t) => [t.repId, Number(t.amount)]));
  const productMade = new Set(targets.filter((t) => t.fromProducts).map((t) => t.repId));
  const ownTargetBy = new Map(territoryTargets.map((t) => [t.territoryId, Number(t.amount)]));
  const salesByRep = new Map(
    sales.map((s) => [s.repId, { value: Number(s._sum.totalValue ?? 0), orders: s._count._all }]),
  );

  // territoryId -> managerId -> rows. Both keys nullable, and both nulls are
  // real cases that must stay visible rather than being dropped.
  const tree = new Map<string | null, Map<string | null, RepRow[]>>();
  const territoryNames = new Map<string | null, string>();
  const managerNames = new Map<string | null, string>();

  for (const rep of reps) {
    const home = primaryTerritory(rep);
    const managerId = rep.managerId ?? null;
    territoryNames.set(home.id, home.name);
    managerNames.set(managerId, rep.manager?.name ?? "No reporting manager");

    const byManager = tree.get(home.id) ?? new Map<string | null, RepRow[]>();
    const rows = byManager.get(managerId) ?? [];
    const sale = salesByRep.get(rep.id);
    rows.push({
      repId: rep.id,
      repName: rep.name,
      target: targetByRep.get(rep.id) ?? 0,
      achieved: sale?.value ?? 0,
      orders: sale?.orders ?? 0,
      fromProducts: productMade.has(rep.id),
    });
    byManager.set(managerId, rows);
    tree.set(home.id, byManager);
  }

  const territories: TerritoryGroup[] = [];
  for (const [territoryId, byManager] of tree) {
    const managers: ManagerGroup[] = [];
    for (const [managerId, rows] of byManager) {
      managers.push({
        managerId,
        managerName: managerNames.get(managerId) ?? "No reporting manager",
        reps: rows,
        target: sum(rows, (r) => r.target),
        achieved: sum(rows, (r) => r.achieved),
      });
    }
    managers.sort((a, b) => a.managerName.localeCompare(b.managerName));
    territories.push({
      territoryId,
      territoryName: territoryNames.get(territoryId) ?? "Unassigned",
      managers,
      target: sum(managers, (m) => m.target),
      achieved: sum(managers, (m) => m.achieved),
      ownTarget: territoryId ? ownTargetBy.get(territoryId) ?? null : null,
    });
  }
  // Named territories first, alphabetically; the unassigned bucket last, where
  // it reads as the exception it is rather than sorting into the middle.
  territories.sort((a, b) => {
    if (a.territoryId === null) return 1;
    if (b.territoryId === null) return -1;
    return a.territoryName.localeCompare(b.territoryName);
  });

  return {
    period: { type: period.type, key: period.key, label: period.label, start: period.start, end: period.end },
    elapsed: periodElapsedFraction(period, now),
    territories,
    total: {
      target: sum(territories, (t) => t.target),
      achieved: sum(territories, (t) => t.achieved),
      reps: repIds.length,
    },
    editable: args.editable,
  };
}

/**
 * The single territory a rep is counted under.
 *
 * Primary assignment first, then any assignment, then the legacy column, then
 * the unassigned bucket. One territory per rep, always — see the module note for
 * why several would break every total on the page.
 */
export function primaryTerritory(rep: {
  territoryId: string | null;
  territory: { id: string; name: string } | null;
  territoryAssignments: Array<{ territoryId: string; isPrimary: boolean; territory: { id: string; name: string } | null }>;
}): { id: string | null; name: string } {
  const primary = rep.territoryAssignments.find((a) => a.isPrimary) ?? rep.territoryAssignments[0];
  if (primary?.territory) return { id: primary.territory.id, name: primary.territory.name };
  if (rep.territory) return { id: rep.territory.id, name: rep.territory.name };
  return { id: null, name: "Unassigned" };
}

function sum<T>(rows: T[], pick: (row: T) => number): number {
  return rows.reduce((total, row) => total + pick(row), 0);
}

/* ── Writing ──────────────────────────────────────────────────────────────── */

export interface TargetEntry {
  repId: string;
  /** Rupees. Zero is a legitimate figure — it is not "unset". */
  amount: number;
}

/**
 * Save a screenful of numbers at once.
 *
 * One call for the whole grid rather than one per cell: a target-setting session
 * is a single act of planning, and a partial save — half a territory committed
 * because the network dropped — is worse than none. Everything lands, or nothing
 * does.
 *
 * Entries are written only for reps the caller may see, and the caller is told
 * how many were refused rather than the write silently doing less than it said.
 */
export async function saveTargets(args: {
  tenantId: string;
  setById: string;
  user: { sub: string; role: string; tenantId: string };
  periodType: TargetPeriodType;
  periodKey: string;
  entries: TargetEntry[];
}): Promise<{ saved: number; skipped: number; lockedByProducts: number; period: TargetPeriod }> {
  const settings = await targetSettings(args.tenantId);
  const period = periodFromKey(args.periodKey, settings.fiscalStartMonth);
  if (!period || period.type !== args.periodType) {
    throw Object.assign(new Error("Unknown target period."), { statusCode: 400 });
  }

  const scopedIds = await visibleRepIds(args.user as never, { includeSelf: true });
  // Only reps that exist, in this tenant, and are visible to the caller. The
  // existing activity-target route checks visibility but never existence, so an
  // admin can create a target row for an id belonging to nobody.
  const allowed = await prisma.user.findMany({
    where: {
      tenantId: args.tenantId,
      role: "mr",
      accountStatus: "ACTIVE",
      id: { in: args.entries.map((e) => e.repId) },
      ...(scopedIds ? { id: { in: scopedIds } } : {}),
    },
    select: { id: true },
  });
  const allowedIds = new Set(allowed.map((u) => u.id));
  // A total made of product targets is changed through those, never typed.
  const locked = new Set((await prisma.salesTarget.findMany({
    where: { tenantId: args.tenantId, periodType: period.type, periodKey: period.key, fromProducts: true, repId: { in: args.entries.map((e) => e.repId) } },
    select: { repId: true, fromProducts: true },
  })).filter((t) => t.fromProducts).map((t) => t.repId));
  const writable = args.entries.filter((e) => allowedIds.has(e.repId) && !locked.has(e.repId));

  await prisma.$transaction(
    writable.map((entry) =>
      prisma.salesTarget.upsert({
        where: {
          tenantId_repId_periodType_periodKey: {
            tenantId: args.tenantId,
            repId: entry.repId,
            periodType: period.type,
            periodKey: period.key,
          },
        },
        create: {
          tenantId: args.tenantId,
          repId: entry.repId,
          periodType: period.type,
          periodKey: period.key,
          periodStart: period.start,
          periodEnd: period.end,
          amount: new Prisma.Decimal(entry.amount),
          setById: args.setById,
        },
        update: {
          amount: new Prisma.Decimal(entry.amount),
          setById: args.setById,
          // Refreshed so a target set before a fiscal-start change is measured
          // over the window its key now means.
          periodStart: period.start,
          periodEnd: period.end,
        },
      }),
    ),
  );

  return {
    saved: writable.length,
    skipped: args.entries.length - writable.length,
    lockedByProducts: args.entries.filter((e) => locked.has(e.repId)).length,
    period,
  };
}
