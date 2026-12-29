import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import ExcelJS from "exceljs";
import type { TargetPeriodType } from "./target-period.js";

export const TARGET_UPLOAD_LIMIT = 5 * 1024 * 1024;
export const TARGET_TEMPLATE_MAX_ROWS = 2000;
export const TARGET_FIRST_ROW = 6;
const MAX_AMOUNT = 1_000_000_000;
const TEMPLATE_KIND = "avenza.sales-targets.v1";
const HEADERS = ["Headquarter", "Reporting manager", "Rep name", "Rep ID (do not edit)", "Target (INR)"];
const INSTRUCTIONS = "Edit only the blue Target column. Enter a number from 0 to 1,000,000,000, with up to 2 decimal places. Zero is allowed; blanks and formulas are not.";
const RULES = "Keep every rep, header and sheet unchanged. Totals are calculated in Avenza. Upload from the same account and period within 7 days. Any error prevents the entire import.";

export interface TargetTemplateRow {
  repId: string;
  repName: string;
  territoryId: string | null;
  territoryName: string;
  managerId: string | null;
  managerName: string;
  amount: number;
  /** Includes row identity as well as updatedAt, so delete/recreate is stale. */
  version: string | null;
}

export interface TargetTemplateSnapshot {
  tenantId: string;
  userId: string;
  period: { type: TargetPeriodType; key: string; label: string; start: string; end: string };
  settings: { periodType: TargetPeriodType; fiscalStartMonth: number };
  rows: TargetTemplateRow[];
}

interface Manifest extends TargetTemplateSnapshot {
  kind: typeof TEMPLATE_KIND;
  nonce: string;
  issuedAt: number;
  expiresAt: number;
}

export interface TargetUploadIssue { row: number | null; column: string; repName?: string; reason: string }
export interface TargetUploadSummary {
  imported: number;
  failed: number;
  notImported: number;
  totalRows: number;
  errors: TargetUploadIssue[];
}

export class TargetUploadError extends Error {
  constructor(message: string, public summary: TargetUploadSummary = failureSummary(0, [{ row: null, column: "File", reason: message }]), public statusCode = 422) {
    super(message);
  }
}

export function failureSummary(totalRows: number, errors: TargetUploadIssue[]): TargetUploadSummary {
  const failed = new Set(errors.flatMap((e) => e.row === null ? [] : [e.row])).size;
  return { imported: 0, totalRows, failed, notImported: Math.max(0, totalRows - failed), errors };
}

function signature(payload: string, secret: string) {
  // Domain separation prevents tokens for other features being valid templates.
  return createHmac("sha256", secret).update(`${TEMPLATE_KIND}\n${payload}`).digest("hex");
}

function fixedRows(period: TargetTemplateSnapshot["period"]): string[][] {
  return [["Avenza - Sales Targets"], [`${period.label} | ${period.type} | ${period.key}`], [INSTRUCTIONS], [RULES], HEADERS];
}

export async function createTargetWorkbook(snapshot: TargetTemplateSnapshot, secret: string, now = Date.now()): Promise<Buffer> {
  if (!snapshot.rows.length || snapshot.rows.length > TARGET_TEMPLATE_MAX_ROWS) {
    throw new TargetUploadError(`The template needs between 1 and ${TARGET_TEMPLATE_MAX_ROWS} reps. Narrow your planning scope if necessary.`);
  }
  const manifest: Manifest = { ...snapshot, kind: TEMPLATE_KIND, nonce: randomBytes(16).toString("hex"), issuedAt: now, expiresAt: now + 7 * 86400_000 };
  const payload = JSON.stringify(manifest);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Avenza";
  const sheet = workbook.addWorksheet("Sales Targets", { views: [{ state: "frozen", ySplit: 5, xSplit: 0 }] });
  sheet.columns = [{ width: 28 }, { width: 28 }, { width: 28 }, { width: 32 }, { width: 24 }];
  for (const values of fixedRows(snapshot.period)) sheet.addRow(values);
  for (let row = 1; row <= 4; row++) sheet.mergeCells(row, 1, row, 5);
  sheet.getRow(1).height = 32;
  sheet.getRow(2).height = 26;
  sheet.getRow(3).height = 36;
  sheet.getRow(4).height = 36;
  sheet.getRow(5).height = 30;
  sheet.getCell("A1").font = { name: "Calibri", size: 18, bold: true, color: { argb: "FF007F80" } };
  sheet.getCell("A2").font = { name: "Calibri", bold: true, size: 12 };
  for (const r of [3, 4]) sheet.getCell(`A${r}`).alignment = { wrapText: true, vertical: "middle" };
  sheet.getRow(5).eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF007F80" } };
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
  });
  snapshot.rows.forEach((rep) => {
    const row = sheet.addRow([rep.territoryName, rep.managerName, rep.repName, rep.repId, rep.amount]);
    row.height = 28;
    row.eachCell((cell) => { cell.alignment = { vertical: "middle" }; cell.protection = { locked: true }; });
    const target = row.getCell(5);
    target.protection = { locked: false };
    target.font = { color: { argb: "FF164CBB" } };
    target.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF4FF" } };
    target.numFmt = '#,##0.00';
    target.dataValidation = {
      type: "decimal", operator: "between", formulae: [0, MAX_AMOUNT], allowBlank: false,
      showErrorMessage: true, errorStyle: "stop", errorTitle: "Invalid target",
      error: "Enter a number between 0 and 1,000,000,000. No text, blanks or formulas.",
      showInputMessage: true, promptTitle: "Target in rupees", prompt: "Use up to 2 decimal places. Zero is allowed.",
    };
  });
  sheet.autoFilter = { from: "A5", to: `E${5 + snapshot.rows.length}` };
  // Protection is an editing aid; the signed manifest + server checks enforce integrity.
  await sheet.protect(randomBytes(16).toString("hex"), { spinCount: 1000, selectLockedCells: true, selectUnlockedCells: true, autoFilter: true });
  const meta = workbook.addWorksheet("_Template", { state: "veryHidden" });
  meta.addRow([TEMPLATE_KIND]);
  meta.addRow([signature(payload, secret)]);
  // Excel strings are limited to 32,767 characters. Do not put a whole roster in one cell.
  for (let i = 0; i < payload.length; i += 16000) meta.addRow([payload.slice(i, i + 16000)]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/** Bound both compressed and inflated data BEFORE giving the archive to ExcelJS.
 * Reject macros/embedded objects, external links and oversized worksheet coordinates.
 * Do not trust ZIP size declarations: inflate with an actual output limit as well.
 */
export function checkTargetArchive(buffer: Buffer, { maxRow = TARGET_TEMPLATE_MAX_ROWS + 5, columns = /^[A-E]$/, extraParts = /$^/, message = "Use an unmodified .xlsx template downloaded from Sales Targets. The file is invalid, unsupported or too large." }: { maxRow?: number; columns?: RegExp; extraParts?: RegExp; message?: string } = {}): void {
  const invalid = () => new TargetUploadError(message);
  try {
    if (buffer.length < 22 || buffer.length > TARGET_UPLOAD_LIMIT || buffer.readUInt32LE(0) !== 0x04034b50) throw invalid();
    let end = buffer.length - 22;
    for (; end >= Math.max(0, buffer.length - 65557); end--) {
      if (buffer.readUInt32LE(end) === 0x06054b50 && end + 22 + buffer.readUInt16LE(end + 20) === buffer.length) break;
    }
    if (end < 0 || buffer.readUInt16LE(end + 4) !== 0 || buffer.readUInt16LE(end + 6) !== 0) throw invalid();
    const count = buffer.readUInt16LE(end + 10);
    if (!count || count > 80 || buffer.readUInt16LE(end + 8) !== count) throw invalid();
    let offset = buffer.readUInt32LE(end + 16);
    if (offset + buffer.readUInt32LE(end + 12) !== end) throw invalid();
    let total = 0;
    const names = new Set<string>();
    for (let i = 0; i < count; i++) {
      if (buffer.readUInt32LE(offset) !== 0x02014b50) throw invalid();
      const flags = buffer.readUInt16LE(offset + 8), method = buffer.readUInt16LE(offset + 10);
      const size = buffer.readUInt32LE(offset + 20), expanded = buffer.readUInt32LE(offset + 24);
      const nameLength = buffer.readUInt16LE(offset + 28);
      const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
      const local = buffer.readUInt32LE(offset + 42);
      offset += 46 + nameLength + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
      if (names.has(name) || name.includes("..") || name.includes("\\") || (flags & 1) || ![0, 8].includes(method)) throw invalid();
      names.add(name);
      if (!name.endsWith("/") && !/\.(xml|rels)$/.test(name) && !extraParts.test(name)) throw invalid();
      if (/externalLinks|embeddings|vba|activeX|connections/i.test(name)) throw invalid();
      if (expanded > 16 * 1024 * 1024 || total + expanded > 16 * 1024 * 1024) throw invalid();
      if (buffer.readUInt32LE(local) !== 0x04034b50 || buffer.readUInt16LE(local + 8) !== method) throw invalid();
      const localNameLength = buffer.readUInt16LE(local + 26);
      if (buffer.subarray(local + 30, local + 30 + localNameLength).toString("utf8") !== name) throw invalid();
      const start = local + 30 + localNameLength + buffer.readUInt16LE(local + 28);
      if (start + size > end) throw invalid();
      const compressed = buffer.subarray(start, start + size);
      const bytes = method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: 16 * 1024 * 1024 - total });
      if (bytes.length !== expanded) throw invalid();
      total += bytes.length;
      const xml = bytes.toString("utf8");
      if (/<!DOCTYPE|<!ENTITY|TargetMode\s*=\s*["']External["']/i.test(xml)) throw invalid();
      if (name.startsWith("xl/worksheets/") && name.endsWith(".xml")) {
        for (const match of xml.matchAll(/\br=["']([A-Z]*)(\d+)["']/g)) {
          if (Number(match[2]) > maxRow || (match[1] && !columns.test(match[1]))) throw invalid();
        }
      }
    }
    if (offset !== end || !names.has("xl/workbook.xml")) throw invalid();
  } catch (error) {
    if (error instanceof TargetUploadError) throw error;
    throw invalid();
  }
}

export async function readTargetWorkbook(buffer: Buffer, secret: string, identity: { tenantId: string; userId: string; periodType: string; periodKey: string }, now = Date.now()) {
  checkTargetArchive(buffer);
  const workbook = new ExcelJS.Workbook();
  try { await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer); }
  catch { throw new TargetUploadError("Excel could not read this file. Download a new Sales Targets template and save it as .xlsx."); }
  const sheet = workbook.getWorksheet("Sales Targets"), meta = workbook.getWorksheet("_Template");
  if (workbook.worksheets.length !== 2 || !sheet || !meta || meta.rowCount > 128 || meta.columnCount !== 1 || meta.getCell("A1").value !== TEMPLATE_KIND) {
    throw new TargetUploadError("Wrong or modified template. Download the template from this Sales Targets menu; files from other menus are not accepted.");
  }
  const chunks: string[] = [];
  for (let r = 3; r <= meta.rowCount; r++) {
    const value = meta.getCell(r, 1).value;
    if (typeof value !== "string") throw new TargetUploadError("Template identification was modified. Download a new template.");
    chunks.push(value);
  }
  const payload = chunks.join("");
  const given = meta.getCell("A2").value;
  const expected = signature(payload, secret);
  if (typeof given !== "string" || !/^[a-f0-9]{64}$/.test(given) || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
    throw new TargetUploadError("Template identification is invalid or has been modified. Download a new Sales Targets template.");
  }
  let manifest: Manifest;
  try { manifest = JSON.parse(payload) as Manifest; }
  catch { throw new TargetUploadError("Invalid template identification. Download a new template."); }
  if (manifest.kind !== TEMPLATE_KIND || manifest.tenantId !== identity.tenantId || manifest.userId !== identity.userId) {
    throw new TargetUploadError("This template belongs to another account or organisation. Download your own Sales Targets template.");
  }
  if (manifest.period.type !== identity.periodType || manifest.period.key !== identity.periodKey) throw new TargetUploadError("The template period does not match the selected period. Select the matching period or download a new template.");
  if (manifest.expiresAt < now || manifest.issuedAt > now) throw new TargetUploadError("This template has expired. Download a fresh template (valid for 7 days).");
  const errors: TargetUploadIssue[] = [];
  const add = (row: number | null, column: string, reason: string, repName?: string) => errors.push({ row, column, reason, ...(repName ? { repName } : {}) });
  const count = manifest.rows.length;
  if (count < 1 || count > TARGET_TEMPLATE_MAX_ROWS) throw new TargetUploadError("Invalid template size.");
  if (sheet.rowCount !== count + 5 || sheet.columnCount !== 5 || sheet.state !== "visible" || meta.state !== "veryHidden") add(null, "Structure", "Rows, columns or sheet visibility were changed. Keep the complete downloaded template.");
  const merges = [...sheet.model.merges].sort();
  if (JSON.stringify(merges) !== JSON.stringify(["A1:E1", "A2:E2", "A3:E3", "A4:E4"])) add(null, "Structure", "Merged cells were changed. Download a new template.");
  fixedRows(manifest.period).forEach((values, i) => values.forEach((value, j) => {
    const cell = sheet.getCell(i + 1, j + 1);
    const legacyHeader = i === 4 && j === 0 && cell.value === "Territory" && value === "Headquarter";
    if (cell.value !== value && !legacyHeader) add(null, "Headers / instructions", `Cell ${cell.address} was modified. Restore it using a fresh template.`);
  }));
  const entries = manifest.rows.map((rep, i) => {
    const row = TARGET_FIRST_ROW + i;
    [rep.territoryName, rep.managerName, rep.repName, rep.repId].forEach((value, j) => {
      if (sheet.getCell(row, j + 1).value !== value) add(row, HEADERS[j]!, "Read-only value was changed, or rows were added, removed, duplicated or reordered. Download a fresh template.", rep.repName);
    });
    const cell = sheet.getCell(row, 5);
    const amount = cell.value;
    if (typeof amount !== "number" || !Number.isFinite(amount)) add(row, "Target (INR)", "Enter a number, not text, a blank, a date or a formula.", rep.repName);
    else if (amount < 0 || amount > MAX_AMOUNT) add(row, "Target (INR)", "Target must be between 0 and 1,000,000,000.", rep.repName);
    else if (!/^\d+(?:\.\d{1,2})?$/.test(String(amount))) add(row, "Target (INR)", "Use no more than 2 decimal places.", rep.repName);
    const rule = cell.dataValidation;
    // Compare the effective XLSX rule, not its optional XML attributes. Saving
    // in Excel can omit defaults: errorStyle='stop', operator='between' and
    // allowBlank=false. ExcelJS restores operator on read but not errorStyle.
    // A missing rule still fails type/formula checks; an explicit warning,
    // disabled error alert or changed bound must not be treated as a default.
    const operator = rule?.operator ?? "between";
    const errorStyle = rule?.errorStyle ?? "stop";
    if (
      rule?.type !== "decimal" || operator !== "between" || rule.allowBlank === true ||
      rule.showErrorMessage !== true || errorStyle !== "stop" ||
      Number(rule.formulae?.[0]) !== 0 || Number(rule.formulae?.[1]) !== MAX_AMOUNT
    ) add(row, "Target validation", "Excel column validation was removed or changed. Download a fresh template and paste values only.", rep.repName);
    return { repId: rep.repId, amount: amount as number };
  });
  if (errors.length) throw new TargetUploadError("Nothing imported. Fix the listed errors and upload the complete template again.", failureSummary(count, errors));
  return { manifest, entries };
}

export function validateTargetSnapshot(original: TargetTemplateSnapshot, current: TargetTemplateSnapshot): void {
  const errors: TargetUploadIssue[] = [];
  if (JSON.stringify(original.period) !== JSON.stringify(current.period) || JSON.stringify(original.settings) !== JSON.stringify(current.settings)) {
    errors.push({ row: null, column: "Period", reason: "Sales Targets settings or period dates changed. Download a new template." });
  }
  const currentRows = new Map(current.rows.map((row) => [row.repId, row]));
  if (current.rows.length !== original.rows.length || current.rows.some((r) => !original.rows.some((o) => o.repId === r.repId))) {
    errors.push({ row: null, column: "Rep options", reason: "The available reps changed. Download a new template with the current team." });
  }
  original.rows.forEach((row, i) => {
    const fresh = currentRows.get(row.repId);
    const issue = (column: string, reason: string) => errors.push({ row: i + TARGET_FIRST_ROW, column, reason, repName: row.repName });
    if (!fresh) issue("Rep", "Rep is inactive, removed or no longer in your permitted team. Download a new template.");
    else {
      if (fresh.version !== row.version || fresh.amount !== row.amount) issue("Target (INR)", "Target changed since this template was downloaded. Download a new template to avoid overwriting newer work.");
      const { amount: _a, version: _v, ...mapping } = fresh;
      const { amount: _b, version: _w, ...oldMapping } = row;
      if (JSON.stringify(mapping) !== JSON.stringify(oldMapping)) issue("Rep / territory / manager", "Rep details or reporting/territory mapping changed. Download a fresh template.");
    }
  });
  if (errors.length) throw new TargetUploadError("Nothing imported. This template is out of date.", failureSummary(original.rows.length, errors), 409);
}
