import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import type { EmploymentStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import { subtreeUserIds } from "../../lib/hierarchy.js";
import { decryptPii, encryptPii, type PiiContext } from "../../lib/pii.js";
import type { AuthContext } from "../../lib/access-control.js";
import { actsForCompany } from "./custom-roles.js";
import { assertSeatAvailable } from "../entitlements/entitlements.service.js";
import { countWaitingForReports } from "./leave-waiting.js";
import { NO_SIGN_IN, NO_SIGN_IN_DOMAIN } from "../../lib/employment.js";

type Tx = Prisma.TransactionClient;

/** Domain error; the route layer turns it into a response. */
export class HrError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message);
  }
}

/* ------------------------------------------------------------------ input */

const text = (max: number) => z.string().trim().max(max).transform((v) => v || null).nullable().optional();
const isRealDate = (v: string) => {
  const d = new Date(`${v}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
};
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD")
  .refine(isRealDate, "Not a valid date")
  .transform((v) => new Date(`${v}T00:00:00.000Z`));
const optionalDay = z.union([day, z.literal("").transform(() => null), z.null()]).optional();
const id = z.string().min(1).max(64).nullable().optional();
const compact = (v: string) => v.replace(/[\s-]/g, "").toUpperCase();
/** Absent leaves the stored value alone; null or "" clears it. */
const secret = (pattern: RegExp, message: string) =>
  z
    .string()
    .max(40)
    .transform(compact)
    .refine((v) => v === "" || pattern.test(v), message)
    .transform((v) => v || null)
    .nullable()
    .optional();

const ContactFields = {
  phone: text(20),
  address: text(500),
  city: text(100),
  state: text(100),
  pincode: text(12),
  emergencyContactName: text(100),
  emergencyContactRelation: text(50),
  emergencyContactPhone: text(20),
};

const ProfileFields = {
  ...ContactFields,
  designation: text(150),
  categoryId: id,
  departmentId: id,
  divisionId: id,
  gradeId: id,
  workLocationId: id,
  managerId: id,
  employmentType: z.enum(["full_time", "part_time", "contract", "intern"]).optional(),
  probationEndDate: optionalDay,
  confirmationDate: optionalDay,
  contractEndDate: optionalDay,
  noticePeriodDays: z.number().int().min(0).max(365).optional(),
  wfhLeaveEligible: z.boolean().optional(),
  dateOfBirth: optionalDay,
  gender: text(20),
  maritalStatus: text(20),
  bloodGroup: text(10),
  nationality: text(50),
  fatherName: text(100),
  motherName: text(100),
  spouseName: text(100),
  permanentAddress: text(500),
  previousEmployer: text(200),
  totalExperienceYears: z.number().min(0).max(80).nullable().optional(),
  bankName: text(100),
  bankBranch: text(100),
  bankIfsc: secret(/^[A-Z]{4}0[A-Z0-9]{6}$/, "Enter a valid IFSC, for example HDFC0001234"),
  uanNumber: secret(/^\d{12}$/, "UAN has 12 digits"),
  esiNumber: secret(/^\d{10,17}$/, "ESI number has 10 to 17 digits"),
  aadhaar: secret(/^\d{12}$/, "Aadhaar has 12 digits"),
  pan: secret(/^[A-Z]{5}\d{4}[A-Z]$/, "Enter a valid PAN, for example ABCDE1234F"),
  bankAccount: secret(/^\d{6,18}$/, "Account number has 6 to 18 digits"),
};

/** The notified minimum wage for the person's state and job, which a commission-based month is topped up to. */
const minimumMonthlyWage = z.number().positive("Enter a minimum wage above 0").max(1_000_000).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "Use up to 2 decimals");
const PayBasisField = z.enum(["salaried", "commission", "agent"]);

export const CreateEmployee = z
  .object({
    ...ProfileFields,
    joiningDate: day,
    /** Salaried when left out. Commission needs the minimum wage; an agent needs the built-in payroll. */
    payBasis: PayBasisField.optional(),
    minimumMonthlyWage: minimumMonthlyWage.optional(),
    /** Given for an existing user, who keeps their email, role and login. */
    userId: z.string().min(1).max(64).optional(),
    name: z.string().trim().min(2).max(120).optional(),
    email: z.string().trim().toLowerCase().email().max(160).optional(),
    role: z.enum(["employee", "mr", "manager"]).default("employee"),
    /** Left empty, the code comes from the category's series. */
    employeeCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9/-]{0,19}$/, "Use letters, numbers, - or /").optional(),
  })
  .strict()
  .refine((v) => v.userId || (v.name && v.email), { message: "Enter a name and email, or choose an existing user", path: ["name"] });

/** Email, code and role are fixed here: email never changes once set, as in HRMS. */
const dailyWageRate = z.number().positive("Enter a daily rate above 0").max(100_000).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "Use up to 2 decimals");
export const UpdateEmployee = z.object({
  ...ProfileFields, name: z.string().trim().min(2).max(120).optional(), joiningDate: day.optional(), dailyWageRate: dailyWageRate.optional(),
  payBasis: PayBasisField.optional(),
  minimumMonthlyWage: minimumMonthlyWage.nullable().optional(),
  /** Needed to make someone a commission agent or an employee again. */
  payBasisReason: z.string().trim().min(5, "Say why, in a few words").max(300).optional(),
}).strict();

/**
 * A wage worker, as in HRMS: no email, no sign-in, no PF, ESI or salary, paid
 * days worked times a daily rate. Bank and identity details are kept.
 */
export const CreateWageWorker = z
  .object({
    name: z.string().trim().min(2).max(120), joiningDate: day, dailyWageRate,
    employeeCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9/-]{0,19}$/, "Use letters, numbers, - or /").optional(),
    phone: ProfileFields.phone, designation: ProfileFields.designation, categoryId: id, departmentId: id, divisionId: id, gradeId: id, workLocationId: id, managerId: id,
    contractEndDate: optionalDay, bankName: ProfileFields.bankName, bankBranch: ProfileFields.bankBranch, bankIfsc: ProfileFields.bankIfsc,
    bankAccount: ProfileFields.bankAccount, aadhaar: ProfileFields.aadhaar, pan: ProfileFields.pan,
  })
  .strict();
export const UpdateOwnContact = z.object(ContactFields).strict();
export const ChangeStatus = z
  .object({ status: z.enum(["active", "on_leave", "inactive", "terminated"]), reason: z.string().trim().min(3, "Add a reason").max(500), exitDate: day.optional() })
  .strict();
export const RestoreSignIn = z.object({ reason: z.string().trim().min(3, "Add a reason").max(500) }).strict();
/** Correcting a sign-in email, for example one typed wrongly when the person was added. */
export const ChangeEmail = z.object({ email: z.string().trim().toLowerCase().email().max(160), reason: z.string().trim().min(3, "Add a reason").max(500) }).strict();
export const DeleteEmployee = z.object({ reason: z.string().trim().min(3, "Add a reason").max(500) }).strict();

type UpdateInput = z.infer<typeof UpdateEmployee>;

/* -------------------------------------------------------------- reference */

const MASTER_FIELDS = {
  categoryId: ["hrEmployeeCategory", "category"],
  departmentId: ["hrDepartment", "department"],
  divisionId: ["hrDivision", "division"],
  gradeId: ["hrGrade", "grade"],
  workLocationId: ["hrWorkLocation", "work location"],
} as const;

/** Every referenced master must belong to this tenant; a newly chosen one must be active. */
async function assertMasters(tx: Tx, tenantId: string, input: Partial<UpdateInput>, current?: Record<string, unknown>) {
  for (const [field, [model, label]] of Object.entries(MASTER_FIELDS) as Array<[keyof typeof MASTER_FIELDS, readonly [string, string]]>) {
    const value = input[field];
    if (!value || value === current?.[field]) continue;
    const delegate = (tx as unknown as Record<string, { findFirst(a: unknown): Promise<{ id: string } | null> }>)[model]!;
    if (!(await delegate.findFirst({ where: { id: value, tenantId, isActive: true }, select: { id: true } }))) {
      throw new HrError(400, "INVALID_REFERENCE", `Choose an active ${label}.`, { field });
    }
  }
}

/** Serialises reporting-line changes in a tenant, so two edits cannot form a loop together. */
async function lockHierarchy(tx: Tx, tenantId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:hr-hierarchy`}))`;
}

async function assertManager(tx: Tx, tenantId: string, managerId: string, employeeId?: string) {
  const manager = await tx.user.findFirst({
    where: { id: managerId, tenantId, accountStatus: "ACTIVE", role: { in: ["manager", "admin", "super_admin"] } },
    select: { employeeProfile: { select: { status: true } } },
  });
  if (!manager || (manager.employeeProfile && manager.employeeProfile.status !== "active")) {
    throw new HrError(400, "INVALID_MANAGER", "The reporting manager must be an active manager or admin.");
  }
  if (employeeId && (await subtreeUserIds(tenantId, employeeId, { includeSelf: true, maxDepth: 1000, db: tx })).includes(managerId)) {
    throw new HrError(400, "CIRCULAR_REPORTING", "That person already reports to this employee, directly or through others.");
  }
}

/** Next code in the category's series, or EMP-0001 without one (see createEmployeeTx). Skips codes typed in by hand. */
async function allocateCode(tx: Tx, tenantId: string, categoryId?: string | null): Promise<string> {
  for (let attempt = 0; attempt < 1000; attempt++) {
    let code: string;
    if (categoryId) {
      // The increment locks the row, so two people joining at once never share a code.
      const c = await tx.hrEmployeeCategory.update({ where: { id: categoryId }, data: { nextSequence: { increment: 1 } } });
      code = `${c.prefix}${String(c.nextSequence - 1).padStart(3, "0")}`;
    } else {
      const row = await tx.codeSequence.upsert({
        where: { tenantId_entity: { tenantId, entity: "employee" } },
        update: { counter: { increment: 1 } },
        create: { tenantId, entity: "employee", counter: 1 },
      });
      code = `EMP-${String(row.counter).padStart(4, "0")}`;
    }
    if (!(await tx.employeeProfile.findFirst({ where: { tenantId, employeeCode: code }, select: { id: true } }))) return code;
  }
  throw new HrError(409, "CODE_SERIES_EXHAUSTED", "Could not find a free employee code. Check the category's series.");
}

/* ---------------------------------------------------------------- writing */

const SECRETS = { aadhaar: "aadhaar", pan: "pan", bankAccount: "bankAccount" } as const;

function splitInput(tenantId: string, userId: string, input: Partial<UpdateInput>) {
  const { name, phone, designation, managerId, aadhaar, pan, bankAccount, ...profile } = input;
  const secrets: Record<string, string | null> = {};
  for (const [field, value] of Object.entries({ aadhaar, pan, bankAccount }) as Array<[PiiContext["field"], string | null | undefined]>) {
    if (value === undefined) continue;
    secrets[`${field}Enc`] = value ? encryptPii(value, { tenantId, userId, field }) : null;
    secrets[`${field}Last4`] = value ? value.slice(-4) : null;
  }
  return { user: { name: name ?? undefined, phone, designation, managerId }, profile: { ...profile, ...secrets } };
}

/** Keep the copies Avenza screens already read on the user row in step with HR. */
async function mirrorToUser(tx: Tx, userId: string) {
  const p = await tx.employeeProfile.findUniqueOrThrow({
    where: { userId },
    select: {
      employeeCode: true, joiningDate: true,
      department: { select: { id: true, name: true } },
      division: { select: { id: true, name: true } },
      grade: { select: { level: true } },
    },
  });
  await tx.user.update({
    where: { id: userId },
    data: {
      employeeCode: p.employeeCode,
      joiningDate: p.joiningDate,
      departmentId: p.department?.id ?? null,
      departmentName: p.department?.name ?? null,
      divisionId: p.division?.id ?? null,
      divisionName: p.division?.name ?? null,
      gradeLevel: p.grade?.level ?? null,
    },
  });
}

function assertNotExternal(user: { hrmsEmployeeId: string | null }) {
  if (user.hrmsEmployeeId) {
    throw new HrError(409, "MANAGED_EXTERNALLY", "This person is managed by the connected HRMS. Change their record there.");
  }
}

export async function createEmployee(actor: AuthContext, input: z.infer<typeof CreateEmployee>) {
  const { tenantId } = actor;
  const { userId: existingId, name, email, role, employeeCode, joiningDate, ...fields } = input;
  if (!existingId) {
    // Checked first for a clear message; the unique index is the real guarantee.
    if (await prisma.user.findUnique({ where: { email: email! }, select: { id: true } })) {
      throw new HrError(409, "EMAIL_IN_USE", "That email already has an account. Choose it under existing users if it is in your organisation.");
    }
    await assertSeatAvailable(tenantId, 1);
  }
  const passwordHash = existingId ? null : await unusablePassword();
  return prisma.$transaction(async (tx) => {
    await lockHierarchy(tx, tenantId);
    return createEmployeeTx(tx, actor, input, passwordHash);
  });
}

/** Never shown or sent: the person chooses a password from the invitation link. */
export const unusablePassword = () => bcrypt.hash(randomBytes(32).toString("base64url"), 10);

export { lockHierarchy };

/**
 * The checks and writes for one new employee record, inside the caller's
 * transaction. The caller holds `lockHierarchy` and has checked seats.
 */
export async function createEmployeeTx(tx: Tx, actor: AuthContext, input: z.infer<typeof CreateEmployee>, passwordHash: string | null) {
  const { tenantId } = actor;
  const { userId: existingId, name, email, role, employeeCode, joiningDate, ...fields } = input;
  {
    let user: { id: string; email: string; name: string };
    if (existingId) {
      const found = await tx.user.findFirst({ where: { id: existingId, tenantId }, include: { employeeProfile: { select: { id: true } } } });
      if (!found) throw new HrError(404, "USER_NOT_FOUND", "User not found.");
      assertNotExternal(found);
      if (found.employeeProfile) throw new HrError(409, "ALREADY_EMPLOYEE", "This user already has an employee record.");
      if (found.accountStatus !== "ACTIVE") throw new HrError(409, "USER_INACTIVE", "Reactivate this user before adding an employee record.");
      user = found;
    } else {
      user = await tx.user.create({ data: { tenantId, email: email!, name: name!, role, passwordHash: passwordHash! } });
    }
    await assertMasters(tx, tenantId, fields);
    if (fields.managerId) await assertManager(tx, tenantId, fields.managerId, user.id);
    if (fields.payBasis === "commission" && !fields.minimumMonthlyWage) {
      throw new HrError(400, "MINIMUM_WAGE_REQUIRED", "Enter the minimum monthly wage for a commission-based employee. Their pay is topped up to it in a weak month.", { field: "minimumMonthlyWage" });
    }
    if (fields.payBasis === "agent") {
      const { builtInPayActive } = await import("./payroll/expense-payroll.service.js");
      if (!(await builtInPayActive(tx, tenantId))) {
        throw new HrError(409, "AGENT_NEEDS_PAYROLL", "Commission agents are paid from the built-in payroll's agent payouts, which this company does not use.", { field: "payBasis" });
      }
    }

    if (employeeCode && (await tx.employeeProfile.findFirst({ where: { tenantId, employeeCode }, select: { id: true } }))) {
      throw new HrError(409, "CODE_IN_USE", "That employee code is already used.");
    }
    // No category chosen (the admin console, an import): a company with one ID series uses it.
    if (!fields.categoryId && !employeeCode) {
      const series = await tx.hrEmployeeCategory.findMany({ where: { tenantId, isActive: true }, select: { id: true }, take: 2 });
      if (series.length === 1) fields.categoryId = series[0]!.id;
    }
    const split = splitInput(tenantId, user.id, fields);
    await tx.user.update({ where: { id: user.id }, data: split.user });
    await tx.employeeProfile.create({
      data: {
        ...split.profile,
        tenantId,
        userId: user.id,
        joiningDate,
        employeeCode: employeeCode ?? (await allocateCode(tx, tenantId, fields.categoryId)),
        createdById: actor.sub,
      } as Prisma.EmployeeProfileUncheckedCreateInput,
    });
    await mirrorToUser(tx, user.id);
    return { userId: user.id, email: user.email, name: user.name, invited: !existingId };
  }
}

async function loadForWrite(tx: Tx, tenantId: string, userId: string) {
  const found = await tx.user.findFirst({ where: { id: userId, tenantId, employeeProfile: { isNot: null } }, include: { employeeProfile: true } });
  if (!found?.employeeProfile) throw new HrError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.");
  assertNotExternal(found);
  return { user: found, profile: found.employeeProfile };
}

/** Nobody edits their own HR record. The owner may, or a one-admin company could not fix theirs. */
function assertNotSelf(actor: AuthContext, userId: string) {
  if (actor.sub === userId && actor.role !== "super_admin") {
    throw new HrError(403, "CANNOT_EDIT_SELF", "You cannot edit your own employee record. Use My profile for contact details.");
  }
}

/** An admin cannot change the owner's record. */
function assertCanActOn(actor: AuthContext, target: { role: string }) {
  if (target.role === "super_admin" && actor.role !== "super_admin") {
    throw new HrError(403, "OWNER_PROTECTED", "Only a super admin can change a super admin's record.");
  }
}

/**
 * A commission agent is not an employee: never in payroll, paid on commission
 * after TDS. Moving someone in or out needs a reason (audited by the route)
 * and nothing left to pay the old way. Becoming an agent ends the current
 * salary from today; the history stays.
 */
async function changeAgentStatus(tx: Tx, actor: AuthContext, userId: string, to: string, reason: string | undefined) {
  const { tenantId } = actor;
  // Loaded here: payroll imports this module.
  const [{ builtInPayActive }, { tenantToday, toDate }] = await Promise.all([import("./payroll/expense-payroll.service.js"), import("./leave.service.js")]);
  if (!reason) throw new HrError(400, "REASON_REQUIRED", "Give a reason for changing whether this person is a commission agent.", { field: "payBasisReason" });
  if (to === "agent") {
    if (!(await builtInPayActive(tx, tenantId))) {
      throw new HrError(409, "AGENT_NEEDS_PAYROLL", "Commission agents are paid from the built-in payroll's agent payouts, which this company does not use.", { field: "payBasis" });
    }
    if (await tx.hrPayLine.count({ where: { tenantId, userId, state: { in: ["held", "allocated", "included"] } } })) {
      throw new HrError(409, "PAY_WAITING", "Claims, expenses or incentives are still waiting to be paid to this person through payroll. Pay them first.", { field: "payBasis" });
    }
    if (await tx.hrPayroll.count({ where: { tenantId, userId, status: { in: ["generated", "reviewed", "processed"] } } })) {
      throw new HrError(409, "PAYSLIP_OPEN", "This person has a payslip that is not yet paid. Pay or cancel it first.", { field: "payBasis" });
    }
    await tx.hrEmployeeCtc.updateMany({ where: { tenantId, userId, effectiveTo: null }, data: { effectiveTo: toDate(await tenantToday(tx, tenantId)) } });
  } else if (await tx.hrAgentPayout.count({ where: { tenantId, userId, state: "waiting" } })) {
    throw new HrError(409, "AGENT_PAYOUTS_WAITING", "Agent payouts are still waiting to be paid to this person. Pay them first.", { field: "payBasis" });
  }
}

/** Returns the names of the changed fields, for the audit log. Values are never logged. */
export async function updateEmployee(actor: AuthContext, userId: string, input: UpdateInput): Promise<string[]> {
  assertNotSelf(actor, userId);
  const { tenantId } = actor;
  await prisma.$transaction(async (tx) => {
    await lockHierarchy(tx, tenantId);
    const { user, profile } = await loadForWrite(tx, tenantId, userId);
    assertCanActOn(actor, user);
    const wage = profile.employmentType === "wage";
    if (wage && input.employmentType !== undefined) throw new HrError(409, "WAGE_TYPE_FIXED", "A wage worker's employment type cannot be changed. Add them again as an employee who signs in.");
    if (!wage && input.dailyWageRate !== undefined) throw new HrError(400, "NOT_A_WAGE_WORKER", "Only wage workers have a daily rate.", { field: "dailyWageRate" });
    if (wage && (input.payBasis !== undefined || input.minimumMonthlyWage !== undefined)) {
      throw new HrError(400, "WAGE_PAY_BASIS", "Wage workers are paid by the day, so they have no pay basis.", { field: "payBasis" });
    }
    const payBasis = input.payBasis ?? profile.payBasis;
    const minimum = input.minimumMonthlyWage !== undefined ? input.minimumMonthlyWage : profile.minimumMonthlyWage;
    if (payBasis === "commission" && (minimum === null || minimum === undefined)) {
      throw new HrError(400, "MINIMUM_WAGE_REQUIRED", "Enter the minimum monthly wage for a commission-based employee. Their pay is topped up to it in a weak month.", { field: "minimumMonthlyWage" });
    }
    if (input.payBasisReason !== undefined && (input.payBasis === undefined || input.payBasis === profile.payBasis)) {
      throw new HrError(400, "NO_PAY_BASIS_CHANGE", "A reason is only needed when the pay basis changes.", { field: "payBasisReason" });
    }
    if (payBasis !== profile.payBasis && (payBasis === "agent" || profile.payBasis === "agent")) await changeAgentStatus(tx, actor, userId, payBasis, input.payBasisReason);
    await assertMasters(tx, tenantId, input, profile);
    if (input.managerId && input.managerId !== user.managerId) await assertManager(tx, tenantId, input.managerId, userId);
    const { payBasisReason: _reason, ...fields } = input;
    const split = splitInput(tenantId, userId, fields);
    await tx.user.update({ where: { id: userId }, data: split.user });
    await tx.employeeProfile.update({
      where: { userId },
      data: { ...split.profile, updatedById: actor.sub } as Prisma.EmployeeProfileUncheckedUpdateInput,
    });
    await mirrorToUser(tx, userId);
  });
  return Object.keys(input);
}

/**
 * Corrects the sign-in email. Their sessions end, so they sign in again with the
 * new one. Not for wage workers (no sign-in) or people the connected HRMS manages.
 */
export async function changeEmployeeEmail(actor: AuthContext, userId: string, input: z.infer<typeof ChangeEmail>) {
  assertNotSelf(actor, userId);
  const { tenantId } = actor;
  return prisma.$transaction(async (tx) => {
    const { user, profile } = await loadForWrite(tx, tenantId, userId);
    assertCanActOn(actor, user);
    if (profile.employmentType === "wage") throw new HrError(409, "WAGE_NO_EMAIL", "Wage workers do not sign in, so they have no email.");
    if (user.email === input.email) throw new HrError(409, "EMAIL_UNCHANGED", "That is already their email.", { field: "email" });
    if (await tx.user.findUnique({ where: { email: input.email }, select: { id: true } })) {
      throw new HrError(409, "EMAIL_IN_USE", "That email already has an account.", { field: "email" });
    }
    await tx.user.update({ where: { id: userId }, data: { email: input.email } });
    await tx.refreshToken.deleteMany({ where: { userId } });
    return { name: user.name, email: input.email };
  });
}

/** Work recorded against a person. These would be deleted with them, so any of it blocks a delete. */
const HISTORY: Array<[string, (tx: Tx, userId: string) => Promise<number>]> = [
  ["attendance", (tx, userId) => tx.hrAttendance.count({ where: { userId } })],
  ["field days", (tx, userId) => tx.fieldDaySession.count({ where: { mrId: userId } })],
  ["field attendance", (tx, userId) => tx.hrFieldDay.count({ where: { userId } })],
  ["leave", (tx, userId) => tx.hrLeaveRequest.count({ where: { userId } })],
  ["comp-off", (tx, userId) => tx.hrCompOff.count({ where: { userId } })],
  ["overtime", (tx, userId) => tx.hrOvertime.count({ where: { userId } })],
  ["an exit", (tx, userId) => tx.hrOffboarding.count({ where: { userId } })],
  ["strikes", (tx, userId) => tx.strike.count({ where: { userId } })],
];

/**
 * Deletes a record added by mistake. Only while nothing has been recorded for the
 * person and nobody reports to them; anyone else is made inactive or terminated.
 */
export async function deleteEmployee(actor: AuthContext, userId: string, _input: z.infer<typeof DeleteEmployee>) {
  if (actor.sub === userId) throw new HrError(403, "CANNOT_DELETE_SELF", "You cannot delete your own record.");
  const { tenantId } = actor;
  const historyError = () => new HrError(409, "HAS_HISTORY", "Work is already recorded for this person, so the record is kept. Change their status to inactive or terminated instead.");
  try {
    return await prisma.$transaction(async (tx) => {
      await lockHierarchy(tx, tenantId);
      const { user } = await loadForWrite(tx, tenantId, userId);
      if (user.role === "super_admin") throw new HrError(403, "OWNER_PROTECTED", "A super admin's record cannot be deleted.");
      if (await tx.user.count({ where: { managerId: userId } })) {
        throw new HrError(409, "HAS_TEAM", "People report to this person. Move them to another manager first.");
      }
      for (const [, count] of HISTORY) if (await count(tx, userId)) throw historyError();
      // Visits, DCRs, orders, expenses, payslips and the like refuse the delete in the database itself.
      await tx.user.delete({ where: { id: userId } });
      return { name: user.name, email: user.email };
    });
  } catch (err) {
    if ((err as { code?: string }).code === "P2003") throw historyError();
    throw err;
  }
}

export async function updateOwnContact(actor: AuthContext, input: z.infer<typeof UpdateOwnContact>): Promise<string[]> {
  await prisma.$transaction(async (tx) => {
    await loadForWrite(tx, actor.tenantId, actor.sub);
    const { phone, ...profile } = input;
    if (phone !== undefined) await tx.user.update({ where: { id: actor.sub }, data: { phone } });
    await tx.employeeProfile.update({ where: { userId: actor.sub }, data: { ...profile, updatedById: actor.sub } });
  });
  return Object.keys(input);
}

/* ----------------------------------------------------------------- status */

/** The first active person above someone, so a leaver's team always lands on somebody who can act. */
async function nearestActiveManager(tx: Tx, tenantId: string, startId: string | null): Promise<string | null> {
  const seen = new Set<string>();
  for (let next = startId; next && !seen.has(next); ) {
    seen.add(next);
    const row: { managerId: string | null; accountStatus: string; employeeProfile: { status: EmploymentStatus } | null } | null =
      await tx.user.findFirst({
        where: { id: next, tenantId },
        select: { managerId: true, accountStatus: true, employeeProfile: { select: { status: true } } },
      });
    if (!row) return null;
    if (row.accountStatus === "ACTIVE" && (!row.employeeProfile || row.employeeProfile.status === "active")) return next;
    next = row.managerId;
  }
  return null;
}

/**
 * Change employment status.
 *
 * As in HRMS, only `active` employees can sign in, and leaving `active` for any
 * reason hands the person's direct reports to the nearest active manager above
 * them. Returning does not move the team back: somebody may have reorganised it.
 */
/** An open account-lock case is decided in its own review, not by HR. */
export async function reopenAccount(tx: Tx, tenantId: string, user: { id: string; complianceStatus: string; accountStatus: string }) {
  // A wage worker comes back without sign-in, counted against the wage-worker limit, not a seat.
  if (user.accountStatus === NO_SIGN_IN) return assertWageWorkerRoom(tx, tenantId, user.id);
  if (user.complianceStatus === "CLEAR" && user.accountStatus !== "ACTIVE") {
    await assertSeatAvailable(tenantId, 1);
    await tx.user.update({ where: { id: user.id }, data: { accountStatus: "ACTIVE", lockedAt: null } });
  }
}

/**
 * Who must approve putting this person back to active, or null when nobody
 * needs to. HRMS let anyone but its system admin through only with approval;
 * here the company owner and the approver themselves act directly.
 */
async function reactivationApprover(tx: Tx, actor: AuthContext, userId: string): Promise<string | null> {
  const settings = await tx.hrSettings.findUnique({ where: { tenantId: actor.tenantId } });
  if (!settings?.reactivationApproval || actor.role === "super_admin" || settings.reactivationApproverId === actor.sub) return null;
  const approverId = settings.reactivationApproverId;
  const blocked = (why: string) => new HrError(409, "NO_APPROVER", `Reactivation needs approval, but ${why}. Ask the company owner to choose an approver in HR settings.`);
  if (!approverId) throw blocked("no approver is chosen");
  if (approverId === userId) throw blocked("the approver is the person being reactivated");
  const approver = await tx.user.findFirst({ where: { id: approverId, tenantId: actor.tenantId }, select: { accountStatus: true } });
  if (approver?.accountStatus !== "ACTIVE") throw blocked("the chosen approver is no longer active");
  return approverId;
}

export async function changeEmployeeStatus(actor: AuthContext, userId: string, input: z.infer<typeof ChangeStatus>) {
  if (actor.sub === userId) throw new HrError(403, "CANNOT_CHANGE_OWN_STATUS", "You cannot change your own employment status.");
  const { tenantId } = actor;
  return prisma.$transaction(async (tx) => {
    await lockHierarchy(tx, tenantId);
    const { user, profile } = await loadForWrite(tx, tenantId, userId);
    assertCanActOn(actor, user);
    if (profile.status === input.status) throw new HrError(409, "STATUS_UNCHANGED", "The employee already has that status.");

    const leaving = input.status === "inactive" || input.status === "terminated";
    const exitDate = leaving ? (input.exitDate ?? profile.exitDate ?? new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`)) : null;
    if (exitDate && exitDate < profile.joiningDate) {
      throw new HrError(400, "BAD_EXIT_DATE", "The last working day cannot be before the joining date.");
    }

    let movedReports = 0;
    let waitingLeave = 0;
    let newManagerId: string | null = null;
    if (input.status === "active") {
      const approverId = await reactivationApprover(tx, actor, userId);
      if (approverId) {
        if (await tx.hrReactivationRequest.findFirst({ where: { tenantId, userId, status: "pending" }, select: { id: true } })) {
          throw new HrError(409, "ALREADY_REQUESTED", "A request to reactivate this employee is already waiting for approval.");
        }
        const request = await tx.hrReactivationRequest.create({
          data: { tenantId, userId, fromStatus: profile.status, reason: input.reason, requestedById: actor.sub, approverId },
          select: { id: true },
        });
        return { approvalRequired: true as const, requestId: request.id, approverId, employeeName: user.name };
      }
      await reopenAccount(tx, tenantId, user);
    } else {
      newManagerId = await nearestActiveManager(tx, tenantId, user.managerId);
      waitingLeave = await countWaitingForReports(tx, tenantId, userId);
      movedReports = (await tx.user.updateMany({ where: { tenantId, managerId: userId }, data: { managerId: newManagerId } })).count;
      // A wage worker keeps NO_SIGN_IN: LOCKED would let a later return make them a seat.
      if (user.accountStatus !== NO_SIGN_IN) {
        await tx.user.update({
          where: { id: userId },
          data: { accountStatus: "LOCKED", lockedAt: user.lockedAt ?? new Date() },
        });
      }
      await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    await tx.employeeProfile.update({
      where: { userId },
      data: { status: input.status, statusReason: input.reason, exitDate, updatedById: actor.sub },
    });
    return { approvalRequired: false as const, from: profile.status, to: input.status, movedReports, newManagerId, waitingLeave };
  });
}

/* ---------------------------------------------------------------- sign-in */

/**
 * Whether a person can sign in, from their account rather than their record.
 *
 * - `on`: they can sign in.
 * - `off`: switched off: by HR's status change, by the Admin Console, or by an
 *   older deactivation that left the record active.
 * - `review`: stopped by a compliance case, which only Access Reviews decides.
 * - `none`: a wage worker, who never signs in.
 */
export type SignInState = "on" | "off" | "review" | "none";
export function signInOf(u: { accountStatus: string; complianceStatus: string; currentCaseId: string | null }): { state: SignInState; caseId: string | null } {
  if (u.accountStatus === NO_SIGN_IN) return { state: "none", caseId: null };
  if (u.accountStatus === "ACTIVE") return { state: "on", caseId: null };
  if (u.complianceStatus !== "CLEAR" || u.currentCaseId) return { state: "review", caseId: u.currentCaseId };
  return { state: "off", caseId: null };
}
const SIGN_IN_SELECT = { accountStatus: true, complianceStatus: true, currentCaseId: true } as const;

/**
 * Switch sign-in back on for someone whose record is active but whose sign-in
 * is off. That happened when the Admin Console locked only the sign-in. An
 * inactive record comes back through `changeEmployeeStatus`, which restores
 * sign-in with it; a compliance lock is decided in Access Reviews.
 *
 * Coming back takes a seat, and follows the same reactivation approval rule
 * as a status change: with approval on, only the approver or the owner may.
 */
export async function restoreSignIn(actor: AuthContext, userId: string, _input: z.infer<typeof RestoreSignIn>) {
  if (actor.sub === userId) throw new HrError(403, "CANNOT_CHANGE_OWN_STATUS", "You cannot restore your own sign-in.");
  const { tenantId } = actor;
  return prisma.$transaction(async (tx) => {
    await lockHierarchy(tx, tenantId);
    const { user, profile } = await loadForWrite(tx, tenantId, userId);
    assertCanActOn(actor, user);
    const signIn = signInOf(user);
    if (signIn.state === "on") throw new HrError(409, "SIGN_IN_ON", "This person can already sign in.");
    if (signIn.state === "none") throw new HrError(409, "NO_SIGN_IN", "Wage workers do not sign in.");
    if (signIn.state === "review") {
      throw new HrError(409, "UNDER_REVIEW", `Sign-in was stopped by a compliance review${signIn.caseId ? ` (case ${signIn.caseId})` : ""}. It is decided in Access Reviews.`);
    }
    if (profile.status !== "active") {
      throw new HrError(409, "NOT_ACTIVE", "This employee is not active. Change their status to active instead; that restores sign-in too.");
    }
    if (await reactivationApprover(tx, actor, userId)) {
      throw new HrError(409, "NEEDS_APPROVAL", "Reactivation needs approval in this company, so only the company owner or the reactivation approver can restore sign-in.");
    }
    await assertSeatAvailable(tenantId, 1);
    await tx.user.update({ where: { id: userId }, data: { accountStatus: "ACTIVE", lockedAt: null } });
  });
}

/* ---------------------------------------------------------------- reading */

const NAMED = { select: { id: true, name: true } } as const;
const LIST_SELECT = {
  id: true, name: true, email: true, role: true, designation: true, managerId: true, ...SIGN_IN_SELECT,
  manager: NAMED,
  employeeProfile: {
    select: { employeeCode: true, status: true, employmentType: true, joiningDate: true, department: NAMED, workLocation: NAMED },
  },
} satisfies Prisma.UserSelect;

/** Admins see everyone; anyone else sees only the people below them. */
async function visibleWhere(actor: AuthContext): Promise<Prisma.UserWhereInput> {
  if (await actsForCompany(actor, "hr_employees")) return { tenantId: actor.tenantId };
  return { tenantId: actor.tenantId, id: { in: await subtreeUserIds(actor.tenantId, actor.sub, { includeSelf: false }) } };
}

export const ListQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(["active", "on_leave", "inactive", "terminated"]).optional(),
  departmentId: z.string().max(64).optional(),
  /** As in HRMS: wage workers, or everybody else. */
  type: z.enum(["wage", "staff"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export async function listEmployees(actor: AuthContext, query: z.infer<typeof ListQuery>) {
  const contains = query.q ? { contains: query.q, mode: "insensitive" as const } : undefined;
  const where: Prisma.UserWhereInput = {
    AND: [
      await visibleWhere(actor),
      { employeeProfile: { is: {
        ...(query.status ? { status: query.status } : {}), ...(query.departmentId ? { departmentId: query.departmentId } : {}),
        ...(query.type === "wage" ? { employmentType: "wage" as const } : query.type === "staff" ? { employmentType: { not: "wage" as const } } : {}),
      } } },
      contains
        ? { OR: [{ name: contains }, { email: contains }, { designation: contains }, { employeeProfile: { is: { employeeCode: contains } } }] }
        : {},
    ],
  };
  const [total, rows] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      select: LIST_SELECT,
      orderBy: [{ name: "asc" }, { id: "asc" }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
  ]);
  return { total, page: query.page, pageSize: query.pageSize, items: rows.map(({ employeeProfile, ...u }) => shown({ ...withSignIn(u), ...employeeProfile! })) };
}

/** Active users with no employee record yet, for example MRs added before HR was switched on. */
export function listCandidates(tenantId: string) {
  return prisma.user.findMany({
    where: { tenantId, accountStatus: "ACTIVE", hrmsEmployeeId: null, employeeProfile: { is: null } },
    select: { id: true, name: true, email: true, role: true },
    orderBy: { name: "asc" },
    take: 500,
  });
}

/** People who can be chosen as a reporting manager. */
export async function listManagers(tenantId: string) {
  return prisma.user.findMany({
    where: {
      tenantId,
      accountStatus: "ACTIVE",
      role: { in: ["manager", "admin", "super_admin"] },
      OR: [{ employeeProfile: { is: null } }, { employeeProfile: { is: { status: "active" } } }],
    },
    select: { id: true, name: true, designation: true },
    orderBy: { name: "asc" },
  });
}

/** Replaces the raw account fields with the sign-in state. */
function withSignIn<T extends { accountStatus: string; complianceStatus: string; currentCaseId: string | null }>(row: T) {
  const { accountStatus, complianceStatus, currentCaseId, ...rest } = row;
  return { ...rest, signIn: signInOf({ accountStatus, complianceStatus, currentCaseId }) };
}

const mask = (last4: string | null) => (last4 ? `••••${last4}` : null);

/** A wage worker's account email is a placeholder, never shown. */
function shown<T extends { email: string; employmentType?: string }>(row: T): Omit<T, "email"> & { email: string | null } {
  return row.employmentType === "wage" ? { ...row, email: null } : row;
}

/** The full record with identity and bank numbers masked. Ciphertext never leaves the API. */
async function fullRecord(tenantId: string, userId: string) {
  const row = await prisma.user.findFirst({
    where: { id: userId, tenantId, employeeProfile: { isNot: null } },
    select: {
      id: true, name: true, email: true, phone: true, role: true, designation: true, managerId: true, hrmsEmployeeId: true, ...SIGN_IN_SELECT,
      manager: NAMED,
      employeeProfile: {
        omit: { aadhaarEnc: true, panEnc: true, bankAccountEnc: true, id: true, tenantId: true, userId: true },
        include: {
          category: NAMED, department: NAMED, division: NAMED, workLocation: NAMED,
          grade: { select: { id: true, name: true, level: true } },
        },
      },
    },
  });
  if (!row?.employeeProfile) throw new HrError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.");
  const { employeeProfile, hrmsEmployeeId, ...user } = row;
  const { aadhaarLast4, panLast4, bankAccountLast4, totalExperienceYears, dailyWageRate, minimumMonthlyWage, ...profile } = employeeProfile;
  return {
    ...profile,
    ...shown({ ...withSignIn(user), employmentType: profile.employmentType }),
    dailyWageRate: dailyWageRate === null ? null : Number(dailyWageRate),
    minimumMonthlyWage: minimumMonthlyWage === null ? null : Number(minimumMonthlyWage),
    externallyManaged: !!hrmsEmployeeId,
    totalExperienceYears: totalExperienceYears === null ? null : Number(totalExperienceYears),
    aadhaar: mask(aadhaarLast4),
    pan: mask(panLast4),
    bankAccount: mask(bankAccountLast4),
  };
}

/** Admins get the whole record. A manager gets work details of their own team only. */
export async function getEmployee(actor: AuthContext, userId: string) {
  if (await actsForCompany(actor, "hr_employees")) return { access: "full" as const, employee: await fullRecord(actor.tenantId, userId) };
  const row = await prisma.user.findFirst({
    where: { AND: [await visibleWhere(actor), { id: userId, employeeProfile: { isNot: null } }] },
    select: { ...LIST_SELECT, phone: true },
  });
  if (!row) throw new HrError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.");
  const { employeeProfile, ...user } = row;
  return { access: "team" as const, employee: shown({ ...withSignIn(user), ...employeeProfile! }) };
}

/** Their own record, without HR's private note about the last status change. */
export async function getOwnRecord(actor: AuthContext) {
  const { statusReason: _private, ...own } = await fullRecord(actor.tenantId, actor.sub);
  return own;
}

/** The full identity and bank numbers. The route records who viewed them. */
export async function revealSecrets(actor: AuthContext, userId: string) {
  const p = await prisma.employeeProfile.findFirst({
    where: { tenantId: actor.tenantId, userId },
    select: { aadhaarEnc: true, panEnc: true, bankAccountEnc: true },
  });
  if (!p) throw new HrError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.");
  const open = (value: string | null, field: PiiContext["field"]) =>
    value ? decryptPii(value, { tenantId: actor.tenantId, userId, field }) : null;
  return {
    [SECRETS.aadhaar]: open(p.aadhaarEnc, "aadhaar"),
    [SECRETS.pan]: open(p.panEnc, "pan"),
    [SECRETS.bankAccount]: open(p.bankAccountEnc, "bankAccount"),
  };
}

/* ----------------------------------------------------------- wage workers */

/**
 * Wage workers have their own limit per company, set on the platform console,
 * because they are not paid seats. Counts those working now, apart from
 * `exceptUserId`. Serialised per company, so two additions cannot both take the
 * last place.
 */
export async function assertWageWorkerRoom(tx: Tx, tenantId: string, exceptUserId?: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:hr-wage-workers`}))`;
  const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { maxWageWorkers: true } });
  const max = tenant?.maxWageWorkers ?? 0;
  const used = await tx.employeeProfile.count({
    where: { tenantId, employmentType: "wage", status: { in: ["active", "on_leave"] }, ...(exceptUserId ? { userId: { not: exceptUserId } } : {}) },
  });
  if (used >= max) {
    throw new HrError(409, "WAGE_LIMIT_REACHED", max === 0
      ? "Your plan does not include wage workers. Ask the platform administrator to set a limit."
      : `Your plan allows ${max} wage workers and ${used} are working now. Ask the platform administrator to raise the limit.`, { max, used });
  }
}

export async function createWageWorker(actor: AuthContext, input: z.infer<typeof CreateWageWorker>) {
  const { tenantId } = actor;
  const passwordHash = await unusablePassword();
  return prisma.$transaction(async (tx) => {
    await lockHierarchy(tx, tenantId);
    await assertWageWorkerRoom(tx, tenantId);
    const { dailyWageRate: rate, ...fields } = input;
    const email = `wage-${randomBytes(12).toString("hex")}@${NO_SIGN_IN_DOMAIN}`;
    const created = await createEmployeeTx(tx, actor, { ...fields, email, role: "employee" } as z.infer<typeof CreateEmployee>, passwordHash);
    await tx.user.update({ where: { id: created.userId }, data: { accountStatus: NO_SIGN_IN } });
    const profile = await tx.employeeProfile.update({
      where: { userId: created.userId }, data: { employmentType: "wage", dailyWageRate: rate }, select: { employeeCode: true },
    });
    return { userId: created.userId, name: created.name, employeeCode: profile.employeeCode };
  });
}
