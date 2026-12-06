import { HrHolidayType, HrLeaveAccrual, HrLeaveType, Prisma } from "@prisma/client";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { prisma } from "../../db.js";
import { HrError } from "./employees.service.js";
import { policiesClash, round1 } from "./leave-rules.js";

/** Leave rules an admin sets up: working week, policies and holidays. */

type Tx = Prisma.TransactionClient;

/** One lock for policies, holidays and the grades and departments they name. */
export const lockLeaveSetup = (tx: Tx, tenantId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:hr-leave-setup`}))`;

const unique = <T>(list: T[]) => [...new Set(list)];
const days = (min: number, max: number) => z.number().min(min).max(max).refine((n) => round1(n) === n, "Use at most one decimal");

/* --------------------------------------------------------------- settings */

export const LeaveSettings = z
  .object({
    workingDays: z.array(z.number().int().min(0).max(6)).min(1, "Choose at least one working day").max(7).transform(unique),
    prorationEnabled: z.boolean(),
    joiningCutoffDay: z.number().int().min(1).max(28),
    probationRestricted: z.boolean(),
    probationTypes: z.array(z.nativeEnum(HrLeaveType)).min(1, "Choose at least one type").transform(unique),
    probationCompOff: z.boolean(),
    compOffExpiryMonths: z.number().int().min(1).max(24),
    compOffAutoApprove: z.boolean(),
    compOffLeaveType: z.nativeEnum(HrLeaveType).refine((t): boolean => t !== "LWP" && t !== "WFH", "Choose a kind of leave that has a balance"),
    notifyAdminsOnApply: z.boolean(),
    notifySkipLevel: z.boolean(),
    approvalRecipientIds: z.array(z.string().min(1).max(64)).max(20).transform(unique),
  })
  .strict();
type LeaveSettingsValue = z.output<typeof LeaveSettings>;
/** Anything left out keeps its saved value. */
export const SaveLeaveSettings = LeaveSettings.partial();

const DEFAULTS: LeaveSettingsValue = {
  workingDays: [1, 2, 3, 4, 5], prorationEnabled: true, joiningCutoffDay: 15, probationRestricted: true, probationTypes: ["EL"],
  probationCompOff: false, compOffExpiryMonths: 3, compOffAutoApprove: false, compOffLeaveType: "CO",
  notifyAdminsOnApply: false, notifySkipLevel: false, approvalRecipientIds: [],
};

export async function getLeaveSettings(tenantId: string, db: Tx | typeof prisma = prisma): Promise<LeaveSettingsValue> {
  const row = await db.hrLeaveSettings.findUnique({ where: { tenantId } });
  if (!row) return DEFAULTS;
  const { tenantId: _t, updatedById: _u, updatedAt: _a, ...settings } = row;
  return settings;
}

export async function saveLeaveSettings(tenantId: string, updatedById: string, data: Partial<LeaveSettingsValue>) {
  const ids = data.approvalRecipientIds;
  if (ids?.length && (await prisma.user.count({ where: { tenantId, id: { in: ids } } })) !== ids.length) {
    throw new HrError(400, "UNKNOWN_USER", "One of those people was not found.", { field: "approvalRecipientIds" });
  }
  await prisma.hrLeaveSettings.upsert({ where: { tenantId }, create: { tenantId, updatedById, ...data }, update: { updatedById, ...data } });
  return getLeaveSettings(tenantId);
}

/* --------------------------------------------------------------- policies */

const idList = z.array(z.string().min(1).max(64)).max(100).transform(unique);
const PolicyFields = z
  .object({
    name: z.string().trim().min(2).max(100),
    annualQuota: days(0, 366),
    accrual: z.nativeEnum(HrLeaveAccrual),
    prorateOnJoining: z.boolean(),
    minDays: days(0.5, 366),
    maxDays: days(0.5, 366).nullable(),
    noticeDays: z.number().int().min(0).max(365),
    gradeIds: idList,
    departmentIds: idList,
    carryForwardLimit: days(0, 366),
    encashmentAllowed: z.boolean(),
    applicableFrom: z.lazy(() => day).nullable(),
    description: z.string().trim().max(500).transform((v) => v || null).nullable(),
    isActive: z.boolean(),
  })
  .strict();

const policyCode = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{0,29}$/, "Use letters, numbers, - or _ (up to 30)");

// The leave type and code are fixed once a policy exists, as in HRMS.
export const CreatePolicy = PolicyFields.partial()
  .required({ name: true, annualQuota: true })
  .extend({ leaveType: z.nativeEnum(HrLeaveType), code: policyCode.optional() })
  .strict();
export const UpdatePolicy = PolicyFields.partial().strict();

type PolicyRow = Prisma.HrLeavePolicyGetPayload<object>;
const presentPolicy = ({ tenantId: _t, ...p }: PolicyRow) => ({
  ...p, annualQuota: Number(p.annualQuota), carryForwardLimit: Number(p.carryForwardLimit), minDays: Number(p.minDays), maxDays: p.maxDays === null ? null : Number(p.maxDays),
});

export async function listPolicies(tenantId: string) {
  const rows = await prisma.hrLeavePolicy.findMany({ where: { tenantId }, orderBy: [{ leaveType: "asc" }, { name: "asc" }] });
  return rows.map(presentPolicy);
}

/** Runs after the write and inside its transaction, so it checks the saved values. */
async function checkPolicy(tx: Tx, policy: PolicyRow) {
  const { tenantId, gradeIds, departmentIds } = policy;
  if (policy.maxDays !== null && policy.minDays.gt(policy.maxDays)) {
    throw new HrError(400, "BAD_LIMITS", "The minimum days cannot be more than the maximum days.", { field: "minDays" });
  }
  const [grades, departments] = await Promise.all([
    tx.hrGrade.count({ where: { tenantId, id: { in: gradeIds } } }),
    tx.hrDepartment.count({ where: { tenantId, id: { in: departmentIds } } }),
  ]);
  if (grades !== gradeIds.length) throw new HrError(400, "UNKNOWN_GRADE", "One of those grades was not found.", { field: "gradeIds" });
  if (departments !== departmentIds.length) throw new HrError(400, "UNKNOWN_DEPARTMENT", "One of those departments was not found.", { field: "departmentIds" });
  if (!policy.isActive) return;

  const others = await tx.hrLeavePolicy.findMany({ where: { tenantId, leaveType: policy.leaveType, isActive: true, id: { not: policy.id } } });
  const clash = others.find((o) => policiesClash(o, policy));
  if (clash) {
    throw new HrError(409, "POLICY_CLASH", `"${clash.name}" already covers some of the same people for ${policy.leaveType} leave. Change its grades or departments, or make it inactive.`);
  }
}

function duplicateName(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
    throw new HrError(409, "DUPLICATE", "Another leave policy already uses that name or code.", { field: "name" });
  }
  throw err;
}

export async function createPolicy(tenantId: string, data: z.output<typeof CreatePolicy>) {
  return prisma
    .$transaction(async (tx) => {
      await lockLeaveSetup(tx, tenantId);
      const code = data.code ?? `${data.leaveType}-${randomBytes(4).toString("hex").toUpperCase()}`;
      const policy = await tx.hrLeavePolicy.create({ data: { ...data, code, tenantId } });
      await checkPolicy(tx, policy);
      return presentPolicy(policy);
    })
    .catch(duplicateName);
}

export async function updatePolicy(tenantId: string, id: string, data: z.output<typeof UpdatePolicy>) {
  return prisma
    .$transaction(async (tx) => {
      await lockLeaveSetup(tx, tenantId);
      if (!(await tx.hrLeavePolicy.findFirst({ where: { id, tenantId }, select: { id: true } }))) {
        throw new HrError(404, "NOT_FOUND", "That leave policy was not found.");
      }
      const policy = await tx.hrLeavePolicy.update({ where: { id }, data });
      await checkPolicy(tx, policy);
      return presentPolicy(policy);
    })
    .catch(duplicateName);
}

export async function deletePolicy(tenantId: string, id: string) {
  // The database refuses if any request used it.
  const { count } = await prisma.hrLeavePolicy.deleteMany({ where: { id, tenantId } }).catch((err: unknown) => {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2003") {
      throw new HrError(409, "LINKED_RECORDS", "This policy has leave requests. Make it inactive instead.");
    }
    throw err;
  });
  if (!count) throw new HrError(404, "NOT_FOUND", "That leave policy was not found.");
}

/** Stops a grade or department being deleted while a policy is limited to it. */
export async function assertNotUsedByPolicy(tx: Tx, tenantId: string, kind: "grades" | "departments", id: string) {
  await lockLeaveSetup(tx, tenantId);
  const where = kind === "grades" ? { gradeIds: { has: id } } : { departmentIds: { has: id } };
  const policy = await tx.hrLeavePolicy.findFirst({ where: { tenantId, ...where }, select: { name: true } });
  if (policy) throw new HrError(409, "LINKED_RECORDS", `The leave policy "${policy.name}" uses this. Change the policy first.`);
}

/* --------------------------------------------------------------- holidays */

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00.000Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
  }, "Not a valid date")
  .transform((v) => new Date(`${v}T00:00:00.000Z`));

const location = z.string().min(1).max(64).nullable().optional();
const HolidayFields = {
  date: day,
  name: z.string().trim().min(2).max(100),
  type: z.nativeEnum(HrHolidayType).optional(),
  description: z.string().trim().max(500).transform((v) => v || null).nullable().optional(),
};
export const CreateHoliday = z.object({ ...HolidayFields, workLocationId: location }).strict();
export const UpdateHoliday = CreateHoliday.partial().strict();
/** The whole list for one year and place. Anything missing from it is removed. */
export const SyncHolidays = z
  .object({
    year: z.number().int().min(2000).max(2100),
    workLocationId: location,
    holidays: z.array(z.object(HolidayFields).strict()).max(400),
    /** Only report what would change. */
    preview: z.boolean(),
  })
  .strict();

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const HOLIDAY_SELECT = { id: true, date: true, name: true, type: true, description: true, workLocation: { select: { id: true, name: true } } } as const;

export async function listHolidays(tenantId: string, year: number) {
  const rows = await prisma.hrHoliday.findMany({
    where: { tenantId, date: { gte: new Date(Date.UTC(year, 0, 1)), lte: new Date(Date.UTC(year, 11, 31)) } },
    select: HOLIDAY_SELECT,
    orderBy: [{ date: "asc" }, { name: "asc" }],
  });
  return rows.map((h) => ({ ...h, date: h.date.toISOString().slice(0, 10) }));
}

export async function createHoliday(tenantId: string, data: z.output<typeof CreateHoliday>) {
  const workLocationId = data.workLocationId ?? null;
  return prisma.$transaction(async (tx) => {
    await lockLeaveSetup(tx, tenantId);
    await assertLocation(tx, tenantId, workLocationId);
    const row = await tx.hrHoliday.create({ data: { ...data, tenantId, workLocationId }, select: HOLIDAY_SELECT });
    await assertUniqueHoliday(tx, tenantId, { ...row, workLocationId });
    return { ...row, date: isoDay(row.date) };
  });
}

async function assertLocation(tx: Tx, tenantId: string, id: string | null | undefined) {
  if (id && !(await tx.hrWorkLocation.findFirst({ where: { id, tenantId }, select: { id: true } }))) {
    throw new HrError(400, "UNKNOWN_LOCATION", "That work location was not found.", { field: "workLocationId" });
  }
}

/**
 * The same name, date and place twice, as in HRMS. Checked after the write, under
 * the lock: a unique index would treat two "every location" rows as different.
 */
async function assertUniqueHoliday(tx: Tx, tenantId: string, h: { id: string; date: Date; name: string; workLocationId: string | null }) {
  const where = { tenantId, date: h.date, name: h.name, workLocationId: h.workLocationId, id: { not: h.id } };
  if (await tx.hrHoliday.findFirst({ where, select: { id: true } })) {
    throw new HrError(409, "DUPLICATE", "That holiday has already been added for that date.", { field: "date" });
  }
}

export async function updateHoliday(tenantId: string, id: string, data: z.output<typeof UpdateHoliday>) {
  return prisma.$transaction(async (tx) => {
    await lockLeaveSetup(tx, tenantId);
    if (!(await tx.hrHoliday.findFirst({ where: { id, tenantId }, select: { id: true } }))) {
      throw new HrError(404, "NOT_FOUND", "That holiday was not found.");
    }
    await assertLocation(tx, tenantId, data.workLocationId);
    const row = await tx.hrHoliday.update({ where: { id }, data, select: HOLIDAY_SELECT });
    await assertUniqueHoliday(tx, tenantId, { ...row, workLocationId: row.workLocation?.id ?? null });
    return { ...row, date: isoDay(row.date) };
  });
}

/**
 * Make one year's holidays for one place match the uploaded list. Other places
 * and years are never touched. HRMS matched on the name as well, so renaming a
 * holiday left the old one behind; here the old name is removed.
 */
export async function syncHolidays(tenantId: string, input: z.output<typeof SyncHolidays>) {
  const { year, preview } = input;
  const workLocationId = input.workLocationId ?? null;
  const keyOf = (h: { date: Date; name: string }) => JSON.stringify([isoDay(h.date), h.name]);
  const wanted = new Map<string, (typeof input.holidays)[number]>();
  for (const h of input.holidays) {
    if (h.date.getUTCFullYear() !== year) throw new HrError(400, "WRONG_YEAR", `${h.name} on ${isoDay(h.date)} is not in ${year}.`);
    if (wanted.has(keyOf(h))) throw new HrError(400, "DUPLICATE", `${h.name} on ${isoDay(h.date)} is in the list twice.`);
    wanted.set(keyOf(h), h);
  }
  return prisma.$transaction(async (tx) => {
    await lockLeaveSetup(tx, tenantId);
    await assertLocation(tx, tenantId, workLocationId);
    const existing = await tx.hrHoliday.findMany({
      where: { tenantId, workLocationId, date: { gte: new Date(Date.UTC(year, 0, 1)), lte: new Date(Date.UTC(year, 11, 31)) } },
    });
    const have = new Map(existing.map((h) => [keyOf(h), h]));
    const added = [...wanted].filter(([key]) => !have.has(key)).map(([, h]) => h);
    const removed = existing.filter((h) => !wanted.has(keyOf(h)));
    const updated = [...wanted].flatMap(([key, h]) => {
      const old = have.get(key);
      const next = { type: h.type ?? ("public" as const), description: h.description ?? null };
      return old && (old.type !== next.type || old.description !== next.description) ? [{ id: old.id, next }] : [];
    });
    if (!preview) {
      await tx.hrHoliday.deleteMany({ where: { tenantId, id: { in: removed.map((h) => h.id) } } });
      for (const u of updated) await tx.hrHoliday.update({ where: { id: u.id }, data: u.next });
      await tx.hrHoliday.createMany({ data: added.map((h) => ({ ...h, tenantId, workLocationId })) });
    }
    return {
      added: added.length, updated: updated.length, removed: removed.length,
      removedHolidays: removed.map((h) => ({ date: isoDay(h.date), name: h.name })),
    };
  });
}

export async function deleteHoliday(tenantId: string, id: string) {
  const { count } = await prisma.hrHoliday.deleteMany({ where: { id, tenantId } });
  if (!count) throw new HrError(404, "NOT_FOUND", "That holiday was not found.");
}
