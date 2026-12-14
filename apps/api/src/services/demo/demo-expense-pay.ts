import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient, User } from "@prisma/client";
import { addTravelRate, getExpensePayroll, saveExpensePaySettings, savePayMapping, setUpExpensePayDefaults } from "../hr/payroll/expense-payroll.service.js";
import { NO_TREATMENT } from "../hr/payroll/pay-lines.js";
import { decideExpense } from "../payroll/expense-approval.js";
import { createTravelClaim, employeeClaimPeriods, saveTravelClaim } from "../payroll/travel-claims.js";
import { decideTravelClaim, quoteEmployeeClaim } from "../payroll/travel-claim-decisions.js";

interface People { owner: User; manager: User; reps: User[] }

/**
 * Approved travel and expenses paid in the payslip, set up as an HR admin
 * would: grades with km and daily allowance rates, the default claim
 * components with their treatment confirmed, and payout in the payslip.
 * Entertainment is left unmapped, so the held panel has something to show.
 * A travel claim for last month and two expenses are approved through the
 * real approval services, so they wait for this month's payslip.
 */
export async function seedDemoExpensePay(prisma: PrismaClient, tenantId: string, p: People, today: string) {
  const owner = { sub: p.owner.id, tenantId, role: "super_admin" as const };
  const [ravi] = p.reps;
  if (!ravi) throw new Error("The demo needs a rep");

  const field = await prisma.hrGrade.create({ data: { tenantId, name: "Field staff", level: 1 } });
  const managers = await prisma.hrGrade.create({ data: { tenantId, name: "Managers", level: 2 } });
  await prisma.employeeProfile.updateMany({ where: { tenantId, userId: { in: p.reps.map((r) => r.id) } }, data: { gradeId: field.id } });
  await prisma.employeeProfile.updateMany({ where: { tenantId, userId: p.manager.id }, data: { gradeId: managers.id } });

  // From the first of last month, so last month's field days have a rate.
  const last = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  last.setUTCMonth(last.getUTCMonth() - 1);
  const from = last.toISOString().slice(0, 10);
  await addTravelRate(owner, { gradeId: field.id, ratePerKm: 3.5, dailyAllowance: 250, effectiveFrom: from });
  await addTravelRate(owner, { gradeId: managers.id, ratePerKm: 4.5, dailyAllowance: 350, effectiveFrom: from });

  await setUpExpensePayDefaults(owner);
  const view = await getExpensePayroll(owner) as { mappings: Array<{ source: string; componentId: string | null }> };
  for (const m of view.mappings) {
    // Incentives are confirmed with their own treatment (demo-incentive-pay.ts).
    if (!m.componentId || m.source === "expense:entertainment" || m.source.startsWith("incentive:")) continue;
    await savePayMapping(owner, { source: m.source, componentId: m.componentId, outsidePayroll: false, treatment: NO_TREATMENT, notes: "Reimbursement against actuals.", confirmed: true });
  }
  await prisma.hrPayMapping.updateMany({ where: { tenantId, source: "expense:entertainment" }, data: { componentId: null, confirmed: false } });
  await saveExpensePaySettings(owner, { payoutMode: "payslip", inclusionOffsetDays: 0 });

  // Period travel claims, with the owner approving last.
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  const settings = (tenant.settings ?? {}) as Record<string, unknown>;
  await prisma.tenant.update({ where: { id: tenantId }, data: { settings: { ...settings, travelClaims: { enabled: true, finalApproverId: p.owner.id, version: 1 } } as Prisma.InputJsonValue } });

  // Ravi's approved field days last month, verified as the workday ledger does.
  const month = from.slice(0, 7);
  const sessions = await prisma.fieldDaySession.findMany({
    where: { tenantId, mrId: ravi.id, workDate: { gte: new Date(`${month}-01`), lt: new Date(`${today.slice(0, 7)}-01`) } }, orderBy: { workDate: "asc" },
  });
  for (const s of sessions) {
    const metres = Math.round(Number(s.distanceKm ?? 0) * 1000);
    await prisma.verifiedWorkday.create({
      data: { tenantId, repId: ravi.id, sessionId: s.id, workDate: s.workDate, revision: 1, evidenceHash: `demo-${s.id}`, calculation: {}, recordedMetres: metres, verifiedMetres: metres, actualMinutes: 475, attendanceStatus: "eligible" },
    });
  }

  const rep = { sub: ravi.id, tenantId, role: ravi.role } as never;
  const { periods } = await employeeClaimPeriods(rep);
  const period = (periods as Array<{ id: string }>).find((x) => x.id === `builtin-${month}`);
  let claimId: string | null = null;
  if (period && sessions.length) {
    const claim = await createTravelClaim(rep, period.id);
    const lastDay = sessions[sessions.length - 1]!.workDate.toISOString().slice(0, 10);
    await saveTravelClaim(rep, claim.id, { expectedVersion: claim.version, mutationId: randomUUID(), draft: {
      note: "Field travel for the month.", adjustments: [], expenses: [{ id: randomUUID(), date: lastDay, category: "meals", amount: "380.00", comment: "Lunch with the stockist" }],
    } });
    const step = async (who: User, action: "submit" | "approve") => {
      const a = { sub: who.id, tenantId, role: who.role } as never;
      const q = await quoteEmployeeClaim(a, claim.id);
      return decideTravelClaim(a, claim.id, { expectedVersion: q.version, mutationId: randomUUID(), action, quoteHash: q.quote.quoteHash });
    };
    await step(ravi, "submit");
    await step(p.manager, "approve");
    await step(p.owner, "approve");
    claimId = claim.id;
  }

  // Expenses this month: two paid in the payslip, Entertainment held until HR maps it.
  const date = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  const expenseIds: string[] = [];
  for (const [category, amount, notes] of [["lodging", 1800, "Hotel stay for the Madurai trip"], ["travel_fares", 640, "Bus fare to Madurai"], ["entertainment", 1200, "Dinner for the doctors' meet"]] as const) {
    const e = await prisma.expense.create({ data: { tenantId, repId: ravi.id, category, amount, date, notes, status: "pending", currentApproverId: p.manager.id } });
    await decideExpense(owner, e.id, "approved");
    expenseIds.push(e.id);
  }
  return { claimId, expenseIds };
}
