/**
 * Bulk upload for every target kind — rep or territory, total ₹ or per product
 * — with any number of periods in one file.
 *
 * Long format, one row per target: Period · Owner · (Product · Units · Value)
 * or (Target ₹). Rows are checked one by one; good rows are saved even when
 * others have errors, and the bad ones come back as an Excel to fix — the same
 * flow as the client and sample-transfer uploads.
 *
 * Saving goes through the same writers as the grids
 * (`sales-target-detail.service.ts`), so an uploaded product target re-totals
 * its owner exactly as a typed one does. Every write is an upsert, so a
 * retried import rewrites the same figures and never doubles anything.
 */
import ExcelJS from "exceljs";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import {
  choiceProblem, idFromLabel, labelledChoices, matchChoice, narrowingList, sortedLabels,
  type ImportRow, type RowResult,
} from "./import-choices.js";
import {
  MAX_TARGET_AMOUNT, isProductKind, ownerTypeOf, ownersInScope, resolveLine, writeProductTargets,
  type Actor, type OwnerType, type ResolvedLine, type TargetKind,
} from "./sales-target-detail.service.js";
import { targetSettings } from "./sales-target.service.js";
import { TARGET_PERIOD_TYPES, availablePeriods, type TargetPeriod } from "./target-period.js";

type Db = Prisma.TransactionClient;

export const MAX_TARGET_ROWS = 3000;
export const targetBulkSignature = (kind: TargetKind) => `MGAVENZA_TARGETS_${kind.toUpperCase()}_V1`;

const H = {
  period: "Period *",
  rep: "Rep *",
  territory: "Headquarter *",
  product: "Product *",
  units: "Units",
  value: "Value (₹)",
  target: "Target (₹) *",
} as const;

export function targetColumns(kind: TargetKind): string[] {
  const owner = ownerTypeOf(kind) === "rep" ? H.rep : H.territory;
  return isProductKind(kind) ? [H.period, owner, H.product, H.units, H.value] : [H.period, owner, H.target];
}

const KIND_TITLE: Record<TargetKind, string> = {
  rep_total: "Rep · total ₹",
  rep_products: "Rep · per product",
  territory_total: "Headquarter · total ₹",
  territory_products: "Headquarter · per product",
};

/** Every pickable period of every type: months, then quarters, then years, each in order. */
async function periodChoices(db: Db, tenantId: string, now = new Date()) {
  const { fiscalStartMonth } = await targetSettings(tenantId, db);
  return TARGET_PERIOD_TYPES.flatMap((type) => availablePeriods(type, now, fiscalStartMonth));
}

async function choices(db: Db, actor: Actor, kind: TargetKind) {
  const ownerType = ownerTypeOf(kind);
  const owners = await ownersInScope(db, actor, ownerType);
  const ownerChoices = ownerType === "rep"
    ? labelledChoices(owners.map((o) => ({ id: o.id, name: o.name })))
    // Territory names already carry their city when two share a name.
    : owners.map((o) => ({ id: o.id, name: o.name, label: o.name }));
  const products = isProductKind(kind)
    ? labelledChoices(await db.product.findMany({
      // scope-ok: the tenant's product master — a target can name any product.
      where: { tenantId: actor.tenantId },
      select: { id: true, name: true, ptr: true },
      orderBy: { name: "asc" },
    }))
    : [];
  return { ownerType, owners: ownerChoices, products, periods: await periodChoices(db, actor.tenantId) };
}

/* ── Template ─────────────────────────────────────────────────────────────── */

export async function targetTemplate(actor: Actor, kind: TargetKind, db: Db = prisma): Promise<Buffer> {
  const { ownerType, owners, products, periods } = await choices(db, actor, kind);
  const columns = targetColumns(kind);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Neusaat Avenza";
  const sheet = workbook.addWorksheet("Targets");
  sheet.addRow(columns);
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2563EB" } };
  columns.forEach((header, i) => {
    const col = sheet.getColumn(i + 1);
    col.width = header === H.product ? 44 : header === H.period ? 16 : header.startsWith("Rep") || header.startsWith("Headquarter") ? 32 : 14;
    // Text, so Excel keeps "Apr 2026" as written instead of turning it into a date.
    if (header === H.period) col.numFmt = "@";
  });

  const listSheet = async (name: string, header: string, values: string[], definedName: string) => {
    const ws = workbook.addWorksheet(name);
    ws.addRow([header]);
    ws.getRow(1).font = { bold: true };
    values.forEach((v) => ws.addRow([v]));
    ws.getColumn(1).width = 50;
    if (values.length) workbook.definedNames.add(`'${name}'!$A$2:$A$${values.length + 1}`, definedName);
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(2, values.length + 1), column: 1 } };
    await ws.protect("avenza-reference", { selectLockedCells: true, selectUnlockedCells: true, autoFilter: true });
  };
  // Periods stay in calendar order — a list you scroll, not search.
  await listSheet("Periods", "Period", periods.map((p) => p.label), "PeriodList");
  const ownerSheet = ownerType === "rep" ? "Reps" : "Headquarters";
  await listSheet(ownerSheet, ownerType === "rep" ? "Rep" : "Headquarter", sortedLabels(owners.map((o) => o.label)), "OwnerList");
  if (products.length) await listSheet("Products", "Product", sortedLabels(products.map((p) => p.label)), "ProductList");

  const last = MAX_TARGET_ROWS + 1;
  for (let row = 2; row <= last; row++) {
    if (periods.length) sheet.getCell(row, 1).dataValidation = {
      type: "list", allowBlank: true, formulae: ["PeriodList"],
      showInputMessage: true, promptTitle: "Period", prompt: "Pick a month, quarter or year from the list.",
      showErrorMessage: true, errorStyle: "warning", errorTitle: "Period", error: "Not a period from the list. It is matched on upload; keep it?",
    };
    if (owners.length) sheet.getCell(row, 2).dataValidation = narrowingList("OwnerList", `'${ownerSheet}'!$A$1`, `$B${row}`, ownerType === "rep" ? "Rep" : "Headquarter");
    if (products.length) {
      sheet.getCell(row, 3).dataValidation = narrowingList("ProductList", "'Products'!$A$1", `$C${row}`, "Product");
      sheet.getCell(row, 4).dataValidation = { type: "whole", operator: "greaterThanOrEqual", formulae: [0], allowBlank: true,
        showErrorMessage: true, error: "Units must be a whole number, 0 or more." };
      sheet.getCell(row, 5).dataValidation = { type: "decimal", operator: "between", formulae: [0, MAX_TARGET_AMOUNT], allowBlank: true,
        showErrorMessage: true, error: "Value must be a number from 0 upwards." };
    } else {
      sheet.getCell(row, 3).dataValidation = { type: "decimal", operator: "between", formulae: [0, MAX_TARGET_AMOUNT], allowBlank: false,
        showErrorMessage: true, error: "Target must be a number from 0 upwards." };
    }
  }

  const how = workbook.addWorksheet("How to Use");
  how.addRow([`Neusaat Avenza — Sales targets: ${KIND_TITLE[kind]}`]);
  how.getCell("A1").font = { bold: true, size: 16, color: { argb: "FF1E3A8A" } };
  const owner = ownerType === "rep" ? "rep" : "territory";
  for (const line of [
    `One row per ${owner}${isProductKind(kind) ? ", product" : ""} and period. Up to ${MAX_TARGET_ROWS} rows; one file can cover many months, quarters or years.`,
    "Period: pick from the list (months, quarters and fiscal years — from last year up to three years ahead).",
    `${ownerType === "rep" ? "Rep" : "Headquarter"}${isProductKind(kind) ? " and Product" : ""}: type the first letters, press Enter, then open the dropdown arrow — only matching names are listed.`,
    ...(isProductKind(kind) ? [
      "Units, Value (₹) or both. If you give only units, the value is units × the product's PTR.",
      `The ${owner}'s total target for that period becomes the sum of its product values.`,
      "Products not in the file keep their existing targets. To remove one, use the Sales Targets screen.",
    ] : [
      `A ${owner} whose total is made of product targets cannot be given a typed total — change the products instead.`,
    ]),
    ownerType === "territory"
      ? "Headquarter targets are tracked against orders for doctors, chemists and farms in that Headquarter, whoever booked them."
      : "Rep targets are tracked against the secondary orders the rep books.",
    "Uploading the same row again replaces that target. Rows with errors are reported and can be downloaded to fix.",
  ]) how.addRow([`• ${line}`]);
  how.getColumn(1).width = 120;

  const meta = workbook.addWorksheet("_meta", { state: "veryHidden" });
  meta.addRows([["signature", targetBulkSignature(kind)], ["generated", new Date().toISOString()], ["generator", "Neusaat Avenza"], ["version", "1"]]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/* ── Checking ─────────────────────────────────────────────────────────────── */

export type TargetRowInput = {
  ownerId: string;
  period: TargetPeriod;
  productId?: string;
  line?: ResolvedLine;
  amount?: number;
};

const normalise = (h: string) => h.replace(/\*/g, "").trim().toLowerCase();

function parseNumber(text: string): number | null | "invalid" {
  if (!text) return null;
  const value = Number(text.replace(/[,₹\s]/g, ""));
  return Number.isFinite(value) ? value : "invalid";
}

/** Check every row against periods, owners, products and the rules. Writes nothing. */
export async function checkTargetRows(actor: Actor, kind: TargetKind, rows: ImportRow[], db: Db = prisma) {
  const { ownerType, owners, products, periods } = await choices(db, actor, kind);
  const byPeriod = new Map<string, TargetPeriod>();
  for (const p of periods) {
    byPeriod.set(p.label.toLowerCase(), p);
    byPeriod.set(p.key.toLowerCase(), p);
  }
  const productById = new Map(products.map((p) => [p.id, p]));

  // Totals made of products, for the periods this file can name.
  const lockedTotals = new Set<string>();
  if (!isProductKind(kind)) {
    const keys = [...new Set(periods.map((p) => p.key))];
    const where = { tenantId: actor.tenantId, fromProducts: true, periodKey: { in: keys } };
    const locked = ownerType === "rep"
      ? (await db.salesTarget.findMany({ where, select: { repId: true, periodType: true, periodKey: true } })).map((t) => ({ ownerId: t.repId, ...t }))
      : (await db.territorySalesTarget.findMany({ where, select: { territoryId: true, periodType: true, periodKey: true } })).map((t) => ({ ownerId: t.territoryId, ...t }));
    for (const t of locked) lockedTotals.add(`${t.ownerId}|${t.periodType}:${t.periodKey}`);
  }

  const seen = new Map<string, number>();
  const results: RowResult[] = [];
  const inputs = new Map<number, TargetRowInput>();
  const ownerHeader = ownerType === "rep" ? H.rep : H.territory;
  const ownerColumn = ownerType === "rep" ? "Rep" : "Headquarter";

  for (const { row, values } of rows) {
    const cell = (header: string) =>
      String(Object.entries(values).find(([h]) => normalise(h) === normalise(header))?.[1] ?? "").trim();
    const errors: RowResult["errors"] = [];

    const periodText = cell(H.period);
    const period = periodText ? byPeriod.get(periodText.toLowerCase()) : undefined;
    if (!periodText) errors.push({ column: "Period", message: "is required" });
    else if (!period) errors.push({ column: "Period", message: `"${periodText}" is not an available period — pick one from the list` });

    const ownerText = cell(ownerHeader) || (ownerType === "territory" ? cell("Territory *") : "");
    let owner: (typeof owners)[number] | undefined;
    if (!ownerText) errors.push({ column: ownerColumn, message: "is required" });
    else {
      const id = idFromLabel(ownerText);
      const found = id ? { match: owners.find((o) => o.id === id), candidates: owners.filter((o) => o.id === id) } : matchChoice(ownerText, owners);
      if (found.match) owner = found.match;
      else errors.push({ column: ownerColumn, message: id ? `"${ownerText}" is not in your ${ownerColumn.toLowerCase()} list` : choiceProblem(ownerText, found.candidates, ownerColumn.toLowerCase()) });
    }

    let product: (typeof products)[number] | undefined;
    let line: ResolvedLine | undefined;
    let amount: number | undefined;
    if (isProductKind(kind)) {
      const productText = cell(H.product);
      if (!productText) errors.push({ column: "Product", message: "is required" });
      else {
        const id = idFromLabel(productText);
        const found = id ? { match: productById.get(id), candidates: [] } : matchChoice(productText, products);
        if (found.match) product = found.match;
        else errors.push({ column: "Product", message: choiceProblem(productText, found.candidates, "product") });
      }
      const units = parseNumber(cell(H.units));
      const value = parseNumber(cell(H.value));
      if (units === "invalid") errors.push({ column: "Units", message: "must be a number" });
      if (value === "invalid") errors.push({ column: "Value (₹)", message: "must be a number" });
      if (product && units !== "invalid" && value !== "invalid") {
        const resolved = resolveLine({ productId: product.id, quantity: units, amount: value }, product.ptr === null ? null : Number(String(product.ptr)));
        if ("error" in resolved) errors.push({ column: units === null && value === null ? "Units / Value" : resolved.error.startsWith("Units") ? "Units" : "Value (₹)", message: resolved.error });
        else line = resolved;
      }
    } else {
      const target = parseNumber(cell(H.target));
      if (target === null) errors.push({ column: "Target (₹)", message: "is required" });
      else if (target === "invalid" || target < 0 || target > MAX_TARGET_AMOUNT) errors.push({ column: "Target (₹)", message: `must be a number from 0 to ${MAX_TARGET_AMOUNT.toLocaleString("en-IN")}` });
      else amount = Math.round(target * 100) / 100;
      if (owner && period && lockedTotals.has(`${owner.id}|${period.type}:${period.key}`)) {
        errors.push({ column: "Target (₹)", message: `is the sum of this ${ownerColumn.toLowerCase()}'s product targets for ${period.label} — change the products instead` });
      }
    }

    if (owner && period && !errors.length) {
      const key = `${owner.id}|${product?.id ?? ""}|${period.type}:${period.key}`;
      const first = seen.get(key);
      if (first !== undefined) errors.push({ column: isProductKind(kind) ? "Product" : ownerColumn, message: `repeats row ${first} — keep one row per ${isProductKind(kind) ? "product, " : ""}${ownerColumn.toLowerCase()} and period` });
      else seen.set(key, row);
    }

    const name = [period?.label ?? periodText, owner?.label ?? ownerText, isProductKind(kind) ? product?.label ?? cell(H.product) : ""].filter(Boolean).join(" · ");
    if (errors.length || !owner || !period) {
      results.push({ row, status: "error", name, errors });
      continue;
    }
    results.push({ row, status: "ready", name, errors: [] });
    inputs.set(row, { ownerId: owner.id, period, ...(product ? { productId: product.id } : {}), ...(line ? { line } : {}), ...(amount !== undefined ? { amount } : {}) });
  }

  return {
    summary: {
      total: results.length,
      ready: results.filter((r) => r.status === "ready").length,
      errors: results.filter((r) => r.status === "error").length,
      duplicates: 0,
    },
    rows: results,
    inputs,
    ownerType,
  };
}

/* ── Saving ───────────────────────────────────────────────────────────────── */

/**
 * Save the ready rows. Product rows are grouped by owner and period, each group
 * in its own transaction that also re-totals the owner; a failing group fails
 * only its own rows.
 */
export async function commitTargetRows(actor: Actor, kind: TargetKind, checked: Awaited<ReturnType<typeof checkTargetRows>>) {
  const ownerType: OwnerType = checked.ownerType;
  const nameOf = new Map(checked.rows.map((r) => [r.row, r.name]));
  const groups = new Map<string, Array<{ row: number; input: TargetRowInput }>>();
  for (const [row, input] of checked.inputs) {
    const key = `${input.ownerId}|${input.period.type}:${input.period.key}`;
    groups.set(key, [...(groups.get(key) ?? []), { row, input }]);
  }

  const created: Array<{ row: number; code: string | null; name: string }> = [];
  const failed: Array<{ row: number; name: string; message: string }> = [];
  for (const members of groups.values()) {
    const { ownerId, period } = members[0]!.input;
    try {
      await prisma.$transaction(async (db) => {
        if (isProductKind(kind)) {
          await writeProductTargets(db, {
            tenantId: actor.tenantId, setById: actor.sub, ownerType, ownerId, period,
            lines: members.map((m) => m.input.line!), mode: "merge",
          });
          return;
        }
        const amount = new Prisma.Decimal(members[0]!.input.amount!);
        const window = { periodStart: period.start, periodEnd: period.end };
        if (ownerType === "rep") {
          await db.salesTarget.upsert({
            where: { tenantId_repId_periodType_periodKey: { tenantId: actor.tenantId, repId: ownerId, periodType: period.type, periodKey: period.key } },
            create: { tenantId: actor.tenantId, repId: ownerId, periodType: period.type, periodKey: period.key, ...window, amount, setById: actor.sub },
            update: { amount, setById: actor.sub, ...window },
          });
        } else {
          await db.territorySalesTarget.upsert({
            where: { tenantId_territoryId_periodType_periodKey: { tenantId: actor.tenantId, territoryId: ownerId, periodType: period.type, periodKey: period.key } },
            create: { tenantId: actor.tenantId, territoryId: ownerId, periodType: period.type, periodKey: period.key, ...window, amount, setById: actor.sub },
            update: { amount, setById: actor.sub, ...window },
          });
        }
      });
      for (const m of members) created.push({ row: m.row, code: null, name: nameOf.get(m.row) ?? "" });
    } catch (error) {
      for (const m of members) failed.push({ row: m.row, name: nameOf.get(m.row) ?? "", message: (error as Error).message });
    }
  }
  created.sort((a, b) => a.row - b.row);
  return {
    created,
    failed,
    skipped: checked.rows.filter((r) => r.status !== "ready"),
    summary: { created: created.length, failed: failed.length, skipped: checked.rows.length - checked.summary.ready },
  };
}
