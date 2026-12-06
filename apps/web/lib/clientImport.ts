/**
 * Excel import of doctors, chemists, stockists and farms — the web half of
 * `apps/api/src/services/client-import.service.ts`.
 *
 * The server owns the columns, the rules and the duplicate check; this file
 * only moves rows to it and turns its verdict into something an admin can act
 * on: a preview, the import, and an error report to fix and re-upload.
 */
import * as XLSX from "xlsx";
import { api, apiBlob } from "./apiClient";

export type ClientImportType = "doctor" | "chemist" | "stockist" | "farm";

export const CLIENT_IMPORT: Record<ClientImportType, { path: string; plural: string; signature: string; file: string }> = {
  doctor: { path: "/doctors", plural: "doctors", signature: "MGAVENZA_CLIENTS_DOCTOR_V2", file: "doctors-upload-template.xlsx" },
  chemist: { path: "/chemists", plural: "chemists", signature: "MGAVENZA_CLIENTS_CHEMIST_V2", file: "chemists-upload-template.xlsx" },
  stockist: { path: "/stockists", plural: "stockists", signature: "MGAVENZA_CLIENTS_STOCKIST_V2", file: "stockists-upload-template.xlsx" },
  farm: { path: "/farms", plural: "farms", signature: "MGAVENZA_CLIENTS_FARM_V2", file: "farms-upload-template.xlsx" },
};

export type ImportRow = { row: number; values: Record<string, string> };
export type ImportVerdict = {
  row: number;
  status: "ready" | "error" | "duplicate";
  name: string;
  errors: Array<{ column: string; message: string }>;
  duplicateOf?: { code: string | null; name: string };
};
export type ImportPreview = {
  summary: { total: number; ready: number; errors: number; duplicates: number };
  rows: ImportVerdict[];
  token: string | null;
};
export type ImportResult = {
  created: Array<{ row: number; code: string | null; name: string }>;
  failed: Array<{ row: number; name: string; message: string }>;
  skipped: ImportVerdict[];
  summary: { created: number; failed: number; skipped: number };
};

export async function downloadClientTemplate(type: ClientImportType) {
  const blob = await apiBlob(`${CLIENT_IMPORT[type].path}/bulk/template`);
  saveBlob(blob, CLIENT_IMPORT[type].file);
}

export const previewClientImport = (type: ClientImportType, rows: ImportRow[]) =>
  api<ImportPreview>(`${CLIENT_IMPORT[type].path}/bulk/validate`, { method: "POST", body: { rows } });

export const commitClientImport = (type: ClientImportType, rows: ImportRow[], token: string) =>
  api<ImportResult>(`${CLIENT_IMPORT[type].path}/bulk/commit`, { method: "POST", body: { rows, token } });

/** One line per problem, e.g. "GST no: is required; Phone: must be 10 digits". */
export const reasonFor = (verdict: Pick<ImportVerdict, "errors">) =>
  verdict.errors.map((e) => `${e.column}: ${e.message}`).join("; ");

/**
 * The rows that were not imported, in the template's own columns plus a
 * "Reason" column — fix them in place and upload the same file again.
 */
export function errorReportRows(
  rows: ImportRow[],
  problems: Array<{ row: number; reason: string }>,
): Array<Record<string, string>> {
  const byRow = new Map(rows.map((r) => [r.row, r.values]));
  const headers = rows[0] ? Object.keys(rows[0].values) : [];
  return problems
    .sort((a, b) => a.row - b.row)
    .map(({ row, reason }) => {
      const values = byRow.get(row) ?? {};
      return { "Excel row": String(row), Reason: reason, ...Object.fromEntries(headers.map((h) => [h, values[h] ?? ""])) };
    });
}

export function downloadErrorReport(type: ClientImportType, report: Array<Record<string, string>>) {
  downloadRowsToFix(`${CLIENT_IMPORT[type].plural}-rows-to-fix`, report);
}

/** Any import's rejected rows, as `<stem>-<date>.xlsx`. */
export function downloadRowsToFix(stem: string, report: Array<Record<string, string>>) {
  const sheet = XLSX.utils.json_to_sheet(report);
  sheet["!cols"] = Object.keys(report[0] ?? {}).map((h) => ({ wch: h === "Reason" ? 60 : Math.max(12, h.length + 2) }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Rows to fix");
  const stamp = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(book, `${stem}-${stamp}.xlsx`);
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
