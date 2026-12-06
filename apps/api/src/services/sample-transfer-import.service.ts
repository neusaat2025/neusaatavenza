/**
 * Bulk transfer of free-sample stock from the warehouse to territory shelves.
 *
 * Single transfers were one product and one territory at a time, so stocking 30
 * territories with 8 products was 240 dialogs. This takes an Excel of
 * Territory × Product × Quantity, previews every row, and moves the good ones
 * through the existing `transferToTerritory` — earliest expiry first, exactly as
 * a single transfer.
 *
 * Availability is checked **cumulatively down the file**: two rows asking for
 * the same product cannot both be passed against the same warehouse stock.
 */
import ExcelJS from "exceljs";
import type { Prisma } from "@prisma/client";
import { usableExpiryFloor } from "./inventory-batches.service.js";
import { UNIT_SELECT, canonicalUnit, packContents, quantityText as quantityLabel, type UnitMetadata } from './product-units.js';
import { choiceProblem, labelledChoices, matchChoice, narrowingList, sortedLabels, territoryChoices, type ImportRow, type RowResult } from "./import-choices.js";

type Tx = Prisma.TransactionClient;

export const TRANSFER_SIGNATURE = "MGAVENZA_SAMPLE_TRANSFERS_V1";
export const MAX_TRANSFER_ROWS = 1000;
const HEADERS = { territory: "Headquarter *", product: "Product *", quantity: "Quantity *", note: "Note", unit:'Unit' } as const;

/** The name alone, so typing it matches; the ID is added only when two products share a name. */
export const productChoices = labelledChoices;
const normalise = (h: string) => h.replace(/\*/g, "").trim().toLowerCase();

export async function sampleProducts(db: Tx, tenantId: string) {
  return db.product.findMany({
    // scope-ok: tenant's own product master.
    where: { tenantId, sampleEnabled: true },
    select: { id: true, name: true, ...UNIT_SELECT },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
}

export async function transferTemplate(
  territories: Array<{ label: string }>,
  products: Array<{ id: string; name: string } & UnitMetadata>,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Neusaat Avenza";
  const sheet = workbook.addWorksheet("Transfers");
  sheet.addRow(Object.values(HEADERS));
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2563EB" } };
  sheet.getColumn(1).width = 34; sheet.getColumn(2).width = 58; sheet.getColumn(3).width = 12; sheet.getColumn(4).width = 40;

  // One list per sheet, each with a filter arrow: its Search box finds any
  // word, in every Excel version, even where the dropdown cannot.
  const labels = sortedLabels(productChoices(products).map((p) => p.label));
  const listSheet = async (name: string, header: string, values: string[], definedName: string) => {
    const ws = workbook.addWorksheet(name);
    ws.addRow([header]);
    ws.getRow(1).font = { bold: true };
    values.forEach((v) => ws.addRow([v]));
    if (values.length) workbook.definedNames.add(`'${name}'!$A$2:$A$${values.length + 1}`, definedName);
    ws.getColumn(1).width = 58;
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(2, values.length + 1), column: 1 } };
    await ws.protect("avenza-reference", { selectLockedCells: true, selectUnlockedCells: true, autoFilter: true });
  };
  await listSheet("Headquarters", "Headquarter", sortedLabels(territories.map((t) => t.label)), "TerritoryList");
  await listSheet("Sample products", "Sample product", labels, "ProductList");
  const units=workbook.addWorksheet('Product units');
  units.addRow(['Product ID','Product','Unit','Pack Contents']);
  products.forEach(product=>units.addRow([product.id,product.name,product.quantityUnitSingular ?? product.quantityUnit ?? 'unit',packContents(product)]));
  units.columns.forEach(column=>{column.width=28;});
  units.getRow(1).font={bold:true};

  // Excel 2016–2021 cannot search a dropdown as you type, so each dropdown
  // narrows to the letters already typed in its cell.
  for (let row = 2; row <= MAX_TRANSFER_ROWS + 1; row++) {
    if (territories.length) sheet.getCell(row, 1).dataValidation = narrowingList("TerritoryList", "Headquarters!$A$1", `$A${row}`, "Headquarter");
    if (products.length) sheet.getCell(row, 2).dataValidation = narrowingList("ProductList", "'Sample products'!$A$1", `$B${row}`, "Product");
    sheet.getCell(row, 3).dataValidation = { type: "whole", operator: "greaterThan", formulae: [0], allowBlank: false,
      showErrorMessage: true, error: "Quantity must be a whole number above zero." };
  }

  const how = workbook.addWorksheet("How to Use");
  how.addRow(["Neusaat Avenza — Sample stock transfer to Headquarters"]);
  how.getCell("A1").font = { bold: true, size: 16, color: { argb: "FF1E3A8A" } };
  for (const line of [
    "One row per Headquarter and product. Quantity uses that product's transaction unit; see Product units. Optional Unit must match. No conversion is performed.",
    "Headquarter and Product: type the first letters (e.g. \"Car\"), press Enter, then open the dropdown arrow — only names starting with those letters are listed. Pick one.",
    "You can also leave a unique part of the name typed (e.g. \"Cardio\"); it is matched when you upload. To browse, use the filter arrow on the Headquarters or Sample products sheet.",
    "Stock is taken from free-sample batches, earliest expiry first — the same as a single transfer.",
    "Rows are checked in order against the warehouse: if two rows need the same product, the second is checked against what the first leaves.",
    "Only products marked \"Available as sample\" are listed. Rows that cannot be filled are reported; the rest can still be transferred.",
  ]) how.addRow([`• ${line}`]);
  how.getColumn(1).width = 110;

  const meta = workbook.addWorksheet("_meta", { state: "veryHidden" });
  meta.addRows([["signature", TRANSFER_SIGNATURE], ["generated", new Date().toISOString()], ["generator", "Neusaat Avenza"], ["version", "1"]]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export type TransferInput = { territoryId: string; territoryName: string; productId: string; productName: string; quantity: number; note?: string };

/** Check every row against the masters and the warehouse. Writes nothing. */
export async function checkTransfers(db: Tx, tenantId: string, rows: ImportRow[]) {
  const territories = await territoryChoices(db, tenantId);
  const products = productChoices(await db.product.findMany({
    // scope-ok: tenant's own product master.
    where: { tenantId },
    select: { id: true, name: true, sampleEnabled: true, ...UNIT_SELECT },
  }));
  const floor = await usableExpiryFloor(db, tenantId);
  const stock = await db.productBatch.groupBy({
    by: ["productId"],
    // scope-ok: tenant's own warehouse stock.
    where: { tenantId, stockClass: "free_sample", status: "active", expiryDate: { gte: floor } },
    _sum: { availableQty: true },
  });
  const left = new Map(stock.map((s) => [s.productId, s._sum.availableQty ?? 0]));

  const results: RowResult[] = [];
  const inputs = new Map<number, TransferInput>();
  let customUnits: Awaited<ReturnType<Tx['productUnitEntry']['findMany']>> | undefined;
  for (const { row, values } of rows) {
    const cell = (header: string) =>
      String(Object.entries(values).find(([h]) => normalise(h) === normalise(header))?.[1] ?? "").trim();
    const errors: RowResult["errors"] = [];
    const territoryText = cell(HEADERS.territory) || cell("Territory *");
    const productText = cell(HEADERS.product);
    const quantityText = cell(HEADERS.quantity);
    const suppliedUnit = cell(HEADERS.unit);

    let territory: (typeof territories)[number] | undefined;
    if (!territoryText) errors.push({ column: "Headquarter", message: "is required" });
    else {
      const { match, candidates } = matchChoice(territoryText, territories);
      if (match) territory = match;
      else errors.push({ column: "Headquarter", message: choiceProblem(territoryText, candidates, "Headquarter") });
    }

    let product: (typeof products)[number] | undefined;
    if (!productText) errors.push({ column: "Product", message: "is required" });
    else {
      const id = /\[ID:\s*([^\]]+)\]\s*$/.exec(productText)?.[1]?.trim();
      // Sample products are matched first, so typing "Cardio" is not made
      // ambiguous by a non-sample product of a similar name.
      const samples = products.filter((p) => p.sampleEnabled);
      const byId = id ? products.find((p) => p.id === id) : undefined;
      const found = byId ? { match: byId, candidates: [byId] }
        : (() => { const s = matchChoice(productText, samples); return s.match || s.candidates.length ? s : matchChoice(productText, products); })();
      if (found.match) product = found.match;
      else errors.push({ column: "Product", message: choiceProblem(productText, found.candidates, "product") });
      if (product && !product.sampleEnabled) {
        errors.push({ column: "Product", message: "is not set up as a sample (mark it \"Available as sample\")" });
        product = undefined;
      }
    }

    if (product && suppliedUnit) {
      try {
        customUnits ??= await db.productUnitEntry.findMany({where:{tenantId}});
        if (canonicalUnit(suppliedUnit,false,customUnits) !== (product.quantityUnit ?? 'unit')) errors.push({column:'Unit',message:'must match the selected product; no conversion is performed'});
      } catch (error) { errors.push({column:'Unit',message:(error as Error).message}); }
    }
    const quantity = Number(quantityText.replace(/,/g, ""));
    if (!quantityText) errors.push({ column: "Quantity", message: "is required" });
    else if (!Number.isInteger(quantity) || quantity <= 0) errors.push({ column: "Quantity", message: "must be a whole number above zero" });

    if (!errors.length && product && territory) {
      const available = left.get(product.id) ?? 0;
      if (quantity > available) {
        errors.push({ column: "Quantity", message: available > 0
          ? `only ${available} left in the warehouse after the rows above`
          : "no usable sample stock left in the warehouse" });
      } else {
        left.set(product.id, available - quantity);
      }
    }

    const name = [product?.name ?? productText, territory?.name ?? territoryText].filter(Boolean).join(" → ");
    if (errors.length || !product || !territory) {
      results.push({ row, status: "error", name, errors });
      continue;
    }
    results.push({ row, status: "ready", name: `${name} (${quantityLabel(quantity,product)})`, errors: [] });
    const note = cell(HEADERS.note);
    inputs.set(row, { territoryId: territory.id, territoryName: territory.name, productId: product.id, productName: product.name, quantity, ...(note ? { note } : {}) });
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
  };
}
