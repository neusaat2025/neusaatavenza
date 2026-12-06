import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import { HrError } from "./employees.service.js";
import { dayText, tenantToday, toDate } from "./leave.service.js";

/**
 * Licences and certifications, moved from HRMS `licenses`: the licences an
 * employee holds (a drug licence, a driving licence) with their expiry day and
 * how many days ahead to show them as expiring, and the certifications they
 * hold, whose expiry is optional. As HRMS, a licence is kept when no longer
 * needed by switching it off.
 *
 * HRMS faults fixed: its add-licence form sent `licenseType` where the server
 * needed `licenseName`, so no licence could be added from the screen; the
 * certification form sent `issuingOrganization` where the server read
 * `certificationBody`, so it was lost; both lists were open to anybody signed
 * in; nothing could be changed from the screen; and the "expiring" warning
 * left out licences that had already expired and ignored each licence's own
 * warning days. Days here are the company's own, not the server's.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD");
const id = z.string().min(1).max(64);
const name = (max: number, message: string) => z.string().trim().max(max).pipe(z.string().min(1, message));
const optionalText = (max: number) => z.string().trim().max(max).transform((v) => v || null).nullable().optional();
const inOrder = (v: { issueDate?: string | null; expiryDate?: string | null }) => !v.issueDate || !v.expiryDate || v.issueDate <= v.expiryDate;
const order = { message: "The issue day cannot be after the expiry day", path: ["expiryDate"] };

const licenceFields = {
  licenceName: name(255, "Enter the licence name"),
  licenceNumber: optionalText(100),
  issuingAuthority: optionalText(255),
  issueDate: day.nullable().optional(),
  expiryDate: day,
  alertBeforeDays: z.number().int().min(0).max(365),
};
export const CreateLicence = z.object({ userId: id, ...licenceFields, alertBeforeDays: licenceFields.alertBeforeDays.default(30) }).strict().refine(inOrder, order);
export const UpdateLicence = z.object({ ...licenceFields, isActive: z.boolean() }).partial().strict().refine(inOrder, order);
export const VALIDITY = ["valid", "expiring_soon", "expired", "inactive"] as const;
export type Validity = (typeof VALIDITY)[number];
export const LicenceQuery = z.object({
  status: z.enum(VALIDITY).optional(), userId: id.optional(), q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

const certificationFields = {
  certificationName: name(255, "Enter the certification name"),
  certificationBody: optionalText(255),
  credentialId: optionalText(100),
  issueDate: day.nullable().optional(),
  expiryDate: day.nullable().optional(),
};
export const CreateCertification = z.object({ userId: id, ...certificationFields }).strict().refine(inOrder, order);
export const UpdateCertification = z.object(certificationFields).partial().strict().refine(inOrder, order);
export const CertificationQuery = z.object({
  status: z.enum(["valid", "expired"]).optional(), userId: id.optional(), q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

const HOLDER = {
  select: { id: true, name: true, designation: true, employeeProfile: { select: { employeeCode: true, status: true, department: { select: { name: true } } } } },
} satisfies Prisma.UserDefaultArgs;
type Holder = Prisma.UserGetPayload<typeof HOLDER>;
const holder = (u: Holder) => ({
  id: u.id, name: u.name, designation: u.designation, employeeCode: u.employeeProfile?.employeeCode ?? null,
  department: u.employeeProfile?.department?.name ?? null, employmentStatus: u.employeeProfile?.status ?? null,
});

const DAY = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

/** HRMS's validity: expired before today, expiring within its own warning days, else valid. Switched off is its own state. */
export function validity(l: { isActive: boolean; expiryDate: string; alertBeforeDays: number }, today: string): Validity {
  if (!l.isActive) return "inactive";
  const left = daysBetween(today, l.expiryDate);
  if (left < 0) return "expired";
  return left < l.alertBeforeDays ? "expiring_soon" : "valid";
}

type LicenceRow = Prisma.HrLicenceGetPayload<{ include: { user: typeof HOLDER } }>;
function presentLicence(l: LicenceRow, today: string) {
  const expiryDate = dayText(l.expiryDate);
  return {
    id: l.id, holder: holder(l.user), licenceName: l.licenceName, licenceNumber: l.licenceNumber, issuingAuthority: l.issuingAuthority,
    issueDate: l.issueDate && dayText(l.issueDate), expiryDate, alertBeforeDays: l.alertBeforeDays, isActive: l.isActive,
    validity: validity({ isActive: l.isActive, expiryDate, alertBeforeDays: l.alertBeforeDays }, today), daysLeft: daysBetween(today, expiryDate),
    createdAt: l.createdAt.toISOString(), updatedAt: l.updatedAt.toISOString(),
  };
}

type CertificationRow = Prisma.HrCertificationGetPayload<{ include: { user: typeof HOLDER } }>;
function presentCertification(c: CertificationRow, today: string) {
  const expiryDate = c.expiryDate && dayText(c.expiryDate);
  return {
    id: c.id, holder: holder(c.user), certificationName: c.certificationName, certificationBody: c.certificationBody, credentialId: c.credentialId,
    issueDate: c.issueDate && dayText(c.issueDate), expiryDate, expired: !!expiryDate && expiryDate < today,
    createdAt: c.createdAt.toISOString(), updatedAt: c.updatedAt.toISOString(),
  };
}

/** The SQL for one validity, matching `validity()`. */
function validitySql(status: Validity, today: string) {
  const t = Prisma.sql`${today}::date`;
  switch (status) {
    case "inactive": return Prisma.sql`NOT "isActive"`;
    case "expired": return Prisma.sql`"isActive" AND "expiryDate" < ${t}`;
    case "expiring_soon": return Prisma.sql`"isActive" AND "expiryDate" >= ${t} AND "expiryDate" < ${t} + "alertBeforeDays"`;
    case "valid": return Prisma.sql`"isActive" AND "expiryDate" >= ${t} + "alertBeforeDays"`;
  }
}

const searchWhere = (q: string | undefined) => {
  if (!q) return {};
  const contains = { contains: q, mode: "insensitive" as const };
  return { user: { OR: [{ name: contains }, { employeeProfile: { is: { employeeCode: contains } } }] } };
};

/* ---------------------------------------------------------------- licences */

export async function listLicences(tenantId: string, query: z.output<typeof LicenceQuery>) {
  const { page, pageSize, q, status, userId } = query;
  const today = await tenantToday(prisma, tenantId);
  let ids: string[] | undefined;
  if (status) {
    const rows = await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM "HrLicence" WHERE "tenantId" = ${tenantId} AND ${validitySql(status, today)}`;
    ids = rows.map((r) => r.id);
  }
  const where: Prisma.HrLicenceWhereInput = { tenantId, ...(userId ? { userId } : {}), ...(ids ? { id: { in: ids } } : {}), ...searchWhere(q) };
  const [total, rows, counts, attention] = await Promise.all([
    prisma.hrLicence.count({ where }),
    prisma.hrLicence.findMany({ where, include: { user: HOLDER }, orderBy: [{ expiryDate: "asc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize }),
    prisma.$queryRaw<{ validity: Validity; n: number }[]>`
      SELECT CASE WHEN NOT "isActive" THEN 'inactive'
                  WHEN "expiryDate" < ${today}::date THEN 'expired'
                  WHEN "expiryDate" < ${today}::date + "alertBeforeDays" THEN 'expiring_soon'
                  ELSE 'valid' END AS validity, count(*)::int AS n
      FROM "HrLicence" WHERE "tenantId" = ${tenantId} GROUP BY 1`,
    // HRMS's warning, with the ones already expired: those need renewing most.
    prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM "HrLicence" WHERE "tenantId" = ${tenantId} AND "isActive" AND "expiryDate" < ${today}::date + "alertBeforeDays"
      ORDER BY "expiryDate", id LIMIT 10`,
  ]);
  const attentionRows = attention.length
    ? await prisma.hrLicence.findMany({ where: { tenantId, id: { in: attention.map((a) => a.id) } }, include: { user: HOLDER }, orderBy: [{ expiryDate: "asc" }, { id: "asc" }] })
    : [];
  return {
    total, page, pageSize, today, items: rows.map((l) => presentLicence(l, today)),
    byValidity: Object.fromEntries(VALIDITY.map((v) => [v, counts.find((c) => c.validity === v)?.n ?? 0])) as Record<Validity, number>,
    attention: attentionRows.map((l) => presentLicence(l, today)),
  };
}

async function licenceRow(tenantId: string, licenceId: string) {
  const l = await prisma.hrLicence.findFirst({ where: { id: licenceId, tenantId }, include: { user: HOLDER } });
  if (!l) throw new HrError(404, "NOT_FOUND", "That licence was not found.");
  return l;
}

export async function getLicence(tenantId: string, licenceId: string) {
  const [l, today] = await Promise.all([licenceRow(tenantId, licenceId), tenantToday(prisma, tenantId)]);
  return presentLicence(l, today);
}

/** The holder: somebody still employed by this company. */
async function assertHolder(tenantId: string, userId: string) {
  const p = await prisma.employeeProfile.findFirst({ where: { tenantId, userId }, select: { status: true } });
  if (!p) throw new HrError(404, "NOT_FOUND", "That employee was not found.", { field: "userId" });
  if (p.status !== "active" && p.status !== "on_leave") throw new HrError(409, "NOT_EMPLOYED", "That person no longer works here.", { field: "userId" });
}

const toDay = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : toDate(v));

export async function createLicence(actor: AuthContext, input: z.output<typeof CreateLicence>) {
  const { tenantId } = actor;
  await assertHolder(tenantId, input.userId);
  const l = await prisma.hrLicence.create({
    data: {
      tenantId, userId: input.userId, licenceName: input.licenceName, licenceNumber: input.licenceNumber ?? null, issuingAuthority: input.issuingAuthority ?? null,
      issueDate: toDay(input.issueDate) ?? null, expiryDate: toDate(input.expiryDate), alertBeforeDays: input.alertBeforeDays, createdById: actor.sub,
    },
    select: { id: true },
  });
  return getLicence(tenantId, l.id);
}

export async function updateLicence(actor: AuthContext, licenceId: string, input: z.output<typeof UpdateLicence>) {
  const { tenantId } = actor;
  const l = await licenceRow(tenantId, licenceId);
  const issueDate = input.issueDate !== undefined ? input.issueDate : l.issueDate && dayText(l.issueDate);
  const expiryDate = input.expiryDate ?? dayText(l.expiryDate);
  if (issueDate && issueDate > expiryDate) throw new HrError(400, "DAYS_OUT_OF_ORDER", "The issue day cannot be after the expiry day.", { field: "expiryDate" });
  const { issueDate: _i, expiryDate: _e, ...rest } = input;
  await prisma.hrLicence.updateMany({
    where: { id: l.id, tenantId },
    data: { ...rest, ...(input.issueDate !== undefined ? { issueDate: toDay(input.issueDate) } : {}), ...(input.expiryDate ? { expiryDate: toDate(input.expiryDate) } : {}) },
  });
  return getLicence(tenantId, l.id);
}

export async function deleteLicence(actor: AuthContext, licenceId: string) {
  const { tenantId } = actor;
  const l = await licenceRow(tenantId, licenceId);
  await prisma.hrLicence.deleteMany({ where: { id: l.id, tenantId } });
  return { id: l.id, licenceName: l.licenceName, userId: l.userId };
}

/** Active licences expired or inside their warning days, for the HR dashboard. */
export async function licencesNeedingRenewal(tenantId: string, today: string) {
  const [r] = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM "HrLicence" WHERE "tenantId" = ${tenantId} AND "isActive" AND "expiryDate" < ${today}::date + "alertBeforeDays"`;
  return r?.n ?? 0;
}

/* ---------------------------------------------------------- certifications */

export async function listCertifications(tenantId: string, query: z.output<typeof CertificationQuery>) {
  const { page, pageSize, q, status, userId } = query;
  const today = await tenantToday(prisma, tenantId);
  const t = toDate(today);
  const where: Prisma.HrCertificationWhereInput = {
    tenantId, ...(userId ? { userId } : {}), ...searchWhere(q),
    ...(status === "expired" ? { expiryDate: { lt: t } } : status === "valid" ? { OR: [{ expiryDate: null }, { expiryDate: { gte: t } }] } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.hrCertification.count({ where }),
    // HRMS's order: soonest expiry first, those that never expire last.
    prisma.hrCertification.findMany({
      where, include: { user: HOLDER }, orderBy: [{ expiryDate: { sort: "asc", nulls: "last" } }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize,
    }),
  ]);
  return { total, page, pageSize, today, items: rows.map((c) => presentCertification(c, today)) };
}

async function certificationRow(tenantId: string, certificationId: string) {
  const c = await prisma.hrCertification.findFirst({ where: { id: certificationId, tenantId }, include: { user: HOLDER } });
  if (!c) throw new HrError(404, "NOT_FOUND", "That certification was not found.");
  return c;
}

export async function getCertification(tenantId: string, certificationId: string) {
  const [c, today] = await Promise.all([certificationRow(tenantId, certificationId), tenantToday(prisma, tenantId)]);
  return presentCertification(c, today);
}

export async function createCertification(actor: AuthContext, input: z.output<typeof CreateCertification>) {
  const { tenantId } = actor;
  await assertHolder(tenantId, input.userId);
  const c = await prisma.hrCertification.create({
    data: {
      tenantId, userId: input.userId, certificationName: input.certificationName, certificationBody: input.certificationBody ?? null,
      credentialId: input.credentialId ?? null, issueDate: toDay(input.issueDate) ?? null, expiryDate: toDay(input.expiryDate) ?? null, createdById: actor.sub,
    },
    select: { id: true },
  });
  return getCertification(tenantId, c.id);
}

export async function updateCertification(actor: AuthContext, certificationId: string, input: z.output<typeof UpdateCertification>) {
  const { tenantId } = actor;
  const c = await certificationRow(tenantId, certificationId);
  const issueDate = input.issueDate !== undefined ? input.issueDate : c.issueDate && dayText(c.issueDate);
  const expiryDate = input.expiryDate !== undefined ? input.expiryDate : c.expiryDate && dayText(c.expiryDate);
  if (issueDate && expiryDate && issueDate > expiryDate) throw new HrError(400, "DAYS_OUT_OF_ORDER", "The issue day cannot be after the expiry day.", { field: "expiryDate" });
  const { issueDate: _i, expiryDate: _e, ...rest } = input;
  await prisma.hrCertification.updateMany({
    where: { id: c.id, tenantId },
    data: { ...rest, ...(input.issueDate !== undefined ? { issueDate: toDay(input.issueDate) } : {}), ...(input.expiryDate !== undefined ? { expiryDate: toDay(input.expiryDate) } : {}) },
  });
  return getCertification(tenantId, c.id);
}

export async function deleteCertification(actor: AuthContext, certificationId: string) {
  const { tenantId } = actor;
  const c = await certificationRow(tenantId, certificationId);
  await prisma.hrCertification.deleteMany({ where: { id: c.id, tenantId } });
  return { id: c.id, certificationName: c.certificationName, userId: c.userId };
}
