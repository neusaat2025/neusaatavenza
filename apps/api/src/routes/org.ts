import type { FastifyPluginAsync } from "fastify";
import { createHash } from "node:crypto";
import { z } from "zod";
import { prisma } from "../db.js";
import { enqueueAudit } from "../queues.js";
import { writableTerritoryIds } from "../lib/access-control.js";
import {
  PARENT_LEVEL,
  buildOrgTree,
  suggestArea,
  type OrgUnitKind,
} from "../services/org-mapping.js";
import {
  ORG_IMPORT_SIGNATURE,
  checkOrgImport,
  commitOrgImportRow,
  orgImportTemplate,
} from "../services/org-import.service.js";

const OrgImportRows = z.array(z.object({
  row: z.number().int().min(2),
  values: z.record(z.string(), z.string().max(500)),
})).min(1, "The file has no data rows.").max(1_000, "Upload at most 1,000 rows per file.");

const hashImportRows = (rows: unknown) => createHash("sha256").update(JSON.stringify(rows)).digest("hex");

const UnitBody = z.object({
  name: z.string().min(1).max(120),
  type: z.enum(["zone", "area", "hq"]),
  parentId: z.string().nullish(),
  headUserId: z.string().nullish(),
});

/** Collect a unit and all descendant unit ids (subtree) from a flat list. */
function subtreeIds(all: Array<{ id: string; parentId: string | null }>, rootId: string): string[] {
  const byParent = new Map<string | null, string[]>();
  for (const u of all) {
    const arr = byParent.get(u.parentId) ?? [];
    arr.push(u.id);
    byParent.set(u.parentId, arr);
  }
  const out: string[] = [];
  const visited = new Set<string>();
  const stack = [rootId];
  while (stack.length && visited.size <= 10_000) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    out.push(id);
    for (const child of byParent.get(id) ?? []) stack.push(child);
  }
  return out;
}

/**
 * Whether a unit of `type` may sit under `parentId`, and why not if it may not.
 *
 * The rule -- hq → zone(Route) → area -- is encoded in the web page and again
 * in the mobile screen, and nowhere on the server, so a direct API call could
 * bend the tree into a shape neither client can render and every consumer of
 * `parentId` would then walk. Checking it here makes the shape a property of the
 * data rather than of whichever client last wrote it.
 */
async function levelError(
  tenantId: string,
  type: OrgUnitKind,
  parentId: string | null,
): Promise<string | null> {
  const required = PARENT_LEVEL[type];
  if (required === null) {
    return parentId === null ? null : "A Headquarter sits at the top and has no parent.";
  }
  if (parentId === null) return `A ${type} must sit under a ${required}.`;
  const parent = await prisma.orgUnit.findFirst({
    where: { id: parentId, tenantId },
    select: { type: true },
  });
  if (!parent) return "Parent unit not found.";
  return parent.type === required ? null : `A ${type} must sit under a ${required}, not a ${parent.type}.`;
}

export const orgRoutes: FastifyPluginAsync = async (app) => {
  const orgImportPurpose = (hash: string) => `org_import:${hash}`;

  app.get("/bulk/template", { preHandler: app.requirePermission("org", "full") }, async (req, reply) => {
    const headquarters = await prisma.territory.findMany({
      where: { tenantId: req.user.tenantId, isActive: true },
      select: { name: true },
      orderBy: { name: "asc" },
    });
    const buffer = await orgImportTemplate(headquarters);
    return reply
      .header("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .header("content-disposition", 'attachment; filename="routes-and-areas-upload-template.xlsx"')
      .header("x-template-signature", ORG_IMPORT_SIGNATURE)
      .send(buffer);
  });

  app.post("/bulk/validate", { preHandler: app.requirePermission("org", "full") }, async (req, reply) => {
    const parsed = OrgImportRows.safeParse((req.body as { rows?: unknown })?.rows);
    if (!parsed.success) {
      return reply.code(400).send({
        error: "invalid_rows",
        message: parsed.error.issues[0]?.message ?? "Invalid rows.",
      });
    }
    const checked = await checkOrgImport(prisma as never, req.user.tenantId, parsed.data);
    const token = checked.summary.ready > 0
      ? app.jwt.sign({
        sub: req.user.sub,
        tenantId: req.user.tenantId,
        role: req.user.role,
        typ: orgImportPurpose(hashImportRows(parsed.data)),
      }, { expiresIn: "15m" })
      : null;
    return { summary: checked.summary, rows: checked.rows, token };
  });

  app.post("/bulk/commit", { preHandler: app.requirePermission("org", "full") }, async (req, reply) => {
    const body = req.body as { rows?: unknown; token?: unknown };
    const parsed = OrgImportRows.safeParse(body.rows);
    if (!parsed.success || typeof body.token !== "string") {
      return reply.code(400).send({ error: "invalid_rows", message: "Validate the file again before importing." });
    }
    const hash = hashImportRows(parsed.data);
    let claim: { sub?: string; tenantId?: string; typ?: string };
    try { claim = app.jwt.verify(body.token); }
    catch {
      return reply.code(400).send({ error: "import_token_expired", message: "The preview expired. Upload the file again." });
    }
    if (
      claim.sub !== req.user.sub ||
      claim.tenantId !== req.user.tenantId ||
      claim.typ !== orgImportPurpose(hash)
    ) {
      return reply.code(400).send({ error: "import_token_mismatch", message: "The file changed after the preview. Upload it again." });
    }

    const checked = await checkOrgImport(prisma as never, req.user.tenantId, parsed.data);
    if (checked.summary.errors > 0) {
      return reply.code(409).send({
        error: "import_data_changed",
        message: "The organisation data changed after preview. Validate the file again.",
        rows: checked.rows,
      });
    }
    const created: Array<{ row: number; routeId: string; areaId: string | null }> = [];
    const failed: Array<{ row: number; message: string }> = [];
    for (const result of checked.rows) {
      if (result.status !== "ready") continue;
      const input = checked.inputs.get(result.row);
      if (!input) continue;
      try {
        const unit = await prisma.$transaction(
          (tx) => commitOrgImportRow(tx, req.user.tenantId, input),
          { isolationLevel: "Serializable" },
        );
        created.push({ row: result.row, ...unit });
      } catch (error) {
        failed.push({ row: result.row, message: (error as Error).message });
      }
    }
    void enqueueAudit({
      tenantId: req.user.tenantId,
      userId: req.user.sub,
      action: "bulk_import",
      entityType: "org_unit",
      entityId: hash.slice(0, 32),
      diff: { created: created.length, failed: failed.length },
      ip: req.ip,
    });
    return {
      created,
      failed,
      skipped: checked.rows.filter((row) => row.status !== "ready"),
      summary: {
        created: created.length,
        failed: failed.length,
        skipped: checked.rows.length - checked.summary.ready,
      },
    };
  });

  // Full org tree for the tenant (flat list + member counts).
  app.get("/", { preHandler: app.requirePermission("org", "read") }, async (req) => {
    const { tenantId } = req.user;
    const units = await prisma.orgUnit.findMany({
      where: { tenantId, isActive: true, type: { not: "region" } },
      include: {
        head: { select: { id: true, name: true, accountStatus: true } },
        _count: { select: { members: { where: { accountStatus: "ACTIVE" } } } },
      },
      orderBy: { name: "asc" },
    });
    return {
      items: units.map((u) => ({
        id: u.id, name: u.name, type: u.type, parentId: u.parentId,
        headUserId: u.head?.accountStatus === "ACTIVE" ? u.headUserId : null,
        headName: u.head?.accountStatus === "ACTIVE" ? u.head.name : null,
        memberCount: u._count.members,
      })),
    };
  });

  /**
   * The tree as it is actually used: units, the territories hanging off them,
   * and the ones hanging off nothing.
   *
   * Separate from `GET /` rather than a flag on it, because the shape is
   * different and the existing consumers rebuild the tree client-side from the
   * flat list. This one is the answer to "is the map finished", so it carries the
   * unmapped territories and the totals with it -- a caller cannot render the
   * gap if it has to ask a second question to find it.
   */
  app.get("/tree", { preHandler: app.requirePermission("org", "read") }, async (req) => {
    const { tenantId } = req.user;
    const [units, territories, areas] = await Promise.all([
      prisma.orgUnit.findMany({
        where: { tenantId, isActive: true, type: { not: "region" } },
        include: {
          head: { select: { id: true, name: true, accountStatus: true } },
          _count: { select: { members: { where: { accountStatus: "ACTIVE" } } } },
        },
        orderBy: { name: "asc" },
      }),
      prisma.territory.findMany({
        // New Headquarters already render as root org units. Only legacy,
        // unreconciled Area-linked records remain as compatibility leaves.
        where: { tenantId, headquarterOrgUnitId: null },
        select: {
          id: true, name: true, city: true, orgUnitId: true, managerId: true,
          manager: { select: { name: true } },
          _count: { select: { assignments: true } },
        },
        orderBy: { name: "asc" },
      }),
      prisma.orgUnit.findMany({ where: { tenantId, type: "area", isActive: true }, select: { id: true, name: true } }),
    ]);

    const rows = territories.map((t) => ({
      id: t.id, name: t.name, city: t.city, orgUnitId: t.orgUnitId,
      managerId: t.managerId, managerName: t.manager?.name ?? null, repCount: t._count.assignments,
    }));

    const tree = buildOrgTree(
      units.map((u) => ({
        id: u.id, name: u.name, type: u.type as OrgUnitKind, parentId: u.parentId,
        headUserId: u.head?.accountStatus === "ACTIVE" ? u.headUserId : null,
        headName: u.head?.accountStatus === "ACTIVE" ? u.head.name : null,
        memberCount: u._count.members,
      })),
      rows,
    );

    // Every unmapped territory arrives with a proposal attached, so the screen
    // that shows the problem is also the screen that can close it. Suggestions
    // are never applied here -- see `suggestArea` for why confirming is the
    // cheaper half of being wrong.
    const suggestions = tree.unmapped.length > 0 ? await suggestionsFor(tenantId, tree.unmapped, areas) : {};

    return { ...tree, areas, suggestions };
  });

  /**
   * Headquarters-oriented tree for new clients. Operational Headquarters are
   * roots, never duplicated again as Territory leaves. `/tree` remains intact
   * for the compatibility window used by the previous mobile release.
   */
  app.get("/headquarter-tree", { preHandler: app.requirePermission("org", "read") }, async (req) => {
    const { tenantId } = req.user;
    const [units, headquarters] = await Promise.all([
      prisma.orgUnit.findMany({
        where: { tenantId, isActive: true, type: { not: "region" } },
        include: {
          head: { select: { id: true, name: true, accountStatus: true } },
          _count: { select: { members: { where: { accountStatus: "ACTIVE" } } } },
        },
        orderBy: [{ type: "asc" }, { name: "asc" }],
      }),
      prisma.territory.findMany({
        where: { tenantId },
        select: {
          id: true, name: true, city: true, source: true, isActive: true,
          readiness: true, headquarterOrgUnitId: true, hrmsState: true,
          hrmsDistrict: true, headAssignmentSource: true, headResolution: true,
        },
      }),
    ]);
    const hqByRoot = new Map(
      headquarters.filter((hq) => hq.headquarterOrgUnitId)
        .map((hq) => [hq.headquarterOrgUnitId!, hq]),
    );
    const children = new Map<string | null, string[]>();
    for (const unit of units) {
      const list = children.get(unit.parentId) ?? [];
      list.push(unit.id);
      children.set(unit.parentId, list);
    }
    const byId = new Map(units.map((unit) => [unit.id, unit]));
    const build = (id: string): any => {
      const unit = byId.get(id)!;
      const headquarter = unit.type === "hq" ? hqByRoot.get(unit.id) ?? null : null;
      return {
        id: unit.id,
        name: unit.name,
        type: unit.type,
        displayType: unit.type === "zone" ? "route" : unit.type === "hq" ? "headquarter" : unit.type,
        source: unit.source,
        isActive: unit.isActive,
        lockedByHrms: unit.source === "hrms" && unit.type === "hq",
        headUserId: unit.head?.accountStatus === "ACTIVE" ? unit.headUserId : null,
        headName: unit.head?.accountStatus === "ACTIVE" ? unit.head.name : null,
        memberCount: unit._count.members,
        headquarter,
        children: (children.get(unit.id) ?? []).map(build),
      };
    };
    return {
      items: (children.get(null) ?? []).filter((id) => byId.get(id)?.type === "hq").map(build),
      orphanUnits: units.filter((unit) => unit.type !== "hq" && unit.parentId === null).map((unit) => unit.id),
    };
  });

  /** Look up where each unmapped territory's reps already sit, then propose an area. */
  async function suggestionsFor(
    tenantId: string,
    unmapped: Array<{ id: string; name: string; city: string }>,
    areas: Array<{ id: string; name: string }>,
  ) {
    const ids = unmapped.map((t) => t.id);
    const areaIds = new Set(areas.map((a) => a.id));
    // Both shapes the rep↔territory link takes: the assignment table and the
    // legacy single column, the same pair `reports/scope.ts` reads.
    const [assigned, legacy] = await Promise.all([
      prisma.repTerritoryAssignment.findMany({
        where: { tenantId, territoryId: { in: ids }, rep: { accountStatus: "ACTIVE" } },
        select: { territoryId: true, rep: { select: { orgUnitId: true } } },
      }),
      prisma.user.findMany({
        where: { tenantId, territoryId: { in: ids }, accountStatus: "ACTIVE" },
        select: { territoryId: true, orgUnitId: true },
      }),
    ]);

    const repAreas = new Map<string, string[]>();
    const note = (territoryId: string | null, orgUnitId: string | null | undefined) => {
      if (!territoryId || !orgUnitId || !areaIds.has(orgUnitId)) return;
      const list = repAreas.get(territoryId);
      if (list) list.push(orgUnitId);
      else repAreas.set(territoryId, [orgUnitId]);
    };
    for (const a of assigned) note(a.territoryId, a.rep?.orgUnitId);
    for (const u of legacy) note(u.territoryId, u.orgUnitId);

    const out: Record<string, { areaId: string; basis: string; reason: string }> = {};
    for (const t of unmapped) {
      const suggestion = suggestArea(
        { id: t.id, name: t.name, city: t.city, repAreaIds: repAreas.get(t.id) ?? [] },
        areas,
      );
      if (suggestion) out[t.id] = suggestion;
    }
    return out;
  }

  /**
   * Map territories onto an area, or lift them off one.
   *
   * On the org side because that is where the gap is seen. `POST /territories`
   * and `PUT /territories/:id` already write this column, but both demand the
   * territory's whole body -- name, city, bounds and all -- so repairing a link
   * through them means reading a record back and rewriting it wholesale, which is
   * a poor bargain for a screen whose job is to fix fifty of them.
   *
   * Takes a list rather than one id: "every territory must be mapped" is a bulk
   * problem, and one round trip that either maps them all or maps none of them is
   * easier to reason about than fifty that half-succeed.
   */
  app.post("/territories/assign", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req, reply) => {
    const parsed = z
      .object({
        territoryIds: z.array(z.string()).min(1).max(500),
        // Null lifts a territory back off the tree, which has to stay possible:
        // an area created by mistake is corrected by unmapping, not by leaving
        // territories under something wrong.
        orgUnitId: z.string().nullable(),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;
    const { territoryIds, orgUnitId } = parsed.data;

    if (orgUnitId !== null) {
      const unit = await prisma.orgUnit.findFirst({
        where: { id: orgUnitId, tenantId, type: "area" },
        select: { id: true },
      });
      // Same rule the territory routes enforce: territories hang off areas, and
      // only areas. Allowing a region here would put a territory at a depth the
      // rollup walks past.
      if (!unit) return reply.code(400).send({ error: "not_an_area", message: "Headquarters can only be mapped to an Area during legacy reconciliation." });
    }

    // Scoped to the tenant in the update itself, not merely checked first, so a
    // list carrying another tenant's id changes nothing rather than partially
    // succeeding.
    const result = await prisma.territory.updateMany({
      where: { tenantId, id: { in: territoryIds } },
      data: { orgUnitId },
    });
    void enqueueAudit({
      tenantId, userId: sub, action: orgUnitId === null ? "unassign" : "assign",
      entityType: "org_unit_territories", entityId: orgUnitId ?? "none",
      diff: { territoryIds, updated: result.count }, ip: req.ip,
    });
    return { ok: true, updated: result.count, requested: territoryIds.length };
  });

  app.get("/placement-options", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = z.object({
      territoryId: z.string(),
      level: z.enum(["route", "area"]),
      routeId: z.string().optional(),
      q: z.string().trim().max(120).optional(),
    }).safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId } = req.user;
    const allowed = await writableTerritoryIds(req.user);
    if (allowed !== null && !allowed.includes(parsed.data.territoryId)) {
      return reply.code(403).send({ error: "outside_scope", message: "This Headquarter is outside your assigned scope." });
    }
    const hq = await prisma.territory.findFirst({
      where: { id: parsed.data.territoryId, tenantId, isActive: true },
      select: { headquarterOrgUnitId: true },
    });
    if (!hq?.headquarterOrgUnitId) return { items: [] };
    let parentId = hq.headquarterOrgUnitId;
    let type: "zone" | "area" = "zone";
    if (parsed.data.level === "area") {
      if (!parsed.data.routeId) return reply.code(400).send({ error: "route_required", message: "Select a Route before searching Areas." });
      const route = await prisma.orgUnit.findFirst({
        where: { id: parsed.data.routeId, tenantId, parentId, type: "zone", isActive: true }, select: { id: true },
      });
      if (!route) return reply.code(400).send({ error: "invalid_route", message: "The Route does not belong to this Headquarter." });
      parentId = route.id;
      type = "area";
    }
    const items = await prisma.orgUnit.findMany({
      where: {
        tenantId, parentId, type, isActive: true,
        ...(parsed.data.q ? { name: { contains: parsed.data.q, mode: "insensitive" as const } } : {}),
      },
      select: { id: true, name: true, type: true, parentId: true },
      orderBy: { name: "asc" }, take: 50,
    });
    return { items };
  });

  app.post("/", { preHandler: app.requirePermission("org", "full") }, async (req, reply) => {
    const parsed = UnitBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;
    if (parsed.data.type === "hq") {
      return reply.code(409).send({
        error: "headquarters_created_elsewhere",
        message: "Create Headquarters in HRMS, or use the manual Headquarters page when HRMS is not connected.",
      });
    }
    const badLevel = await levelError(tenantId, parsed.data.type, parsed.data.parentId ?? null);
    if (badLevel) return reply.code(400).send({ error: "bad_level", message: badLevel });
    const unit = await prisma.orgUnit.create({
      data: {
        tenantId, name: parsed.data.name, type: parsed.data.type,
        parentId: parsed.data.parentId ?? null, headUserId: parsed.data.headUserId ?? null,
      },
    });
    void enqueueAudit({ tenantId, userId: sub, action: "create", entityType: "org_unit", entityId: unit.id, ip: req.ip });
    return reply.code(201).send(unit);
  });

  app.patch("/:id", { preHandler: app.requirePermission("org", "full") }, async (req, reply) => {
    const parsed = UnitBody.partial().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const existing = await prisma.orgUnit.findFirst({
      where: { id, tenantId },
      include: { _count: { select: {
        children: true, members: true, territories: true,
        doctorPlacements: true, chemistPlacements: true,
        stockistPlacements: true, farmPlacements: true,
      } } },
    });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    if (existing.type === "region") return reply.code(409).send({ error: "legacy_region", message: "This legacy hierarchy level is retired. Move its Areas to a Route." });
    if (existing.source === "hrms" && existing.type === "hq") {
      return reply.code(409).send({
        error: "hrms_unit_read_only",
        message: "This Headquarter identity and root are managed by HRMS.",
      });
    }
    if (parsed.data.parentId === id) return reply.code(400).send({ error: "cycle", message: "A unit cannot be its own parent." });
    // Checked against the state the unit would end up in: a patch that changes
    // only the parent still has to satisfy the rule for its existing type, and
    // one that changes only the type has to satisfy it for its existing parent.
    const nextType = (parsed.data.type ?? existing.type) as OrgUnitKind;
    const nextParent =
      parsed.data.parentId === undefined ? existing.parentId : parsed.data.parentId ?? null;
    const structuralChange = nextType !== existing.type || nextParent !== existing.parentId;
    if (structuralChange) {
      const counts = existing._count;
      const holds = [
        (counts?.children ?? 0) > 0 ? `${counts.children} child unit(s)` : null,
        (counts?.members ?? 0) > 0 ? `${counts.members} member(s)` : null,
        (counts?.territories ?? 0) > 0 ? `${counts.territories} legacy Headquarter link(s)` : null,
        (counts?.doctorPlacements ?? 0) > 0 ? `${counts.doctorPlacements} doctor(s)` : null,
        (counts?.chemistPlacements ?? 0) > 0 ? `${counts.chemistPlacements} chemist(s)` : null,
        (counts?.stockistPlacements ?? 0) > 0 ? `${counts.stockistPlacements} stockist(s)` : null,
        (counts?.farmPlacements ?? 0) > 0 ? `${counts.farmPlacements} farm(s)` : null,
      ].filter(Boolean);
      if (holds.length) {
        return reply.code(409).send({
          error: "unit_in_use",
          message: `This unit cannot be moved or retyped while it holds ${holds.join(", ")}. Reassign them first.`,
        });
      }
    }
    const badLevel = await levelError(tenantId, nextType, nextParent);
    if (badLevel) return reply.code(400).send({ error: "bad_level", message: badLevel });
    const unit = await prisma.orgUnit.update({ where: { id }, data: parsed.data });
    void enqueueAudit({ tenantId, userId: sub, action: "update", entityType: "org_unit", entityId: id, ip: req.ip });
    return unit;
  });

  // Matrix-driven, not role-hardcoded: a tenant that grants `org: full` to
  // managers should get that, and the client gates the same control on the same
  // matrix, so a visible Delete and an accepted Delete stay in agreement.
  app.delete("/:id", { preHandler: app.requirePermission("org", "full") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    // Territories are counted here too, and were not before. The foreign key is
    // `ON DELETE SET NULL`, so deleting an area that still held territories
    // succeeded and quietly unmapped every one of them -- putting them straight
    // back into the state this whole feature exists to end, with no error and
    // nothing in the audit trail to say which they were.
    const existing = await prisma.orgUnit.findFirst({
      where: { id, tenantId },
      include: { _count: { select: {
        children: true, members: true, territories: true,
        doctorPlacements: true, chemistPlacements: true, stockistPlacements: true, farmPlacements: true, routeFares: true,
      } } },
    });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    if (existing.source === "hrms" && existing.type === "hq") {
      return reply.code(409).send({
        error: "hrms_unit_read_only",
        message: "This Headquarter root is retained for HRMS and historical records.",
      });
    }
    if (
      existing._count.children > 0 ||
      existing._count.members > 0 ||
      existing._count.territories > 0 ||
      existing._count.doctorPlacements > 0 || existing._count.chemistPlacements > 0 ||
      existing._count.stockistPlacements > 0 || existing._count.farmPlacements > 0
    ) {
      const holds = [
        existing._count.children > 0 ? `${existing._count.children} child unit(s)` : null,
        existing._count.members > 0 ? `${existing._count.members} member(s)` : null,
        existing._count.territories > 0 ? `${existing._count.territories} Headquarter record(s)` : null,
        existing._count.doctorPlacements > 0 ? `${existing._count.doctorPlacements} doctor(s)` : null,
        existing._count.chemistPlacements > 0 ? `${existing._count.chemistPlacements} chemist(s)` : null,
        existing._count.stockistPlacements > 0 ? `${existing._count.stockistPlacements} stockist(s)` : null,
        existing._count.farmPlacements > 0 ? `${existing._count.farmPlacements} farm(s)` : null,
      ].filter(Boolean);
      return reply.code(409).send({
        error: "not_empty",
        message: `This unit still holds ${holds.join(", ")}. Reassign them first.`,
      });
    }
    if (existing._count.routeFares > 0) {
      return reply.code(409).send({
        error: "route_has_fares",
        message: "This Route has recorded travel fares that past claims depend on. Set its fare to 0 instead of deleting it.",
      });
    }
    await prisma.orgUnit.delete({ where: { id } });
    void enqueueAudit({ tenantId, userId: sub, action: "delete", entityType: "org_unit", entityId: id, ip: req.ip });
    return { ok: true };
  });

  // Assign a user to a unit (or clear with orgUnitId=null).
  app.post("/assign", { preHandler: app.requireRole(["admin", "super_admin"]) }, async (req, reply) => {
    const parsed = z.object({ userId: z.string(), orgUnitId: z.string().nullable() }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;
    const user = await prisma.user.findFirst({ where: { id: parsed.data.userId, tenantId, accountStatus: "ACTIVE" } });
    if (!user) return reply.code(404).send({ error: "user_not_found" });
    if (parsed.data.orgUnitId) {
      const unit = await prisma.orgUnit.findFirst({
        where: { id: parsed.data.orgUnitId, tenantId, isActive: true, type: { not: "region" } },
      });
      if (!unit) return reply.code(404).send({ error: "unit_not_found" });
    }
    await prisma.user.update({ where: { id: parsed.data.userId }, data: { orgUnitId: parsed.data.orgUnitId } });
    void enqueueAudit({ tenantId, userId: sub, action: "assign", entityType: "org_unit", entityId: parsed.data.orgUnitId ?? "none", diff: { userId: parsed.data.userId }, ip: req.ip });
    return { ok: true };
  });

  // KPI rollup for a unit subtree (visits, DCRs, primary + secondary sales this month).
  app.get("/:id/rollup", { preHandler: app.requirePermission("org", "read") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId } = req.user;
    const all = await prisma.orgUnit.findMany({ where: { tenantId }, select: { id: true, parentId: true } });
    if (!all.some((u) => u.id === id)) return reply.code(404).send({ error: "Not found" });
    const unitIds = subtreeIds(all, id);

    const reps = await prisma.user.findMany({ where: { tenantId, orgUnitId: { in: unitIds }, accountStatus: "ACTIVE" }, select: { id: true } });
    const repIds = reps.map((r) => r.id);
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const territories = await (prisma as any).territory.count({ where: { tenantId, orgUnitId: { in: unitIds } } });

    if (repIds.length === 0) {
      return { unitIds: unitIds.length, territories, reps: 0, visits: 0, dcrs: 0, primarySales: 0, secondarySales: 0 };
    }
    const [visits, dcrs, primary, secondary] = await Promise.all([
      prisma.visit.count({ where: { tenantId, repId: { in: repIds }, scheduledAt: { gte: monthStart } } }),
      prisma.dcr.count({ where: { tenantId, repId: { in: repIds }, date: { gte: monthStart } } }),
      prisma.order.aggregate({ where: { tenantId, repId: { in: repIds }, orderDate: { gte: monthStart } }, _sum: { totalValue: true } }),
      prisma.secondaryOrder.aggregate({ where: { tenantId, repId: { in: repIds }, orderDate: { gte: monthStart } }, _sum: { totalValue: true } }),
    ]);
    return {
      unitIds: unitIds.length,
      territories,
      reps: repIds.length,
      visits,
      dcrs,
      primarySales: Number(primary._sum.totalValue ?? 0),
      secondarySales: Number(secondary._sum.totalValue ?? 0),
    };
  });
};
