/**
 * Excel template generation and validation (SheetJS).
 *
 * Every template has three sheets:
 *   1. Data sheet  — pre-populated with existing records; users edit here
 *   2. "How to Use" sheet — column guide, rules, examples (read-only for users)
 *   3. "_meta" (hidden) — signature string for upload validation
 *
 * On upload the signature is verified before any data is read, ensuring only
 * templates downloaded from this app are accepted.
 */
import * as XLSX from "xlsx";

const META_SHEET = "_meta";
const HOW_TO_SHEET = "How to Use";

export interface ExcelColumnGuide {
  column: string;
  required: boolean;
  type: string;
  description: string;
  example: string;
}

export interface ExcelTemplateConfig {
  /** Unique per-template signature, e.g. "NEUSAAT_PRODUCTS_V1" */
  signature: string;
  /** Downloaded filename */
  filename: string;
  dataSheet: {
    name: string;
    /** Column headers (row 1) */
    headers: string[];
    /** Pre-populated data rows (existing records + trailing blank rows) */
    rows: (string | number | null)[][];
    /** Column widths in characters */
    columnWidths: number[];
  };
  /** Instructions displayed in the "How to Use" sheet */
  instructions: {
    title: string;
    rules: string[];
    columns: ExcelColumnGuide[];
  };
  /** Optional read-only reference sheets; never parsed as upload data. */
  referenceSheets?: Array<{
    name: string;
    headers: string[];
    rows: (string | number | null)[][];
    columnWidths: number[];
  }>;
}

/** Download an Excel template (.xlsx) */
export function downloadExcelTemplate(config: ExcelTemplateConfig): void {
  const wb = XLSX.utils.book_new();

  /* ── Sheet 1: Data ─────────────────────────────────────────────────────── */
  const dataRows = [config.dataSheet.headers, ...config.dataSheet.rows];
  const wsData = XLSX.utils.aoa_to_sheet(dataRows);
  wsData["!cols"] = config.dataSheet.columnWidths.map((w) => ({ wch: w }));
  // Freeze the header row
  wsData["!freeze"] = { xSplit: 0, ySplit: 1, topLeftCell: "A2", activePane: "bottomLeft" };
  XLSX.utils.book_append_sheet(wb, wsData, config.dataSheet.name);

  /* ── Sheet 2: How to Use ────────────────────────────────────────────────── */
  const instructionRows: (string | number | null)[][] = [
    [config.instructions.title],
    [],
    ["RULES"],
    ...config.instructions.rules.map((r) => [`  • ${r}`]),
    [],
    ["COLUMN GUIDE"],
    ["Column", "Required", "Type", "Description", "Example"],
    ...config.instructions.columns.map((c) => [
      c.column,
      c.required ? "Required" : "Optional",
      c.type,
      c.description,
      c.example,
    ]),
  ];
  const wsInfo = XLSX.utils.aoa_to_sheet(instructionRows);
  wsInfo["!cols"] = [{ wch: 20 }, { wch: 12 }, { wch: 16 }, { wch: 50 }, { wch: 28 }];
  XLSX.utils.book_append_sheet(wb, wsInfo, HOW_TO_SHEET);

  for (const reference of config.referenceSheets ?? []) {
    const wsReference = XLSX.utils.aoa_to_sheet([reference.headers, ...reference.rows]);
    wsReference["!cols"] = reference.columnWidths.map((w) => ({ wch: w }));
    wsReference["!freeze"] = { xSplit: 0, ySplit: 1, topLeftCell: "A2", activePane: "bottomLeft" };
    wsReference["!protect"] = { password: "avenza-reference", selectLockedCells: true, selectUnlockedCells: true };
    XLSX.utils.book_append_sheet(wb, wsReference, reference.name);
  }

  /* ── Sheet 3: Signature (hidden) ─────────────────────────────────────────── */
  const wsMeta = XLSX.utils.aoa_to_sheet([
    ["signature", config.signature],
    ["generated", new Date().toISOString()],
    ["generator", "Neusaat Avenza"],
    ["version", "2"],
  ]);
  XLSX.utils.book_append_sheet(wb, wsMeta, META_SHEET);

  // Hide the _meta sheet
  if (!wb.Workbook) wb.Workbook = { Views: [], Sheets: [] };
  if (!wb.Workbook.Sheets) wb.Workbook.Sheets = [];
  while (wb.Workbook.Sheets.length < wb.SheetNames.length) wb.Workbook.Sheets.push({});
  const metaIdx = wb.SheetNames.indexOf(META_SHEET);
  if (metaIdx >= 0) wb.Workbook.Sheets[metaIdx]!.Hidden = 1;

  /* ── Download ─────────────────────────────────────────────────────────── */
  const buf = XLSX.write(wb, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
  const blob = new Blob([buf], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = config.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export interface ExcelReadResult {
  ok: true;
  signature: string;
  rows: Record<string, string>[];
  /** The sheet row each entry of `rows` came from (header is row 1). */
  rowNumbers: number[];
  totalRows: number;
}
export interface ExcelReadError {
  ok: false;
  error: string;
}

/** Read an uploaded .xlsx, validate signature, return data rows */
export async function readExcelTemplate(
  file: File,
  expectedSignature: string | string[],
  expectedHeaders?: string[] | Record<string, string[]>,
): Promise<ExcelReadResult | ExcelReadError> {
  if (!file.name.toLowerCase().endsWith(".xlsx")) {
    return {
      ok: false,
      error: "Only .xlsx files are accepted. Download the official template from this page, fill it in Excel or Google Sheets, and save as .xlsx before uploading.",
    };
  }

  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const data = ev.target?.result as ArrayBuffer;
        const wb = XLSX.read(data, { type: "array" });

        // Validate signature
        const metaSheet = wb.Sheets[META_SHEET];
        if (!metaSheet) {
          return resolve({
            ok: false,
            error:
              "Template signature not found. Only the official template downloaded from this page is accepted. Do not create your own file or rename sheets.",
          });
        }
        const sigCell = metaSheet["B1"] as XLSX.CellObject | undefined;
        const accepted = Array.isArray(expectedSignature) ? expectedSignature : [expectedSignature];
        const actualSignature = String(sigCell?.v ?? "");
        if (!sigCell || !accepted.includes(actualSignature)) {
          return resolve({
            ok: false,
            error:
              "Template signature mismatch. Please download the latest template from this page — do not copy data to a different file or delete hidden sheets.",
          });
        }

        // Read the data sheet (first non-meta, non-instructions sheet)
        const dataSheetName = wb.SheetNames.find(
          (n) => n !== META_SHEET && n !== HOW_TO_SHEET && n !== "Current Stock Reference",
        );
        if (!dataSheetName) {
          return resolve({ ok: false, error: "Data sheet not found in the file." });
        }
        const ws = wb.Sheets[dataSheetName]!;

        const requiredHeaders = Array.isArray(expectedHeaders)
          ? expectedHeaders
          : expectedHeaders?.[actualSignature];
        if (requiredHeaders) {
          const headerRow = (XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, range: 0, blankrows: false })[0] ?? [])
            .map(value => String(value ?? "").trim());
          if (headerRow.length !== requiredHeaders.length || requiredHeaders.some((header, index) => headerRow[index] !== header)) {
            return resolve({
              ok: false,
              error: "The template columns were removed, renamed or reordered. Download a fresh template and paste values only.",
            });
          }
        }

        const allRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, {
          defval: "",
          raw: false,
        });

        // Normalise all values to trimmed strings
        const rows: Record<string, string>[] = allRows.map((r) =>
          Object.fromEntries(
            Object.entries(r).map(([k, v]) => [k.trim(), String(v ?? "").trim()]),
          ),
        );
        // SheetJS records each row's position as a hidden `__rowNum__` (0-based).
        // Kept, so an error can say "row 14" — the row the admin sees in Excel —
        // even when blank rows sit between entries.
        const rowNumbers = allRows.map((r, index) =>
          ((r as { __rowNum__?: number }).__rowNum__ ?? index + 1) + 1);

        if (rows.length === 0) {
          return resolve({
            ok: false,
            error: "No data rows found. Add your data below the header row (row 1), then upload.",
          });
        }

        resolve({ ok: true, signature: actualSignature, rows, rowNumbers, totalRows: rows.length });
      } catch {
        resolve({
          ok: false,
          error:
            "Could not read the file. Ensure you downloaded the template from this page and saved it as .xlsx.",
        });
      }
    };
    reader.readAsArrayBuffer(file);
  });
}
