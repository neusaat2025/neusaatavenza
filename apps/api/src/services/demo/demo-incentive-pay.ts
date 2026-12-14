import type { Prisma, PrismaClient, User } from "@prisma/client";
import { encryptPii } from "../../lib/pii.js";
import { createScheme, decidePayouts } from "../incentive.service.js";
import { markAgentPayoutsPaid } from "../hr/payroll/agent-payouts.service.js";
import { getExpensePayroll, savePayMapping } from "../hr/payroll/expense-payroll.service.js";
import { periodFor, periodOffset } from "../target-period.js";

interface People { owner: User; manager: User; ravi: User; priya: User; amit: User; agent: User }

/**
 * Incentives through payroll and a commission agent, set up as HR would:
 * - incentive treatment confirmed (monthly with ESI, quarterly without);
 * - last month's scheme approved for Ravi (salaried) and Amit (commission-based,
 *   topped up to his minimum wage), so both wait for this month's payslip;
 *   Priya's payout is still waiting for approval;
 * - last quarter's scheme for Ravi, without ESI;
 * - Farhan, a commission agent: last quarter's payout paid (under the TDS
 *   threshold), last month's waiting with TDS caught up on the year.
 * Payouts are written as the incentive screen would compute them, then
 * approved and paid through the real services.
 */
export async function seedDemoIncentivePay(prisma: PrismaClient, tenantId: string, p: People, today: string) {
  const owner = { sub: p.owner.id, tenantId, role: "super_admin" as const };

  // HR confirms the suggested incentive treatment.
  const view = await getExpensePayroll(owner) as { mappings: Array<{ source: string; componentId: string | null }> };
  for (const [source, esi] of [["incentive:monthly", true], ["incentive:periodic", false]] as const) {
    const componentId = view.mappings.find((m) => m.source === source)?.componentId;
    if (!componentId) throw new Error(`The demo needs the ${source} mapping`);
    await savePayMapping(owner, {
      source, componentId, outsidePayroll: false, confirmed: true,
      treatment: { incomeTax: true, pf: false, esi, professionalTax: true },
      notes: esi ? "Paid monthly, so ESI wages." : "Paid quarterly, so not ESI wages.",
    });
  }

  const now = new Date(`${today}T06:30:00Z`);
  const lastMonth = periodOffset(periodFor("monthly", now), -1);
  const lastQuarter = periodOffset(periodFor("quarterly", now), -1);
  const commission = (label: string) => ({ components: [{ kind: "sales_commission" as const, label, percent: 4 }], eligibleRepIds: [] });
  const monthly = await createScheme(owner, {
    name: "Monthly sales commission", description: "4% of secondary sales in the month.", periodType: "monthly", periodKey: lastMonth.key, rules: commission("Sales commission"),
  });
  const quarterly = await createScheme(owner, {
    name: "Quarterly growth bonus", description: "4% of the quarter's sales, paid once a quarter.", periodType: "quarterly", periodKey: lastQuarter.key, rules: commission("Growth bonus"),
  });
  await prisma.incentiveScheme.updateMany({ where: { tenantId, id: { in: [monthly.id, quarterly.id] } }, data: { status: "active" } });

  const payout = (schemeId: string, rep: User, sales: number) => {
    const amount = Math.round(sales * 0.04);
    return prisma.incentivePayout.create({
      data: {
        tenantId, schemeId, repId: rep.id, gross: amount, net: amount,
        measures: { target: Math.round(sales * 0.9), sales, orders: Math.round(sales / 9000), completedVisits: 68, achievementPct: 111 } as Prisma.InputJsonValue,
        components: [{ kind: "sales_commission", label: "Sales commission", basis: `4% of ₹${sales.toLocaleString("en-IN")} sales`, payout: amount }] as Prisma.InputJsonValue,
      },
    });
  };
  const approve = (ids: string[]) => decidePayouts(owner, { ids, decision: "approved" });

  // Agent: last quarter first, paid; then last month, crossing the ₹20,000 threshold.
  const agentQuarter = await payout(quarterly.id, p.agent, 375000); // ₹15,000
  await approve([agentQuarter.id]);
  const credited = await prisma.hrAgentPayout.findUniqueOrThrow({ where: { incentivePayoutId: agentQuarter.id } });
  await markAgentPayoutsPaid(owner, { ids: [credited.id], paidOn: today, reference: "NEFT DEMO-AG-01" });
  const ravisQuarter = await payout(quarterly.id, p.ravi, 200000); // ₹8,000, no ESI
  const agentMonth = await payout(monthly.id, p.agent, 300000); // ₹12,000: TDS on ₹27,000
  const ravisMonth = await payout(monthly.id, p.ravi, 112500); // ₹4,500
  const amitsMonth = await payout(monthly.id, p.amit, 150000); // ₹6,000, commission-based
  await payout(monthly.id, p.priya, 95000); // ₹3,800, still to approve
  await approve([ravisQuarter.id, agentMonth.id, ravisMonth.id, amitsMonth.id]);
  return { schemes: 2, agentWaiting: agentMonth.id };
}

/** Farhan, a commission agent: an mr who signs in, on Amit's Headquarters, with a PAN and bank account. */
export async function addDemoAgent(prisma: PrismaClient, tenantId: string, p: { manager: User; amit: User; hash: string; email: string }) {
  const agent = await prisma.user.create({
    data: { tenantId, email: p.email, name: "Farhan Qureshi", role: "mr", designation: "Commission Agent", passwordHash: p.hash, managerId: p.manager.id, territoryId: p.amit.territoryId },
  });
  for (const a of await prisma.repTerritoryAssignment.findMany({ where: { tenantId, repId: p.amit.id } })) {
    await prisma.repTerritoryAssignment.create({ data: { tenantId, repId: agent.id, territoryId: a.territoryId, isPrimary: a.isPrimary } });
  }
  const amit = await prisma.employeeProfile.findUniqueOrThrow({ where: { userId: p.amit.id } });
  const account = "50100099887766";
  await prisma.employeeProfile.create({
    data: {
      tenantId, userId: agent.id, employeeCode: "EMP-0009", departmentId: amit.departmentId, workLocationId: amit.workLocationId,
      joiningDate: new Date("2025-06-02T00:00:00Z"), dateOfBirth: new Date("1991-04-18T00:00:00Z"), employmentType: "contract", payBasis: "agent",
      bankName: "Axis Bank", bankIfsc: "UTIB0000789", bankBranch: "Velachery",
      bankAccountEnc: encryptPii(account, { tenantId, userId: agent.id, field: "bankAccount" }), bankAccountLast4: account.slice(-4),
      panEnc: encryptPii("AQRPF4321K", { tenantId, userId: agent.id, field: "pan" }), panLast4: "321K",
    },
  });
  return agent;
}
