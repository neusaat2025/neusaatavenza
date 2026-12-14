import { z } from "zod";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import { assertSeatAvailable } from "../entitlements/entitlements.service.js";
import { CreateEmployee, HrError, createEmployeeTx, lockHierarchy, unusablePassword } from "./employees.service.js";

/**
 * Many employee records at once, from Excel (HRMS had no import; this is new).
 *
 * Each row goes through the same rules as adding one employee by hand, inside
 * one transaction, so either every row is saved or none is. Lists (department,
 * grade and so on) are matched by code or name, and the manager by email or
 * employee code, including people added higher up in the same file. A row may
 * name an existing user of the company without an employee record (for example
 * reps added before HR was switched on); they keep their login and role.
 *
 * Identity and bank numbers are not imported. They are entered on each record,
 * where they are encrypted and masked.
 */

const cell = z.string().trim().max(300).optional().transform((v) => v || undefined);
export const ImportRow = z
  .object({
    name: cell, email: cell, role: cell, employeeCode: cell, joiningDate: cell, designation: cell, department: cell, division: cell,
    grade: cell, workLocation: cell, category: cell, manager: cell, employmentType: cell, phone: cell, dateOfBirth: cell, gender: cell,
    payBasis: cell, minimumMonthlyWage: cell,
  })
  .strict();
export const ImportEmployees = z.object({ rows: z.array(ImportRow).min(1).max(1000), preview: z.boolean().default(false) }).strict();
type Row = z.infer<typeof ImportRow>;

export type ImportProblem = { row: number; message: string };

/** 2027-01-26, 26/01/2027 or 26-01-2027 (day first, as in India). Unreadable text is passed on to fail validation. */
export function importDate(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const local = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(v);
  return local ? `${local[3]}-${local[2]!.padStart(2, "0")}-${local[1]!.padStart(2, "0")}` : v;
}
const norm = (v: string) => v.trim().toLowerCase().replace(/[\s-]+/g, "_");
const ROLES = ["employee", "mr", "manager"] as const;
const TYPES = ["full_time", "part_time", "contract", "intern"] as const;
/** What people write in the sheet, to the pay basis. */
const PAY_BASIS: Record<string, "salaried" | "commission" | "agent"> = {
  salaried: "salaried", salary: "salaried", commission: "commission", commission_based: "commission", agent: "agent", commission_agent: "agent",
};
/** ₹12,000 or 12000.50; unreadable text is passed on to fail validation. */
const importMoney = (v: string | undefined): number | string | undefined => {
  if (!v) return undefined;
  const n = Number(v.replace(/[₹,\s]/g, "").replace(/^rs\.?/i, ""));
  return Number.isFinite(n) ? n : v;
};

type Planned = { row: number; input: z.infer<typeof CreateEmployee>; manager: { userId: string } | { row: number } | null };

async function plan(actor: AuthContext, rows: Row[]) {
  const { tenantId } = actor;
  const problems: ImportProblem[] = [];
  const master = async (model: "hrDepartment" | "hrDivision" | "hrGrade" | "hrWorkLocation", codes: boolean) => {
    const list = await (prisma[model] as unknown as { findMany(a: unknown): Promise<Array<{ id: string; name: string; code?: string }>> })
      .findMany({ where: { tenantId, isActive: true }, select: { id: true, name: true, ...(codes ? { code: true } : {}) } });
    return (v: string) => list.find((m) => m.name.toLowerCase() === v.toLowerCase() || m.code?.toLowerCase() === v.toLowerCase())?.id;
  };
  const [department, division, grade, location] = await Promise.all([
    master("hrDepartment", true), master("hrDivision", true), master("hrGrade", false), master("hrWorkLocation", true),
  ]);
  const categories = await prisma.hrEmployeeCategory.findMany({ where: { tenantId, isActive: true }, select: { id: true, name: true, prefix: true } });
  const category = (v: string) => categories.find((c) => c.name.toLowerCase() === v.toLowerCase() || c.prefix.toLowerCase() === v.toLowerCase())?.id;

  const emails = rows.map((r) => r.email?.toLowerCase()).filter((e): e is string => !!e);
  const codes = rows.map((r) => r.employeeCode?.toUpperCase()).filter((c): c is string => !!c);
  const [users, usedCodes] = await Promise.all([
    prisma.user.findMany({
      where: { email: { in: emails } },
      select: { id: true, email: true, tenantId: true, hrmsEmployeeId: true, accountStatus: true, employeeProfile: { select: { id: true } } },
    }),
    prisma.employeeProfile.findMany({ where: { tenantId, employeeCode: { in: codes } }, select: { employeeCode: true } }),
  ]);
  const userByEmail = new Map(users.map((u) => [u.email, u]));
  const taken = new Set(usedCodes.map((c) => c.employeeCode));

  // Managers already in the company, by email or employee code.
  const refs = rows.map((r) => r.manager?.toLowerCase()).filter((m): m is string => !!m);
  const managers = refs.length
    ? await prisma.user.findMany({
        where: {
          tenantId, accountStatus: "ACTIVE", role: { in: ["manager", "admin", "super_admin"] },
          OR: [{ email: { in: refs } }, { employeeProfile: { is: { employeeCode: { in: refs.map((r) => r.toUpperCase()) } } } }],
        },
        select: { id: true, email: true, employeeProfile: { select: { employeeCode: true, status: true } } },
      })
    : [];
  const managerInCompany = (ref: string) => managers.find((m) => m.email === ref.toLowerCase() || m.employeeProfile?.employeeCode === ref.toUpperCase());

  // Agents are paid from the built-in payroll's agent payouts: checked once, only when the sheet has one.
  const agentsAllowed = rows.some((r) => r.payBasis && PAY_BASIS[norm(r.payBasis)] === "agent")
    ? await (await import("./payroll/expense-payroll.service.js")).builtInPayActive(prisma, tenantId)
    : true;

  const seenEmail = new Map<string, number>(), seenCode = new Map<string, number>();
  const planned: Planned[] = [];
  rows.forEach((r, row) => {
    const fail = (message: string) => problems.push({ row, message });
    const email = r.email?.toLowerCase();
    if (!email) return fail("Enter the email.");
    if (seenEmail.has(email)) return fail(`${email} is also on row ${seenEmail.get(email)! + 1} of the list.`);
    seenEmail.set(email, row);
    const code = r.employeeCode?.toUpperCase();
    if (code) {
      if (seenCode.has(code)) return fail(`Employee code ${code} is also on another row.`);
      seenCode.set(code, row);
      if (taken.has(code)) return fail(`Employee code ${code} is already used.`);
    }

    const existing = userByEmail.get(email);
    if (existing && existing.tenantId !== tenantId) return fail(`${email} already has an account in another organisation.`);
    if (existing?.employeeProfile) return fail(`${email} already has an employee record.`);
    if (existing?.hrmsEmployeeId) return fail(`${email} is managed by the connected HRMS.`);
    if (existing && existing.accountStatus !== "ACTIVE") return fail(`${email} is switched off. Reactivate the user first.`);

    const role = r.role ? norm(r.role) : "employee";
    if (!existing && !(ROLES as readonly string[]).includes(role)) return fail(`The role must be ${ROLES.join(", ")}. Admins are added under Users.`);
    const employmentType = r.employmentType ? norm(r.employmentType) : undefined;
    if (employmentType && !(TYPES as readonly string[]).includes(employmentType)) return fail(`The employment type must be ${TYPES.join(", ")}.`);

    const payBasis = r.payBasis ? PAY_BASIS[norm(r.payBasis)] : undefined;
    if (r.payBasis && !payBasis) return fail("The pay basis must be salaried, commission or agent.");
    if (payBasis === "agent" && !agentsAllowed) return fail("Commission agents need the built-in payroll, which this company does not use.");
    if (payBasis !== "commission" && r.minimumMonthlyWage) return fail("A minimum monthly wage is only for commission-based people.");
    if (payBasis === "commission" && !r.minimumMonthlyWage) return fail("Enter the minimum monthly wage for a commission-based person.");

    const lookups: Array<[string | undefined, (v: string) => string | undefined, string, string]> = [
      [r.department, department, "department", "departmentId"], [r.division, division, "division", "divisionId"],
      [r.grade, grade, "grade", "gradeId"], [r.workLocation, location, "work location", "workLocationId"], [r.category, category, "category", "categoryId"],
    ];
    const ids: Record<string, string> = {};
    for (const [value, find, label, field] of lookups) {
      if (!value) continue;
      const found = find(value);
      if (!found) return fail(`No active ${label} is called "${value}". Use its name or code from HR setup.`);
      ids[field] = found;
    }

    const parsed = CreateEmployee.safeParse({
      ...(existing ? { userId: existing.id } : { name: r.name, email, role }),
      ...(code ? { employeeCode: code } : {}),
      joiningDate: importDate(r.joiningDate), designation: r.designation, phone: r.phone, gender: r.gender,
      dateOfBirth: importDate(r.dateOfBirth), employmentType, ...ids,
      ...(payBasis ? { payBasis } : {}), ...(r.minimumMonthlyWage ? { minimumMonthlyWage: importMoney(r.minimumMonthlyWage) } : {}),
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      const field = issue.path.join(".") || "row";
      return fail(field === "joiningDate" && !r.joiningDate ? "Enter the joining date." : `${field}: ${issue.message}`);
    }

    let manager: Planned["manager"] = null;
    if (r.manager) {
      const inFile = rows.findIndex((o, i) => i !== row && (o.email?.toLowerCase() === r.manager!.toLowerCase() || (!!o.employeeCode && o.employeeCode.toUpperCase() === r.manager!.toUpperCase())));
      const company = managerInCompany(r.manager);
      if (company) {
        if (company.employeeProfile && company.employeeProfile.status !== "active") return fail(`The manager ${r.manager} is not active.`);
        manager = { userId: company.id };
      } else if (inFile >= 0) {
        if (norm(rows[inFile]!.role ?? "employee") !== "manager") return fail(`${r.manager} is on row ${inFile + 1} but not as a manager.`);
        manager = { row: inFile };
      } else if (r.manager.toLowerCase() === email || r.manager.toUpperCase() === code) {
        return fail("A person cannot report to themselves.");
      } else {
        return fail(`No active manager or admin is ${r.manager}, in the company or in this list.`);
      }
    }
    planned.push({ row, input: parsed.data, manager });
  });

  // Managers from the file are saved before the people who report to them.
  const order: Planned[] = [];
  const byRow = new Map(planned.map((p) => [p.row, p]));
  const state = new Map<number, "doing" | "done">();
  const visit = (p: Planned): boolean => {
    if (state.get(p.row) === "done") return true;
    if (state.get(p.row) === "doing") return false;
    state.set(p.row, "doing");
    if (p.manager && "row" in p.manager) {
      const up = byRow.get(p.manager.row);
      if (!up || !visit(up)) return false; // a manager row with a problem, or a loop
    }
    state.set(p.row, "done");
    order.push(p);
    return true;
  };
  for (const p of planned) {
    if (!visit(p) && !problems.some((x) => x.row === p.row)) problems.push({ row: p.row, message: "The manager on this row could not be added, or managers in the list report to each other in a loop." });
  }
  const ready = order.filter((p) => !problems.some((x) => x.row === p.row));
  // Only rows that will be saved: a row refused later (say, for its manager) is not a new user.
  const newUsers = ready.filter((p) => !p.input.userId).length;
  return { problems: problems.sort((a, b) => a.row - b.row), order: ready, newUsers };
}

export async function importEmployees(actor: AuthContext, input: z.infer<typeof ImportEmployees>) {
  const { problems, order, newUsers } = await plan(actor, input.rows);
  const summary = { ready: order.length, newUsers, existingUsers: order.length - newUsers, problems: problems.slice(0, 200), problemCount: problems.length };
  if (input.preview) return { ...summary, created: [] as Array<{ userId: string; email: string; name: string; invited: boolean }> };
  if (problems.length) {
    throw new HrError(400, "UPLOAD_HAS_ERRORS", `${problems.length} ${problems.length === 1 ? "row needs" : "rows need"} fixing. Nothing was saved.`, { problems: problems.slice(0, 200) });
  }
  await assertSeatAvailable(actor.tenantId, newUsers);
  // One unusable password for the whole file: nobody knows it, and each person sets their own from the invitation.
  const passwordHash = newUsers ? await unusablePassword() : null;
  const created = await prisma.$transaction(async (tx) => {
    await lockHierarchy(tx, actor.tenantId);
    const idOfRow = new Map<number, string>();
    const out = [];
    for (const p of order) {
      const managerId = p.manager ? ("userId" in p.manager ? p.manager.userId : idOfRow.get(p.manager.row)!) : undefined;
      try {
        const made = await createEmployeeTx(tx, actor, { ...p.input, ...(managerId ? { managerId } : {}) }, p.input.userId ? null : passwordHash);
        idOfRow.set(p.row, made.userId);
        out.push(made);
      } catch (e) {
        if (e instanceof HrError) {
          throw new HrError(400, "UPLOAD_HAS_ERRORS", `Row ${p.row + 1}: ${e.message} Nothing was saved.`, { problems: [{ row: p.row, message: e.message }] });
        }
        throw e;
      }
    }
    return out;
  }, { timeout: 120_000 });
  return { ...summary, created };
}
