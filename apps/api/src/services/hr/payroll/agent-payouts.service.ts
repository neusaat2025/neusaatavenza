/**
 * Commission agents (pay basis `agent`): people who sell on commission but are
 * not employees. They are never in payroll. An approved incentive payout is
 * credited here with TDS on commission (agent-tds.ts), paid outside payroll
 * from the agent payout sheet, and listed on the quarterly TDS report used for
 * the TDS return (26Q). Built-in payroll companies only.
 */
import ExcelJS from "exceljs";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../../db.js";
import type { AuthContext } from "../../../lib/access-control.js";
import { PiiKeyMissingError, decryptPii } from "../../../lib/pii.js";
import { HrError } from "../employees.service.js";
import { dayText, tenantToday, toDate } from "../leave.service.js";
import { AgentTdsSettings, agentTds, financialYearOf, readAgentTds } from "./agent-tds.js";
import { transferSheet } from "./bank-sheet.service.js";
import { lockPay } from "./pay-lock.js";
import { rupees } from "./payslip-document.js";
import { companyInfo } from "./payslips.service.js";

type Tx = Prisma.TransactionClient;
const num = (d: Prisma.Decimal | number | null) => (d === null ? 0 : Number(d));
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD").refine((v) => dayText(toDate(v)) === v, "Not a valid date");

/**
 * Credits an approved payout to an agent, with TDS on the financial year so
 * far. Called inside the approval, after the caller checked built-in payroll.
 * Each agent's payouts are worked out one at a time (the pay lock), so two
 * approvals at once cannot both miss the threshold.
 */
export async function creditAgentPayout(tx: Tx, tenantId: string, payoutId: string, actorId: string | null) {
  const p = await tx.incentivePayout.findFirstOrThrow({ where: { id: payoutId, tenantId } });
  const gross = num(p.net);
  if (p.status !== "approved" || gross <= 0) return { credited: 0 };
  await lockPay(tx, p.repId);
  if (await tx.hrAgentPayout.findUnique({ where: { incentivePayoutId: p.id } })) return { credited: 0 };
  const [profile, tenant] = await Promise.all([
    tx.employeeProfile.findFirst({ where: { tenantId, userId: p.repId }, select: { panLast4: true } }),
    tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { settings: true } }),
  ]);
  const creditedOn = await tenantToday(tx, tenantId, p.decidedAt ?? new Date());
  const financialYear = financialYearOf(creditedOn);
  const prior = await tx.hrAgentPayout.aggregate({ where: { tenantId, userId: p.repId, financialYear }, _sum: { gross: true, tds: true } });
  const settings = readAgentTds(tenant.settings);
  const panOnFile = !!profile?.panLast4;
  const r = agentTds({ gross, priorGross: num(prior._sum.gross), priorTds: num(prior._sum.tds), panOnFile, settings });
  await tx.hrAgentPayout.create({
    data: {
      tenantId, userId: p.repId, incentivePayoutId: p.id, financialYear, creditedOn: toDate(creditedOn),
      gross, tdsRate: r.rate, tds: r.tds, net: r.net, panOnFile, section: settings.section, createdById: actorId,
    },
  });
  return { credited: 1 };
}

/* ---------------------------------------------------------------- settings */

export const SaveAgentTds = z.object({ settings: AgentTdsSettings, reason: z.string().trim().min(5, "Say why, in a few words").max(300) }).strict();

export async function getAgentTdsSettings(tenantId: string) {
  const t = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { settings: true } });
  return readAgentTds(t.settings);
}

/** New rates apply to payouts approved from now on; amounts already credited never change. */
export async function saveAgentTdsSettings(actor: AuthContext, input: z.output<typeof SaveAgentTds>) {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Tenant" WHERE id = ${actor.tenantId} FOR UPDATE`;
    const t = await tx.tenant.findUniqueOrThrow({ where: { id: actor.tenantId }, select: { settings: true } });
    const current = t.settings && typeof t.settings === "object" && !Array.isArray(t.settings) ? (t.settings as Record<string, unknown>) : {};
    await tx.tenant.update({ where: { id: actor.tenantId }, data: { settings: { ...current, agentTds: input.settings } as Prisma.InputJsonValue } });
  });
  return getAgentTdsSettings(actor.tenantId);
}

/* ---------------------------------------------------------------- listing */

export const AgentPayoutQuery = z.object({ state: z.enum(["waiting", "paid"]).default("waiting") });

export async function listAgentPayouts(tenantId: string, input: z.output<typeof AgentPayoutQuery>) {
  const rows = await prisma.hrAgentPayout.findMany({
    where: { tenantId, state: input.state },
    include: { incentivePayout: { select: { scheme: { select: { name: true, periodKey: true } } } } },
    orderBy: input.state === "waiting" ? [{ creditedOn: "asc" }, { id: "asc" }] : [{ paidOn: "desc" }, { id: "asc" }],
    take: 1000,
  });
  const people = new Map((await prisma.user.findMany({
    where: { tenantId, id: { in: [...new Set(rows.map((r) => r.userId))] } },
    select: { id: true, name: true, employeeProfile: { select: { employeeCode: true, bankAccountLast4: true } } },
  })).map((u) => [u.id, u]));
  const items = rows.map((r) => ({
    id: r.id, userId: r.userId, name: people.get(r.userId)?.name ?? "", employeeCode: people.get(r.userId)?.employeeProfile?.employeeCode ?? "",
    bankOnFile: !!people.get(r.userId)?.employeeProfile?.bankAccountLast4,
    scheme: r.incentivePayout.scheme.name, periodKey: r.incentivePayout.scheme.periodKey,
    creditedOn: dayText(r.creditedOn), gross: num(r.gross), tdsRate: num(r.tdsRate), tds: num(r.tds), net: num(r.net),
    panOnFile: r.panOnFile, section: r.section, state: r.state, paidOn: r.paidOn ? dayText(r.paidOn) : null, paidRef: r.paidRef,
  }));
  const sum = (k: "gross" | "tds" | "net") => Math.round(items.reduce((s, i) => s + i[k], 0) * 100) / 100;
  return { items, totals: { gross: sum("gross"), tds: sum("tds"), net: sum("net") }, settings: await getAgentTdsSettings(tenantId) };
}

/** For Incentives and My incentives: the agent's payout, after TDS. */
export async function agentPaymentStatusFor(tenantId: string, incentivePayoutIds: string[]) {
  const out = new Map<string, { state: "waiting" | "paid"; label: string; amount: number; month: null; year: null; paidAt: string | null; agent: true }>();
  if (!incentivePayoutIds.length) return out;
  const rows = await prisma.hrAgentPayout.findMany({ where: { tenantId, incentivePayoutId: { in: incentivePayoutIds } } });
  for (const r of rows) {
    const tds = num(r.tds), net = num(r.net);
    out.set(r.incentivePayoutId, r.state === "paid"
      ? { state: "paid", label: `Paid ₹${rupees(net)} on ${dayText(r.paidOn!)} after TDS ₹${rupees(tds)}`, amount: net, month: null, year: null, paidAt: dayText(r.paidOn!), agent: true }
      : { state: "waiting", label: tds > 0 ? `TDS ₹${rupees(tds)}; ₹${rupees(net)} to be paid` : `₹${rupees(net)} to be paid, no TDS yet this year`, amount: net, month: null, year: null, paidAt: null, agent: true });
  }
  return out;
}

/* ---------------------------------------------------------------- paying */

export const MarkAgentPaid = z.object({
  ids: z.array(z.string().min(1).max(64)).min(1).max(500),
  paidOn: isoDay,
  reference: z.string().trim().min(1, "Give the payment reference").max(120),
}).strict();

export async function markAgentPayoutsPaid(actor: AuthContext, input: z.output<typeof MarkAgentPaid>) {
  const { tenantId, sub } = actor;
  return prisma.$transaction(async (tx) => {
    const rows = await tx.hrAgentPayout.findMany({ where: { tenantId, id: { in: input.ids } } });
    if (rows.length !== new Set(input.ids).size) throw new HrError(404, "NOT_FOUND", "Some of those payouts were not found.");
    for (const userId of [...new Set(rows.map((r) => r.userId))].sort()) await lockPay(tx, userId);
    const fresh = await tx.hrAgentPayout.findMany({ where: { id: { in: input.ids } } });
    if (fresh.some((r) => r.state !== "waiting")) throw new HrError(409, "NOT_WAITING", "Some of those payouts are already paid. Refresh and try again.");
    if (fresh.some((r) => r.userId === sub) && actor.role !== "super_admin") throw new HrError(403, "OWN_PAYMENT", "You cannot mark your own payout as paid. Ask the company owner.");
    if (fresh.some((r) => toDate(input.paidOn) < r.creditedOn)) throw new HrError(400, "BEFORE_CREDIT", "The payment date cannot be before the payout was approved.", { field: "paidOn" });
    await tx.hrAgentPayout.updateMany({
      where: { id: { in: input.ids }, state: "waiting" }, data: { state: "paid", paidOn: toDate(input.paidOn), paidRef: input.reference, paidById: sub },
    });
    // Incentives shows them paid too, with the amount after TDS.
    for (const r of fresh) {
      await tx.incentivePayout.updateMany({
        where: { id: r.incentivePayoutId, tenantId, status: "approved" },
        data: { status: "paid", paidAt: toDate(input.paidOn), paidReference: `Paid ₹${rupees(num(r.net))} after TDS ₹${rupees(num(r.tds))} (${input.reference})`.slice(0, 190) },
      });
    }
    return { paid: fresh.length, users: [...new Set(fresh.map((r) => r.userId))] };
  });
}

/** Net amounts waiting, by agent, as a bank transfer sheet. */
export async function agentPayoutSheet(tenantId: string) {
  const rows = await prisma.hrAgentPayout.findMany({ where: { tenantId, state: "waiting" }, select: { userId: true, net: true } });
  const totals = new Map<string, number>();
  for (const r of rows) totals.set(r.userId, Math.round(((totals.get(r.userId) ?? 0) + num(r.net)) * 100) / 100);
  return transferSheet(tenantId, totals, { title: "Agent commission (after TDS)", filename: "Agent_Payout.xlsx", nothing: "No agent payouts are waiting to be paid." });
}

/* ---------------------------------------------------------------- TDS report */

export const TdsReportQuery = z.object({
  /** The year the financial year starts: 2026 for 2026-27. */
  year: z.coerce.number().int().min(2020).max(2100),
  quarter: z.coerce.number().int().min(1).max(4),
});

/** Q1 April to June, through Q4 January to March. */
export function quarterRange(year: number, quarter: number) {
  const startMonth = 3 + (quarter - 1) * 3; // 0-based: April is 3
  return { from: new Date(Date.UTC(year, startMonth, 1)), to: new Date(Date.UTC(year, startMonth + 3, 1)) };
}

/**
 * Every payout credited in the quarter, by credit date, with the agent's full
 * PAN: what the TDS return (26Q) asks for. PANs are personal, so full access
 * only and every download is recorded by the route.
 */
export async function agentTdsReport(tenantId: string, input: z.output<typeof TdsReportQuery>) {
  const { from, to } = quarterRange(input.year, input.quarter);
  const rows = await prisma.hrAgentPayout.findMany({ where: { tenantId, creditedOn: { gte: from, lt: to } }, orderBy: [{ creditedOn: "asc" }, { id: "asc" }] });
  const people = new Map((await prisma.user.findMany({
    where: { tenantId, id: { in: [...new Set(rows.map((r) => r.userId))] } },
    select: { id: true, name: true, employeeProfile: { select: { employeeCode: true, panEnc: true } } },
  })).map((u) => [u.id, u]));
  const pans = new Map<string, string>();
  for (const [id, u] of people) {
    const enc = u.employeeProfile?.panEnc;
    if (!enc) { pans.set(id, "PANNOTAVBL"); continue; }
    try { pans.set(id, decryptPii(enc, { tenantId, userId: id, field: "pan" })); } catch (e) {
      if (e instanceof PiiKeyMissingError) throw e;
      pans.set(id, "Unreadable: enter it again");
    }
  }
  const { name: company } = await companyInfo(tenantId);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = company;
  const sheet = workbook.addWorksheet("TDS on commission");
  const fy = `${input.year}-${String((input.year + 1) % 100).padStart(2, "0")}`;
  sheet.mergeCells("A1", "K1");
  sheet.getCell("A1").value = `${company} — TDS on commission — FY ${fy} Q${input.quarter}`;
  sheet.getCell("A1").font = { bold: true, size: 14 };
  const headers = ["S.NO", "Agent", "Code", "PAN", "Section", "Credited on", "Amount credited", "TDS rate %", "TDS", "Paid on", "Payment reference"];
  sheet.addRow(headers).eachCell((c) => { c.font = { bold: true }; c.border = { bottom: { style: "thin" } }; });
  rows.forEach((r, i) => sheet.addRow([
    i + 1, people.get(r.userId)?.name ?? "", people.get(r.userId)?.employeeProfile?.employeeCode ?? "", pans.get(r.userId) ?? "PANNOTAVBL",
    r.section, dayText(r.creditedOn), num(r.gross), num(r.tdsRate), num(r.tds), r.paidOn ? dayText(r.paidOn) : "Not paid yet", r.paidRef ?? "",
  ]));
  const total = (k: "gross" | "tds") => Math.round(rows.reduce((s, r) => s + num(r[k]), 0) * 100) / 100;
  sheet.addRow(["", "TOTAL", "", "", "", "", total("gross"), "", total("tds"), "", ""]).eachCell((c) => { c.font = { bold: true }; });
  [6, 26, 12, 14, 9, 13, 16, 10, 12, 13, 22].forEach((w, i) => { sheet.getColumn(i + 1).width = w; });
  for (const c of [7, 9]) sheet.getColumn(c).numFmt = "#,##0.00";
  sheet.addRow([]);
  sheet.addRow(["", "TDS is due to the government by the 7th of the next month (30 April for March). Confirm the section and rates with your CA."]);
  return {
    buffer: Buffer.from(await workbook.xlsx.writeBuffer()), rows: rows.length,
    filename: `TDS_Commission_FY${fy}_Q${input.quarter}.xlsx`, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  };
}
