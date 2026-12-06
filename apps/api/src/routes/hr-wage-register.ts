/**
 * The wage register (Enterprise), moved from HRMS `/wage-register`.
 *
 *   /hr-wage-register   wage workers' monthly wages   module hr_wage_register
 *
 * Company-wide, so every route also needs a company admin or a custom HR role.
 * With wage approval on, approving also needs the wage approver or the company
 * owner. Amounts are never put in the audit log.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import {
  GenerateWages, SaveWageSettings, WageAction, WageExport, WageMonth, WageQuery,
  generateWages, getWageSettings, listWages, moveWages, saveWageSettings, wageSheet, wageTotals,
} from "../services/hr/payroll/wage-register.service.js";
import { actorOf, audit, handleError, parse, requireAdmin, requireCompanyHr } from "./hr.js";

const tenantOf = (req: FastifyRequest) => actorOf(req).tenantId;

export const hrWageRegisterRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  app.addHook("onSend", async (_req, reply) => { reply.header("cache-control", "no-store"); });
  const guard = (level: "read" | "write" | "full") => [app.requirePermission("hr_wage_register", level), requireCompanyHr("hr_wage_register", level)];
  const read = { preHandler: guard("read") }, write = { preHandler: guard("write") };

  app.get("/settings", read, async (req) => getWageSettings(actorOf(req)));
  // Admins only: these choose who approves wages.
  app.put("/settings", { preHandler: [...guard("full"), requireAdmin] }, async (req) => {
    const input = parse(SaveWageSettings, req.body);
    const saved = await saveWageSettings(actorOf(req), input);
    await audit(req, "wage_settings_saved", tenantOf(req), input, "wage_settings");
    return saved;
  });

  app.get("/summary", read, async (req) => wageTotals(tenantOf(req), parse(WageMonth, req.query)));
  app.get("/", read, async (req) => listWages(tenantOf(req), parse(WageQuery, req.query)));

  app.post("/generate", write, async (req) => {
    const input = parse(GenerateWages, req.body);
    const result = await generateWages(actorOf(req), input);
    await audit(req, "wages_generated", tenantOf(req), { month: input.month, year: input.year, generated: result.generated, skipped: result.skipped.length, errors: result.errors.length }, "wage_register");
    return result;
  });

  app.post("/status", write, async (req) => {
    const input = parse(WageAction, req.body);
    const result = await moveWages(actorOf(req), input);
    await audit(req, `wages_${input.action}`, tenantOf(req), { ids: input.ids, updated: result.updated }, "wage_register");
    return result;
  });

  // Account numbers, so full access, and every download is recorded. HRMS needed only view.
  app.post("/export", { preHandler: guard("full"), config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req, reply) => {
    const input = parse(WageExport, req.body);
    const file = await wageSheet(tenantOf(req), input);
    await audit(req, "wage_register_downloaded", tenantOf(req), { month: input.month, year: input.year, entries: file.entries }, "wage_register");
    return reply
      .header("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .header("content-disposition", `attachment; filename="${file.filename}"`)
      .send(file.buffer);
  });
};
