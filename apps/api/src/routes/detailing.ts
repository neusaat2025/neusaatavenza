import type { FastifyPluginAsync } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "../db.js";
import { enqueueAudit } from "../queues.js";
import { uploadFile, getObjectStream, storageKeys } from "../lib/storage.js";
import { operationalTerritoryIds } from "../lib/access-control.js";
import { accessAtLeast, permissionForUser } from "./rbac.js";
import { approvedWorkdayPlan } from "../services/payroll/approved-workday-plan.js";
import { upsertDayDcr } from "../services/daily-dcr.service.js";

const AssetBody = z.object({
  title: z.string().min(1).max(160),
  type: z.enum(["pdf", "image", "video", "deck"]),
  s3Key: z.string().min(1),
  productId: z.string().min(1), // required
});

const AssetPatch = z.object({
  title: z.string().min(1).max(160).optional(),
  productId: z.string().min(1).optional(),
});

const SessionBody = z.object({
  assetId: z.string(),
  /** doctor | chemist | stockist | farm. Defaults to doctor for older clients. */
  targetType: z.enum(["doctor", "chemist", "stockist", "farm"]).default("doctor"),
  targetId: z.string().optional(),
  /** The original field. Still accepted, so a client mid-upgrade keeps working. */
  doctorId: z.string().optional(),
  visitId: z.string().nullish(),
  status: z.enum(["presented", "skipped"]).default("presented"),
  occurredAt: z.coerce.date().optional(),
  skipReason: z.string().trim().min(3).max(240).nullish(),
  clientMutationId: z.string().trim().min(8).max(160).optional(),
  secondsViewed: z.number().int().min(0).max(86_400).default(0),
  slidesViewed: z.number().int().min(0).nullish(),
  reaction: z.string().max(40).nullish(),
  signatureKey: z.string().nullish(),
}).superRefine((d, ctx) => {
  // One of the two has to identify who was detailed. Accepting neither would
  // write a session pointing at nobody.
  if (!d.targetId && !d.doctorId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["targetId"],
      message: "targetId is required",
    });
  }
  if (d.status === "skipped" && !d.skipReason) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["skipReason"], message: "A skip reason is required" });
  }
});

const PlannedQuery = z.object({
  date: z.coerce.date(),
  targetType: z.enum(["doctor", "chemist", "stockist", "farm"]),
  targetId: z.string().min(1),
});

/**
 * Everything the library can be narrowed by, applied in SQL.
 *
 * Only `productId` and `type` reached the database, and nothing was paginated —
 * the endpoint returned the entire library on every load and both clients then
 * filtered the result in memory. Mobile's search matched `title` alone, so
 * typing a product or a principal name found nothing even though the card
 * displayed both.
 */
const AssetQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  productId: z.string().optional(),
  principalId: z.string().optional(),
  type: z.enum(["pdf", "image", "video", "deck"]).optional(),
  /** Title, product or principal — the three things a card shows. */
  q: z.string().trim().min(1).max(120).optional(),
  /** Assets nobody has presented yet, which is the list worth acting on. */
  unusedOnly: z.coerce.boolean().optional(),
  sort: z.enum(["recent", "title", "sessions"]).default("recent"),
});

/**
 * Everything the session history can be narrowed by.
 *
 * It accepted `repId`, `doctorId` and a bare `limit` — no paging, no total, no
 * search — so the tab showed the most recent 50 and gave no way to reach
 * anything older or to look for a particular presentation. `doctorId` also
 * became too narrow the moment a chemist could be detailed.
 */
const SessionQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  repId: z.string().optional(),
  assetId: z.string().optional(),
  targetType: z.enum(["doctor", "chemist", "stockist", "farm"]).optional(),
  targetId: z.string().optional(),
  /** The pre-upgrade spelling of `targetId` with type `doctor`. */
  doctorId: z.string().optional(),
  reaction: z.string().max(40).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  /** Asset title, client name or rep name — what the row shows. */
  q: z.string().trim().min(1).max(120).optional(),
});

const AnalyticsQuery = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  sort: z.enum(["sessions", "avgSeconds"]).default("sessions"),
});

/** File types a detailing asset may be, by extension. */
export const DETAILING_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export const detailingRoutes: FastifyPluginAsync = async (app) => {
  app.get("/planned", { preHandler: app.requirePermission("detailing", "read") }, async (req, reply) => {
    const parsed = PlannedQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;
    const approved = await prisma.$transaction(tx => approvedWorkdayPlan(tx, tenantId, sub, parsed.data.date));
    if (!approved.eligible || approved.workType !== "field") return { items: [], planStatus: approved.reason };
    const selected = approved.snapshotDay.detailings.filter(item =>
      item.targetType === parsed.data.targetType && item.targetId === parsed.data.targetId,
    );
    const active = selected.length ? await prisma.detailingAsset.findMany({
      where: { tenantId, id: { in: selected.map(item => item.assetId) } },
      select: { id: true, isActive: true, type: true },
    }) : [];
    const current = new Map(active.map(asset => [asset.id, asset]));
    return {
      items: selected.map(item => ({ ...item, type: current.get(item.assetId)?.type ?? null,
        isActive: current.get(item.assetId)?.isActive === true })),
      planStatus: "approved",
    };
  });

  // ── Asset library ─────────────────────────────────────────────────────────────
  app.get("/assets", { preHandler: app.requirePermission("detailing", "read") }, async (req, reply) => {
    const { tenantId } = req.user;
    const parsedQ = AssetQuery.safeParse(req.query);
    if (!parsedQ.success) return reply.code(400).send({ error: parsedQ.error.flatten() });
    const { page, limit, productId, principalId, type, q, unusedOnly, sort } = parsedQ.data;

    const text = q ? { contains: q, mode: "insensitive" as const } : undefined;
    const where = {
      tenantId,
      isActive: true,
      ...(productId ? { productId } : {}),
      ...(principalId ? { principalId } : {}),
      ...(type ? { type } : {}),
      ...(text
        ? {
            OR: [
              { title: text },
              { product: { name: text } },
              { principal: { name: text } },
            ],
          }
        : {}),
    };

    // Either filter that depends on the session count has to see the whole
    // filtered set, so the database cannot page it — paging first and filtering
    // second would drop rows that belong on the page.
    const pagedInMemory = sort === "sessions" || Boolean(unusedOnly);

    const [assets, total] = await Promise.all([
      prisma.detailingAsset.findMany({
        where,
        // `sessions` is applied after the counts are known, since the count is
        // not a column on this table.
        orderBy: sort === "title" ? { title: "asc" } : { createdAt: "desc" },
        ...(pagedInMemory ? {} : { skip: (page - 1) * limit, take: limit }),
        include: { principal: { select: { name: true } }, product: { select: { name: true } } },
      }),
      prisma.detailingAsset.count({ where }),
    ]);

    // Attach session counts for engagement badges
    const ids = assets.map((a) => a.id);
    const sessionCounts = ids.length
      ? await prisma.detailingSession.groupBy({
          by: ["assetId"],
          where: { assetId: { in: ids }, tenantId, status: "presented" },
          _count: { _all: true },
        })
      : [];
    const countMap = new Map(sessionCounts.map((s) => [s.assetId, s._count._all]));

    const items = await Promise.all(
      assets.map(async (a) => ({
        id: a.id,
        title: a.title,
        type: a.type,
        version: a.version,
        principalId: a.principalId,
        productId: a.productId,
        principalName: a.principal?.name ?? null,
        productName: a.product?.name ?? null,
        sessionCount: countMap.get(a.id) ?? 0,
      })),
    );
    // `sessions` sort and `unusedOnly` both depend on a count that is not a
    // column, so they are resolved here — and because that means the database
    // could not page them, this branch pages in memory over the full filtered
    // set rather than returning a silently wrong page.
    let rows = items;
    if (unusedOnly) rows = rows.filter((a) => a.sessionCount === 0);
    if (sort === "sessions") rows.sort((a, b) => b.sessionCount - a.sessionCount);

    const effectiveTotal = pagedInMemory ? rows.length : total;
    const visible = pagedInMemory ? rows.slice((page - 1) * limit, page * limit) : rows;

    return {
      items: visible,
      page,
      limit,
      total: effectiveTotal,
      totalPages: Math.max(Math.ceil(effectiveTotal / limit), 1),
    };
  });

  // Lightweight complete catalogue used by mobile to evict archived and
  // superseded offline files without downloading the asset library itself.
  app.get("/assets/cache-manifest", { preHandler: app.requirePermission("detailing", "read") }, async (req) => {
    const items = await prisma.detailingAsset.findMany({
      where: { tenantId: req.user.tenantId, isActive: true },
      select: { id: true, version: true },
    });
    return { items };
  });

  /**
   * A short-lived ticket for one asset, so a browser can load it.
   *
   * `<img>`, `<video>` and `<iframe>` cannot send an `Authorization` header, and
   * `@fastify/jwt` is registered to read only that header — so pointing any of
   * them at the file route returned 401 and the preview never rendered.
   *
   * The ticket is deliberately narrow: one asset, one tenant, five minutes, and
   * a `kind` the normal login token does not carry, so it cannot be replayed
   * against any other endpoint. Minting it requires a real session, which is
   * where the actual access check happens.
   */
  app.get("/assets/:id/file-token", { preHandler: app.requirePermission("detailing", "read") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId } = req.user;
    const asset = await prisma.detailingAsset.findFirst({
      where: { id, tenantId, isActive: true },
      select: { id: true },
    });
    if (!asset) return reply.code(404).send({ error: "Not found" });
    // Carried in the declared claim shape rather than cast past it: `sub`
    // holds the asset and `typ` marks the kind, so the payload stays the type
    // the rest of the system verifies.
    const token = await reply.jwtSign(
      { sub: id, tenantId, role: req.user.role, typ: "detailing_file" },
      { expiresIn: "5m" },
    );
    return { token, expiresInSeconds: 300 };
  });

  /**
   * Stream an asset through the API. Storage is only reachable on the internal
   * Docker network, so a presigned URL would point somewhere the browser can't
   * reach — and these assets are tenant-private, so this stays gated.
   *
   * Authenticated either by the caller's session or by a `?token=` ticket from
   * the route above, because a media element cannot send a header. Streaming
   * the body (rather than handing back a blob) is what keeps seeking working on
   * a video.
   */
  app.get("/assets/:id/file", async (req, reply) => {
    const { id } = req.params as { id: string };
    const ticket = (req.query as { token?: string }).token;

    let tenantId: string;
    if (ticket) {
      try {
        const claims = app.jwt.verify(ticket) as {
          typ?: string; sub?: string; tenantId?: string;
        };
        // Scope is checked, not assumed: a session token replayed here, or a
        // ticket for a different asset, must not open this one.
        if (claims.typ !== "detailing_file" || claims.sub !== id || !claims.tenantId) {
          return reply.code(401).send({ error: "invalid_token" });
        }
        tenantId = claims.tenantId;
      } catch {
        return reply.code(401).send({ error: "invalid_token" });
      }
    } else {
      try {
        await req.jwtVerify();
      } catch {
        return reply.code(401).send({ error: "Unauthorized" });
      }
      const granted = await permissionForUser(req.user, "detailing");
      if (!accessAtLeast(granted, "read")) {
        return reply.code(403).send({
          error: "Forbidden",
          message: "This action requires detailing read access.",
          module: "detailing",
          required: "read",
          granted,
        });
      }
      tenantId = req.user.tenantId;
    }
    const asset = await prisma.detailingAsset.findFirst({ where: { id, tenantId, isActive: true } });
    if (!asset) return reply.code(404).send({ error: "Not found" });

    try {
      const { body, contentType, contentLength } = await getObjectStream(asset.s3Key);
      reply.header("Content-Type", contentType ?? "application/octet-stream");
      if (contentLength) reply.header("Content-Length", String(contentLength));
      reply.header("Content-Disposition", `inline; filename="${encodeURIComponent(asset.title)}"`);
      return reply.send(body);
    } catch {
      return reply.code(502).send({ error: "file_unavailable", message: "Could not load this asset right now." });
    }
  });

  // ── Server-side file upload (avoids browser CORS on direct S3 PUT) ───────────
  app.post("/upload", { preHandler: app.requirePermission("detailing", "write") }, async (req, reply) => {
    const data = await req.file(); // limit set on plugin registration (200 MB)
    if (!data) return reply.code(400).send({ error: "no_file" });
    const { tenantId } = req.user;
    const rawExt = (data.filename.split(".").pop() ?? "").toLowerCase();
    // The same list the upload form offers. The type is decided here from the
    // extension, never taken from the browser, so a file cannot be stored as
    // HTML or script and later opened as one.
    const contentType = DETAILING_TYPES[rawExt];
    if (!contentType) {
      data.file.resume();
      return reply.code(400).send({ error: "unsupported_type", message: "Only PDF, PowerPoint, image (PNG, JPG, WEBP) or video (MP4, MOV, WEBM) files are allowed." });
    }
    const key = storageKeys.detailingAsset(tenantId, randomUUID(), rawExt);
    const buffer = await data.toBuffer();
    await uploadFile({ key, body: buffer, contentType });
    return { key };
  });

  // ── Create asset ──────────────────────────────────────────────────────────────
  app.post("/assets", { preHandler: app.requirePermission("detailing", "write") }, async (req, reply) => {
    const parsed = AssetBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;
    const asset = await prisma.detailingAsset.create({
      data: {
        tenantId, title: parsed.data.title, type: parsed.data.type, s3Key: parsed.data.s3Key,
        productId: parsed.data.productId,
      },
      include: { product: { select: { name: true } } },
    });
    void enqueueAudit({ tenantId, userId: sub, action: "create", entityType: "detailing_asset", entityId: asset.id, ip: req.ip });
    return reply.code(201).send({
      id: asset.id, title: asset.title, type: asset.type, version: asset.version,
      principalId: null, productId: asset.productId,
      principalName: null, productName: asset.product?.name ?? null,
      sessionCount: 0, url: null,
    });
  });

  // ── Edit asset ────────────────────────────────────────────────────────────────
  app.patch("/assets/:id", { preHandler: app.requirePermission("detailing", "write") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const parsed = AssetPatch.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const existing = await prisma.detailingAsset.findFirst({ where: { id, tenantId } });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    const updated = await prisma.detailingAsset.update({
      where: { id },
      data: {
        ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
        ...(parsed.data.productId !== undefined ? { productId: parsed.data.productId } : {}),
      },
      include: { product: { select: { name: true } } },
    });
    void enqueueAudit({ tenantId, userId: sub, action: "update", entityType: "detailing_asset", entityId: id, ip: req.ip });
    return { id: updated.id, title: updated.title, principalName: null, productName: updated.product?.name ?? null };
  });

  // ── Archive (soft-delete) asset ───────────────────────────────────────────────
  app.delete("/assets/:id", { preHandler: app.requirePermission("detailing", "full") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const existing = await prisma.detailingAsset.findFirst({ where: { id, tenantId } });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    await prisma.detailingAsset.update({ where: { id }, data: { isActive: false } });
    void enqueueAudit({ tenantId, userId: sub, action: "archive", entityType: "detailing_asset", entityId: id, ip: req.ip });
    return { ok: true };
  });

  // ── Record session ────────────────────────────────────────────────────────────
  app.post("/session", { preHandler: app.requirePermission("detailing", "read") }, async (req, reply) => {
    const parsed = SessionBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;
    // Verify asset is active and belongs to tenant
    const asset = await prisma.detailingAsset.findFirst({
      where: { id: parsed.data.assetId, tenantId, isActive: true },
      select: { id: true, title: true, version: true, product: { select: { name: true } } },
    });
    if (!asset) return reply.code(404).send({ error: "asset_not_found" });
    // `doctorId` is the pre-upgrade spelling of `targetId` with type `doctor`.
    const targetType = parsed.data.doctorId && !parsed.data.targetId
      ? "doctor"
      : parsed.data.targetType;
    const targetId = parsed.data.targetId ?? parsed.data.doctorId!;

    // Existence is checked against the table the type names, so a chemist id
    // sent as a doctor is rejected rather than stored against the wrong column.
    const exists = await (async () => {
      const where = { id: targetId, tenantId };
      const select = { id: true, territoryId: true };
      switch (targetType) {
        case "chemist": return prisma.chemist.findFirst({ where, select });
        case "stockist": return prisma.stockist.findFirst({ where, select });
        case "farm": return prisma.farm.findFirst({ where, select });
        default: return prisma.doctor.findFirst({ where, select });
      }
    })();
    if (!exists) return reply.code(400).send({ error: `${targetType}_not_found` });
    if (!exists.territoryId) return reply.code(409).send({ error: "client_has_no_territory", message: "This client needs a territory before e-detailing can be recorded." });
    const allowedTerritories = await operationalTerritoryIds(req.user);
    if (allowedTerritories !== null && !allowedTerritories.includes(exists.territoryId)) {
      return reply.code(403).send({ error: "territory_forbidden", message: "This client is outside your operational Headquarters." });
    }

    if (parsed.data.status === "skipped") {
      return reply.code(422).send({ error: "standalone_skip_not_allowed", message: "Only a planned material inside a visit can be skipped." });
    }
    if (parsed.data.clientMutationId) {
      const replay = await prisma.detailingSession.findFirst({
        where: { tenantId, repId: sub, clientMutationId: parsed.data.clientMutationId },
      });
      if (replay) return reply.code(201).send(replay);
    }
    const occurredAt = parsed.data.occurredAt ?? new Date();
    const session = await prisma.$transaction(async tx => {
      const created = await tx.detailingSession.create({
        data: {
        tenantId, repId: sub, assetId: parsed.data.assetId, territoryId: exists.territoryId,
        targetType,
        // Exactly one of the four is set, matching how `Visit` stores the same
        // choice.
        doctorId: targetType === "doctor" ? targetId : null,
        chemistId: targetType === "chemist" ? targetId : null,
        stockistId: targetType === "stockist" ? targetId : null,
        farmId: targetType === "farm" ? targetId : null,
        visitId: parsed.data.visitId ?? null, status: "presented", source: "standalone", occurredAt,
        assetVersion: asset.version, assetTitleSnapshot: asset.title,
        productNameSnapshot: asset.product?.name ?? null,
        clientMutationId: parsed.data.clientMutationId ?? null,
        secondsViewed: parsed.data.secondsViewed,
        slidesViewed: parsed.data.slidesViewed ?? null, reaction: parsed.data.reaction ?? null,
        signatureKey: parsed.data.signatureKey ?? null,
        },
      });
      await upsertDayDcr(tx, { tenantId, repId: sub, date: occurredAt, detailingSessionId: created.id });
      return created;
    });
    return reply.code(201).send(session);
  });

  // ── Session history (rep = own sessions, manager = all) ───────────────────────
  app.get("/sessions", { preHandler: app.requirePermission("detailing", "read") }, async (req, reply) => {
    const { tenantId, sub, role } = req.user;
    const parsedQ = SessionQuery.safeParse(req.query);
    if (!parsedQ.success) return reply.code(400).send({ error: parsedQ.error.flatten() });
    const { page, limit, repId, assetId, targetType, reaction, from, to, q } = parsedQ.data;
    const targetId = parsedQ.data.targetId ?? parsedQ.data.doctorId;
    const isManager = ["manager", "admin", "super_admin"].includes(role);
    const allowedTerritories = await operationalTerritoryIds(req.user);

    // A named target lands on the column for its type; without a type it can
    // only mean the historical `doctorId`.
    const targetColumn =
      targetType === "chemist" ? "chemistId"
      : targetType === "stockist" ? "stockistId"
      : targetType === "farm" ? "farmId"
      : "doctorId";

    const text = q ? { contains: q, mode: "insensitive" as const } : undefined;
    const where = {
      tenantId,
      ...(allowedTerritories === null ? {} : { territoryId: { in: allowedTerritories } }),
      // A rep sees their own sessions whatever they ask for. This is the access
      // boundary, so it is applied before any caller-supplied filter.
      ...(!isManager ? { repId: sub } : repId ? { repId } : {}),
      ...(targetId ? { [targetColumn]: targetId } : {}),
      ...(targetType && !targetId ? { targetType } : {}),
      ...(assetId ? { assetId } : {}),
      ...(reaction ? { reaction } : {}),
      ...(from || to
        ? { occurredAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }
        : {}),
      ...(text
        ? {
            OR: [
              { asset: { title: text } },
              { rep: { name: text } },
              { doctor: { name: text } },
              { chemist: { name: text } },
              { stockist: { name: text } },
              { farm: { name: text } },
            ],
          }
        : {}),
    };

    const total = await prisma.detailingSession.count({ where });
    const sessions = await prisma.detailingSession.findMany({
      where,
      skip: (page - 1) * limit,
      orderBy: { occurredAt: "desc" },
      take: limit,
      include: {
        asset: { select: { title: true, type: true } },
        doctor: { select: { name: true } },
        chemist: { select: { name: true } },
        stockist: { select: { name: true } },
        farm: { select: { name: true } },
        rep: { select: { name: true } },
      },
    });
    return {
      items: sessions.map((s) => {
        // Whichever client this session was presented to. Four nullable
        // relations, exactly one set — the shape `Visit` has always used.
        const target = s.doctor ?? s.chemist ?? s.stockist ?? s.farm;
        const targetId = s.doctorId ?? s.chemistId ?? s.stockistId ?? s.farmId;
        return {
        id: s.id,
        assetId: s.assetId,
        assetTitle: s.assetTitleSnapshot ?? s.asset.title,
        assetType: s.asset.type,
        targetType: s.targetType,
        targetId,
        targetName: target?.name ?? "—",
        // Kept so existing clients keep rendering while they move across.
        doctorId: s.doctorId,
        doctorName: target?.name ?? "—",
        repId: s.repId,
        repName: s.rep.name,
        secondsViewed: s.secondsViewed,
        reaction: s.reaction,
        status: s.status,
        source: s.source,
        skipReason: s.skipReason,
        occurredAt: s.occurredAt.toISOString(),
        createdAt: s.occurredAt.toISOString(),
        };
      }),
      page,
      limit,
      total,
      totalPages: Math.max(Math.ceil(total / limit), 1),
    };
  });

  // ── CLM analytics ─────────────────────────────────────────────────────────────
  app.get("/analytics", { preHandler: app.requirePermission("detailing", "full") }, async (req) => {
    const { tenantId } = req.user;
    const parsedQ = AnalyticsQuery.safeParse(req.query);
    if (!parsedQ.success) return { totalSessions: 0, doctorsReached: 0, assets: [], repBreakdown: [], reactionBreakdown: [] };

    const { sort } = parsedQ.data;
    const now = new Date();
    const from = parsedQ.data.from ?? new Date(now.getFullYear(), now.getMonth(), 1);
    const to = parsedQ.data.to ?? now;
    const dateFilter = { gte: from, lte: to };
    const allowedTerritories = await operationalTerritoryIds(req.user);
    const scoped = { tenantId, status: "presented", occurredAt: dateFilter, ...(allowedTerritories === null ? {} : { territoryId: { in: allowedTerritories } }) };

    const [grouped, uniqueDoctors, repGrouped, reactionGrouped, allActiveAssets] = await Promise.all([
      // Per-asset aggregation
      prisma.detailingSession.groupBy({
        by: ["assetId"],
        where: scoped,
        _count: { _all: true },
        _sum: { secondsViewed: true },
      }),
      // Unique doctors reached
      prisma.detailingSession.findMany({
        where: scoped, select: { doctorId: true }, distinct: ["doctorId"],
      }),
      // Per-rep breakdown
      prisma.detailingSession.groupBy({
        by: ["repId"],
        where: scoped,
        _count: { _all: true },
        _sum: { secondsViewed: true },
      }),
      // Reaction breakdown
      prisma.detailingSession.groupBy({
        by: ["reaction"],
        where: { ...scoped, reaction: { not: null } },
        _count: { _all: true },
      }),
      // All active assets (so 0-session ones appear)
      prisma.detailingAsset.findMany({
        where: { tenantId, isActive: true },
        select: { id: true, title: true, type: true },
      }),
    ]);

    // Fetch rep names
    const repIds = repGrouped.map((r) => r.repId);
    const reps = repIds.length
      ? await prisma.user.findMany({ where: { id: { in: repIds } }, select: { id: true, name: true } })
      : [];
    const repNameMap = new Map(reps.map((r) => [r.id, r.name]));

    const sessionMap = new Map(grouped.map((g) => [g.assetId, g]));
    const totalSessions = grouped.reduce((s, g) => s + g._count._all, 0);

    // Build asset list including 0-session assets
    const assets = allActiveAssets
      .map((a) => {
        const g = sessionMap.get(a.id);
        const sessions = g?._count._all ?? 0;
        const totalSeconds = g?._sum.secondsViewed ?? 0;
        return {
          assetId: a.id,
          title: a.title,
          type: a.type,
          sessions,
          avgSeconds: sessions > 0 ? Math.round(totalSeconds / sessions) : 0,
        };
      })
      .sort((a, b) =>
        sort === "avgSeconds" ? b.avgSeconds - a.avgSeconds : b.sessions - a.sessions,
      );

    return {
      totalSessions,
      doctorsReached: uniqueDoctors.length,
      assets,
      repBreakdown: repGrouped.map((r) => ({
        repId: r.repId,
        repName: repNameMap.get(r.repId) ?? "Unknown",
        sessions: r._count._all,
        avgSeconds: r._count._all > 0 ? Math.round((r._sum.secondsViewed ?? 0) / r._count._all) : 0,
      })).sort((a, b) => b.sessions - a.sessions),
      reactionBreakdown: reactionGrouped
        .filter((r) => r.reaction !== null)
        .map((r) => ({ reaction: r.reaction!, count: r._count._all }))
        .sort((a, b) => b.count - a.count),
    };
  });

  // ── Per-doctor engagement ─────────────────────────────────────────────────────
  app.get("/analytics/doctor/:doctorId", { preHandler: app.requirePermission("detailing", "full") }, async (req, reply) => {
    const { doctorId } = req.params as { doctorId: string };
    const { tenantId } = req.user;
    const allowedTerritories = await operationalTerritoryIds(req.user);
    const doctor = await prisma.doctor.findFirst({ where: { id: doctorId, tenantId }, select: { name: true, specialty: true, territoryId: true } });
    if (!doctor) return reply.code(404).send({ error: "Not found" });
    if (!doctor.territoryId || (allowedTerritories !== null && !allowedTerritories.includes(doctor.territoryId))) {
      return reply.code(403).send({ error: "territory_forbidden" });
    }
    const sessions = await prisma.detailingSession.findMany({
      where: { tenantId, doctorId, status: "presented", ...(allowedTerritories === null ? {} : { territoryId: { in: allowedTerritories } }) },
      orderBy: { occurredAt: "desc" },
      take: 50,
      include: {
        asset: { select: { title: true, type: true } },
        rep: { select: { name: true } },
      },
    });
    return {
      doctorId,
      doctorName: doctor.name,
      specialty: doctor.specialty,
      totalSessions: sessions.length,
      sessions: sessions.map((s) => ({
        id: s.id,
        assetId: s.assetId,
        assetTitle: s.asset.title,
        assetType: s.asset.type,
        repName: s.rep.name,
        secondsViewed: s.secondsViewed,
        reaction: s.reaction,
        createdAt: s.occurredAt.toISOString(),
      })),
    };
  });
};
