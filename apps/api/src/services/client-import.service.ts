/**
 * Excel import for the four client masters — doctors, chemists, stockists, farms.
 *
 * Admins download a template, fill it, upload it, preview, then import. What
 * this adds over the bare `POST /{type}/bulk` that already existed:
 *
 * - **A real template** with the tenant's territories as a dropdown, phone and
 *   licence columns stored as text (so Excel does not turn 9876543210 into
 *   9.87E+09), and a hidden signature the upload checks.
 * - **The same mandatory fields as the manual form**, minus the map pin, which
 *   only a phone on site can supply; the rep adds it later.
 * - **Duplicates are found, not created**: re-uploading a file used to create
 *   every client twice. Matched against the existing master and within the file.
 * - **Errors name the Excel row and column** ("Row 14 · Phone: must be 10
 *   digits"), so the admin can fix the sheet; good rows import anyway.
 *
 * Rows are created through `writeClient`, the same path as a manual create, so
 * codes (MGCT000123…), territory mapping, audit and mobile sync are identical.
 */
import ExcelJS from "exceljs";
import type { Prisma } from "@prisma/client";
import { normalisePhone } from "../lib/client-validation.js";
import type { ClientAdapter, ClientType } from "./client-changes.service.js";
import { clientTable } from "./client-changes.service.js";
import { choiceProblem, matchChoice, narrowingList, sortedLabels, territoryChoices, type ImportRow, type RowResult } from "./import-choices.js";

export { choiceProblem, matchChoice, narrowingList, sortedLabels, territoryChoices, type ImportRow, type RowResult } from "./import-choices.js";

type Tx = Prisma.TransactionClient;
type Kind = "text" | "phone" | "email" | "upper" | "pincode" | "number" | "integer" | "date" | "enum" | "territory";

export interface ImportColumn {
  key: string;
  header: string;
  required: boolean;
  kind: Kind;
  example: string;
  help: string;
  /** Display label → stored value, for dropdown columns. */
  options?: Record<string, string>;
}

const TIER = { A: "A", B: "B", C: "C" };
const territoryColumn: ImportColumn = {
  key: "territory", header: "Headquarter", required: true, kind: "territory", example: "(pick from list)",
  help: "Pick from the dropdown. It decides which reps see this client.",
};
const placementColumns: ImportColumn[] = [
  {
    key: "route", header: "Route", required: false, kind: "text", example: "North Route",
    help: "Optional. Choose an existing Route in the selected Headquarter or type a new one.",
  },
  {
    key: "area", header: "Area", required: false, kind: "text", example: "Central Area",
    help: "Optional. Requires Route. A new value is added to the Org Chart when this row is imported.",
  },
];
const phone = (required: boolean, header = "Phone", key: "phone" | "phone2" = required ? "phone" : "phone2"): ImportColumn => ({
  key, header, required, kind: "phone", example: "9876543210",
  help: "10-digit mobile number. +91 or a leading 0 is removed automatically.",
});
const email = (required: boolean): ImportColumn => ({
  key: "email", header: "Email", required, kind: "email", example: "name@example.com", help: "A valid email address.",
});
const gst: ImportColumn = { key: "gstNo", header: "GST no", required: false, kind: "upper", example: "33ABCDE1234F1Z5", help: "15-character GSTIN." };
const fssai: ImportColumn = { key: "foodLicenseNo", header: "FSSAI (food licence) no", required: false, kind: "text", example: "12345678901234", help: "14-digit FSSAI number." };
const drugLicence = (key: "dlNo" | "drugLicenseNo"): ImportColumn => ({
  key, header: "Drug licence no", required: false, kind: "upper", example: "TN/R/2024/001234", help: "Format: State/R or W/Year/Number, e.g. TN/R/2024/001234.",
});
const text = (key: string, header: string, required: boolean, example: string, help = ""): ImportColumn =>
  ({ key, header, required, kind: "text", example, help });

export const IMPORT_COLUMNS: Record<ClientType, ImportColumn[]> = {
  doctor: [
    { key: "salutation", header: "Salutation", required: false, kind: "enum", example: "Dr", help: "Dr, Mr, Mrs or Miss.",
      options: { Dr: "dr", Mr: "mr", Mrs: "mrs", Miss: "miss" } },
    text("firstName", "First name", true, "Priya"),
    text("lastName", "Last name", false, "Raman"),
    text("specialty", "Specialty", false, "General Physician"),
    text("qualification", "Qualification", false, "MBBS, MD"),
    { key: "gender", header: "Gender", required: false, kind: "enum", example: "Female", help: "Male, Female or Other.",
      options: { Male: "male", Female: "female", Other: "other" } },
    text("hospital", "Hospital / clinic", false, "City Care Clinic"),
    email(false),
    phone(false, "Phone", "phone"),
    text("address", "Address", false, "12, Gandhi Road"),
    text("city", "City", false, "Chennai"),
    text("district", "District", false, "Chennai"),
    text("state", "State", false, "Tamil Nadu"),
    { key: "pincode", header: "Pincode", required: false, kind: "pincode", example: "600001", help: "6 digits." },
    territoryColumn,
    ...placementColumns,
    { key: "division", header: "Division", required: false, kind: "enum", example: "Human", help: "Human (default) or Veterinary.",
      options: { Human: "human", Veterinary: "veterinary" } },
    { key: "doctorType", header: "Doctor type", required: false, kind: "enum", example: "Prescriber", help: "Prescriber (default) or Non-prescriber.",
      options: { Prescriber: "prescriber", "Non-prescriber": "non_prescriber" } },
    { key: "tier", header: "Category", required: false, kind: "enum", example: "B", help: "A, B (default) or C.", options: TIER },
    { key: "dateOfBirth", header: "Date of birth", required: false, kind: "date", example: "1980-05-21", help: "YYYY-MM-DD or DD-MM-YYYY." },
    { key: "anniversary", header: "Anniversary", required: false, kind: "date", example: "2008-11-02", help: "YYYY-MM-DD or DD-MM-YYYY." },
  ],
  chemist: [
    text("name", "Chemist name", true, "Sri Balaji Medicals"),
    text("ownerName", "Owner name", false, "K. Balaji"),
    text("contactName", "Contact person", false, "Murugan"),
    phone(false, "Phone", "phone"),
    phone(false, "Alternate phone"),
    email(false),
    drugLicence("dlNo"),
    gst,
    fssai,
    text("address", "Address", false, "45, Market Street"),
    text("city", "City", false, "Dharmapuri"),
    text("district", "District", false, "Dharmapuri"),
    text("state", "State", false, "Tamil Nadu"),
    { key: "pincode", header: "Pincode", required: false, kind: "pincode", example: "636701", help: "6 digits." },
    territoryColumn,
    ...placementColumns,
    { key: "tier", header: "Category", required: false, kind: "enum", example: "B", help: "A, B (default) or C.", options: TIER },
    { key: "creditLimit", header: "Credit limit (₹)", required: false, kind: "number", example: "50000", help: "Amount in rupees, above zero." },
    { key: "creditDays", header: "Credit days", required: false, kind: "integer", example: "30", help: "Whole number of days." },
    { key: "stockistCode", header: "Stockist code", required: false, kind: "upper", example: "MGST000012", help: "Code of the stockist this chemist buys from (optional)." },
  ],
  stockist: [
    text("name", "Stockist name", true, "Sri Lakshmi Distributors"),
    text("ownerName", "Owner name", false, "R. Lakshmi"),
    text("contactName", "Contact person", false, "Senthil"),
    phone(false, "Phone", "phone"),
    phone(false, "Alternate phone"),
    email(false),
    gst,
    drugLicence("dlNo"),
    fssai,
    text("address", "Address", false, "8, Industrial Estate"),
    text("city", "City", false, "Salem"),
    territoryColumn,
    ...placementColumns,
    { key: "creditLimit", header: "Credit limit (₹)", required: false, kind: "number", example: "200000", help: "Amount in rupees." },
    { key: "creditDays", header: "Credit days", required: false, kind: "integer", example: "45", help: "Whole number of days." },
  ],
  farm: [
    text("name", "Farm name", true, "Green Valley Poultry"),
    text("ownerName", "Owner name", false, "S. Kumar"),
    text("contactPerson", "Contact person", false, "Ravi"),
    phone(false, "Phone", "phone"),
    phone(false, "Alternate phone"),
    email(false),
    text("address", "Address", false, "Survey No. 12, Palacode Road"),
    text("city", "City", false, "Krishnagiri"),
    territoryColumn,
    ...placementColumns,
    gst,
    drugLicence("drugLicenseNo"),
    fssai,
    { key: "tier", header: "Category", required: false, kind: "enum", example: "B", help: "A, B (default) or C.", options: TIER },
  ],
};

/** Which fields identify an existing client, for the duplicate check. */
const DUPLICATE_FIELDS: Record<ClientType, string[]> = {
  doctor: ["phone", "email"],
  chemist: ["gstNo", "dlNo", "phone"],
  stockist: ["gstNo", "dlNo", "phone"],
  farm: ["gstNo", "drugLicenseNo", "phone"],
};
const FIELD_LABEL: Record<string, string> = { phone: "phone", email: "email", gstNo: "GST no", dlNo: "drug licence", drugLicenseNo: "drug licence" };

export const TEMPLATE_SIGNATURE = (type: ClientType) => `MGAVENZA_CLIENTS_${type.toUpperCase()}_V2`;
export const MAX_IMPORT_ROWS = 1000;
const SHEET_NAME: Record<ClientType, string> = { doctor: "Doctors", chemist: "Chemists", stockist: "Stockists", farm: "Farms" };

const headerLabel = (c: ImportColumn) => (c.required ? `${c.header} *` : c.header);
const normaliseHeader = (h: string) => h.replace(/\*/g, "").trim().toLowerCase();

/** The downloadable template: data sheet, territory list, instructions, signature. */
export async function clientImportTemplate(type: ClientType, territories: Array<{ label: string }>): Promise<Buffer> {
  const columns = IMPORT_COLUMNS[type];
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Neusaat Avenza";
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(SHEET_NAME[type]);
  sheet.addRow(columns.map(headerLabel));
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2563EB" } };
  columns.forEach((column, index) => {
    const col = sheet.getColumn(index + 1);
    col.width = Math.max(14, column.header.length + 6);
    // Text, not General: Excel otherwise rewrites 9876543210 as 9.88E+09 and
    // drops the leading zeros of licences and pincodes.
    if (["phone", "upper", "pincode", "text", "email", "date"].includes(column.kind)) col.numFmt = "@";
    if (column.required) header.getCell(index + 1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E40AF" } };
    header.getCell(index + 1).note = `${column.required ? "Required. " : "Optional. "}${column.help}`.trim();
  });

  const list = workbook.addWorksheet("Headquarters");
  list.addRow(["Headquarter"]);
  list.getRow(1).font = { bold: true };
  sortedLabels(territories.map((t) => t.label)).forEach((label) => list.addRow([label]));
  list.getColumn(1).width = 40;
  if (territories.length) workbook.definedNames.add(`Headquarters!$A$2:$A$${territories.length + 1}`, "TerritoryList");
  // Filter arrow on the header: type in its Search box to find a territory.
  list.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(2, territories.length + 1), column: 1 } };
  await list.protect("avenza-reference", { selectLockedCells: true, selectUnlockedCells: true });

  const lastRow = MAX_IMPORT_ROWS + 1;
  columns.forEach((column, index) => {
    let validation: ExcelJS.DataValidation | null = null;
    if (column.kind === "territory" && territories.length) {
      const letter = sheet.getColumn(index + 1).letter;
      for (let row = 2; row <= lastRow; row++) {
        sheet.getCell(row, index + 1).dataValidation = narrowingList("TerritoryList", "Headquarters!$A$1", `$${letter}${row}`, "Headquarter");
      }
      return;
    } else if (column.kind === "enum" && column.options) {
      validation = { type: "list", allowBlank: !column.required, formulae: [`"${Object.keys(column.options).join(",")}"`],
        showErrorMessage: true, errorTitle: column.header, error: column.help };
    }
    if (!validation) return;
    for (let row = 2; row <= lastRow; row++) sheet.getCell(row, index + 1).dataValidation = validation;
  });

  const how = workbook.addWorksheet("How to Use");
  how.addRow([`Neusaat Avenza — ${SHEET_NAME[type]} bulk upload`]);
  how.getCell("A1").font = { bold: true, size: 16, color: { argb: "FF1E3A8A" } };
  how.addRow([]);
  for (const line of [
    `Fill one ${type} per row on the "${SHEET_NAME[type]}" sheet, starting at row 2. Up to ${MAX_IMPORT_ROWS} rows per file.`,
    "Columns marked * are required. Do not rename, delete or reorder columns.",
    "Leave location out: the field rep adds it from the phone at the first visit.",
    "Headquarter: type the first letters, press Enter, then open the dropdown arrow — only matching Headquarters are listed.",
    "Client codes are assigned automatically. Rows that match an existing client (same phone, GST or licence) are skipped, not duplicated.",
    "After upload you see a preview. Good rows can be imported even if others have errors; download the error report to fix the rest.",
  ]) how.addRow([`• ${line}`]);
  how.addRow([]);
  const table = how.addRow(["Column", "Required", "Format / rule", "Example"]);
  table.font = { bold: true };
  for (const column of columns) how.addRow([column.header, column.required ? "Yes" : "No", column.help, column.example]);
  how.getColumn(1).width = 34; how.getColumn(2).width = 10; how.getColumn(3).width = 70; how.getColumn(4).width = 26;

  const meta = workbook.addWorksheet("_meta", { state: "veryHidden" });
  meta.addRows([["signature", TEMPLATE_SIGNATURE(type)], ["generated", new Date().toISOString()], ["generator", "Neusaat Avenza"], ["version", "1"]]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function parseDate(value: string): string | null {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  const dmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(value);
  const [y, m, d] = iso ? [iso[1], iso[2], iso[3]] : dmy ? [dmy[3], dmy[2], dmy[1]] : [];
  if (!y) return null;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (date.getUTCMonth() !== Number(m) - 1 || date.getUTCDate() !== Number(d)) return null;
  return date.toISOString().slice(0, 10);
}

/**
 * Check every row and build the input each ready row will be created from.
 * Writes nothing.
 */
export async function checkImport(db: Tx, tenantId: string, a: ClientAdapter, rows: ImportRow[]) {
  const columns = IMPORT_COLUMNS[a.type];
  const byHeader = new Map(columns.map((c) => [normaliseHeader(c.header), c]));
  // Accept the legacy column during the migration window.
  byHeader.set("territory", territoryColumn);
  const categoryColumn = columns.find((column) => column.key === "tier");
  if (categoryColumn) byHeader.set("tier", categoryColumn);
  const territories = await territoryChoices(db, tenantId);

  // Chemist → stockist by code, resolved in one query.
  const stockistCodes = a.type === "chemist"
    ? [...new Set(rows.map((r) => (Object.entries(r.values).find(([h]) => normaliseHeader(h) === "stockist code")?.[1] ?? "").trim().toUpperCase()).filter(Boolean))]
    : [];
  const stockists = stockistCodes.length
    ? await db.stockist.findMany({
      // scope-ok: tenant-scoped lookup by code for the chemist import.
      where: { tenantId, code: { in: stockistCodes }, isActive: true },
      select: { id: true, code: true },
    })
    : [];
  const stockistByCode = new Map(stockists.map((s) => [String(s.code).toUpperCase(), s.id]));

  const parsed = rows.map(({ row, values }) => {
    const errors: RowResult["errors"] = [];
    const input: Record<string, unknown> = {};
    for (const [rawHeader, rawValue] of Object.entries(values)) {
      const column = byHeader.get(normaliseHeader(rawHeader));
      const value = String(rawValue ?? "").trim();
      if (!column || !value) continue;
      switch (column.kind) {
        case "enum": {
          const match = Object.entries(column.options ?? {}).find(([label, stored]) =>
            label.toLowerCase() === value.toLowerCase() || stored === value.toLowerCase());
          if (match) input[column.key] = match[1];
          else errors.push({ column: column.header, message: `must be one of ${Object.keys(column.options ?? {}).join(", ")}` });
          break;
        }
        case "territory": {
          const { match, candidates } = matchChoice(value, territories);
          if (match) input.territoryId = match.id;
          else errors.push({ column: column.header, message: choiceProblem(value, candidates, "territory") });
          break;
        }
        case "number":
        case "integer": {
          const n = Number(value.replace(/[,₹\s]/g, ""));
          if (!Number.isFinite(n) || (column.kind === "integer" && !Number.isInteger(n))) {
            errors.push({ column: column.header, message: column.kind === "integer" ? "must be a whole number" : "must be a number" });
          } else input[column.key] = n;
          break;
        }
        case "date": {
          const d = parseDate(value);
          if (d) input[column.key] = d;
          else errors.push({ column: column.header, message: "must be a date like 1980-05-21 or 21-05-1980" });
          break;
        }
        case "upper": input[column.key] = value.toUpperCase().replace(/\s+/g, ""); break;
        case "phone": input[column.key] = value.replace(/\.0$/, ""); break;
        default: input[column.key] = value;
      }
    }
    for (const column of columns) {
      const present = column.kind === "territory" ? input.territoryId !== undefined || errors.some((e) => e.column === column.header)
        : input[column.key] !== undefined || errors.some((e) => e.column === column.header);
      if (column.required && !present) errors.push({ column: column.header, message: "is required" });
    }
    if (a.type === "chemist" && input.stockistCode) {
      const id = stockistByCode.get(String(input.stockistCode));
      if (id) input.stockistId = id;
      else errors.push({ column: "Stockist code", message: `no active stockist with code ${input.stockistCode}` });
    }
    delete input.stockistCode;
    const route = String(input.route ?? "").trim();
    const area = String(input.area ?? "").trim();
    delete input.route;
    delete input.area;
    if (area && !route) errors.push({ column: "Area", message: "requires a Route" });
    if (route) input.orgPlacement = {
      route: { name: route },
      ...(area ? { area: { name: area } } : {}),
    };

    // The same schema the manual form uses, location excluded.
    const schema = a.bulkCreate ?? a.create;
    const result = schema.safeParse(input);
    let data: Record<string, unknown> | null = null;
    if (result.success) data = result.data as Record<string, unknown>;
    else {
      for (const issue of result.error.issues) {
        const key = String(issue.path[0] ?? "");
        const column = columns.find((c) => c.key === key);
        const header = column?.header ?? (key === "" ? "Name" : key);
        // A blank required cell is already reported once as "is required".
        if (errors.some((e) => e.column === header)) continue;
        errors.push({ column: header, message: issue.message });
      }
    }
    const name = String(input.name ?? [input.firstName, input.lastName].filter(Boolean).join(" ") ?? "");
    return { row, input, data, errors, name };
  });

  // Duplicates: against the existing master, then within the file itself.
  const fields = DUPLICATE_FIELDS[a.type];
  const keyOf = (field: string, value: unknown) => {
    if (value == null || value === "") return null;
    const text = String(value).trim();
    return field === "phone" ? normalisePhone(text) : text.toUpperCase();
  };
  const wanted = Object.fromEntries(fields.map((f) => [f, [...new Set(parsed.flatMap((p) => {
    const k = keyOf(f, (p.data ?? p.input)[f]);
    return k ? [f === "email" ? String((p.data ?? p.input)[f]).trim() : k] : [];
  }))]]));
  const or = fields.filter((f) => wanted[f]!.length).map((f) =>
    f === "email" ? { email: { in: wanted[f], mode: "insensitive" } } : { [f]: { in: wanted[f] } });
  const existing: Array<Record<string, unknown>> = or.length
    ? await clientTable(db, a.type).findMany({
      // scope-ok: tenant-wide duplicate check over the client master.
      where: { tenantId, OR: or },
      select: { id: true, code: true, name: true, ...Object.fromEntries(fields.map((f) => [f, true])) },
    })
    : [];
  const known = new Map<string, { code: string | null; name: string }>();
  for (const row of existing) {
    for (const f of fields) {
      const k = keyOf(f, row[f]);
      if (k) known.set(`${f}:${k}`, { code: (row.code as string | null) ?? null, name: String(row.name ?? "") });
    }
  }
  const seenInFile = new Map<string, number>();

  const results: RowResult[] = [];
  const inputs = new Map<number, Record<string, unknown>>();
  for (const p of parsed) {
    if (p.errors.length || !p.data) {
      results.push({ row: p.row, status: "error", name: p.name, errors: p.errors });
      continue;
    }
    let duplicate: RowResult | null = null;
    for (const f of fields) {
      const k = keyOf(f, p.data[f]);
      if (!k) continue;
      const hit = known.get(`${f}:${k}`);
      if (hit) {
        duplicate = { row: p.row, status: "duplicate", name: p.name, duplicateOf: hit,
          errors: [{ column: FIELD_LABEL[f] ?? f, message: `already exists as ${hit.code ?? hit.name}` }] };
        break;
      }
      const earlier = seenInFile.get(`${f}:${k}`);
      if (earlier !== undefined) {
        duplicate = { row: p.row, status: "duplicate", name: p.name, duplicateOf: { code: null, name: `row ${earlier}` },
          errors: [{ column: FIELD_LABEL[f] ?? f, message: `same as row ${earlier} in this file` }] };
        break;
      }
    }
    if (duplicate) { results.push(duplicate); continue; }
    for (const f of fields) {
      const k = keyOf(f, p.data[f]);
      if (k) seenInFile.set(`${f}:${k}`, p.row);
    }
    results.push({ row: p.row, status: "ready", name: p.name, errors: [] });
    inputs.set(p.row, p.input);
  }
  return {
    summary: {
      total: results.length,
      ready: results.filter((r) => r.status === "ready").length,
      errors: results.filter((r) => r.status === "error").length,
      duplicates: results.filter((r) => r.status === "duplicate").length,
    },
    rows: results,
    inputs,
  };
}
