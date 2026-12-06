import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import { prisma } from "../db.js";
import { enqueueAudit, reportsQueue } from "../queues.js";
import { addJob, QUEUE_UNAVAILABLE_BODY } from "../lib/queue-add.js";
import { getObjectStream } from "../lib/storage.js";
import { LEGACY_REPORT_IDS } from "../reports/definitions/index.js";
import {
  contentTypeFor,
  createReportRow,
  failureReason,
  formatOfKey,
  markNotQueued,
  serialiseFilters,
  storageKeyOf,
} from "../reports/job.js";
import { filtersFrom, ReportQuery, reportFilename } from "../reports/filters.js";
import { allReports, canRun, catalogueFor, getReport } from "../reports/registry.js";
import { renderWorkbook } from "../reports/render/excel.js";
import { renderPdf } from "../reports/render/pdf.js";
import { ReportAccessError, runReport } from "../reports/runner.js";
import { CATEGORY_LABELS, REPORT_CATEGORIES } from "../reports/types.js";
import type { AuthContext } from "../lib/access-control.js";
import { isTenantAdmin } from "../lib/access-control.js";
import { accessAtLeast, permissionForUser } from "./rbac.js";
import { getTenantEntitlements } from "../services/entitlements/entitlements.service.js";
import { reportInPlan } from "../reports/entitlement.js";

const MIME: Record<string, string> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
  csv: "text/csv",
};

/**
 * Reports.
 *
 * Gated on the RBAC matrix rather than a fixed role list. The module `reports`
 * already existed in `MODULES` and the matrix already carried a per-role level
 * for it — but this route guarded with `requireRole`, so the matrix an admin
 * edited in Access Control had no effect on reports at all, and its own default
 * (`manager: "read"`) contradicted the route, which granted managers downloads.
 *
 * Row-level visibility is separate and lives in `reports/scope.ts`.
 */
export const reportsRoutes: FastifyPluginAsync = async (app) => {
  const read = { preHandler: app.authenticate };

  /** The report list this caller may run, already filtered by role. */
  app.get("/catalogue", read, async (req) => {
    const query = z.object({ q: z.string().optional(), workspace: z.enum(["standard", "warehouse"]).optional() }).safeParse(req.query);
    const user = req.user as unknown as AuthContext;
    const workspace = query.success ? query.data.workspace ?? "standard" : "standard";
    await requireCatalogueAccess(user, workspace);

    return {
      categories: REPORT_CATEGORIES.map((id) => ({ id, label: CATEGORY_LABELS[id] })),
      reports: catalogueFor(user, query.success ? query.data.q : undefined, workspace).filter(await planFilter(user)),
    };
  });

  /**
   * Build and stream a report.
   *
   * Synchronous for now. `definition.heavy` marks the ones that will move to the
   * queue once the job endpoints land; until then they run inline, which is what
   * the previous endpoint did for every report regardless of size.
   */
  app.get("/run", read, async (req, reply) => generate(req, reply, req.query));

  /**
   * The previous endpoint, kept working.
   *
   * Existing web and mobile builds call this with the five original type ids and
   * a `from`/`to` range. Removing it would break every installed app before the
   * new clients ship, so it translates its arguments and runs the same code —
   * rather than redirecting, which would drop the Authorization header on some
   * clients and turn a working download into a 401.
   */
  app.get("/download", read, async (req, reply) => {
    const legacy = z
      .object({
        type: z.string(),
        from: z.string(),
        to: z.string(),
        mrIds: z.string().optional(),
      })
      .safeParse(req.query);
    if (!legacy.success) return reply.code(400).send({ error: legacy.error.flatten() });

    return generate(req, reply, {
      id: LEGACY_REPORT_IDS[legacy.data.type] ?? legacy.data.type,
      // The old contract accepted full ISO timestamps; the new one is date-only.
      from: legacy.data.from.slice(0, 10),
      to: legacy.data.to.slice(0, 10),
      ...(legacy.data.mrIds ? { repIds: legacy.data.mrIds } : {}),
      format: "xlsx",
    });
  });

  /**
   * Queue a report instead of streaming it.
   *
   * For anything unbounded by a rep or a month — a year of visits across two
   * hundred reps will not finish inside an HTTP request, and the previous
   * endpoint attempted exactly that for every report regardless of size.
   */
  app.post("/jobs", read, async (req, reply) => {
    const parsed = ReportQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const definition = getReport(parsed.data.id);
    if (!definition) {
      return reply.code(404).send({ error: "unknown_report", id: parsed.data.id });
    }

    const user = req.user as unknown as AuthContext;
    const workspace = parsed.data.workspace ?? "standard";
    await requireCatalogueAccess(user, workspace);
    // Checked here as well as in the worker so an unauthorised request fails
    // immediately rather than becoming a job that fails silently later.
    if (!canRun(user, definition, workspace)) {
      return reply.code(403).send({
        error: "forbidden",
        message: `You do not have access to "${definition.name}".`,
      });
    }

    if (!(await planFilter(user))(definition)) return reply.code(403).send(NOT_IN_PLAN);

    const format = parsed.data.format ?? definition.defaultFormat;
    if (!definition.formats.includes(format)) {
      return reply.code(400).send({ error: "unsupported_format", available: definition.formats });
    }

    const filters = filtersFrom(parsed.data);
    const reportId = await createReportRow(user, definition.id, filters);

    const queued = await addJob(reportsQueue, "report", {
      reportId,
      definitionId: definition.id,
      tenantId: user.tenantId,
      userId: user.sub,
      format,
      filters: serialiseFilters(filters),
      workspace,
    }).then(() => true, () => false);
    if (!queued) {
      await markNotQueued(reportId);
      return reply.code(503).send(QUEUE_UNAVAILABLE_BODY);
    }

    return reply.code(202).send({ reportId, status: "generating" });
  });

  /** Report jobs for this tenant, newest first. */
  app.get("/jobs", read, async (req) => {
    const user = req.user as unknown as AuthContext;
    const parsed = z.object({ workspace: z.enum(["standard", "warehouse"]).optional() }).safeParse(req.query);
    const workspace = parsed.success ? parsed.data.workspace ?? "standard" : "standard";
    await requireCatalogueAccess(user, workspace);
    const reportTypes = allReports().filter(d => workspace === "warehouse" ? ["warehouse", "both"].includes(d.workspace ?? "standard") : ["standard", "both"].includes(d.workspace ?? "standard")).filter(await planFilter(user)).map(d => d.id);
    const rows = await prisma.report.findMany({
      where: { tenantId: user.tenantId, type: { in: reportTypes }, ...(workspace === "warehouse" && !isTenantAdmin(user) ? { generatedBy: user.sub } : {}) },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    return rows.map(describeJob);
  });

  /** One job, for polling. */
  app.get("/jobs/:id", read, async (req, reply) => {
    const user = req.user as unknown as AuthContext;
    const { id } = req.params as { id: string };

    const workspace = workspaceFrom(req.query);
    await requireCatalogueAccess(user, workspace);
    const row = await prisma.report.findFirst({ where: { id, tenantId: user.tenantId, ...(workspace === "warehouse" && !isTenantAdmin(user) ? { generatedBy: user.sub } : {}) } });
    if (!row) return reply.code(404).send({ error: "unknown_job" });
    if (!definitionMatchesWorkspace(getReport(row.type), workspace)) return reply.code(404).send({ error: "unknown_job" });
    return describeJob(row);
  });

  /**
   * Stream a finished report.
   *
   * Proxied through the API rather than handed out as a presigned URL.
   * `getSignedUrl` is deprecated in `lib/storage.ts` because it signs against
   * the internal storage host, which a browser cannot reach; server-side
   * proxying is the established pattern in this codebase.
   */
  app.get("/jobs/:id/download", read, async (req, reply) => {
    const user = req.user as unknown as AuthContext;
    const { id } = req.params as { id: string };

    // Tenant-filtered in the query, not checked after: a report id is a cuid and
    // guessable enough that the difference matters.
    const workspace = workspaceFrom(req.query);
    await requireCatalogueAccess(user, workspace);
    const row = await prisma.report.findFirst({ where: { id, tenantId: user.tenantId, ...(workspace === "warehouse" && !isTenantAdmin(user) ? { generatedBy: user.sub } : {}) } });
    if (!row) return reply.code(404).send({ error: "unknown_job" });
    if (!definitionMatchesWorkspace(getReport(row.type), workspace)) return reply.code(404).send({ error: "unknown_job" });

    if (!(await planFilter(user))({ id: row.type })) return reply.code(403).send(NOT_IN_PLAN);

    const reason = failureReason(row);
    if (reason) return reply.code(409).send({ error: "report_failed", message: reason });

    const key = storageKeyOf(row);
    if (!key) return reply.code(409).send({ error: "not_ready", status: row.status });

    const format = formatOfKey(key);
    const definition = getReport(row.type);
    const filename = definition
      ? reportFilename(definition.name, { from: row.from, to: row.to }, format)
      : `${row.type}.${format}`;

    const object = await getObjectStream(key);
    setDownloadHeaders(reply, filename, format);
    if (object.contentLength) reply.header("Content-Length", object.contentLength);
    reply.header("Content-Type", object.contentType ?? contentTypeFor(format));

    void enqueueAudit({
      tenantId: user.tenantId,
      userId: user.sub,
      action: "download",
      entityType: "report",
      entityId: row.type,
      diff: { via: "job", reportId: row.id, format },
      ip: req.ip,
    });

    return reply.send(object.body);
  });

  /** Recent downloads, for the "Recent" section of the catalogue UI. */
  app.get("/audit", read, async (req) => {
    const user = req.user as unknown as AuthContext;
    const workspace = workspaceFrom(req.query);
    await requireCatalogueAccess(user, workspace);
    const reportTypes = allReports().filter(d => definitionMatchesWorkspace(d, workspace)).map(d => d.id);
    const logs = await prisma.auditLog.findMany({
      where: { tenantId: user.tenantId, entityType: "report", action: "download", entityId: { in: reportTypes }, ...(workspace === "warehouse" && !isTenantAdmin(user) ? { userId: user.sub } : {}) },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { user: { select: { name: true } } },
    });

    return logs.map((l) => {
      const id = l.entityId ?? "unknown";
      return {
        id: l.id,
        reportId: id,
        // Resolved from the registry so the log shows the report's real name
        // rather than a wire id, and keeps working when a name changes.
        name: getReport(id)?.name ?? id,
        by: l.user?.name ?? "—",
        createdAt: l.createdAt.toISOString(),
        meta: l.diff as Record<string, unknown> | null,
      };
    });
  });
};

/**
 * Validate, run, render and stream — the whole of a report request.
 *
 * Shared by `/run` and the legacy `/download` so the two cannot drift in what
 * they enforce.
 */
async function generate(
  req: FastifyRequest,
  reply: FastifyReply,
  rawQuery: unknown,
): Promise<unknown> {
  const parsed = ReportQuery.safeParse(rawQuery);
  if (!parsed.success) {
    return reply.code(400).send({ error: parsed.error.flatten() });
  }

  const definition = getReport(parsed.data.id);
  if (!definition) {
    return reply.code(404).send({ error: "unknown_report", id: parsed.data.id });
  }

  const format = parsed.data.format ?? definition.defaultFormat;
  if (!definition.formats.includes(format)) {
    return reply.code(400).send({
      error: "unsupported_format",
      message: `"${definition.name}" is not available as ${format}.`,
      available: definition.formats,
    });
  }

  const user = req.user as unknown as AuthContext;
  const workspace = parsed.data.workspace ?? "standard";
  await requireCatalogueAccess(user, workspace);
  const filters = filtersFrom(parsed.data);

  let rows;
  try {
    rows = await runReport(user, definition, filters, workspace);
  } catch (err) {
    if (err instanceof ReportAccessError) {
      return reply.code(403).send({ error: "forbidden", message: err.message });
    }
    throw err;
  }

  const [tenant, actor] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: user.tenantId }, select: { name: true } }),
    prisma.user.findUnique({ where: { id: user.sub }, select: { name: true } }),
  ]);

  const meta = {
    generatedBy: actor?.name ?? "—",
    generatedAt: new Date(),
    filters,
    tenantName: tenant?.name,
  };

  void enqueueAudit({
    tenantId: user.tenantId,
    userId: user.sub,
    action: "download",
    entityType: "report",
    entityId: definition.id,
    diff: { format, rows: rows.length, filters: describeFilters(parsed.data) },
    ip: req.ip,
  });

  setDownloadHeaders(reply, reportFilename(definition.name, filters, format), format);

  if (format === "pdf") {
    return reply.send(await renderPdf(definition, rows, meta));
  }
  const workbook = renderWorkbook(definition, rows, meta);
  return reply.send(Buffer.from(await workbook.xlsx.writeBuffer()));
}

function setDownloadHeaders(reply: FastifyReply, filename: string, format: string): void {
  reply
    .header("Content-Disposition", `attachment; filename="${filename}"`)
    .header("Content-Type", MIME[format] ?? "application/octet-stream")
    .header("Cache-Control", "no-store");
}

/** The filters actually applied, for the audit trail. */
function describeFilters(query: Record<string, unknown>): Record<string, unknown> {
  const keep = ["month", "fy", "from", "to", "repIds", "territoryIds", "productIds", "batchIds", "movementTypes", "locationTypes", "status", "exceptionState"];
  const out: Record<string, unknown> = {};
  for (const key of keep) {
    const value = query[key];
    if (value !== undefined && value !== null) out[key] = value;
  }
  return out;
}

function workspaceFrom(raw: unknown): "standard" | "warehouse" {
  return z.object({ workspace: z.enum(["standard", "warehouse"]).optional() }).safeParse(raw).data?.workspace ?? "standard";
}

function definitionMatchesWorkspace(definition: ReturnType<typeof getReport>, workspace: "standard" | "warehouse") {
  if (!definition) return false;
  const available = definition.workspace ?? "standard";
  return workspace === "warehouse" ? ["warehouse", "both"].includes(available) : ["standard", "both"].includes(available);
}

const NOT_IN_PLAN = {
  error: "FEATURE_NOT_ENABLED",
  code: "FEATURE_NOT_ENABLED",
  message: "This report is not included in your plan. Please contact your administrator.",
};

/** Keeps only the reports whose data belongs to a feature the tenant has. */
async function planFilter(user: AuthContext): Promise<(report: { id: string }) => boolean> {
  const entitlements = await getTenantEntitlements(user.tenantId);
  return (report) => !entitlements || reportInPlan(report.id, entitlements.blockedModules);
}

async function requireCatalogueAccess(user: AuthContext, workspace: "standard" | "warehouse") {
  const module = workspace === "warehouse" ? "warehouse_reports" : "reports";
  if (!accessAtLeast(await permissionForUser(user, module), "read")) throw Object.assign(new Error(`${workspace === "warehouse" ? "Warehouse Reports" : "Reports"} access is required.`), { statusCode: 403 });
}

/** The shape the clients poll. */
function describeJob(row: {
  id: string;
  type: string;
  status: string;
  from: Date;
  to: Date;
  rowCount: number | null;
  filePath: string | null;
  createdAt: Date;
}) {
  return {
    id: row.id,
    reportId: row.type,
    // Resolved from the registry so a job list shows real names, and keeps
    // working when a report is renamed.
    name: getReport(row.type)?.name ?? row.type,
    status: row.status,
    from: row.from.toISOString(),
    to: row.to.toISOString(),
    rowCount: row.rowCount,
    // Never the raw `filePath`: it is a storage key, and on a failed row it
    // holds the error message instead.
    ready: storageKeyOf(row) !== null,
    error: failureReason(row),
    createdAt: row.createdAt.toISOString(),
  };
}
