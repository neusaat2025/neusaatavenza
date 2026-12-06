import type { Writable } from "node:stream";
import { prisma } from "../../db.js";
import { decryptPii, type PiiContext } from "../../lib/pii.js";
import { ZipWriter } from "../../lib/zip-writer.js";
import { recordPlatformAudit } from "./audit.js";
import { PlatformError } from "./tenants.service.js";

/**
 * A copy of everything a company has in the database, for the company to keep
 * when it leaves (or asks for its data under the DPDP Act). One CSV per table
 * in a ZIP, plus a README and a manifest with row counts.
 *
 * Left out on purpose:
 *  - sign-in secrets: password hashes, token hashes, webhook secrets, one-time
 *    codes, device push tokens and portal tokens. They are useless to the
 *    company and dangerous in a file;
 *  - the platform's own records (audit log, plan settings);
 *  - uploaded files (receipts, HR documents, logos). The README lists where
 *    they are, and the operator copies them from storage if asked.
 *
 * Aadhaar, PAN and bank account numbers are stored encrypted; the export
 * decrypts them for the company, since nobody else could. Every export is
 * recorded in the platform audit log.
 */

/** Tables that hold only sign-in or delivery secrets, or replay bookkeeping. */
export const EXPORT_SKIPPED_TABLES = new Set([
  "RefreshToken", "FcmToken", "DoctorPortalToken", "OrderOtpChallenge", "LivenessAttempt",
  "MobileMutationReceipt", "MobileSyncChange", "PlatformAuditLog",
]);

/** Columns that are secrets wherever they appear. */
export const EXPORT_SECRET_COLUMN = /(password|secret|tokenhash|^token$|leasetoken|noncehash|apikey|keyhash|otp)/i;

const ENCRYPTED: Record<string, PiiContext["field"]> = { aadhaarEnc: "aadhaar", panEnc: "pan", bankAccountEnc: "bankAccount" };

const PAGE = 5000;

/** One CSV cell. Text that a spreadsheet would run as a formula gets a leading quote. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let s: string;
  if (value instanceof Date) s = value.toISOString();
  else if (typeof value === "bigint" || typeof value === "number" || typeof value === "boolean") s = String(value);
  else if (typeof value === "object") s = typeof (value as { toFixed?: unknown }).toFixed === "function" ? String(value) : JSON.stringify(value);
  else s = String(value);
  if (typeof value === "string" && /^[=+@\t\r]|^-[^0-9.]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

interface TablePlan { table: string; columns: string[]; hasId: boolean; where: string }

async function plan(): Promise<TablePlan[]> {
  const cols = await prisma.$queryRawUnsafe<Array<{ t: string; c: string }>>(
    `SELECT table_name AS t, column_name AS c FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name IN (SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenantId')
        OR (table_schema = 'public' AND table_name = 'Tenant')
     ORDER BY table_name, ordinal_position`,
  );
  const byTable = new Map<string, string[]>();
  for (const { t, c } of cols) byTable.set(t, [...(byTable.get(t) ?? []), c]);
  return [...byTable.entries()]
    .filter(([t]) => !EXPORT_SKIPPED_TABLES.has(t) && !t.startsWith("_"))
    .map(([table, all]) => ({
      table,
      columns: all.filter((c) => !EXPORT_SECRET_COLUMN.test(c)),
      hasId: all.includes("id"),
      where: table === "Tenant" ? `"id" = $1` : `"tenantId" = $1`,
    }));
}

async function* rowsOf(p: TablePlan, tenantId: string, counted: (n: number) => void): AsyncGenerator<string> {
  const select = p.columns.map((c) => `"${c}"`).join(", ");
  const header = p.columns.map((c) => ENCRYPTED[c] ?? c);
  yield `${header.map(csvCell).join(",")}\r\n`;
  let after: string | null = null;
  for (;;) {
    const rows: Array<Record<string, unknown>> = p.hasId
      ? await prisma.$queryRawUnsafe(
        `SELECT ${select} FROM "${p.table}" WHERE ${p.where}${after ? ` AND "id" > $2` : ""} ORDER BY "id" LIMIT ${PAGE}`,
        ...(after ? [tenantId, after] : [tenantId]),
      )
      : await prisma.$queryRawUnsafe(`SELECT ${select} FROM "${p.table}" WHERE ${p.where}`, tenantId);
    if (!rows.length) return;
    counted(rows.length);
    yield rows.map((r) => p.columns.map((c) => csvCell(ENCRYPTED[c] ? reveal(r, c, tenantId) : r[c])).join(",")).join("\r\n") + "\r\n";
    if (!p.hasId || rows.length < PAGE) return;
    after = String(rows[rows.length - 1]!.id);
  }
}

function reveal(row: Record<string, unknown>, column: string, tenantId: string): string | null {
  const stored = row[column];
  if (typeof stored !== "string" || !stored) return null;
  try {
    return decryptPii(stored, { tenantId, userId: String(row.userId), field: ENCRYPTED[column]! });
  } catch {
    return "(could not be decrypted)";
  }
}

export interface ExportTarget { id: string; name: string; slug: string }

/**
 * Checks and records the export before any data leaves, so a refused export
 * answers with a normal error and a failed download is still on record.
 */
export async function startCompanyExport(adminId: string, tenantId: string, reason: string): Promise<ExportTarget> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true, name: true, slug: true } });
  if (!tenant) throw new PlatformError(404, "NOT_FOUND", "Organisation not found.");
  if (!reason.trim()) throw new PlatformError(400, "REASON_REQUIRED", "Add a reason for exporting.");
  await recordPlatformAudit(prisma, { adminId, tenantId, action: "tenant.export", entity: "tenant", entityId: tenantId, reason: reason.trim() });
  return tenant;
}

/** Writes the ZIP to `out` and ends it. */
export async function writeCompanyExport(tenant: ExportTarget, out: Writable): Promise<{ tables: number; rows: number }> {
  const tenantId = tenant.id;
  const zip = new ZipWriter(out);
  const manifest: Array<{ table: string; rows: number }> = [];
  for (const p of await plan()) {
    let n = 0;
    await zip.addFile(`${p.table}.csv`, rowsOf(p, tenantId, (k) => { n += k; }));
    manifest.push({ table: p.table, rows: n });
  }
  const rows = manifest.reduce((s, m) => s + m.rows, 0);
  await zip.addFile("manifest.json", oneChunk(JSON.stringify({ company: { name: tenant.name, code: tenant.slug }, exportedAt: new Date().toISOString(), tables: manifest }, null, 2)));
  await zip.addFile("README.txt", oneChunk(readme(tenant.name)));
  await zip.close();
  return { tables: manifest.length, rows };
}

async function* oneChunk(s: string) { yield s; }

function readme(name: string) {
  return [
    `Data export for ${name}`,
    "",
    "One CSV file per table, UTF-8, comma separated, first row is the column names.",
    "Dates are in UTC (ISO 8601). Lists and details are JSON inside the cell.",
    "Each row's \"id\" is its permanent reference; columns ending in \"Id\" point to rows in other files.",
    "Text that starts like a spreadsheet formula has a leading ' so it is not run when opened.",
    "",
    "Aadhaar, PAN and bank account numbers are included in full (EmployeeProfile.csv). Keep this file safe.",
    "Passwords, sign-in tokens and webhook secrets are not included.",
    "",
    "Uploaded files (receipts, HR documents, logos, product images, report files) are not in this archive.",
    "Ask us for them if you need them; they are kept under your organisation's folder until the organisation is deleted.",
    "",
  ].join("\r\n");
}
