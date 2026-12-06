/**
 * HR reports and the HR dashboard.
 *
 *   /hr-reports     catalogue, on-screen preview, Excel and PDF   module hr_reports
 *   /hr-dashboard   the signed-in person's dashboard               module hr_self
 *
 * Each report also needs company-wide HR for its own module (see the service),
 * so `hr_reports` alone opens nothing.
 */
import type { FastifyPluginAsync } from "fastify";
import { prisma } from "../db.js";
import { renderWorkbook } from "../reports/render/excel.js";
import { renderPdf } from "../reports/render/pdf.js";
import { hrDashboard } from "../services/hr/hr-dashboard.service.js";
import { ReportQuery, hrReportCatalogue, runHrReport } from "../services/hr/hr-reports.service.js";
import { permissionForUser } from "./rbac.js";
import { actorOf, audit, handleError, idOf, parse } from "./hr.js";

const PREVIEW_ROWS = 500;

export const hrReportRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const read = { preHandler: app.requirePermission("hr_reports", "read") };
  const level = async (req: Parameters<typeof actorOf>[0]) => permissionForUser(actorOf(req), "hr_reports");

  app.get("/", read, async (req) => ({ items: await hrReportCatalogue(actorOf(req), await level(req)) }));

  app.get("/:id", read, async (req) => {
    const { report, filters, rows } = await runHrReport(actorOf(req), await level(req), idOf(req), parse(ReportQuery, req.query));
    return { report, period: filters, total: rows.length, rows: rows.slice(0, PREVIEW_ROWS), truncated: rows.length > PREVIEW_ROWS };
  });

  app.get("/:id/download", read, async (req, reply) => {
    const query = parse(ReportQuery, req.query);
    const actor = actorOf(req);
    const { report, definition, filters, reportFilters, rows } = await runHrReport(actor, await level(req), idOf(req), query);
    const [tenant, me] = await Promise.all([
      prisma.tenant.findUnique({ where: { id: actor.tenantId }, select: { name: true } }),
      prisma.user.findUnique({ where: { id: actor.sub }, select: { name: true } }),
    ]);
    const meta = { generatedBy: me?.name ?? "—", generatedAt: new Date(), filters: reportFilters, tenantName: tenant?.name };
    const format = query.format ?? "xlsx";
    await audit(req, "hr_report_downloaded", report.id, { format, rows: rows.length, from: filters.from, to: filters.to }, "hr_report");
    const name = `${report.id.replace(/_/g, "-")}-${filters.month ?? `${filters.from}-to-${filters.to}`}.${format}`;
    reply.header("Content-Disposition", `attachment; filename="${name}"`).header("Cache-Control", "no-store");
    if (format === "pdf") {
      return reply.header("Content-Type", "application/pdf").send(await renderPdf(definition, rows, meta, { landscape: definition.columns.length > 7 }));
    }
    const workbook = renderWorkbook(definition, rows, meta);
    return reply.header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").send(Buffer.from(await workbook.xlsx.writeBuffer()));
  });
};

export const hrDashboardRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  app.get("/", { preHandler: app.requirePermission("hr_self", "read") }, async (req) => hrDashboard(actorOf(req)));
};
