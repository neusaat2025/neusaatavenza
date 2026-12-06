import PDFDocument from "pdfkit";

import type { ReportColumn, ReportDefinition, ReportRow } from "../types.js";
import { describePeriod, fmtDate, fmtDateTime, type RenderMeta } from "./excel.js";

/**
 * A branded, paginated table renderer.
 *
 * PDF is deliberately not offered for every report — a PDF of a 5,000-row sales
 * grid helps nobody. It is for the documents that get **printed, signed or
 * filed**: the DCR statement a manager countersigns, the TA/DA claim that goes
 * to accounts, and the sample accountability statement UCPMP 2024 makes
 * auditable.
 *
 * `hr-report.service.ts` already draws a PDF with pdfkit, but it is a sequence
 * of `doc.text()` calls with no table, no pagination and no branding — fine for
 * a one-page escalation memo, no use here. This is the missing primitive.
 */

const PAGE_MARGIN = 40;
const ROW_HEIGHT = 18;
const HEADER_HEIGHT = 22;
const FOOTER_SPACE = 46;

const INK = "#111827";
const MUTED = "#6B7280";
const BRAND = "#4F46E5";
const HAIRLINE = "#E5E7EB";
const ZEBRA = "#F9FAFB";

export interface PdfOptions {
  /**
   * Draw a signature block at the end.
   *
   * Pass the labels that belong under the rules — `["Representative", "Manager"]`
   * for a DCR statement, `["Prepared by", "Approved by", "Accounts"]` for a
   * claim. These documents exist to be signed, and a statement with nowhere to
   * sign gets printed and then hand-ruled.
   */
  signatures?: string[];
  /** Wide registers need the extra width; the default is portrait. */
  landscape?: boolean;
  /** Shown under the title, e.g. the rep and month a statement covers. */
  subtitle?: string;
}

/** How much horizontal space each column gets, in points. */
export function columnWidths(columns: ReportColumn[], usable: number): number[] {
  // `width` is an Excel character count; treated here as a relative weight so a
  // definition does not need a second set of numbers for PDF.
  const weights = columns.map((c) => c.width ?? 14);
  const total = weights.reduce((a, b) => a + b, 0);
  return weights.map((w) => (w / total) * usable);
}

function isNumeric(col: ReportColumn): boolean {
  return col.type === "number" || col.type === "money" || col.type === "percent";
}

/** The printed form of a cell. Mirrors the workbook's formatting choices. */
export function cellText(row: ReportRow, col: ReportColumn): string {
  const raw = row[col.key];
  if (raw === null || raw === undefined) return "—";

  switch (col.type) {
    case "date":
      return fmtDate(raw as Date);
    case "datetime":
      return fmtDateTime(raw as Date);
    case "money":
      return `₹${Number(raw).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    case "number":
      return Number(raw).toLocaleString("en-IN");
    case "percent":
      return `${(Number(raw) * 100).toFixed(1)}%`;
    default:
      return String(raw);
  }
}

type Doc = InstanceType<typeof PDFDocument>;

export function renderPdf(
  definition: ReportDefinition,
  rows: ReportRow[],
  meta: RenderMeta,
  options: PdfOptions = {},
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      layout: options.landscape ? "landscape" : "portrait",
      margin: PAGE_MARGIN,
      // Required to write "Page n of m": the total is not known until the last
      // row is laid out, so the footers are filled in at the end.
      bufferPages: true,
      info: { Title: definition.name, Author: "Neusaat Avenza" },
    });

    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    try {
      const usable = doc.page.width - PAGE_MARGIN * 2;
      const widths = columnWidths(definition.columns, usable);
      const bottom = doc.page.height - PAGE_MARGIN - FOOTER_SPACE;

      drawTitle(doc, definition, meta, options, usable, rows.length);
      let y = doc.y + 8;
      y = drawHeaderRow(doc, definition.columns, widths, y);

      for (const [index, row] of rows.entries()) {
        if (y + ROW_HEIGHT > bottom) {
          doc.addPage();
          y = PAGE_MARGIN;
          // Repeat the header: a table continuing onto page 4 with no column
          // labels is unreadable on paper, where you cannot scroll back.
          y = drawHeaderRow(doc, definition.columns, widths, y);
        }
        y = drawRow(doc, definition.columns, widths, row, y, index);
      }

      if (rows.length === 0) {
        doc.fillColor(MUTED).fontSize(10).text("No rows for this selection.", PAGE_MARGIN, y + 8);
        y += 24;
      }

      if (options.signatures?.length) {
        drawSignatures(doc, options.signatures, y, usable, bottom);
      }

      drawFooters(doc, definition, meta);
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

function drawTitle(
  doc: Doc,
  definition: ReportDefinition,
  meta: RenderMeta,
  options: PdfOptions,
  usable: number,
  rowCount: number,
): void {
  doc.fillColor(BRAND).fontSize(9).font("Helvetica-Bold");
  doc.text((meta.tenantName ?? "Neusaat Avenza").toUpperCase(), PAGE_MARGIN, PAGE_MARGIN, {
    width: usable,
    characterSpacing: 0.6,
  });

  doc.fillColor(INK).fontSize(17).font("Helvetica-Bold");
  doc.text(definition.name, PAGE_MARGIN, doc.y + 2, { width: usable });

  if (options.subtitle) {
    doc.fillColor(INK).fontSize(10).font("Helvetica");
    doc.text(options.subtitle, PAGE_MARGIN, doc.y + 1, { width: usable });
  }

  // The filter summary. Without it a printed report is unattributable — two
  // copies of the same statement for different months look identical.
  doc.fillColor(MUTED).fontSize(8.5).font("Helvetica");
  const summary = [
    describePeriod(meta.filters),
    `${rowCount} ${rowCount === 1 ? "row" : "rows"}`,
    `Generated by ${meta.generatedBy} on ${fmtDateTime(meta.generatedAt)}`,
  ].join("  ·  ");
  doc.text(summary, PAGE_MARGIN, doc.y + 3, { width: usable });

  const ruleY = doc.y + 6;
  doc.moveTo(PAGE_MARGIN, ruleY).lineTo(PAGE_MARGIN + usable, ruleY).lineWidth(0.8).stroke(BRAND);
  doc.y = ruleY;
}

function drawHeaderRow(doc: Doc, columns: ReportColumn[], widths: number[], y: number): number {
  const total = widths.reduce((a, b) => a + b, 0);
  doc.rect(PAGE_MARGIN, y, total, HEADER_HEIGHT).fill(BRAND);

  doc.fillColor("#FFFFFF").fontSize(8.5).font("Helvetica-Bold");
  let x = PAGE_MARGIN;
  columns.forEach((col, i) => {
    doc.text(col.header, x + 4, y + 7, {
      width: widths[i]! - 8,
      align: isNumeric(col) ? "right" : "left",
      lineBreak: false,
      ellipsis: true,
    });
    x += widths[i]!;
  });

  return y + HEADER_HEIGHT;
}

function drawRow(
  doc: Doc,
  columns: ReportColumn[],
  widths: number[],
  row: ReportRow,
  y: number,
  index: number,
): number {
  const total = widths.reduce((a, b) => a + b, 0);
  // Zebra striping, because reading across a wide row on paper is where the eye
  // slips a line.
  if (index % 2 === 1) doc.rect(PAGE_MARGIN, y, total, ROW_HEIGHT).fill(ZEBRA);

  doc.fillColor(INK).fontSize(8.5).font("Helvetica");
  let x = PAGE_MARGIN;
  columns.forEach((col, i) => {
    doc.text(cellText(row, col), x + 4, y + 5, {
      width: widths[i]! - 8,
      align: isNumeric(col) ? "right" : "left",
      // Fixed row height: a wrapped cell would silently overlap the row beneath.
      lineBreak: false,
      ellipsis: true,
    });
    x += widths[i]!;
  });

  doc.moveTo(PAGE_MARGIN, y + ROW_HEIGHT)
    .lineTo(PAGE_MARGIN + total, y + ROW_HEIGHT)
    .lineWidth(0.4)
    .stroke(HAIRLINE);

  return y + ROW_HEIGHT;
}

function drawSignatures(
  doc: Doc,
  labels: string[],
  y: number,
  usable: number,
  bottom: number,
): void {
  const needed = 60;
  let top = y + 28;
  // Never split a signature block across a page break — half a rule at the foot
  // of one page and a label at the head of the next is not a signable document.
  if (top + needed > bottom) {
    doc.addPage();
    top = PAGE_MARGIN + 20;
  }

  const slot = usable / labels.length;
  labels.forEach((label, i) => {
    const x = PAGE_MARGIN + slot * i;
    const ruleY = top + 26;
    doc.moveTo(x, ruleY).lineTo(x + slot - 24, ruleY).lineWidth(0.6).stroke(INK);
    doc.fillColor(MUTED).fontSize(8).font("Helvetica");
    doc.text(label, x, ruleY + 4, { width: slot - 24 });
  });
}

function drawFooters(doc: Doc, definition: ReportDefinition, meta: RenderMeta): void {
  const range = doc.bufferedPageRange();

  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);

    const y = doc.page.height - PAGE_MARGIN - 12;
    const usable = doc.page.width - PAGE_MARGIN * 2;

    doc.moveTo(PAGE_MARGIN, y - 8)
      .lineTo(PAGE_MARGIN + usable, y - 8)
      .lineWidth(0.4)
      .stroke(HAIRLINE);

    doc.fillColor(MUTED).fontSize(7.5).font("Helvetica");
    doc.text(`${meta.tenantName ?? "Neusaat Avenza"} · ${definition.name}`, PAGE_MARGIN, y, {
      width: usable / 2,
      lineBreak: false,
    });
    doc.text(`Page ${i - range.start + 1} of ${range.count}`, PAGE_MARGIN + usable / 2, y, {
      width: usable / 2,
      align: "right",
      lineBreak: false,
    });
  }
}
