import { createHash } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { enqueueAudit } from "../queues.js";
import { accessAtLeast, permissionFor } from "./rbac.js";
import { downloadTargetTemplate, importTargetTemplate } from "../services/sales-target-import.service.js";
import { TARGET_UPLOAD_LIMIT, TargetUploadError } from "../services/sales-target-workbook.js";
import {
  TARGET_KINDS, TargetSaveError, buildDetailBoard, saveProductTargets, saveTerritoryTotals,
  MAX_TARGET_AMOUNT, MAX_TARGET_UNITS, type TargetKind,
} from "../services/sales-target-detail.service.js";
import {
  MAX_TARGET_ROWS, checkTargetRows, commitTargetRows, targetTemplate,
} from "../services/sales-target-bulk.service.js";
import {
  buildTargetBoard,
  readTargetSettings,
  saveTargets,
  targetSettings,
} from "../services/sales-target.service.js";
import {
  TARGET_PERIOD_TYPES,
  availablePeriods,
  type TargetPeriodType,
} from "../services/target-period.js";

/**
 * Per-rep sales targets, and how they are doing against them.
 *
 * One read endpoint serves both the entry grid and the progress dashboard, on
 * purpose: they show the same numbers, and two endpoints would eventually
 * disagree about a total. The grid is the board with inputs; the dashboard is the
 * board with bars.
 *
 * Writes need `full` on the `targets` module — which resolves to admin and super
 * admin out of the box, and to anyone else a tenant grants it. Reading needs
 * `read`, so a rep can see their own progress without being able to move the
 * goalposts.
 */
export const salesTargetRoutes: FastifyPluginAsync = async (app) => {
  /** Whether this caller may set numbers. */
  async function canWrite(user: { tenantId: string; role: string }): Promise<boolean> {
    return accessAtLeast(await permissionFor(user.tenantId, user.role, "targets"), "full");
  }

  const PeriodQuery = z.object({
    periodType: z.enum(TARGET_PERIOD_TYPES as unknown as [string, ...string[]]).optional(),
    periodKey: z.string().max(20).optional(),
  });

  const TemplateQuery = z.object({ periodType: z.enum(["monthly", "quarterly", "yearly"]), periodKey: z.string().min(4).max(20) });

  app.get("/template", { preHandler: app.authenticate }, async (req, reply) => {
    const selection = TemplateQuery.safeParse(req.query);
    if (!selection.success) return reply.code(400).send({ error: "Select a valid Sales Targets period before downloading." });
    try {
      const file = await downloadTargetTemplate(req.user, selection.data);
      return reply.header("Cache-Control", "no-store")
        .header("Content-Disposition", `attachment; filename="avenza-sales-targets-${selection.data.periodKey}.xlsx"`)
        .type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").send(file);
    } catch (error) {
      if (error instanceof TargetUploadError) return reply.code(error.statusCode).send({ error: error.message, summary: error.summary });
      throw error;
    }
  });

  app.post("/bulk-upload", { preHandler: app.authenticate, config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const selection = TemplateQuery.safeParse(req.query);
    if (!selection.success) return reply.code(400).send({ error: "Select a valid Sales Targets period before uploading." });
    if (!(await canWrite(req.user))) return reply.code(403).send({ error: "Bulk upload requires Full access to Sales Targets." });
    try {
      if (!req.isMultipart()) throw new TargetUploadError("Choose one .xlsx file downloaded from Sales Targets.");
      let buffer: Buffer | undefined;
      for await (const part of req.parts({ limits: { files: 1, fields: 0, parts: 1, fileSize: TARGET_UPLOAD_LIMIT } })) {
        if (part.type !== "file" || part.fieldname !== "file" || !/\.xlsx$/i.test(part.filename)) throw new TargetUploadError("Only the .xlsx template downloaded from Sales Targets is accepted. CSV, XLS and files from other menus are not supported.");
        buffer = await part.toBuffer();
        if (part.file.truncated) throw new TargetUploadError("File exceeds the 5 MB upload limit.");
      }
      if (!buffer) throw new TargetUploadError("Choose a Sales Targets Excel template to upload.");
      const summary = await importTargetTemplate(req.user, selection.data, buffer);
      void enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "sales_target.bulk_import", entityType: "sales_target", entityId: `${selection.data.periodType}:${selection.data.periodKey}`, diff: { imported: summary.imported }, ip: req.ip }).catch((error) => req.log.error({ err: error }, "Sales target import audit delivery failed"));
      return { summary };
    } catch (error) {
      if (error instanceof TargetUploadError) return reply.code(error.statusCode).send({ error: error.message, summary: error.summary });
      if (String((error as { code?: string }).code).startsWith("FST_")) return reply.code(400).send({ error: "Upload exactly one .xlsx file, no larger than 5 MB. No targets were imported." });
      throw error;
    }
  });

  /**
   * The board: territories, the managers inside them, and their reps — each with
   * a target, what they have sold, and the totals rolled up.
   */
  app.get("/board", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = PeriodQuery.safeParse(req.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (!accessAtLeast(await permissionFor(req.user.tenantId, req.user.role, "targets"), "read")) {
      return reply.code(403).send({ error: "Forbidden" });
    }

    return buildTargetBoard({
      tenantId: req.user.tenantId,
      user: req.user,
      periodType: parsed.data.periodType as TargetPeriodType | undefined,
      periodKey: parsed.data.periodKey,
      editable: await canWrite(req.user),
    });
  });

  /**
   * The cadence this tenant plans on, and the periods that can be picked.
   *
   * Served rather than derived on the client so both apps agree about what a
   * quarter is — the fiscal year starts in April here, and a client computing its
   * own quarters would put January in the wrong one.
   */
  app.get("/periods", { preHandler: app.authenticate }, async (req) => {
    const settings = await targetSettings(req.user.tenantId);
    const requested = (req.query as { periodType?: string }).periodType;
    const type = TARGET_PERIOD_TYPES.includes(requested as TargetPeriodType)
      ? (requested as TargetPeriodType)
      : settings.periodType;

    return {
      settings,
      periodType: type,
      periods: availablePeriods(type, new Date(), settings.fiscalStartMonth)
        .map((p) => ({ key: p.key, label: p.label, start: p.start, end: p.end })),
    };
  });

  /**
   * Save a screenful of numbers.
   *
   * The whole grid in one call — a planning session is one act, and half a
   * territory committed because the connection dropped is worse than nothing
   * committed at all.
   */
  app.put("/", { preHandler: app.authenticate }, async (req, reply) => {
    const Body = z.object({
      periodType: z.enum(TARGET_PERIOD_TYPES as unknown as [string, ...string[]]),
      periodKey: z.string().min(4).max(20),
      entries: z
        .array(
          z.object({
            repId: z.string().min(1),
            // Zero is a real figure — a rep on leave for the quarter is asked for
            // nothing, which is different from having no target recorded.
            // The ceiling is a typo guard: ₹100 crore for one rep in one period
            // is a slipped decimal point, not a plan.
            amount: z.number().min(0).max(1_000_000_000),
          }),
        )
        .min(1)
        .max(500),
    });
    const parsed = Body.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (!(await canWrite(req.user))) {
      return reply.code(403).send({
        error: "Forbidden",
        message: "Setting sales targets needs full access to the Sales Targets module.",
      });
    }

    try {
      const result = await saveTargets({
        tenantId: req.user.tenantId,
        setById: req.user.sub,
        user: req.user,
        periodType: parsed.data.periodType as TargetPeriodType,
        periodKey: parsed.data.periodKey,
        entries: parsed.data.entries,
      });

      void enqueueAudit({
        tenantId: req.user.tenantId,
        userId: req.user.sub,
        action: "sales_target.set",
        entityType: "sales_target",
        entityId: `${parsed.data.periodType}:${parsed.data.periodKey}`,
        // Counts, not the figures: a target is somebody's appraisal, and the
        // audit trail is read by more people than the board is.
        diff: { saved: result.saved, skipped: result.skipped },
        ip: req.ip,
      });

      return {
        saved: result.saved,
        // Reported rather than swallowed: a grid that saved 18 of 20 rows must
        // say so, or two reps silently keep last period's number.
        skipped: result.skipped,
        // Of those skipped, how many are totals made of product targets.
        lockedByProducts: result.lockedByProducts,
        period: { key: result.period.key, label: result.period.label },
      };
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 400) return reply.code(400).send({ error: (error as Error).message });
      throw error;
    }
  });

  /* ── Product-wise and territory targets ─────────────────────────────────── */

  const Kind = z.enum(TARGET_KINDS as unknown as [TargetKind, ...TargetKind[]]);
  const PeriodType = z.enum(TARGET_PERIOD_TYPES as unknown as [string, ...string[]]);
  const sendSaveError = (error: unknown, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
    if (error instanceof TargetSaveError) return reply.code(error.statusCode).send({ error: error.message });
    throw error;
  };

  /**
   * Owners (reps or territories) of one kind, each with target and achieved;
   * with `ownerId`, also that owner's product lines — the product grid and the
   * drill-through from Progress both read this.
   */
  app.get("/detail", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = PeriodQuery.extend({ kind: Kind, ownerId: z.string().max(40).optional() }).safeParse(req.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (!accessAtLeast(await permissionFor(req.user.tenantId, req.user.role, "targets"), "read")) {
      return reply.code(403).send({ error: "Forbidden" });
    }
    try {
      return await buildDetailBoard({
        actor: req.user,
        kind: parsed.data.kind,
        periodType: parsed.data.periodType as TargetPeriodType | undefined,
        periodKey: parsed.data.periodKey,
        ownerId: parsed.data.ownerId,
        editable: await canWrite(req.user),
      });
    } catch (error) { return sendSaveError(error, reply); }
  });

  /** One owner's whole product set for a period. Their total becomes the sum. */
  app.put("/products", { preHandler: app.authenticate }, async (req, reply) => {
    const Body = z.object({
      ownerType: z.enum(["rep", "territory"]),
      ownerId: z.string().min(1).max(40),
      periodType: PeriodType,
      periodKey: z.string().min(4).max(20),
      lines: z.array(z.object({
        productId: z.string().min(1).max(40),
        quantity: z.number().int().min(0).max(MAX_TARGET_UNITS).nullable().optional(),
        unitVersion: z.number().int().nonnegative().optional(),
        amount: z.number().min(0).max(MAX_TARGET_AMOUNT).nullable().optional(),
      })).max(2000),
    });
    const parsed = Body.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (!(await canWrite(req.user))) return reply.code(403).send({ error: "Setting sales targets needs full access to the Sales Targets module." });
    try {
      const result = await saveProductTargets({ actor: req.user, ...parsed.data, periodType: parsed.data.periodType as TargetPeriodType });
      void enqueueAudit({
        tenantId: req.user.tenantId, userId: req.user.sub, action: "sales_target.products_set", entityType: "sales_target",
        entityId: `${parsed.data.ownerType}:${parsed.data.ownerId}:${parsed.data.periodKey}`, diff: { products: result.saved }, ip: req.ip,
      });
      return result;
    } catch (error) { return sendSaveError(error, reply); }
  });

  /** Territory totals typed in the grid. */
  app.put("/territories", { preHandler: app.authenticate }, async (req, reply) => {
    const Body = z.object({
      periodType: PeriodType,
      periodKey: z.string().min(4).max(20),
      entries: z.array(z.object({ territoryId: z.string().min(1).max(40), amount: z.number().min(0).max(MAX_TARGET_AMOUNT) })).min(1).max(2000),
    });
    const parsed = Body.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (!(await canWrite(req.user))) return reply.code(403).send({ error: "Setting sales targets needs full access to the Sales Targets module." });
    try {
      const result = await saveTerritoryTotals({ actor: req.user, ...parsed.data, periodType: parsed.data.periodType as TargetPeriodType });
      void enqueueAudit({
        tenantId: req.user.tenantId, userId: req.user.sub, action: "sales_target.territory_set", entityType: "sales_target",
        entityId: `territory:${parsed.data.periodKey}`, diff: { saved: result.saved, skipped: result.skipped }, ip: req.ip,
      });
      return result;
    } catch (error) { return sendSaveError(error, reply); }
  });

  /* ── Bulk upload, every kind, many periods per file ─────────────────────── */

  const BulkRows = z.array(z.object({
    row: z.number().int().min(2),
    values: z.record(z.string(), z.string().max(500)),
  })).min(1, "The file has no data rows.").max(MAX_TARGET_ROWS, `Upload at most ${MAX_TARGET_ROWS} rows per file.`);
  const hashRows = (kind: string, rows: unknown) => createHash("sha256").update(kind).update(JSON.stringify(rows)).digest("hex");
  const importPurpose = (hash: string) => `sales_target_import:${hash}`;

  app.get("/bulk/template", { preHandler: app.authenticate }, async (req, reply) => {
    const kind = Kind.safeParse((req.query as { kind?: string })?.kind);
    if (!kind.success) return reply.code(400).send({ error: "Choose a target kind." });
    if (!(await canWrite(req.user))) return reply.code(403).send({ error: "Bulk upload requires Full access to Sales Targets." });
    return reply
      .header("Cache-Control", "no-store")
      .header("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .header("content-disposition", `attachment; filename="sales-targets-${kind.data.replace("_", "-")}-template.xlsx"`)
      .send(await targetTemplate(req.user, kind.data));
  });

  app.post("/bulk/validate", { preHandler: app.authenticate, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = req.body as { kind?: unknown; rows?: unknown };
    const kind = Kind.safeParse(body?.kind);
    const rows = BulkRows.safeParse(body?.rows);
    if (!kind.success || !rows.success) {
      return reply.code(400).send({ error: "invalid_rows", message: rows.success ? "Choose a target kind." : rows.error.issues[0]?.message ?? "Invalid rows." });
    }
    if (!(await canWrite(req.user))) return reply.code(403).send({ error: "Bulk upload requires Full access to Sales Targets." });
    const checked = await checkTargetRows(req.user, kind.data, rows.data);
    const token = checked.summary.ready > 0
      ? app.jwt.sign({ sub: req.user.sub, tenantId: req.user.tenantId, role: req.user.role, typ: importPurpose(hashRows(kind.data, rows.data)) }, { expiresIn: "15m" })
      : null;
    return { summary: checked.summary, rows: checked.rows, token };
  });

  app.post("/bulk/commit", { preHandler: app.authenticate, config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = req.body as { kind?: unknown; rows?: unknown; token?: unknown };
    const kind = Kind.safeParse(body?.kind);
    const rows = BulkRows.safeParse(body?.rows);
    if (!kind.success || !rows.success || typeof body?.token !== "string") {
      return reply.code(400).send({ error: "invalid_rows", message: "Check the file again before importing." });
    }
    if (!(await canWrite(req.user))) return reply.code(403).send({ error: "Bulk upload requires Full access to Sales Targets." });
    let claim: { sub?: string; tenantId?: string; typ?: string };
    try { claim = app.jwt.verify(body.token); }
    catch { return reply.code(400).send({ error: "import_token_expired", message: "The preview expired. Upload the file again." }); }
    const hash = hashRows(kind.data, rows.data);
    if (claim.sub !== req.user.sub || claim.tenantId !== req.user.tenantId || claim.typ !== importPurpose(hash)) {
      return reply.code(400).send({ error: "import_token_mismatch", message: "The file changed after the preview. Upload it again." });
    }
    // Re-checked: targets, scope or products may have changed since the preview.
    const checked = await checkTargetRows(req.user, kind.data, rows.data);
    const result = await commitTargetRows(req.user, kind.data, checked);
    if (result.created.length) {
      void enqueueAudit({
        tenantId: req.user.tenantId, userId: req.user.sub, action: "sales_target.bulk_import", entityType: "sales_target",
        entityId: `${kind.data}:${hash.slice(0, 24)}`, diff: { saved: result.created.length, failed: result.failed.length }, ip: req.ip,
      });
    }
    return result;
  });

  /**
   * The cadence itself. Admin-level, like the rest of the tenant's planning
   * configuration — changing it changes what every future target means.
   */
  app.put("/settings", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req, reply) => {
    const Body = z.object({
      periodType: z.enum(TARGET_PERIOD_TYPES as unknown as [string, ...string[]]),
      fiscalStartMonth: z.number().int().min(1).max(12).optional(),
    });
    const parsed = Body.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

    const tenant = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: { settings: true },
    });
    const settings =
      tenant?.settings && typeof tenant.settings === "object" && !Array.isArray(tenant.settings)
        ? (tenant.settings as Record<string, unknown>)
        : {};
    const current =
      settings.salesTargets && typeof settings.salesTargets === "object" && !Array.isArray(settings.salesTargets)
        ? (settings.salesTargets as Record<string, unknown>)
        : {};

    const updated = await prisma.tenant.update({
      where: { id: req.user.tenantId },
      data: {
        settings: {
          ...settings,
          salesTargets: {
            ...current,
            periodType: parsed.data.periodType,
            ...(parsed.data.fiscalStartMonth ? { fiscalStartMonth: parsed.data.fiscalStartMonth } : {}),
          },
        },
      },
      select: { settings: true },
    });

    void enqueueAudit({
      tenantId: req.user.tenantId,
      userId: req.user.sub,
      action: "sales_target.settings",
      entityType: "tenant_settings",
      entityId: req.user.tenantId,
      diff: { periodType: parsed.data.periodType },
      ip: req.ip,
    });

    // Existing targets keep the period they were set for — `periodType` lives on
    // each row — so switching cadence adds a new plane rather than reinterpreting
    // the numbers already agreed.
    return { settings: readTargetSettings(updated.settings) };
  });
};
