/**
 * Monthly statutory registers (Enterprise, feature hrms.compliance), module
 * hr_statutory: PF, ESI, professional tax and TDS from approved or paid payslips.
 *
 * Company-wide, so it also needs a company admin or a custom HR role. Reading
 * shows the register on screen with PAN masked; the download carries full PAN,
 * so it needs full access, is limited to 5 a minute and is audited, as the bank sheet.
 */
import type { FastifyPluginAsync } from "fastify";
import { RegisterDownload, RegisterQuery, statutoryRegister, statutoryRegisterFile } from "../services/hr/payroll/statutory-registers.service.js";
import { actorOf, audit, handleError, parse, requireCompanyHr } from "./hr.js";

export const hrStatutoryRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const guard = (level: "read" | "full") => ({ preHandler: [app.requirePermission("hr_statutory", level), requireCompanyHr("hr_statutory", level)] });

  app.get("/registers", guard("read"), async (req) => statutoryRegister(actorOf(req).tenantId, parse(RegisterQuery, req.query)));
  app.post("/registers/download", { ...guard("full"), config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req, reply) => {
    const input = parse(RegisterDownload, req.body);
    const { tenantId } = actorOf(req);
    const file = await statutoryRegisterFile(tenantId, input);
    await audit(req, "statutory_register_downloaded", tenantId, { kind: input.kind, month: input.month, year: input.year, include: input.include, format: input.format, people: file.people }, "payroll");
    return reply.header("content-type", file.type).header("content-disposition", `attachment; filename="${file.filename}"`).send(file.buffer);
  });
};
