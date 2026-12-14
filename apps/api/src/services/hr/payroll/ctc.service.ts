import { HrCtcCalculation, HrCtcType, Prisma, type HrCtcComponent } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../../db.js";
import type { AuthContext } from "../../../lib/access-control.js";
import { HrError } from "../employees.service.js";
import { dayText, tenantToday, toDate } from "../leave.service.js";
import type { SalaryComponent } from "./payroll-calculation.js";
import { STANDARD_COMPONENTS, countsAsCodeWages, summarise } from "./salary-structure.js";

/**
 * Salary components and each person's salary, moved from HRMS `ctc`.
 *
 * The steps for saving a salary are the HRMS ones. What is new keeps data safe:
 * everything belongs to one company, two people saving at once cannot mix their
 * changes, and a component from another company is refused. Salary amounts are
 * never put in the audit log.
 */

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

export const lockComponents = (tx: Tx, tenantId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:hr-ctc-components`}))`;
/** Payroll will take this too, so a salary cannot change while it is being paid. */
export const lockSalary = (tx: Tx, userId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${userId}:hr-salary`}))`;

/* ------------------------------------------------------------- components */

const MAX_AMOUNT = 9_999_999_999.99;
const name = z.string().trim().min(1, "Give it a name").max(100);
const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{0,19}$/, "Use up to 20 letters, numbers, - or _");
const details = {
  name, code,
  type: z.nativeEnum(HrCtcType),
  calculationType: z.nativeEnum(HrCtcCalculation),
  percentageOf: code.nullable(),
  defaultValue: z.number().min(0).max(MAX_AMOUNT),
  isTaxable: z.boolean(),
  isMandatory: z.boolean(),
  displayOrder: z.number().int().min(0).max(10_000),
  /** For PF under the Code: true counts as wages, false is excluded, null decides by the code. */
  codeWages: z.boolean().nullable(),
  /** Paid from approved travel claims and expenses, never part of a salary (HRMS variable earning). */
  variable: z.boolean(),
};
export const CreateComponent = z.object(details).partial().required({ name: true, code: true, type: true }).strict();
export const UpdateComponent = z.object({ ...details, isActive: z.boolean() }).partial().strict();
export const ComponentQuery = z.object({ active: z.enum(["true", "false"]).optional() });

const presentComponent = ({ tenantId: _t, createdAt: _c, updatedAt: _u, ...c }: HrCtcComponent) => ({
  ...c, defaultValue: Number(c.defaultValue),
  /** What PF under the Code does with it: HR's mark, or else the rule for its code. */
  countsAsWages: c.type === "earning" && countsAsCodeWages(c.code, c.codeWages),
});

export async function listComponents(tenantId: string, onlyActive: boolean) {
  const rows = await prisma.hrCtcComponent.findMany({
    where: { tenantId, ...(onlyActive ? { isActive: true } : {}) }, orderBy: [{ displayOrder: "asc" }, { name: "asc" }],
  });
  return rows.map(presentComponent);
}

/** Payslips list allowances by name, so two names may not differ only in capitals. */
async function assertUnused(tx: Tx, tenantId: string, input: { name?: string; code?: string }, exceptId?: string) {
  const others = (await tx.hrCtcComponent.findMany({ where: { tenantId }, select: { id: true, name: true, code: true } })).filter((c) => c.id !== exceptId);
  if (input.code && others.some((c) => c.code === input.code)) throw new HrError(409, "DUPLICATE", `Component code "${input.code}" already exists`, { field: "code" });
  if (input.name && others.some((c) => c.name.toLowerCase() === input.name!.toLowerCase())) {
    throw new HrError(409, "DUPLICATE", `Component name "${input.name}" already exists`, { field: "name" });
  }
}

/** Variable components are earnings paid from claims. Basic, HRA and gross are always salary. */
const NEVER_VARIABLE = new Set(["BASIC", "HRA", "GROSS"]);
function assertVariable(c: { variable?: boolean; type?: string; code?: string; calculationType?: string }) {
  if (!c.variable) return;
  if (c.type !== "earning") throw new HrError(400, "VARIABLE_EARNING_ONLY", "Only an earning can be paid from claims.", { field: "variable" });
  if (NEVER_VARIABLE.has((c.code ?? "").toUpperCase())) throw new HrError(400, "VARIABLE_NOT_SALARY", `${c.code} is part of the salary, so it cannot be paid from claims.`, { field: "variable" });
  if (c.calculationType === "percentage") throw new HrError(400, "VARIABLE_FIXED_ONLY", "A component paid from claims cannot be a percentage.", { field: "variable" });
}

/** The HRMS form requires this. Here the server does too. */
function assertPercentage(c: { calculationType?: string; percentageOf?: string | null }) {
  if (c.calculationType === "percentage" && !c.percentageOf) {
    throw new HrError(400, "PERCENTAGE_OF_REQUIRED", "Choose what the percentage is based on.", { field: "percentageOf" });
  }
}

export async function createComponent(tenantId: string, input: z.output<typeof CreateComponent>) {
  assertPercentage(input);
  assertVariable(input);
  return prisma.$transaction(async (tx) => {
    await lockComponents(tx, tenantId);
    await assertUnused(tx, tenantId, input);
    return presentComponent(await tx.hrCtcComponent.create({ data: { tenantId, ...input } }));
  });
}

async function loadComponent(tx: Tx, tenantId: string, id: string) {
  const c = await tx.hrCtcComponent.findFirst({ where: { id, tenantId } });
  if (!c) throw new HrError(404, "NOT_FOUND", "CTC component not found");
  return c;
}

export async function updateComponent(tenantId: string, id: string, input: z.output<typeof UpdateComponent>) {
  return prisma.$transaction(async (tx) => {
    await lockComponents(tx, tenantId);
    const current = await loadComponent(tx, tenantId, id);
    assertPercentage({ ...current, ...input });
    assertVariable({ ...current, ...input });
    // In someone's salary already: it cannot become a claims component.
    if (input.variable && !current.variable) {
      const used = await tx.hrEmployeeCtc.count({ where: { componentId: id, effectiveTo: null } });
      if (used) throw new HrError(409, "IN_SALARIES", `${current.name} is in ${used} salary structure(s), so it cannot be paid from claims. Make a new component instead.`, { field: "variable" });
    }
    await assertUnused(tx, tenantId, input, id);
    return presentComponent(await tx.hrCtcComponent.update({ where: { id }, data: input }));
  });
}

export async function deleteComponent(tenantId: string, id: string) {
  const linked = (count: number) =>
    new HrError(409, "LINKED_RECORDS", `Cannot delete: linked to ${count} employee CTC record(s). Mark as Inactive instead.`, { linkedCount: count });
  try {
    return await prisma.$transaction(async (tx) => {
      await lockComponents(tx, tenantId);
      const { code: deleted } = await loadComponent(tx, tenantId, id);
      const used = await tx.hrEmployeeCtc.count({ where: { componentId: id } });
      if (used) throw linked(used);
      await tx.hrCtcComponent.delete({ where: { id } });
      return { code: deleted };
    });
  } catch (e) {
    // Used a moment ago: the database refuses, whatever was counted.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003") throw linked(await prisma.hrEmployeeCtc.count({ where: { componentId: id } }));
    throw e;
  }
}

/** Adds the standard HRMS components the company does not have yet. Existing ones never change. */
export async function addStandardComponents(tenantId: string) {
  return prisma.$transaction(async (tx) => {
    await lockComponents(tx, tenantId);
    const have = await tx.hrCtcComponent.findMany({ where: { tenantId }, select: { code: true, name: true } });
    const codes = new Set(have.map((c) => c.code));
    const names = new Set(have.map((c) => c.name.toLowerCase()));
    const missing = STANDARD_COMPONENTS.filter((c) => !codes.has(c.code) && !names.has(c.name.toLowerCase()));
    await tx.hrCtcComponent.createMany({
      data: missing.map(({ percentageOf, ...c }) => ({
        tenantId, ...c, calculationType: percentageOf ? ("percentage" as const) : ("fixed" as const), percentageOf: percentageOf ?? null,
      })),
    });
    return { added: missing.map((c) => c.code) };
  });
}

/* --------------------------------------------------------------- salaries */

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD")
  .refine((v) => {
    const d = toDate(v);
    return !Number.isNaN(d.getTime()) && dayText(d) === v;
  }, "Not a valid date");
export const SetEmployeeCtc = z
  .object({
    /** Rupees a month. */
    components: z.array(z.object({ componentId: z.string().min(1).max(64), amount: z.number().min(0).max(MAX_AMOUNT) }).strict()).max(200)
      .refine((list) => new Set(list.map((c) => c.componentId)).size === list.length, "Use each component once"),
    effectiveFrom: day.optional(),
  })
  .strict();

const CURRENT = { effectiveTo: null } as const;
const WITH_COMPONENT = {
  component: { select: { code: true, name: true, type: true, calculationType: true, percentageOf: true, displayOrder: true, codeWages: true } },
} satisfies Prisma.HrEmployeeCtcInclude;

const currentRows = (db: Db, tenantId: string, userId: string) =>
  db.hrEmployeeCtc.findMany({
    where: { tenantId, userId, ...CURRENT }, include: WITH_COMPONENT, orderBy: [{ component: { displayOrder: "asc" } }, { component: { name: "asc" } }, { id: "asc" }],
  });

/** The current salary in the form the moved calculation reads. Amounts stay as text, so nothing is rounded on the way. */
export async function salaryForPayroll(db: Db, tenantId: string, userId: string): Promise<SalaryComponent[]> {
  return (await currentRows(db, tenantId, userId)).map((r) => ({
    component_code: r.component.code, component_name: r.component.name, component_type: r.component.type, amount: r.amount.toFixed(2),
    code_wages: r.component.codeWages,
  }));
}

async function assertEmployee(db: Db, tenantId: string, userId: string) {
  const found = await db.employeeProfile.findFirst({ where: { tenantId, userId }, select: { user: { select: { name: true } }, employeeCode: true, employmentType: true } });
  if (!found) throw new HrError(404, "NOT_FOUND", "That employee was not found.");
  // As in HRMS: a wage worker has a daily rate, not a salary.
  if (found.employmentType === "wage") throw new HrError(409, "WAGE_WORKER", `${found.user.name} is a wage worker, paid a daily rate through the wage register.`);
  return { id: userId, name: found.user.name, employeeCode: found.employeeCode };
}

async function presentSalary(db: Db, tenantId: string, userId: string) {
  const rows = await currentRows(db, tenantId, userId);
  return {
    components: rows.map((r) => ({
      id: r.id, componentId: r.componentId, code: r.component.code, name: r.component.name, type: r.component.type,
      calculationType: r.component.calculationType, percentageOf: r.component.percentageOf, amount: Number(r.amount), effectiveFrom: dayText(r.effectiveFrom),
    })),
    ...summarise(rows.map((r) => ({ component_type: r.component.type, amount: r.amount.toFixed(2) }))),
  };
}

export async function getEmployeeCtc(tenantId: string, userId: string) {
  const employee = await assertEmployee(prisma, tenantId, userId);
  return { employee, ...(await presentSalary(prisma, tenantId, userId)) };
}

/** Replaces the salary from a date, in the same three steps as HRMS. */
export async function setEmployeeCtc(actor: AuthContext, userId: string, input: z.output<typeof SetEmployeeCtc>) {
  const { tenantId, sub } = actor;
  if (userId === sub && actor.role !== "super_admin") throw new HrError(403, "OWN_SALARY", "You cannot modify your own CTC structure");
  return prisma.$transaction(async (tx) => {
    const employee = await assertEmployee(tx, tenantId, userId);
    await lockSalary(tx, userId);
    const basis = await tx.employeeProfile.findFirst({ where: { tenantId, userId }, select: { payBasis: true } });
    if (basis?.payBasis === "agent") throw new HrError(409, "AGENT_NO_SALARY", `${employee.name} is a commission agent, paid on commission outside payroll, so has no salary.`);
    const ids = input.components.map((c) => c.componentId);
    if ((await tx.hrCtcComponent.count({ where: { tenantId, id: { in: ids } } })) !== ids.length) {
      throw new HrError(400, "UNKNOWN_COMPONENT", "One of those components was not found.", { field: "components" });
    }
    if (await tx.hrCtcComponent.count({ where: { tenantId, id: { in: ids }, variable: true } })) {
      throw new HrError(400, "VARIABLE_COMPONENT", "Components paid from claims are not part of a salary.", { field: "components" });
    }
    const effectiveFrom = toDate(input.effectiveFrom ?? (await tenantToday(tx, tenantId)));
    const own = { tenantId, userId, ...CURRENT };

    // 1. End the current rows that started on another date.
    await tx.hrEmployeeCtc.updateMany({ where: { ...own, effectiveFrom: { not: effectiveFrom } }, data: { effectiveTo: effectiveFrom } });
    // 2. Remove rows from the same date that are not in the new salary.
    if (ids.length) await tx.hrEmployeeCtc.deleteMany({ where: { ...own, effectiveFrom, componentId: { notIn: ids } } });
    // 3. Add the new rows, or update the ones from the same date.
    for (const { componentId, amount } of input.components) {
      await tx.hrEmployeeCtc.upsert({
        where: { userId_componentId_effectiveFrom: { userId, componentId, effectiveFrom } },
        create: { tenantId, userId, componentId, amount, effectiveFrom, createdById: sub }, update: { amount, effectiveTo: null },
      });
    }
    return { employee, effectiveFrom: dayText(effectiveFrom), ...(await presentSalary(tx, tenantId, userId)) };
  });
}

/** Everybody working now, with their monthly totals. */
export async function compensationOverview(tenantId: string) {
  const [people, rows] = await Promise.all([
    prisma.employeeProfile.findMany({
      where: { tenantId, status: "active", employmentType: { not: "wage" } },
      select: {
        userId: true, employeeCode: true, joiningDate: true, department: { select: { name: true } }, user: { select: { name: true, designation: true } },
      },
      orderBy: [{ user: { name: "asc" } }, { userId: "asc" }],
    }),
    prisma.hrEmployeeCtc.findMany({ where: { tenantId, ...CURRENT }, select: { userId: true, amount: true, component: { select: { type: true } } } }),
  ]);
  const byPerson = new Map<string, Array<{ component_type: string; amount: string }>>();
  for (const r of rows) {
    const list = byPerson.get(r.userId) ?? [];
    list.push({ component_type: r.component.type, amount: r.amount.toFixed(2) });
    byPerson.set(r.userId, list);
  }
  return people.map((p) => {
    const own = byPerson.get(p.userId) ?? [];
    return {
      user: { id: p.userId, name: p.user.name, employeeCode: p.employeeCode }, department: p.department?.name ?? null, designation: p.user.designation,
      joiningDate: dayText(p.joiningDate), componentCount: own.length, ...summarise(own),
    };
  });
}
