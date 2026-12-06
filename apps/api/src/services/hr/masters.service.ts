import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import { HrError } from "./employees.service.js";
import { assertNotUsedByPolicy } from "./leave-setup.service.js";

/** Organisation masters used by employee records. All five behave the same way. */

const name = z.string().trim().min(2).max(150);
const note = z.string().trim().max(500).transform((v) => v || null).nullable().optional();
const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{0,19}$/, "Use letters, numbers, - or _ (up to 20)");
const money = z.number().min(0).max(9_999_999_999).nullable().optional();

const grade = z.object({ name: name.max(50), level: z.number().int().min(0).max(1000), minSalary: money, maxSalary: money, description: note }).strict();

export const MASTERS = {
  departments: { model: "hrDepartment", link: "departmentId", unique: "code", label: "department", schema: z.object({ name, code, description: note }).strict() },
  divisions: { model: "hrDivision", link: "divisionId", unique: "code", label: "division", schema: z.object({ name, code, description: note }).strict() },
  grades: { model: "hrGrade", link: "gradeId", unique: "name", label: "grade", schema: grade },
  locations: {
    model: "hrWorkLocation", link: "workLocationId", unique: "code", label: "work location",
    schema: z.object({ name, code, address: note, city: note, state: note, pincode: note }).strict(),
  },
  categories: {
    model: "hrEmployeeCategory", link: "categoryId", unique: "prefix", label: "category",
    schema: z.object({ name, prefix: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9-]{0,9}$/, "Start with a letter, up to 10 characters"), description: note }).strict(),
  },
} as const;

export type MasterKind = keyof typeof MASTERS;
export const isMasterKind = (v: string): v is MasterKind => Object.prototype.hasOwnProperty.call(MASTERS, v);

type Row = Record<string, unknown> & { id: string };
interface Delegate {
  findMany(a: unknown): Promise<Array<Row & { _count: { employees: number } }>>;
  findFirst(a: unknown): Promise<Row | null>;
  create(a: unknown): Promise<Row>;
  update(a: unknown): Promise<Row>;
  deleteMany(a: unknown): Promise<{ count: number }>;
}
const delegate = (kind: MasterKind) => (prisma as unknown as Record<string, Delegate>)[MASTERS[kind].model]!;

const serialise = ({ tenantId: _t, _count, ...row }: Row & { _count?: { employees: number } }) => ({
  ...Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Prisma.Decimal ? Number(v) : v])),
  ...(_count ? { employeeCount: _count.employees } : {}),
});

export async function listMaster(tenantId: string, kind: MasterKind, activeOnly: boolean) {
  const rows = await delegate(kind).findMany({
    where: { tenantId, ...(activeOnly ? { isActive: true } : {}) },
    include: { _count: { select: { employees: true } } },
    orderBy: kind === "grades" ? [{ level: "asc" }, { name: "asc" }] : { name: "asc" },
  });
  return rows.map(serialise);
}

function rethrow(err: unknown, kind: MasterKind): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    const { label, unique } = MASTERS[kind];
    if (err.code === "P2002") throw new HrError(409, "DUPLICATE", `Another ${label} already uses that ${unique}.`, { field: unique });
    if (err.code === "P2003") throw new HrError(409, "LINKED_RECORDS", `This ${label} is in use. Make it inactive instead.`);
  }
  throw err;
}

function assertSalaryRange(row: Record<string, unknown>) {
  if (row.minSalary != null && row.maxSalary != null && Number(row.minSalary) > Number(row.maxSalary)) {
    throw new HrError(400, "BAD_SALARY_RANGE", "Minimum salary cannot be more than maximum salary.", { field: "minSalary" });
  }
}

export async function createMaster(tenantId: string, kind: MasterKind, data: Record<string, unknown>) {
  assertSalaryRange(data);
  return serialise(await delegate(kind).create({ data: { ...data, tenantId } }).catch((e) => rethrow(e, kind)));
}

export async function updateMaster(tenantId: string, kind: MasterKind, id: string, data: Record<string, unknown>) {
  const { label, link, model } = MASTERS[kind];
  const existing = await delegate(kind).findFirst({ where: { id, tenantId } });
  if (!existing) throw new HrError(404, "NOT_FOUND", `That ${label} was not found.`);
  assertSalaryRange({ ...existing, ...data });
  return prisma.$transaction(async (tx) => {
    const row = await (tx as unknown as Record<string, Delegate>)[model]!.update({ where: { id }, data }).catch((e) => rethrow(e, kind));
    // Names and levels are copied onto users; keep those copies right.
    const copy =
      kind === "departments" ? { departmentName: row.name as string }
      : kind === "divisions" ? { divisionName: row.name as string }
      : kind === "grades" ? { gradeLevel: row.level as number }
      : null;
    if (copy) await tx.user.updateMany({ where: { tenantId, employeeProfile: { is: { [link]: id } } }, data: copy });
    return serialise(row);
  });
}

export async function deleteMaster(tenantId: string, kind: MasterKind, id: string) {
  // The database refuses while an employee or holiday uses it, so there is no
  // check-then-delete gap. Leave policies hold a list of ids instead, so those
  // are checked under the lock that policy changes also take.
  const { count } = await prisma.$transaction(async (tx) => {
    if (kind === "grades" || kind === "departments") await assertNotUsedByPolicy(tx, tenantId, kind, id);
    return (tx as unknown as Record<string, Delegate>)[MASTERS[kind].model]!.deleteMany({ where: { id, tenantId } });
  }).catch((e) => rethrow(e, kind));
  if (!count) throw new HrError(404, "NOT_FOUND", `That ${MASTERS[kind].label} was not found.`);
}
