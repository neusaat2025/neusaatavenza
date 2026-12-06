import { HrTaxDeclarationStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../../db.js";
import type { AuthContext } from "../../../lib/access-control.js";
import { actsForCompany } from "../custom-roles.js";
import { HrError } from "../employees.service.js";
import { dayText, tenantToday, toDate } from "../leave.service.js";
import type { TaxRegime, TaxSettings } from "./payroll-calculation.js";
import { tellTax } from "./tax-notify.service.js";

/**
 * Income tax settings, declarations and proofs, moved from HRMS `tax`
 * (financial years, the tax configurator and Tax Declarations).
 *
 * What is the same as HRMS: financial years run April to March and the
 * current one is created when first needed, with the previous year's settings,
 * or HRMS's own settings for 2025-26 when there is none (migration 011).
 * Payroll uses the active year's regimes and the person's verified declaration
 * for the payslip month's year; with none, the default regime. Declared
 * deductions count in the old regime only (payroll-calculation.ts).
 *
 * What is new keeps data and pay safe:
 *  - everything belongs to one company;
 *  - only drafts can be edited or deleted, and a declaration's status changes
 *    only by submitting and verifying. In HRMS an employee could edit a verified
 *    declaration, or mark their own one verified, through the update route;
 *  - the most each section allows is checked by the server. HRMS checked it
 *    only in the form;
 *  - a proof can be added only to one's own declaration, with one's own
 *    document, and nobody reviews their own proof;
 *  - a year that was activated by hand stays active. HRMS switched back to the
 *    current year whenever its server restarted.
 */

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

/* -------------------------------------------------------- HRMS's defaults */

/** HRMS migration 011: its settings for FY 2025-26. */
export const HRMS_DEFAULT_REGIMES = [
  {
    regime: "old", basicExemptionLimit: 250000, standardDeduction: 50000, rebate87aLimit: 500000, rebate87aAmount: 12500, cessRate: 4, isDefault: false,
    notes: "Old Regime – FY 2025-26",
    slabs: [[0, 250000, 0], [250001, 500000, 5], [500001, 1000000, 20], [1000001, null, 30]],
    surcharges: [[5000001, 10000000, 10], [10000001, 20000000, 15], [20000001, 50000000, 25], [50000001, null, 37]],
    sections: [
      ["80C", "Section 80C", 150000, "PPF, ELSS, LIC, NSC, EPF, Tuition fees, Home loan principal"],
      ["80D", "Section 80D", 100000, "Health insurance premiums (self + family + parents)"],
      ["80E", "Section 80E", null, "Interest on education loan (no upper limit)"],
      ["80G", "Section 80G", null, "Donations to approved funds/charities"],
      ["80TTA", "Section 80TTA", 10000, "Interest on savings account"],
      ["HRA", "House Rent Allowance", null, "HRA exemption u/s 10(13A)"],
      ["LTA", "Leave Travel Allowance", null, "LTA exemption u/s 10(5)"],
      ["24B", "Home Loan Interest (24b)", 200000, "Interest on housing loan u/s 24(b)"],
      ["NPS", "NPS Contribution 80CCD", 50000, "National Pension System u/s 80CCD(1B)"],
    ],
  },
  {
    regime: "new", basicExemptionLimit: 400000, standardDeduction: 75000, rebate87aLimit: 1200000, rebate87aAmount: 60000, cessRate: 4, isDefault: true,
    notes: "New Regime – FY 2025-26 (Budget 2025)",
    slabs: [[0, 400000, 0], [400001, 800000, 5], [800001, 1200000, 10], [1200001, 1600000, 15], [1600001, 2000000, 20], [2000001, 2400000, 25], [2400001, null, 30]],
    surcharges: [[5000001, 10000000, 10], [10000001, 20000000, 15], [20000001, null, 25]],
    sections: [["NPS_EMPLOYER", "Employer NPS 80CCD(2)", null, "Employer contribution to NPS u/s 80CCD(2) — allowed in new regime"]],
  },
] as const;

/* --------------------------------------------------------- financial year */

/** HRMS: April to December belongs to the year starting then; January to March to the one before. */
export const fyCodeOf = (month: number, year: number) => {
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String(start + 1).slice(2)}`;
};
const fyDates = (code: string) => {
  const start = Number(code.slice(0, 4));
  return { startDate: toDate(`${start}-04-01`), endDate: toDate(`${start + 1}-03-31`) };
};

const lockTax = (tx: Tx, tenantId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:hr-tax`}))`;

async function log(tx: Db, tenantId: string, entityType: string, entityId: string, action: string, changedFields: unknown, changedById?: string | null) {
  await tx.hrTaxChangelog.create({ data: { tenantId, entityType, entityId, action, changedFields: (changedFields ?? Prisma.JsonNull) as Prisma.InputJsonValue, changedById: changedById ?? null } });
}

type Children = {
  slabs: Array<{ incomeFrom: number; incomeTo: number | null; taxRate: number }>;
  surcharges: Array<{ incomeFrom: number; incomeTo: number | null; surchargeRate: number }>;
  sections: Array<{ sectionCode: string; sectionName: string; maxLimit: number | null; description: string | null; isActive: boolean }>;
};
async function replaceChildren(tx: Tx, tenantId: string, regimeId: string, c: Partial<Children>) {
  if (c.slabs) {
    await tx.hrTaxSlab.deleteMany({ where: { regimeId } });
    await tx.hrTaxSlab.createMany({ data: c.slabs.map((s, i) => ({ tenantId, regimeId, ...s, sortOrder: i + 1 })) });
  }
  if (c.surcharges) {
    await tx.hrTaxSurcharge.deleteMany({ where: { regimeId } });
    await tx.hrTaxSurcharge.createMany({ data: c.surcharges.map((s, i) => ({ tenantId, regimeId, ...s, sortOrder: i + 1 })) });
  }
  if (c.sections) {
    await tx.hrTaxSection.deleteMany({ where: { regimeId } });
    await tx.hrTaxSection.createMany({ data: c.sections.map((s, i) => ({ tenantId, regimeId, ...s, sortOrder: i + 1 })) });
  }
}

const REGIME_INCLUDE = {
  slabs: { orderBy: [{ sortOrder: "asc" }, { incomeFrom: "asc" }] },
  surcharges: { orderBy: [{ sortOrder: "asc" }, { incomeFrom: "asc" }] },
  sections: { orderBy: { sortOrder: "asc" } },
} satisfies Prisma.HrTaxRegimeInclude;

/**
 * HRMS `ensureCurrentFinancialYear`, per company: today's year exists and has
 * settings. It becomes active when it is new, or when no year is active.
 */
export async function ensureCurrentFinancialYear(tenantId: string) {
  const today = await tenantToday(prisma, tenantId);
  const code = fyCodeOf(Number(today.slice(5, 7)), Number(today.slice(0, 4)));
  const ready = await prisma.hrFinancialYear.findUnique({ where: { tenantId_code: { tenantId, code } }, select: { id: true, _count: { select: { regimes: true } } } });
  const anyActive = ready && (await prisma.hrFinancialYear.count({ where: { tenantId, isActive: true } }));
  if (ready && ready._count.regimes && anyActive) return;
  await prisma.$transaction(async (tx) => {
    await lockTax(tx, tenantId);
    let fy = await tx.hrFinancialYear.findUnique({ where: { tenantId_code: { tenantId, code } } });
    const created = !fy;
    fy ??= await tx.hrFinancialYear.create({ data: { tenantId, code, label: `FY ${code}`, ...fyDates(code) } });
    if (created || !(await tx.hrFinancialYear.count({ where: { tenantId, isActive: true } }))) {
      await tx.hrFinancialYear.updateMany({ where: { tenantId, isActive: true }, data: { isActive: false } });
      await tx.hrFinancialYear.update({ where: { id: fy.id }, data: { isActive: true } });
    }
    if (await tx.hrTaxRegime.count({ where: { financialYearId: fy.id } })) return;
    // Copy the previous year's settings, as HRMS does.
    const start = Number(code.slice(0, 4));
    const prevCode = `${start - 1}-${String(start).slice(2)}`;
    const prev = await tx.hrFinancialYear.findUnique({ where: { tenantId_code: { tenantId, code: prevCode } }, include: { regimes: { include: REGIME_INCLUDE } } });
    if (prev?.regimes.length) {
      for (const r of prev.regimes) {
        const copy = await tx.hrTaxRegime.create({
          data: {
            tenantId, financialYearId: fy.id, regime: r.regime, basicExemptionLimit: r.basicExemptionLimit, standardDeduction: r.standardDeduction,
            rebate87aLimit: r.rebate87aLimit, rebate87aAmount: r.rebate87aAmount, cessRate: r.cessRate, isDefault: r.isDefault, notes: `Auto-copied from FY ${prevCode}`,
          },
        });
        await replaceChildren(tx, tenantId, copy.id, {
          slabs: r.slabs.map((x) => ({ incomeFrom: Number(x.incomeFrom), incomeTo: x.incomeTo === null ? null : Number(x.incomeTo), taxRate: Number(x.taxRate) })),
          surcharges: r.surcharges.map((x) => ({ incomeFrom: Number(x.incomeFrom), incomeTo: x.incomeTo === null ? null : Number(x.incomeTo), surchargeRate: Number(x.surchargeRate) })),
          sections: r.sections.map((x) => ({ sectionCode: x.sectionCode, sectionName: x.sectionName, maxLimit: x.maxLimit === null ? null : Number(x.maxLimit), description: x.description, isActive: x.isActive })),
        });
        await log(tx, tenantId, "regime_config", copy.id, "create", { regime: r.regime, source: `Auto-copied from FY ${prevCode}` });
      }
      return;
    }
    // A new company: HRMS's own settings, which its database starts with.
    for (const d of HRMS_DEFAULT_REGIMES) {
      const r = await tx.hrTaxRegime.create({
        data: {
          tenantId, financialYearId: fy.id, regime: d.regime, basicExemptionLimit: d.basicExemptionLimit, standardDeduction: d.standardDeduction,
          rebate87aLimit: d.rebate87aLimit, rebate87aAmount: d.rebate87aAmount, cessRate: d.cessRate, isDefault: d.isDefault, notes: `${d.notes}. Check these for FY ${code}.`,
        },
      });
      await replaceChildren(tx, tenantId, r.id, {
        slabs: d.slabs.map(([incomeFrom, incomeTo, taxRate]) => ({ incomeFrom, incomeTo, taxRate })),
        surcharges: d.surcharges.map(([incomeFrom, incomeTo, surchargeRate]) => ({ incomeFrom, incomeTo, surchargeRate })),
        sections: d.sections.map(([sectionCode, sectionName, maxLimit, description]) => ({ sectionCode, sectionName, maxLimit, description, isActive: true })),
      });
      await log(tx, tenantId, "regime_config", r.id, "create", { regime: d.regime, source: "HRMS settings for FY 2025-26" });
    }
  }, { maxWait: 10_000, timeout: 30_000 });
}

/* ------------------------------------------------------------- for payroll */

type RegimeRow = Prisma.HrTaxRegimeGetPayload<{ include: typeof REGIME_INCLUDE }>;
const money = (v: Prisma.Decimal | null) => (v === null ? null : v.toFixed(2));
const asCalculation = (r: RegimeRow): TaxRegime => ({
  regime: r.regime, is_default: r.isDefault, standard_deduction: money(r.standardDeduction)!, rebate_87a_limit: money(r.rebate87aLimit)!,
  rebate_87a_amount: money(r.rebate87aAmount)!, cess_rate: money(r.cessRate)!,
  slabs: r.slabs.map((s) => ({ income_from: money(s.incomeFrom)!, income_to: money(s.incomeTo), tax_rate: money(s.taxRate)! })),
  surcharge_rules: r.surcharges.map((s) => ({ income_from: money(s.incomeFrom)!, income_to: money(s.incomeTo), surcharge_rate: money(s.surchargeRate)! })),
});

/** HRMS `getActiveFinancialYear` and `getRegimesByFinancialYear`: the active year's regimes, or null. */
export async function activeRegimes(db: Db, tenantId: string): Promise<TaxRegime[] | null> {
  const fy = await db.hrFinancialYear.findFirst({ where: { tenantId, isActive: true }, include: { regimes: { include: REGIME_INCLUDE, orderBy: { regime: "asc" } } } });
  return fy ? fy.regimes.map(asCalculation) : null;
}

/** HRMS `getEmployeeDeclarationForFY`: only a verified declaration counts. */
export async function taxFor(db: Db, tenantId: string, userId: string, month: number, year: number, regimes: TaxRegime[] | null): Promise<TaxSettings> {
  const d = await db.hrTaxDeclaration.findFirst({
    where: { tenantId, userId, financialYear: fyCodeOf(month, year), status: "verified" }, orderBy: { createdAt: "desc" }, select: { regime: true, totalDeclared: true },
  });
  return { declaration: d && { regime: d.regime, total_declared: d.totalDeclared.toFixed(2) }, regimes };
}

/* ----------------------------------------------------------- configurator */

const amount = z.number().min(0).max(1_000_000_000);
const rate = z.number().min(0).max(100);
const fyCode = z.string().regex(/^\d{4}-\d{2}$/, "Use the form 2026-27").refine((v) => Number(v.slice(5)) === (Number(v.slice(0, 4)) + 1) % 100, "The second year must follow the first");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const upTo = amount.nullable().default(null);
const inOrder = (v: { incomeFrom: number; incomeTo: number | null }) => v.incomeTo === null || v.incomeTo >= v.incomeFrom;
const Slab = z.object({ incomeFrom: amount, incomeTo: upTo, taxRate: rate }).strict().refine(inOrder, "A slab must end after it starts");
const Surcharge = z.object({ incomeFrom: amount, incomeTo: upTo, surchargeRate: rate }).strict().refine(inOrder, "A surcharge band must end after it starts");
const Section = z.object({
  sectionCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{1,20}$/, "Use up to 20 letters, numbers or _"),
  sectionName: z.string().trim().min(1).max(100), maxLimit: amount.nullable().default(null),
  description: z.string().trim().max(500).nullable().default(null), isActive: z.boolean().default(true),
});
const regimeFields = {
  basicExemptionLimit: amount, standardDeduction: amount, rebate87aLimit: amount, rebate87aAmount: amount, cessRate: rate,
  isDefault: z.boolean(), notes: z.string().trim().max(500).nullable(),
};
const children = {
  slabs: z.array(Slab).max(20), surchargeRules: z.array(Surcharge).max(20),
  deductionSections: z.array(Section).max(50).refine((l) => new Set(l.map((s) => s.sectionCode)).size === l.length, "Use each section code once"),
};
export const CreateFinancialYear = z.object({ code: fyCode, label: z.string().trim().min(1).max(40).optional() }).strict();
export const UpdateFinancialYear = z.object({ label: z.string().trim().min(1).max(40), startDate: day, endDate: day }).partial().strict();
export const CreateRegime = z.object({ financialYearId: z.string().min(1).max(64), regime: z.enum(["old", "new"]), ...regimeFields, ...children })
  .partial({ cessRate: true, isDefault: true, notes: true, surchargeRules: true, deductionSections: true }).strict();
export const UpdateRegime = z.object({ ...regimeFields, isActive: z.boolean(), ...children }).partial().strict();

export async function listFinancialYears(tenantId: string) {
  await ensureCurrentFinancialYear(tenantId);
  const rows = await prisma.hrFinancialYear.findMany({ where: { tenantId }, orderBy: { startDate: "desc" } });
  return rows.map((f) => ({ id: f.id, code: f.code, label: f.label, startDate: dayText(f.startDate), endDate: dayText(f.endDate), isActive: f.isActive }));
}

export async function createFinancialYear(actor: AuthContext, input: z.output<typeof CreateFinancialYear>) {
  const exists = await prisma.hrFinancialYear.findUnique({ where: { tenantId_code: { tenantId: actor.tenantId, code: input.code } } });
  if (exists) throw new HrError(409, "DUPLICATE", `FY ${input.code} already exists.`);
  const fy = await prisma.hrFinancialYear.create({ data: { tenantId: actor.tenantId, code: input.code, label: input.label ?? `FY ${input.code}`, ...fyDates(input.code) } });
  await log(prisma, actor.tenantId, "financial_year", fy.id, "create", { code: input.code }, actor.sub);
  return fy;
}

async function yearOf(db: Db, tenantId: string, id: string) {
  const fy = await db.hrFinancialYear.findFirst({ where: { id, tenantId } });
  if (!fy) throw new HrError(404, "NOT_FOUND", "Financial year not found.");
  return fy;
}

export async function updateFinancialYear(actor: AuthContext, id: string, input: z.output<typeof UpdateFinancialYear>) {
  const fy = await yearOf(prisma, actor.tenantId, id);
  const start = input.startDate ?? dayText(fy.startDate), end = input.endDate ?? dayText(fy.endDate);
  if (end <= start) throw new HrError(400, "BAD_DATES", "The year must end after it starts.");
  await log(prisma, actor.tenantId, "financial_year", id, "update", input, actor.sub);
  return prisma.hrFinancialYear.update({ where: { id }, data: { label: input.label, startDate: toDate(start), endDate: toDate(end) } });
}

export async function activateFinancialYear(actor: AuthContext, id: string) {
  return prisma.$transaction(async (tx) => {
    await lockTax(tx, actor.tenantId);
    await yearOf(tx, actor.tenantId, id);
    await tx.hrFinancialYear.updateMany({ where: { tenantId: actor.tenantId, isActive: true }, data: { isActive: false } });
    await log(tx, actor.tenantId, "financial_year", id, "activate", null, actor.sub);
    return tx.hrFinancialYear.update({ where: { id }, data: { isActive: true } });
  });
}

const presentRegime = (r: RegimeRow) => ({
  id: r.id, financialYearId: r.financialYearId, regime: r.regime, basicExemptionLimit: Number(r.basicExemptionLimit), standardDeduction: Number(r.standardDeduction),
  rebate87aLimit: Number(r.rebate87aLimit), rebate87aAmount: Number(r.rebate87aAmount), cessRate: Number(r.cessRate), isDefault: r.isDefault, isActive: r.isActive,
  notes: r.notes, updatedAt: r.updatedAt,
  slabs: r.slabs.map((s) => ({ incomeFrom: Number(s.incomeFrom), incomeTo: s.incomeTo === null ? null : Number(s.incomeTo), taxRate: Number(s.taxRate) })),
  surchargeRules: r.surcharges.map((s) => ({ incomeFrom: Number(s.incomeFrom), incomeTo: s.incomeTo === null ? null : Number(s.incomeTo), surchargeRate: Number(s.surchargeRate) })),
  deductionSections: r.sections.map((s) => ({ sectionCode: s.sectionCode, sectionName: s.sectionName, maxLimit: s.maxLimit === null ? null : Number(s.maxLimit), description: s.description, isActive: s.isActive })),
});
export type RegimeView = ReturnType<typeof presentRegime>;

export async function regimesOfYear(tenantId: string, financialYearId: string) {
  const fy = await yearOf(prisma, tenantId, financialYearId);
  const regimes = await prisma.hrTaxRegime.findMany({ where: { tenantId, financialYearId }, include: REGIME_INCLUDE, orderBy: { regime: "asc" } });
  return { financialYear: { id: fy.id, code: fy.code, label: fy.label, isActive: fy.isActive }, regimes: regimes.map(presentRegime) };
}

/** HRMS `getActiveRegimeConfig`, for the declaration form. */
export async function activeConfig(tenantId: string) {
  await ensureCurrentFinancialYear(tenantId);
  const fy = await prisma.hrFinancialYear.findFirst({ where: { tenantId, isActive: true } });
  return fy ? regimesOfYear(tenantId, fy.id) : { financialYear: null, regimes: [] };
}

const toChildren = (input: { slabs?: Array<{ incomeFrom: number; incomeTo: number | null; taxRate: number }>; surchargeRules?: Array<{ incomeFrom: number; incomeTo: number | null; surchargeRate: number }>; deductionSections?: z.output<typeof Section>[] }) => ({
  slabs: input.slabs, surcharges: input.surchargeRules, sections: input.deductionSections,
});

export async function createRegime(actor: AuthContext, input: z.output<typeof CreateRegime>) {
  const { tenantId, sub } = actor;
  const id = await prisma.$transaction(async (tx) => {
    await lockTax(tx, tenantId);
    await yearOf(tx, tenantId, input.financialYearId);
    if (await tx.hrTaxRegime.findFirst({ where: { financialYearId: input.financialYearId, regime: input.regime } })) {
      throw new HrError(409, "DUPLICATE", `The ${input.regime} regime is already set up for this year.`);
    }
    const { slabs, surchargeRules, deductionSections, ...fields } = input;
    if (fields.isDefault) await tx.hrTaxRegime.updateMany({ where: { financialYearId: input.financialYearId }, data: { isDefault: false } });
    const r = await tx.hrTaxRegime.create({ data: { tenantId, ...fields, createdById: sub, updatedById: sub } });
    await replaceChildren(tx, tenantId, r.id, toChildren({ slabs, surchargeRules, deductionSections }));
    await log(tx, tenantId, "regime_config", r.id, "create", { regime: input.regime }, sub);
    return r.id;
  });
  return regimeView(tenantId, id);
}

async function regimeView(tenantId: string, id: string) {
  const r = await prisma.hrTaxRegime.findFirst({ where: { id, tenantId }, include: REGIME_INCLUDE });
  if (!r) throw new HrError(404, "NOT_FOUND", "Regime not found.");
  return presentRegime(r);
}
export const getRegime = regimeView;

export async function updateRegime(actor: AuthContext, id: string, input: z.output<typeof UpdateRegime>) {
  const { tenantId, sub } = actor;
  await prisma.$transaction(async (tx) => {
    await lockTax(tx, tenantId);
    const before = await tx.hrTaxRegime.findFirst({ where: { id, tenantId } });
    if (!before) throw new HrError(404, "NOT_FOUND", "Regime not found.");
    const { slabs, surchargeRules, deductionSections, ...fields } = input;
    // As HRMS: the old and new value of each field that changed, and which lists were replaced.
    const changed: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) {
      const old = (before as Record<string, unknown>)[k];
      const was = old instanceof Prisma.Decimal ? Number(old) : old;
      if (was !== v) changed[k] = { old: was, new: v };
    }
    if (slabs) changed.slabs = { old: "replaced", new: `${slabs.length} slabs` };
    if (surchargeRules) changed.surchargeRules = { old: "replaced", new: `${surchargeRules.length} rules` };
    if (deductionSections) changed.deductionSections = { old: "replaced", new: `${deductionSections.length} sections` };
    if (fields.isDefault) await tx.hrTaxRegime.updateMany({ where: { financialYearId: before.financialYearId, id: { not: id } }, data: { isDefault: false } });
    await tx.hrTaxRegime.update({ where: { id }, data: { ...fields, updatedById: sub } });
    await replaceChildren(tx, tenantId, id, toChildren({ slabs, surchargeRules, deductionSections }));
    if (Object.keys(changed).length) await log(tx, tenantId, "regime_config", id, "update", changed, sub);
  });
  return regimeView(tenantId, id);
}

export async function taxChangelog(tenantId: string) {
  const rows = await prisma.hrTaxChangelog.findMany({ where: { tenantId }, orderBy: { changedAt: "desc" }, take: 100 });
  const names = new Map((await prisma.user.findMany({ where: { tenantId, id: { in: rows.map((r) => r.changedById).filter((v): v is string => !!v) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return rows.map((r) => ({ id: r.id, entityType: r.entityType, entityId: r.entityId, action: r.action, changedFields: r.changedFields, changedBy: r.changedById ? names.get(r.changedById) ?? null : null, changedAt: r.changedAt }));
}

/* ----------------------------------------------------------- declarations */

/** HRMS's declaration columns, and the section codes its form puts in them. */
export const DECLARED = ["section80c", "section80d", "section80e", "section80g", "section80tta", "hraExemption", "ltaClaimed", "homeLoanInterest", "homeLoanPrincipal", "npsContribution"] as const;
type Declared = (typeof DECLARED)[number];
const SECTION_COLUMN: Record<string, Declared> = {
  "80C": "section80c", "80D": "section80d", "80E": "section80e", "80G": "section80g", "80TTA": "section80tta",
  HRA: "hraExemption", LTA: "ltaClaimed", "24B": "homeLoanInterest", NPS: "npsContribution",
};

const declaredFields = Object.fromEntries(DECLARED.map((k) => [k, amount.optional()])) as Record<Declared, z.ZodOptional<typeof amount>>;
export const DeclarationInput = z.object({
  financialYear: fyCode, regime: z.enum(["old", "new"]), ...declaredFields,
  otherDeductions: z.record(z.string().trim().min(1).max(60), amount).refine((o) => Object.keys(o).length <= 30, "Too many other deductions").optional(),
}).strict();
export const DeclarationUpdate = DeclarationInput.partial().strict();
export const DeclarationQuery = z.object({
  financialYear: fyCode.optional(), status: z.nativeEnum(HrTaxDeclarationStatus).optional(), q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export const VerifyDeclaration = z.object({ status: z.enum(["verified", "rejected"]), remarks: z.string().trim().max(1000).optional() }).strict();
export const ProofInput = z.object({
  declarationId: z.string().min(1).max(64), section: z.string().trim().min(1).max(40), description: z.string().trim().max(500).optional(),
  amount, documentId: z.string().min(1).max(64).optional(),
}).strict();
export const ProofReview = z.object({ status: z.enum(["approved", "rejected"]), remarks: z.string().trim().max(1000).optional() }).strict();

const DECL_INCLUDE = {
  user: { select: { id: true, name: true, employeeProfile: { select: { employeeCode: true, department: { select: { name: true } } } } } },
} satisfies Prisma.HrTaxDeclarationInclude;
type DeclRow = Prisma.HrTaxDeclarationGetPayload<{ include: typeof DECL_INCLUDE }>;

async function present(tenantId: string, rows: DeclRow[]) {
  const ids = [...new Set(rows.map((r) => r.verifiedById).filter((v): v is string => !!v))];
  const names = new Map((await prisma.user.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return rows.map((r) => ({
    id: r.id, financialYear: r.financialYear, regime: r.regime, status: r.status, remarks: r.remarks,
    user: { id: r.user.id, name: r.user.name, employeeCode: r.user.employeeProfile?.employeeCode ?? null, department: r.user.employeeProfile?.department?.name ?? null },
    ...(Object.fromEntries(DECLARED.map((k) => [k, Number(r[k])])) as Record<Declared, number>),
    otherDeductions: r.otherDeductions as Record<string, number>, totalDeclared: Number(r.totalDeclared),
    submittedAt: r.submittedAt, verifiedBy: r.verifiedById ? names.get(r.verifiedById) ?? null : null, verifiedAt: r.verifiedAt, createdAt: r.createdAt,
  }));
}

const totalOf = (v: Partial<Record<Declared, number>> & { otherDeductions?: Record<string, number> }) =>
  Math.round((DECLARED.reduce((t, k) => t + (v[k] ?? 0), 0) + Object.values(v.otherDeductions ?? {}).reduce((t, n) => t + n, 0)) * 100) / 100;

/** The year must exist, and no section may go over its limit (HRMS checked that only in its form). */
async function assertWithinLimits(tenantId: string, v: { financialYear: string; regime: string } & Partial<Record<Declared, number>>) {
  const fy = await prisma.hrFinancialYear.findUnique({ where: { tenantId_code: { tenantId, code: v.financialYear } }, select: { id: true } });
  if (!fy) throw new HrError(400, "UNKNOWN_YEAR", `FY ${v.financialYear} is not set up.`, { field: "financialYear" });
  const regime = await prisma.hrTaxRegime.findFirst({ where: { financialYearId: fy.id, regime: v.regime }, include: { sections: true } });
  for (const s of regime?.sections ?? []) {
    const column = SECTION_COLUMN[s.sectionCode];
    if (!column || s.maxLimit === null || !s.isActive) continue;
    if ((v[column] ?? 0) > Number(s.maxLimit)) {
      throw new HrError(400, "OVER_LIMIT", `${s.sectionName} allows at most ₹${Number(s.maxLimit).toLocaleString("en-IN")}.`, { field: column });
    }
  }
}

async function findDeclaration(tenantId: string, id: string) {
  const d = await prisma.hrTaxDeclaration.findFirst({ where: { id, tenantId }, include: DECL_INCLUDE });
  if (!d) throw new HrError(404, "NOT_FOUND", "Tax declaration not found.");
  return d;
}

/** Company HR sees everybody's. */
export const seesAll = (actor: AuthContext, level: "read" | "write" | "full" = "read") => actsForCompany(actor, "hr_tax", level);

export async function listDeclarations(actor: AuthContext, query: z.output<typeof DeclarationQuery>, own: boolean) {
  const { page, pageSize, q, ...filters } = query;
  const contains = q ? { contains: q, mode: "insensitive" as const } : null;
  const where: Prisma.HrTaxDeclarationWhereInput = {
    tenantId: actor.tenantId, ...filters, ...(own ? { userId: actor.sub } : {}),
    ...(contains ? { user: { OR: [{ name: contains }, { employeeProfile: { is: { employeeCode: contains } } }] } } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.hrTaxDeclaration.count({ where }),
    prisma.hrTaxDeclaration.findMany({ where, include: DECL_INCLUDE, orderBy: { createdAt: "desc" }, skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  return { total, page, pageSize, items: await present(actor.tenantId, rows) };
}

export async function getDeclaration(actor: AuthContext, id: string, own: boolean) {
  const d = await findDeclaration(actor.tenantId, id);
  if (own && d.userId !== actor.sub) throw new HrError(404, "NOT_FOUND", "Tax declaration not found.");
  return (await present(actor.tenantId, [d]))[0]!;
}

export async function createDeclaration(actor: AuthContext, input: z.output<typeof DeclarationInput>) {
  const { tenantId, sub } = actor;
  await assertWithinLimits(tenantId, input);
  const existing = await prisma.hrTaxDeclaration.findFirst({ where: { tenantId, userId: sub, financialYear: input.financialYear, status: { not: "rejected" } }, select: { status: true } });
  const duplicate = (status: string) => new HrError(409, "ALREADY_DECLARED", status === "draft"
    ? "You already have a draft declaration for this financial year. Please edit or delete it instead."
    : status === "submitted"
      ? "You already have a submitted declaration for this financial year awaiting review."
      : "You already have a verified declaration for this financial year.");
  if (existing) throw duplicate(existing.status);
  const { otherDeductions = {}, ...fields } = input;
  try {
    const d = await prisma.hrTaxDeclaration.create({ data: { tenantId, userId: sub, ...fields, otherDeductions, totalDeclared: totalOf(input) }, select: { id: true } });
    return getDeclaration(actor, d.id, true);
  } catch (e) {
    // Two at once: the second is refused by the database, with the same words.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw duplicate("draft");
    throw e;
  }
}

/** Their own draft, or company HR with full access. Never a declaration that has been submitted. */
async function editable(actor: AuthContext, id: string) {
  const d = await findDeclaration(actor.tenantId, id);
  if (d.userId !== actor.sub && !(await seesAll(actor, "full"))) throw new HrError(404, "NOT_FOUND", "Tax declaration not found.");
  if (d.status !== "draft") throw new HrError(409, "NOT_A_DRAFT", "Only a draft can be changed. A submitted declaration is decided by the approver.");
  return d;
}

export async function updateDeclaration(actor: AuthContext, id: string, input: z.output<typeof DeclarationUpdate>) {
  const d = await editable(actor, id);
  const merged = {
    financialYear: input.financialYear ?? d.financialYear, regime: input.regime ?? d.regime,
    ...(Object.fromEntries(DECLARED.map((k) => [k, input[k] ?? Number(d[k])])) as Record<Declared, number>),
    otherDeductions: input.otherDeductions ?? (d.otherDeductions as Record<string, number>),
  };
  await assertWithinLimits(actor.tenantId, merged);
  await prisma.hrTaxDeclaration.updateMany({ where: { id, tenantId: actor.tenantId, status: "draft" }, data: { ...merged, totalDeclared: totalOf(merged) } });
  return getDeclaration(actor, id, false);
}

export async function deleteDeclaration(actor: AuthContext, id: string) {
  await editable(actor, id);
  const { count } = await prisma.hrTaxDeclaration.deleteMany({ where: { id, tenantId: actor.tenantId, status: "draft" } });
  if (!count) throw new HrError(409, "NOT_A_DRAFT", "Only a draft can be deleted.");
}

export async function submitDeclaration(actor: AuthContext, id: string) {
  const d = await findDeclaration(actor.tenantId, id);
  if (d.userId !== actor.sub) throw new HrError(404, "NOT_FOUND", "Tax declaration not found.");
  const { count } = await prisma.hrTaxDeclaration.updateMany({ where: { id, tenantId: actor.tenantId, status: "draft" }, data: { status: "submitted", submittedAt: new Date() } });
  if (!count) throw new HrError(409, "NOT_A_DRAFT", "Only draft declarations can be submitted.");
  void tellTax(actor.tenantId, { kind: "to_verify", declarationId: id, by: actor.sub });
  return getDeclaration(actor, id, true);
}

async function taxApprover(tenantId: string) {
  return (await prisma.hrPayrollSettings.findUnique({ where: { tenantId }, select: { taxApproverId: true } }))?.taxApproverId ?? null;
}

/** HRMS: with an approver chosen, only they or the owner decide. Nobody decides their own. */
export async function verifyDeclaration(actor: AuthContext, id: string, input: z.output<typeof VerifyDeclaration>) {
  const d = await findDeclaration(actor.tenantId, id);
  if (d.userId === actor.sub) throw new HrError(403, "OWN_DECLARATION", "You cannot verify your own declaration.");
  const approverId = await taxApprover(actor.tenantId);
  if (approverId && approverId !== actor.sub && actor.role !== "super_admin") {
    throw new HrError(403, "NOT_APPROVER", "You are not the designated tax declaration approver.");
  }
  const { count } = await prisma.hrTaxDeclaration.updateMany({
    where: { id, tenantId: actor.tenantId, status: "submitted" },
    data: { status: input.status, verifiedById: actor.sub, verifiedAt: new Date(), remarks: input.remarks ?? null },
  });
  if (!count) throw new HrError(409, "NOT_SUBMITTED", "Only submitted declarations can be verified.");
  void tellTax(actor.tenantId, { kind: "decided", declarationId: id, by: actor.sub });
  return getDeclaration(actor, id, false);
}

export async function getTaxApproval(actor: AuthContext) {
  const approverId = await taxApprover(actor.tenantId);
  const approver = approverId ? await prisma.user.findFirst({ where: { id: approverId, tenantId: actor.tenantId }, select: { id: true, name: true, accountStatus: true } }) : null;
  const reviewer = await seesAll(actor, "write");
  return {
    approver: approver && { id: approver.id, name: approver.name, active: approver.accountStatus === "ACTIVE" },
    canApprove: reviewer && (!approverId || approverId === actor.sub || actor.role === "super_admin"),
  };
}

export const SaveTaxApproval = z.object({ approverId: z.string().min(1).max(64).nullable() }).strict();
export async function saveTaxApproval(actor: AuthContext, input: z.output<typeof SaveTaxApproval>) {
  if (input.approverId) {
    const user = await prisma.user.findFirst({ where: { id: input.approverId, tenantId: actor.tenantId, accountStatus: "ACTIVE" }, select: { id: true, role: true } });
    if (!user) throw new HrError(400, "UNKNOWN_USER", "Choose an active person in your organisation.", { field: "approverId" });
    if (!(await actsForCompany({ ...actor, sub: user.id, role: user.role }, "hr_tax", "write"))) {
      throw new HrError(400, "APPROVER_NEEDS_ACCESS", "Give this person an HR role that can review tax declarations first.", { field: "approverId" });
    }
  }
  await prisma.hrPayrollSettings.upsert({
    where: { tenantId: actor.tenantId }, create: { tenantId: actor.tenantId, taxApproverId: input.approverId, updatedById: actor.sub },
    update: { taxApproverId: input.approverId, updatedById: actor.sub },
  });
  return getTaxApproval(actor);
}

/* ----------------------------------------------------------------- proofs */

export async function listProofs(actor: AuthContext, declarationId: string, own: boolean) {
  await getDeclaration(actor, declarationId, own);
  const rows = await prisma.hrTaxProof.findMany({
    where: { tenantId: actor.tenantId, declarationId }, orderBy: { createdAt: "desc" },
    include: { document: { select: { id: true, title: true, fileName: true } } },
  });
  const names = new Map((await prisma.user.findMany({ where: { tenantId: actor.tenantId, id: { in: rows.map((r) => r.reviewerId).filter((v): v is string => !!v) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return rows.map((p) => ({
    id: p.id, section: p.section, description: p.description, amount: Number(p.amount), status: p.status, remarks: p.remarks,
    document: p.document, reviewer: p.reviewerId ? names.get(p.reviewerId) ?? null : null, reviewedAt: p.reviewedAt, createdAt: p.createdAt,
  }));
}

/** On their own declaration, with one of their own documents. HRMS took any declaration and any link. */
export async function addProof(actor: AuthContext, input: z.output<typeof ProofInput>) {
  const d = await findDeclaration(actor.tenantId, input.declarationId);
  if (d.userId !== actor.sub) throw new HrError(404, "NOT_FOUND", "Tax declaration not found.");
  if (input.documentId && !(await prisma.hrDocument.findFirst({ where: { id: input.documentId, tenantId: actor.tenantId, userId: actor.sub }, select: { id: true } }))) {
    throw new HrError(400, "UNKNOWN_DOCUMENT", "Choose one of your own documents.", { field: "documentId" });
  }
  const p = await prisma.hrTaxProof.create({ data: { tenantId: actor.tenantId, userId: actor.sub, ...input } });
  return { id: p.id };
}

export async function reviewProof(actor: AuthContext, id: string, input: z.output<typeof ProofReview>) {
  const p = await prisma.hrTaxProof.findFirst({ where: { id, tenantId: actor.tenantId } });
  if (!p) throw new HrError(404, "NOT_FOUND", "Proof not found.");
  if (p.userId === actor.sub) throw new HrError(403, "OWN_PROOF", "You cannot review your own proof.");
  await prisma.hrTaxProof.update({ where: { id }, data: { status: input.status, reviewerId: actor.sub, reviewedAt: new Date(), remarks: input.remarks ?? null } });
  return { ok: true };
}
