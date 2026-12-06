import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { subtreeUserIds } from "../lib/hierarchy.js";
import { resolveEffectivePermissions } from "../routes/rbac.js";
import { buildTargetBoard, targetSettings } from "./sales-target.service.js";
import { availablePeriods, type TargetPeriodType } from "./target-period.js";
import {
  createTargetWorkbook, failureSummary, readTargetWorkbook, validateTargetSnapshot, TargetUploadError, TARGET_FIRST_ROW,
  type TargetTemplateSnapshot, type TargetUploadSummary,
} from "./sales-target-workbook.js";

type Actor = { sub: string; tenantId: string; role: string };
type Selection = { periodType: TargetPeriodType; periodKey: string };

function templateSecret(): string {
  // Fail closed: no new production env setting, and no guessable development fallback.
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new TargetUploadError("Template signing is unavailable. Ask your administrator to check the API JWT_SECRET configuration.", undefined, 503);
  return secret;
}

async function snapshot(db: Prisma.TransactionClient, actor: Actor, selection: Selection): Promise<TargetTemplateSnapshot> {
  const account = await db.user.findFirst({ where: { id: actor.sub, tenantId: actor.tenantId }, select: { role: true, accountStatus: true } });
  if (!account || account.accountStatus !== "ACTIVE" || (await resolveEffectivePermissions(actor.tenantId, account.role, db)).targets !== "full") {
    throw new TargetUploadError("Bulk upload requires an active account with Full access to Sales Targets.", undefined, 403);
  }
  const settings = await targetSettings(actor.tenantId, db);
  const period = availablePeriods(selection.periodType, new Date(), settings.fiscalStartMonth).find((p) => p.key === selection.periodKey);
  if (!period) throw new TargetUploadError("This period is not currently available in Sales Targets. Select an available period and download a new template.");
  const scopedIds = ["admin", "super_admin"].includes(account.role) ? null
    : account.role === "mr" ? [actor.sub]
    : await subtreeUserIds(actor.tenantId, actor.sub, { includeSelf: true, db });
  const board = await buildTargetBoard({ tenantId: actor.tenantId, user: { ...actor, role: account.role }, ...selection, editable: true, db, scopedIds });
  const targets = await db.salesTarget.findMany({
    where: { tenantId: actor.tenantId, periodType: period.type, periodKey: period.key, ...(scopedIds ? { repId: { in: scopedIds } } : {}) },
    select: { id: true, repId: true, amount: true, updatedAt: true },
  });
  const byRep = new Map(targets.map((target) => [target.repId, target]));
  return {
    tenantId: actor.tenantId, userId: actor.sub, settings,
    period: { type: period.type, key: period.key, label: period.label, start: period.start.toISOString(), end: period.end.toISOString() },
    rows: board.territories.flatMap((t) => t.managers.flatMap((m) => m.reps.map((r) => {
      const target = byRep.get(r.repId);
      return {
        repId: r.repId, repName: r.repName, territoryId: t.territoryId, territoryName: t.territoryName,
        managerId: m.managerId, managerName: m.managerName,
        amount: Number(target?.amount ?? 0), version: target ? `${target.id}:${target.updatedAt.toISOString()}` : null,
      };
    }))),
  };
}

export async function downloadTargetTemplate(actor: Actor, selection: Selection): Promise<Buffer> {
  const secret = templateSecret();
  const data = await prisma.$transaction((db) => snapshot(db, actor, selection), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 });
  return createTargetWorkbook(data, secret);
}

export async function importTargetTemplate(actor: Actor, selection: Selection, file: Buffer): Promise<TargetUploadSummary> {
  const { manifest, entries } = await readTargetWorkbook(file, templateSecret(), { tenantId: actor.tenantId, userId: actor.sub, ...selection });
  try {
    await prisma.$transaction(async (db) => {
      // Authorisation, roster, settings, target versions and writes share one
      // serializable snapshot. Never reuse the partial-skipping grid-save path.
      const current = await snapshot(db, actor, selection);
      validateTargetSnapshot(manifest, current);
      // A total made of product targets is changed through those; an unchanged
      // figure is simply left alone.
      const productMade = new Set((await db.salesTarget.findMany({
        where: { tenantId: actor.tenantId, ...selection, fromProducts: true },
        select: { repId: true, fromProducts: true },
      })).filter((t) => t.fromProducts).map((t) => t.repId));
      const before = new Map(current.rows.map((row) => [row.repId, row]));
      const changedProductTotals = entries
        .map((entry, i) => ({ entry, row: i + TARGET_FIRST_ROW }))
        .filter(({ entry }) => productMade.has(entry.repId) && before.get(entry.repId)?.amount !== entry.amount);
      if (changedProductTotals.length) {
        throw new TargetUploadError("Nothing imported. Some targets are the sum of product targets — change those products instead.", failureSummary(entries.length,
          changedProductTotals.map(({ entry, row }) => ({
            row, column: "Target (INR)", repName: before.get(entry.repId)?.repName,
            reason: "This rep's target is the sum of their product targets. Change it under Rep · Products, or put back the original figure.",
          }))));
      }
      for (const entry of entries) {
        if (productMade.has(entry.repId)) continue;
        await db.salesTarget.upsert({
          where: { tenantId_repId_periodType_periodKey: { tenantId: actor.tenantId, repId: entry.repId, ...selection } },
          create: {
            tenantId: actor.tenantId, repId: entry.repId, ...selection,
            periodStart: new Date(current.period.start), periodEnd: new Date(current.period.end),
            amount: new Prisma.Decimal(entry.amount), setById: actor.sub,
          },
          update: {
            amount: new Prisma.Decimal(entry.amount), setById: actor.sub,
            periodStart: new Date(current.period.start), periodEnd: new Date(current.period.end),
          },
        });
      }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
  } catch (error) {
    if ((error as { code?: string }).code === "P2034" || (error as { code?: string }).code === "P2002") {
      throw new TargetUploadError("Nothing imported. Targets or team details changed during upload. Download a fresh template and try again.", {
        totalRows: entries.length, imported: 0, failed: 0, notImported: entries.length,
        errors: [{ row: null, column: "Conflict", reason: "A concurrent change prevented this import. No rows were saved." }],
      }, 409);
    }
    throw error;
  }
  return { totalRows: entries.length, imported: entries.length, failed: 0, notImported: 0, errors: [] };
}
