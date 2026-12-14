/**
 * Payroll (Enterprise), moved from HRMS `/payroll`.
 *
 *   /hr-payroll       pay runs and everybody's payslips   module hr_payroll
 *   /hr-my-payslips   the signed-in person's paid ones    module hr_my_payslips
 *
 * `/hr-payroll` is company-wide, so every route needs a company admin or a custom HR role.
 * Approving also needs the company owner or the payroll approver. Amounts are
 * never put in the audit log.
 */
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { BankCheck, BankSheet, bankSheet, checkBankDetails, claimsPayoutSheet } from "../services/hr/payroll/bank-sheet.service.js";
import {
  AddTravelRate, MarkPaid, PayoutQuery, SaveExpensePaySettings, SavePayMapping,
  addTravelRate, getExpensePayroll, listPayouts, markPaidSeparately, releaseHeld, saveExpensePaySettings, savePayMapping, setUpExpensePayDefaults,
} from "../services/hr/payroll/expense-payroll.service.js";
import {
  AgentPayoutQuery, MarkAgentPaid, SaveAgentTds, TdsReportQuery,
  agentPayoutSheet, agentTdsReport, getAgentTdsSettings, listAgentPayouts, markAgentPayoutsPaid, saveAgentTdsSettings,
} from "../services/hr/payroll/agent-payouts.service.js";
import { tellClaimsPaid } from "../services/hr/payroll/payroll-notify.service.js";
import { SavePayrollSettings, getPayrollSettings, pfWagePreview, savePayrollSettings } from "../services/hr/payroll/payroll-settings.service.js";
import {
  MyPayslipQuery, myPayslip, myPayslipPdf, myPayslips, payslipForHr, payslipPdfForHr,
} from "../services/hr/payroll/payslips.service.js";
import {
  ChangeStatus, ChangeStatuses, CheckPayroll, GenerateAll, GeneratePayslip, MonthQuery, PayrollQuery, TrendQuery,
  changeStatus, changeStatuses, checkPayroll, generateAll, generatePayslip, getPayslip, listPayslips, monthlyTotals, payrollTrend,
} from "../services/hr/payroll/payroll.service.js";
import { actorOf, audit, handleError, idOf, parse, requireAdmin, requireCompanyHr } from "./hr.js";

const tenantOf = (req: FastifyRequest) => actorOf(req).tenantId;
const noStore = async (_req: FastifyRequest, reply: FastifyReply) => { reply.header("cache-control", "no-store"); };
/** As in HRMS: making a file is slow, so 5 a minute. */
const limited = { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } };
const send = (reply: FastifyReply, file: { buffer: Buffer; filename: string }, type: string) =>
  reply.header("content-type", type).header("content-disposition", `attachment; filename="${file.filename}"`).send(file.buffer);

export const hrPayrollRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  app.addHook("onSend", noStore);
  const guard = (level: "read" | "write" | "full") => [app.requirePermission("hr_payroll", level), requireCompanyHr("hr_payroll", level)];
  const read = { preHandler: guard("read") }, write = { preHandler: guard("write") };

  app.get("/settings", read, async (req) => getPayrollSettings(actorOf(req)));
  // Each employee's PF on basic and under the Code, before the company changes its basis.
  app.get("/settings/pf-preview", read, async (req) => pfWagePreview(tenantOf(req)));
  // Admins only: these choose who approves pay.
  app.put("/settings", { preHandler: [...guard("full"), requireAdmin] }, async (req) => {
    const input = parse(SavePayrollSettings, req.body);
    const saved = await savePayrollSettings(actorOf(req), input);
    await audit(req, "payroll_settings_saved", tenantOf(req), input, "payroll_settings");
    return saved;
  });

  // Approved travel claims and expenses: rates, component mapping and payment (HRMS Avenza finance).
  const full = { preHandler: guard("full") };
  app.get("/expense-pay", read, async (req) => getExpensePayroll(actorOf(req)));
  app.put("/expense-pay/settings", { preHandler: [...guard("full"), requireAdmin] }, async (req) => {
    const input = parse(SaveExpensePaySettings, req.body);
    const saved = await saveExpensePaySettings(actorOf(req), input);
    await audit(req, "expense_pay_settings_saved", tenantOf(req), input, "payroll_settings");
    return saved;
  });
  app.post("/expense-pay/rates", full, async (req) => {
    const input = parse(AddTravelRate, req.body);
    const saved = await addTravelRate(actorOf(req), input);
    await audit(req, "travel_rate_added", input.gradeId, input, "payroll_settings");
    return saved;
  });
  app.put("/expense-pay/mappings", full, async (req) => {
    const input = parse(SavePayMapping, req.body);
    const saved = await savePayMapping(actorOf(req), input);
    await audit(req, "pay_mapping_saved", input.source, input, "payroll_settings");
    return saved;
  });
  app.post("/expense-pay/defaults", full, async (req) => {
    const saved = await setUpExpensePayDefaults(actorOf(req));
    await audit(req, "pay_mapping_defaults", tenantOf(req), {}, "payroll_settings");
    return saved;
  });
  app.post("/expense-pay/release", full, async (req) => releaseHeld(actorOf(req)));
  app.get("/expense-pay/payouts", full, async (req) => listPayouts(tenantOf(req), parse(PayoutQuery, req.query)));
  app.post("/expense-pay/payouts/paid", full, async (req) => {
    const input = parse(MarkPaid, req.body);
    const result = await markPaidSeparately(actorOf(req), input);
    await audit(req, "claims_marked_paid", tenantOf(req), { lines: input.lineIds.length, reference: input.reference }, "payroll");
    void tellClaimsPaid(tenantOf(req), result.sources, `on ${input.paidOn}`);
    return { paid: result.paid };
  });
  // Account numbers, so full access, and every download is recorded.
  app.get("/expense-pay/payout-sheet", { ...full, ...limited }, async (req, reply) => {
    const file = await claimsPayoutSheet(tenantOf(req));
    await audit(req, "claims_payout_sheet_downloaded", tenantOf(req), { people: file.people }, "payroll");
    return send(reply, file, file.type);
  });

  // Commission agents: approved incentives after TDS on commission, paid outside payroll.
  app.get("/agent-payouts", full, async (req) => listAgentPayouts(tenantOf(req), parse(AgentPayoutQuery, req.query)));
  app.get("/agent-payouts/settings", read, async (req) => getAgentTdsSettings(tenantOf(req)));
  // Admins only: the rates decide what is taken from agents' pay.
  app.put("/agent-payouts/settings", { preHandler: [...guard("full"), requireAdmin] }, async (req) => {
    const input = parse(SaveAgentTds, req.body);
    const saved = await saveAgentTdsSettings(actorOf(req), input);
    await audit(req, "agent_tds_settings_saved", tenantOf(req), input, "payroll_settings");
    return saved;
  });
  app.post("/agent-payouts/paid", full, async (req) => {
    const input = parse(MarkAgentPaid, req.body);
    const result = await markAgentPayoutsPaid(actorOf(req), input);
    await audit(req, "agent_payouts_marked_paid", tenantOf(req), { payouts: input.ids.length, reference: input.reference, paidOn: input.paidOn }, "payroll");
    return { paid: result.paid };
  });
  // Account numbers and PANs, so full access, and every download is recorded.
  app.get("/agent-payouts/sheet", { ...full, ...limited }, async (req, reply) => {
    const file = await agentPayoutSheet(tenantOf(req));
    await audit(req, "agent_payout_sheet_downloaded", tenantOf(req), { people: file.people }, "payroll");
    return send(reply, file, file.type);
  });
  app.get("/agent-payouts/tds-report", { ...full, ...limited }, async (req, reply) => {
    const query = parse(TdsReportQuery, req.query);
    const file = await agentTdsReport(tenantOf(req), query);
    await audit(req, "agent_tds_report_downloaded", tenantOf(req), { ...query, rows: file.rows }, "payroll");
    return send(reply, file, file.type);
  });

  app.get("/check", write, async (req) => checkPayroll(tenantOf(req), parse(CheckPayroll, req.query)));
  app.get("/summary", read, async (req) => monthlyTotals(tenantOf(req), parse(MonthQuery, req.query)));
  app.get("/trend", read, async (req) => ({ items: await payrollTrend(tenantOf(req), parse(TrendQuery, req.query)) }));
  app.get("/", read, async (req) => listPayslips(tenantOf(req), parse(PayrollQuery, req.query)));
  app.get("/:id", read, async (req) => getPayslip(tenantOf(req), idOf(req)));
  app.get("/:id/payslip", read, async (req) => payslipForHr(tenantOf(req), idOf(req)));
  app.get("/:id/payslip.pdf", { ...read, ...limited }, async (req, reply) => {
    const file = await payslipPdfForHr(tenantOf(req), idOf(req));
    if (file.userId !== actorOf(req).sub) await audit(req, "payslip_downloaded", idOf(req), { userId: file.userId }, "payroll");
    return send(reply, file, "application/pdf");
  });

  // Account numbers, so full access as in HRMS, and every download is recorded.
  app.get("/bank-sheet/check", { preHandler: guard("full") }, async (req) => checkBankDetails(tenantOf(req), parse(BankCheck, req.query)));
  app.post("/bank-sheet", { preHandler: guard("full"), ...limited }, async (req, reply) => {
    const input = parse(BankSheet, req.body);
    const file = await bankSheet(tenantOf(req), input);
    await audit(req, "bank_sheet_downloaded", tenantOf(req), { month: input.month, year: input.year, include: input.include, format: input.format, people: file.people }, "payroll");
    return send(reply, file, file.type);
  });

  app.post("/generate", write, async (req) => {
    const payslip = await generatePayslip(actorOf(req), parse(GeneratePayslip, req.body));
    await audit(req, "payroll_generated", payslip.id, { userId: payslip.user.id, month: payslip.month, year: payslip.year }, "payroll");
    return { payslip };
  });
  app.post("/generate-all", write, async (req) => {
    const input = parse(GenerateAll, req.body);
    const result = await generateAll(actorOf(req), input);
    await audit(req, "payroll_generated_all", tenantOf(req), { ...input, generated: result.generated, notGenerated: result.errors.length }, "payroll");
    return result;
  });

  app.patch("/status", write, async (req) => {
    const input = parse(ChangeStatuses, req.body);
    const result = await changeStatuses(actorOf(req), input);
    if (result.updated) await audit(req, "payroll_status_changed", tenantOf(req), { ...input, from: result.before, updated: result.updated }, "payroll");
    return result;
  });
  app.patch("/:id/status", write, async (req) => {
    const { status } = parse(ChangeStatus, req.body);
    const { before, payslip } = await changeStatus(actorOf(req), idOf(req), status);
    await audit(req, "payroll_status_changed", payslip.id, { from: before, to: status, month: payslip.month, year: payslip.year }, "payroll");
    return { payslip };
  });
};

/** Only the signed-in person's own payslips, and only paid ones. */
export const hrMyPayslipRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  app.addHook("onSend", noStore);
  const read = { preHandler: app.requirePermission("hr_my_payslips", "read") };
  app.get("/", read, async (req) => myPayslips(actorOf(req), parse(MyPayslipQuery, req.query)));
  app.get("/:id", read, async (req) => myPayslip(actorOf(req), idOf(req)));
  app.get("/:id/pdf", { ...read, ...limited }, async (req, reply) => send(reply, await myPayslipPdf(actorOf(req), idOf(req)), "application/pdf"));
};
