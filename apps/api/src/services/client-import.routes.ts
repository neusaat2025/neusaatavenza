/**
 * `GET /{type}/bulk/template`, `POST /{type}/bulk/validate`, `POST /{type}/bulk/commit`
 * for doctors, chemists, stockists and farms. See `client-import.service.ts`.
 *
 * Admin-only (`full` on the module), so every imported row publishes directly
 * rather than queueing hundreds of change requests for a manager.
 */
import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { writableTerritoryIds } from "../lib/access-control.js";
import { CLIENT_MODULES, writeClient, type ClientAdapter } from "./client-changes.service.js";
import {
  checkImport, clientImportTemplate, MAX_IMPORT_ROWS, TEMPLATE_SIGNATURE, territoryChoices,
} from "./client-import.service.js";
import {
  PLACEMENT_IMPORT_SIGNATURE,
  checkClientPlacementImport,
  clientPlacementTemplate,
  commitClientPlacementImport,
} from "./client-placement-import.service.js";

const Rows = z.array(z.object({
  row: z.number().int().min(2),
  values: z.record(z.string(), z.string().max(500)),
})).min(1, "The file has no data rows.").max(MAX_IMPORT_ROWS, `Upload at most ${MAX_IMPORT_ROWS} rows per file.`);

const hashRows = (rows: unknown) => createHash("sha256").update(JSON.stringify(rows)).digest("hex");
const FILE_NAME: Record<string, string> = { doctor: "doctors", chemist: "chemists", stockist: "stockists", farm: "farms" };

export function registerClientImport(app: FastifyInstance, a: ClientAdapter) {
  const preHandler = app.requirePermission(CLIENT_MODULES[a.type], "full");
  const purpose = (hash: string) => `client_import:${a.type}:${hash}`;
  const placementPurpose = (hash: string) => `client_placement_import:${a.type}:${hash}`;

  app.get("/bulk/placement/template", { preHandler }, async (req, reply) => {
    const allowed = await writableTerritoryIds(req.user);
    const clients = await (prisma as any)[a.type].findMany({
      where: {
        tenantId: req.user.tenantId,
        ...(allowed === null ? {} : { territoryId: { in: allowed } }),
      },
      select: {
        code: true,
        name: true,
        territoryRef: { select: { name: true } },
        orgUnit: { select: { id: true, name: true, type: true, parent: { select: { id: true, name: true, type: true } } } },
      },
      orderBy: { name: "asc" },
    });
    const buffer = await clientPlacementTemplate(a.type, clients);
    return reply
      .header("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .header("content-disposition", `attachment; filename="${FILE_NAME[a.type]}-placement-update.xlsx"`)
      .header("x-template-signature", PLACEMENT_IMPORT_SIGNATURE(a.type))
      .send(buffer);
  });

  app.post("/bulk/placement/validate", { preHandler }, async (req, reply) => {
    const parsed = Rows.safeParse((req.body as { rows?: unknown })?.rows);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_rows", message: parsed.error.issues[0]?.message ?? "Invalid rows." });
    const allowed = await writableTerritoryIds(req.user);
    const checked = await checkClientPlacementImport(prisma as never, req.user.tenantId, a.type, parsed.data, allowed);
    const token = checked.summary.ready > 0
      ? app.jwt.sign({
        sub: req.user.sub,
        tenantId: req.user.tenantId,
        role: req.user.role,
        typ: placementPurpose(hashRows(parsed.data)),
      }, { expiresIn: "15m" })
      : null;
    return { summary: checked.summary, rows: checked.rows, token };
  });

  app.post("/bulk/placement/commit", { preHandler }, async (req, reply) => {
    const body = req.body as { rows?: unknown; token?: unknown };
    const parsed = Rows.safeParse(body.rows);
    if (!parsed.success || typeof body.token !== "string") {
      return reply.code(400).send({ error: "invalid_rows", message: "Validate the file again before importing." });
    }
    const hash = hashRows(parsed.data);
    let claim: { sub?: string; tenantId?: string; typ?: string };
    try { claim = app.jwt.verify(body.token); }
    catch { return reply.code(400).send({ error: "import_token_expired", message: "The preview expired. Upload the file again." }); }
    if (claim.sub !== req.user.sub || claim.tenantId !== req.user.tenantId || claim.typ !== placementPurpose(hash)) {
      return reply.code(400).send({ error: "import_token_mismatch", message: "The file changed after the preview. Upload it again." });
    }
    const allowed = await writableTerritoryIds(req.user);
    const checked = await checkClientPlacementImport(prisma as never, req.user.tenantId, a.type, parsed.data, allowed);
    const created: Array<{ row: number; code: string | null; name: string }> = [];
    const failed: Array<{ row: number; name: string; message: string }> = [];
    for (const result of checked.rows) {
      if (result.status !== "ready") continue;
      const input = checked.inputs.get(result.row);
      if (!input) continue;
      try {
        await prisma.$transaction(
          (tx) => commitClientPlacementImport(tx, req.user.tenantId, a.type, input),
          { isolationLevel: "Serializable" },
        );
        created.push({ row: result.row, code: null, name: result.name });
      } catch (error) {
        failed.push({ row: result.row, name: result.name, message: (error as Error).message });
      }
    }
    return {
      created,
      failed,
      skipped: checked.rows.filter((row) => row.status !== "ready"),
      summary: { created: created.length, failed: failed.length, skipped: checked.rows.length - checked.summary.ready },
    };
  });

  app.get("/bulk/template", { preHandler }, async (req, reply) => {
    const territories = await territoryChoices(prisma as never, req.user.tenantId);
    const buffer = await clientImportTemplate(a.type, territories);
    return reply
      .header("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .header("content-disposition", `attachment; filename="${FILE_NAME[a.type]}-upload-template.xlsx"`)
      .header("x-template-signature", TEMPLATE_SIGNATURE(a.type))
      .send(buffer);
  });

  app.post("/bulk/validate", { preHandler }, async (req, reply) => {
    const parsed = Rows.safeParse((req.body as { rows?: unknown })?.rows);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_rows", message: parsed.error.issues[0]?.message ?? "Invalid rows." });
    const checked = await checkImport(prisma as never, req.user.tenantId, a, parsed.data);
    const token = checked.summary.ready > 0
      ? app.jwt.sign({ sub: req.user.sub, tenantId: req.user.tenantId, role: req.user.role, typ: purpose(hashRows(parsed.data)) }, { expiresIn: "15m" })
      : null;
    return { summary: checked.summary, rows: checked.rows, token };
  });

  app.post("/bulk/commit", { preHandler }, async (req, reply) => {
    const body = req.body as { rows?: unknown; token?: unknown };
    const parsed = Rows.safeParse(body?.rows);
    if (!parsed.success || typeof body?.token !== "string") {
      return reply.code(400).send({ error: "invalid_rows", message: "Validate the file again before importing." });
    }
    const hash = hashRows(parsed.data);
    let claim: { sub?: string; tenantId?: string; typ?: string };
    try { claim = app.jwt.verify(body.token); }
    catch { return reply.code(400).send({ error: "import_token_expired", message: "The preview expired. Upload the file again." }); }
    if (claim.sub !== req.user.sub || claim.tenantId !== req.user.tenantId || claim.typ !== purpose(hash)) {
      return reply.code(400).send({ error: "import_token_mismatch", message: "The file changed after the preview. Upload it again." });
    }

    // Re-checked, not trusted: a duplicate may have been added since the preview.
    const checked = await checkImport(prisma as never, req.user.tenantId, a, parsed.data);
    const created: Array<{ row: number; code: string | null; name: string }> = [];
    const failed: Array<{ row: number; name: string; message: string }> = [];
    for (const result of checked.rows) {
      if (result.status !== "ready") continue;
      try {
        const written = await writeClient(req, a, checked.inputs.get(result.row), undefined, result.row,
          `import:${a.type}:${hash.slice(0, 32)}:${result.row}`);
        const row = written.response as { code?: string | null; name?: string };
        created.push({ row: result.row, code: row.code ?? null, name: row.name ?? result.name });
      } catch (error) {
        failed.push({ row: result.row, name: result.name, message: (error as Error).message });
      }
    }
    return {
      created,
      failed,
      skipped: checked.rows.filter((r) => r.status !== "ready"),
      summary: { created: created.length, failed: failed.length, skipped: checked.rows.length - checked.summary.ready },
    };
  });
}
