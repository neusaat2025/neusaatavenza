import ExcelJS from "exceljs";

import type { ReportColumn, ReportDefinition, ReportFilters, ReportRow } from "../types.js";

/**
 * One workbook renderer for every report, driven by `definition.columns`.
 *
 * Replaces five hand-written builders that each repeated the same styling. The
 * styling itself is kept identical to what shipped before — indigo header band,
 * `₹#,##0.00` money, `en-IN` dates — because customers already recognise it.
 */

/** One day in milliseconds. */
const DAY_MS = 24 * 60 * 60 * 1000;

export function newWorkbook(): ExcelJS.Workbook {
  const w = new ExcelJS.Workbook();
  w.creator = "Neusaat Avenza";
  w.created = new Date();
  w.modified = new Date();
  return w;
}

export function styleHeaderRow(sheet: ExcelJS.Worksheet, labels: string[]): void {
  const row = sheet.addRow(labels);
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF4F46E5" } };
    cell.alignment = { vertical: "middle", horizontal: "center" };
    cell.border = { bottom: { style: "thin", color: { argb: "FFE5E7EB" } } };
  });
  row.height = 20;
}

export function autoWidth(sheet: ExcelJS.Worksheet, minWidth = 12, maxWidth = 50): void {
  sheet.columns.forEach((col) => {
    let max = minWidth;
    col.eachCell?.({ includeEmpty: false }, (cell) => {
      const len = String(cell.value ?? "").length;
      if (len > max) max = len;
    });
    col.width = Math.min(max + 2, maxWidth);
  });
}

export function fmtDate(d: Date | string | null | undefined): string {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export function fmtDateTime(d: Date | string | null | undefined): string {
  if (!d) return "—";
  return new Date(d).toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** The Excel number format for a column type, or none for plain text. */
function numFmt(type: ReportColumn["type"]): string | undefined {
  switch (type) {
    case "money":
      return '"₹"#,##0.00';
    case "number":
      return "#,##0";
    case "percent":
      return "0.0%";
    default:
      return undefined;
  }
}

/**
 * A cell value, coerced so Excel treats it as the right kind of thing.
 *
 * Dates are written as strings rather than as Excel dates on purpose: the
 * `en-IN` `dd Mon yyyy` rendering is what the existing reports produce and what
 * customers reconcile against, and a real Excel date would display in the
 * opening machine's locale — which for a report mailed to a UK head office
 * silently becomes mm/dd.
 */
function cellValue(row: ReportRow, col: ReportColumn): unknown {
  const raw = row[col.key];
  if (raw === null || raw === undefined) {
    // An em dash for anything a person reads, so a gap is visibly deliberate.
    // Numeric columns stay genuinely empty instead: an em dash there is text,
    // and one text cell in a column turns the customer's SUM into zero.
    const numeric = col.type === "number" || col.type === "money" || col.type === "percent";
    return numeric ? null : "—";
  }

  switch (col.type) {
    case "date":
      return fmtDate(raw as Date);
    case "datetime":
      return fmtDateTime(raw as Date);
    case "money":
    case "number":
    case "percent":
      return typeof raw === "number" ? raw : Number(raw);
    default:
      return raw;
  }
}

export interface RenderMeta {
  generatedBy: string;
  generatedAt: Date;
  filters: ReportFilters;
  tenantName?: string;
}

/**
 * The data sheet plus a "Report Info" sheet.
 *
 * The table starts at A1 with no title rows above it, deliberately: HO pivots
 * these, and a merged title band is exactly what breaks a pivot range. Anything
 * a human needs to know about how the file was produced goes on the second
 * sheet instead, where it cannot get in the way.
 */
export function renderWorkbook(
  definition: ReportDefinition,
  rows: ReportRow[],
  meta: RenderMeta,
): ExcelJS.Workbook {
  const workbook = newWorkbook();
  const sheet = workbook.addWorksheet(sheetName(definition.name));

  styleHeaderRow(sheet, definition.columns.map((c) => c.header));

  for (const row of rows) {
    const added = sheet.addRow(definition.columns.map((c) => cellValue(row, c)));
    definition.columns.forEach((col, i) => {
      const format = numFmt(col.type);
      if (format) added.getCell(i + 1).numFmt = format;
    });
  }

  autoWidth(sheet);
  for (const [i, col] of definition.columns.entries()) {
    if (col.width) sheet.getColumn(i + 1).width = col.width;
  }
  // Freeze the header so a long register stays readable while scrolling.
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  if (rows.length) {
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: definition.columns.length } };
  }

  addInfoSheet(workbook, definition, rows.length, meta);
  return workbook;
}

function addInfoSheet(
  workbook: ExcelJS.Workbook,
  definition: ReportDefinition,
  rowCount: number,
  meta: RenderMeta,
): void {
  const info = workbook.addWorksheet("Report Info");
  info.columns = [{ width: 22 }, { width: 60 }];

  const lines: Array<[string, string]> = [
    ["Report", definition.name],
    ["Description", definition.description],
    ...(meta.tenantName ? ([["Company", meta.tenantName]] as Array<[string, string]>) : []),
    ["Period", describePeriod(meta.filters)],
    ["Rows", String(rowCount)],
    ["Generated by", meta.generatedBy],
    ["Generated at", fmtDateTime(meta.generatedAt)],
  ];

  for (const [label, value] of lines) {
    const row = info.addRow([label, value]);
    row.getCell(1).font = { bold: true };
  }
}

/** A human sentence for the period actually applied. */
export function describePeriod(filters: ReportFilters): string {
  if (filters.month) {
    const [year, month] = filters.month.split("-");
    const date = new Date(Number(year), Number(month) - 1, 1);
    return date.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
  }
  // `to` is the exclusive next-day boundary, so the last included day is one day
  // back. A full day, not a millisecond: `to - 1ms` lands at 23:59:59.999 UTC,
  // which `en-IN` formatting renders in IST as the *following* day — so the
  // report would claim to cover a day it excludes.
  const lastDay = new Date(filters.to.getTime() - DAY_MS);
  return `${fmtDate(filters.from)} to ${fmtDate(lastDay)}`;
}

/**
 * Excel forbids `\ / ? * [ ] :` in a sheet name and caps it at 31 characters.
 * A name that breaks either rule produces a file Excel refuses to open, which
 * looks like a corrupt download rather than a naming problem.
 */
export function sheetName(name: string): string {
  return name.replace(/[\\/?*[\]:]/g, "-").slice(0, 31);
}
