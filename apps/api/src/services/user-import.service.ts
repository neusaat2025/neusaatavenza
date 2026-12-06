import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import ExcelJS from "exceljs";
import type { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;

export const USER_IMPORT_SIGNATURE = "NEUSAAT_AVENZA_USERS_V1";
export type UserImportRow = { row: number; values: Record<string, string> };
export type ImportRole = "admin" | "manager" | "mr";
const ROLES: ImportRole[] = ["admin", "manager", "mr"];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface UserImportInput {
  name: string;
  email: string;
  role: ImportRole;
  managerEmail: string | null;
  designation: string | null;
  employeeCode: string | null;
  phone: string | null;
}

export interface UserImportRowResult {
  row: number;
  name: string;
  email: string;
  status: "ready" | "error";
  errors: Array<{ column: string; message: string }>;
}

const cell = (row: UserImportRow, header: string) => {
  const found = Object.entries(row.values).find(([k]) => k.replace(/\*/g, "").trim().toLowerCase() === header.toLowerCase());
  return String(found?.[1] ?? "").trim().replace(/\s+/g, " ");
};

export async function userImportTemplate(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Neusaat Avenza";
  const sheet = wb.addWorksheet("Users");
  sheet.addRow(["Name *", "Email *", "Role *", "Manager email", "Designation", "Employee code", "Phone"]);
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2563EB" } };
  sheet.columns = [{ width: 28 }, { width: 34 }, { width: 14 }, { width: 34 }, { width: 24 }, { width: 18 }, { width: 18 }];
  const how = wb.addWorksheet("How to Use");
  how.addRows([
    ["Neusaat Avenza - Users bulk upload"],
    ["Name, Email and Role are required. Role is one of: admin, manager, mr."],
    ["Manager email is optional. It must be a user already in your organisation or another row in this file."],
    ["Each email can belong to one organisation only. Existing emails are rejected."],
    ["Each new user gets an email with a link to choose their password."],
    ["Rows with errors are skipped and listed so you can fix and upload them again."],
  ]);
  const meta = wb.addWorksheet("_meta", { state: "veryHidden" });
  meta.addRows([["signature", USER_IMPORT_SIGNATURE], ["generated", new Date().toISOString()]]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/**
 * Validate rows without writing anything. Errors are per row, so one bad row
 * never hides the others. Seat limits are applied in file order: once the
 * tenant would pass `maxUsers`, later rows are marked with a seat error.
 */
export async function checkUserImport(db: Tx, tenantId: string, rows: UserImportRow[]) {
  const [tenant, activeUsers] = await Promise.all([
    db.tenant.findUnique({ where: { id: tenantId }, select: { maxUsers: true } }),
    db.user.count({ where: { tenantId, accountStatus: "ACTIVE" } }),
  ]);
  const maxUsers = tenant?.maxUsers ?? null;
  const seatsFree = maxUsers === null ? null : Math.max(0, maxUsers - activeUsers);

  const emails = rows.map((r) => cell(r, "email").toLowerCase()).filter(Boolean);
  const managerEmails = rows.map((r) => cell(r, "manager email").toLowerCase()).filter(Boolean);
  const [taken, managers] = await Promise.all([
    emails.length ? db.user.findMany({ where: { email: { in: emails } }, select: { email: true } }) : [],
    managerEmails.length
      ? db.user.findMany({ where: { tenantId, email: { in: managerEmails }, accountStatus: "ACTIVE" }, select: { email: true } })
      : [],
  ]);
  const takenSet = new Set(taken.map((u) => u.email.toLowerCase()));
  const existingManagers = new Set(managers.map((u) => u.email.toLowerCase()));
  const fileEmails = new Set(emails);

  const seen = new Set<string>();
  const results: UserImportRowResult[] = [];
  const inputs = new Map<number, UserImportInput>();
  let seatsUsed = 0;

  for (const row of rows) {
    const name = cell(row, "name");
    const email = cell(row, "email").toLowerCase();
    const roleRaw = cell(row, "role").toLowerCase();
    const managerEmail = cell(row, "manager email").toLowerCase();
    const errors: Array<{ column: string; message: string }> = [];

    if (name.length < 2) errors.push({ column: "Name", message: name ? "is too short" : "is required" });
    if (name.length > 120) errors.push({ column: "Name", message: "is too long" });
    if (!email) errors.push({ column: "Email", message: "is required" });
    else if (!EMAIL.test(email)) errors.push({ column: "Email", message: "is not a valid email address" });
    else if (seen.has(email)) errors.push({ column: "Email", message: "appears more than once in this file" });
    else if (takenSet.has(email)) errors.push({ column: "Email", message: "already has an account" });
    if (email) seen.add(email);
    if (!roleRaw) errors.push({ column: "Role", message: "is required" });
    else if (!ROLES.includes(roleRaw as ImportRole)) errors.push({ column: "Role", message: "must be admin, manager or mr" });
    if (managerEmail) {
      if (managerEmail === email) errors.push({ column: "Manager email", message: "cannot be the user themselves" });
      else if (!existingManagers.has(managerEmail) && !fileEmails.has(managerEmail)) {
        errors.push({ column: "Manager email", message: "is not a user in your organisation or in this file" });
      }
    }
    if (!errors.length && seatsFree !== null) {
      if (seatsUsed >= seatsFree) errors.push({ column: "Email", message: `No seats left. Your plan allows ${maxUsers} users.` });
      else seatsUsed += 1;
    }

    results.push({ row: row.row, name, email, status: errors.length ? "error" : "ready", errors });
    if (!errors.length) {
      inputs.set(row.row, {
        name,
        email,
        role: roleRaw as ImportRole,
        managerEmail: managerEmail || null,
        designation: cell(row, "designation") || null,
        employeeCode: cell(row, "employee code") || null,
        phone: cell(row, "phone") || null,
      });
    }
  }

  // A manager that is itself rejected cannot be assigned.
  for (const [rowNo, input] of inputs) {
    if (input.managerEmail && !existingManagers.has(input.managerEmail)) {
      const managerRow = results.find((r) => r.email === input.managerEmail);
      if (!managerRow || managerRow.status === "error") {
        const res = results.find((r) => r.row === rowNo)!;
        res.status = "error";
        res.errors.push({ column: "Manager email", message: "belongs to a row that has an error" });
        inputs.delete(rowNo);
      }
    }
  }

  const ready = results.filter((r) => r.status === "ready").length;
  return {
    summary: { total: results.length, ready, errors: results.length - ready, duplicates: 0, seatsFree },
    rows: results,
    inputs,
  };
}

export class UserImportSeatError extends Error {
  constructor(public readonly maxUsers: number) {
    super(`The plan allows ${maxUsers} users.`);
  }
}

/** Create the validated users inside the caller's transaction. */
export async function commitUserImport(tx: Tx, tenantId: string, inputs: UserImportInput[]) {
  const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { maxUsers: true } });
  if (tenant?.maxUsers !== null && tenant?.maxUsers !== undefined) {
    const active = await tx.user.count({ where: { tenantId, accountStatus: "ACTIVE" } });
    if (active + inputs.length > tenant.maxUsers) throw new UserImportSeatError(tenant.maxUsers);
  }

  const created = new Map<string, string>(); // email -> id
  for (const input of inputs) {
    // Never shown or emailed; the person chooses their own password via the invite link.
    const passwordHash = await bcrypt.hash(randomBytes(32).toString("base64url"), 10);
    const user = await tx.user.create({
      data: {
        tenantId,
        email: input.email,
        name: input.name,
        role: input.role,
        passwordHash,
        designation: input.designation,
        employeeCode: input.employeeCode,
        phone: input.phone,
      },
      select: { id: true, email: true },
    });
    created.set(user.email, user.id);
  }

  const wanted = inputs.filter((i) => i.managerEmail);
  if (wanted.length) {
    const existing = await tx.user.findMany({
      where: { tenantId, email: { in: wanted.map((i) => i.managerEmail!) } },
      select: { id: true, email: true },
    });
    const byEmail = new Map(existing.map((u) => [u.email.toLowerCase(), u.id]));
    for (const input of wanted) {
      const managerId = byEmail.get(input.managerEmail!) ?? created.get(input.managerEmail!);
      if (managerId) await tx.user.update({ where: { email: input.email }, data: { managerId } });
    }
  }
  return [...created].map(([email, id]) => ({ email, id }));
}
