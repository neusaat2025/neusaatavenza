import { createHash, randomUUID } from "node:crypto";
import { canReviewDescendant, closeApprovalNotifications } from './reporting-approval.service.js';
import type { ClientChangeRequest, Prisma } from "@prisma/client";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z, type ZodTypeAny } from "zod";
import { prisma } from "../db.js";
import { permissionFor, accessAtLeast } from "../routes/rbac.js";
import { writableTerritoryIds, type AuthContext } from "../lib/access-control.js";
import { registerClientImport } from "./client-import.routes.js";
import { materializePlacementDetailed, preparePlacement } from "./client-org-placement.service.js";
import { canEditRadius, readClientLocationPolicy } from "./client-location-policy.js";
import { CLIENT_GEOFENCE_MAX_METERS, CLIENT_GEOFENCE_MIN_METERS, clientGeofenceRadius } from "./client-geofence.js";

export const CLIENT_MODULES = { doctor: "doctors", chemist: "chemists", stockist: "stockists", farm: "farms" } as const;
export type ClientType = keyof typeof CLIENT_MODULES;
type Tx = Prisma.TransactionClient;
type RecordData = Record<string, any>;
export interface ClientAdapter {
  type: ClientType;
  create: ZodTypeAny;
  update: ZodTypeAny;
  /**
   * Schema for a spreadsheet import, when it cannot be the same as `create`.
   *
   * A form can insist on a map pin; a spreadsheet has no way to carry one, and
   * the farm importer's documented columns stop at `gstNo`. Holding the import
   * to the form's schema would not tighten the data — it would simply delete
   * the import, and the records would be typed in one at a time or not entered
   * at all.
   *
   * So the import may be looser, and the gap is deliberate and visible here
   * rather than hidden in a route. Falls back to `create`.
   */
  bulkCreate?: ZodTypeAny;
  clean: (input: RecordData) => RecordData;
  serialize?: (record: any) => unknown;
  include?: RecordData;
}
const adapters = new Map<ClientType, ClientAdapter>();
function wakeClientNotificationWorker() {
  void import("../queues.js").then(({ notificationsQueue }) =>
    notificationsQueue.add("client_changes", {}, {
      jobId: `client-changes-event-${randomUUID()}`,
    }),
  ).catch(() => {
    // The DB event is durable; the worker's minute scan will retry after Redis
    // recovers, so queue availability never changes the write result.
  });
}
// Prisma delegates have different argument types; all access is restricted to this fixed allowlist.
export function clientTable(db: Tx, type: ClientType): any { return db[type]; }
export function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode });
}
const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));
export const reference = (id: string) => `CR-${id}`;
export function adapterFor(type: string): ClientAdapter {
  const adapter = adapters.get(type as ClientType);
  if (!adapter) fail(400, "Unknown client type.");
  return adapter;
}

export async function atomic<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await prisma.$transaction(work, { isolationLevel: "Serializable", timeout: 20000 }); }
    catch (error: any) {
      // A serialization failure is safe to replay. A unique violation is not:
      // retrying it repeats the same failed insert and hides the useful reason
      // from the person who has an approval already open.
      if (error.code === "P2034" && attempt < 3) continue;
      if (error.code === "P2002") fail(409, "There is already an unresolved edit for this client.");
      throw error;
    }
  }
}

export async function activeActor(tx: Tx, tenantId: string, id: string): Promise<AuthContext> {
  const user = await tx.user.findFirst({ where: { tenantId, id, accountStatus: "ACTIVE" } });
  if (!user) fail(403, "This account is not active.");
  return { tenantId, sub: id, role: user.role };
}
export async function eligible(tx: Tx, tenantId: string, id: string | null, type: ClientType, submitter: string): Promise<boolean> {
  if (!id || id === submitter) return false;
  const user = await tx.user.findFirst({ where: { tenantId, id, accountStatus: "ACTIVE" } });
  return !!user && accessAtLeast(await permissionFor(tenantId, user.role, CLIENT_MODULES[type]), "write");
}
export async function adminFor(actor: AuthContext, type: ClientType): Promise<boolean> {
  return ["admin", "super_admin"].includes(actor.role) &&
    await permissionFor(actor.tenantId, actor.role, CLIENT_MODULES[type]) === "full";
}
async function managerFor(tx: Tx, actor: AuthContext, type: ClientType): Promise<string | null> {
  const user = await tx.user.findFirst({ where: { tenantId: actor.tenantId, id: actor.sub }, select: { managerId: true } });
  return await eligible(tx, actor.tenantId, user?.managerId ?? null, type, actor.sub) ? user!.managerId : null;
}
export async function historyStep(tx: Tx, r: ClientChangeRequest, action: string, actorId: string | null, comment?: string, from?: string | null) {
  await tx.approvalStep.create({ data: {
    tenantId: r.tenantId, entityType: "client_change", entityId: r.id,
    action, actorId, fromUserId: from ?? null, toUserId: r.currentApproverId,
    // Revision snapshots make every resubmission reconstructable.
    comment: JSON.stringify({ text: comment ?? "", revision: r.revision, proposed: r.proposed, original: r.original }),
  } });
}
const clientLabel = (type: string) => ({ doctor: "Doctor", chemist: "Chemist", stockist: "Stockist", farm: "Farm" })[type] ?? "Client";

export function clientWorkflow(r: ClientChangeRequest, approverName?: string | null) {
  if (r.status === "pending") {
    if (!r.currentApproverId) return {
      phase: "admin_resolution", stage: null,
      holder: { kind: "queue", id: null, name: "Admin resolution" },
      nextHolder: null, reason: r.resolutionReason ?? "An eligible reviewer must be assigned.",
    };
    return {
      phase: "approval", stage: "manager",
      holder: { kind: "user", id: r.currentApproverId, name: approverName ?? "Assigned reviewer" },
      nextHolder: null, reason: null,
    };
  }
  return { phase: "complete", stage: null, holder: null, nextHolder: null, reason: r.resolutionReason ?? null };
}

export async function notify(tx: Tx, r: ClientChangeRequest, action: string, recipients: Array<string | null>, actorId?: string | null) {
  const people = await tx.user.findMany({
    where: { tenantId: r.tenantId, id: { in: [r.submitterId, actorId].filter((id): id is string => !!id) } },
    select: { id: true, name: true },
  });
  const names = new Map(people.map((person) => [person.id, person.name]));
  const label = clientLabel(r.clientType);
  const entityName = String((r.proposed as RecordData).name ?? `${label} request`);
  const normalized = action === "returned" ? "returned for changes" : action;
  const submission = normalized === "submitted" || normalized === "resubmitted";
  const notificationTitle = submission ? `${label} approval required`
    : normalized === "needs admin assignment" ? `${label} routing needs attention`
      : `${label} ${normalized}`;
  const actorName = actorId ? names.get(actorId) : null;
  const submittedBy = names.get(r.submitterId) ?? "a team member";
  const notificationBody = submission
    ? `${entityName} · ${normalized} by ${submittedBy}`
    : actorName ? `${entityName} · ${normalized} by ${actorName}`
      : `${entityName}${r.resolutionReason ? ` · ${r.resolutionReason}` : ""}`;
  for (const userId of new Set(recipients.filter((id): id is string => !!id))) {
    const id = randomUUID();
    await tx.clientChangeEvent.create({ data: { id, tenantId: r.tenantId, requestId: r.id, userId, title: notificationTitle, body: notificationBody } });
    await tx.alert.create({ data: { id, tenantId: r.tenantId, userId, type: "client_change", title: notificationTitle, body: notificationBody, entityId: r.id } });
    await (tx as any).notification?.create({ data: {
      id, tenantId: r.tenantId, userId, type: "client_change", category: "approval",
      severity: normalized.includes("reject") || normalized.includes("return") ? "warning" : "info",
      title: notificationTitle, body: notificationBody,
      deepLink: `/client-approvals?request=${r.id}`, sourceType: "client_change", sourceEntityId: r.id,
      // The workflow event worker owns FCM delivery. Delegating the inbox row
      // prevents the generic notification worker from sending it twice.
      dedupeKey: `client-change-event:${id}`, pushRequired: false, pushStatus: "delegated",
    } });
  }
}
export function routedHolderRecipients(
  r: Pick<ClientChangeRequest, "currentApproverId" | "submitterId">,
  notifySubmitter: boolean,
): string[] {
  if (!r.currentApproverId) return [];
  return notifySubmitter ? [r.currentApproverId, r.submitterId] : [r.currentApproverId];
}

export async function routingNotice(
  tx: Tx,
  r: ClientChangeRequest,
  action: string,
  options: { notifySubmitter?: boolean } = {},
) {
  // A new submission or resubmission only alerts the person who must act.
  // Escalation/reassignment also informs the requester because ownership of
  // their pending request changed. Routing failures below always inform both
  // eligible admins and the requester.
  if (r.currentApproverId) {
    return notify(tx, r, action, routedHolderRecipients(r, options.notifySubmitter ?? false));
  }
  const admins = await tx.user.findMany({ where: { tenantId: r.tenantId, role: { in: ["admin", "super_admin"] }, accountStatus: "ACTIVE" } });
  const ids: string[] = [];
  for (const u of admins) if (u.id !== r.submitterId && await adminFor({ tenantId: r.tenantId, sub: u.id, role: u.role }, r.clientType as ClientType)) ids.push(u.id);
  await notify(tx, r, "needs admin assignment", [...ids, r.submitterId]);
}

async function territory(tx: Tx, actor: AuthContext, input: RecordData, existing?: RecordData | null) {
  let id = input.territoryId ?? existing?.territoryId;
  if (!input.territoryId && input.territory) {
    const matches = await tx.territory.findMany({ where: { tenantId: actor.tenantId, name: { equals: input.territory.trim(), mode: "insensitive" } }, select: { id: true } });
    if (matches.length !== 1) fail(400, "Pick an unambiguous Headquarter from the Headquarter master.");
    id = matches[0]!.id;
  }
  if (!id) fail(400, "Headquarter is required. Pick one from the list.");
  const t = await tx.territory.findFirst({ where: { tenantId: actor.tenantId, id } });
  if (!t) fail(400, "Unknown Headquarter.");
  const allowed = await writableTerritoryIds(actor);
  if (allowed !== null && (!allowed.includes(t.id) || (existing && !allowed.includes(existing.territoryId)))) fail(403, "This client is outside your mapped Headquarters.");
  return t;
}
/**
 * Where the company lets only managers and admins choose a client's radius, a
 * rep's new client gets the company default for its type and a rep's edit
 * keeps the radius already saved. The pin itself stays theirs to place.
 *
 * Runs inside `prepare`, which approval runs again as the submitter, so a
 * rep's request cannot carry a radius through approval either.
 */
async function applyRadiusPolicy(tx: Tx, actor: AuthContext, type: ClientType, data: RecordData, existing: RecordData | null, input: unknown, reviewing: boolean) {
  const tenant = await tx.tenant.findUnique({ where: { id: actor.tenantId }, select: { settings: true } });
  const policy = readClientLocationPolicy(tenant?.settings);
  if (canEditRadius(actor.role, policy)) return;
  if (!existing) {
    data.geofenceRadiusMeters = policy.defaultRadius[type];
    return;
  }
  const sent = (input && typeof input === "object" ? (input as RecordData).geofenceRadiusMeters : undefined);
  // Refused on the rep's own submission, so they know why. When an approver
  // publishes a request sent before the rule was switched on, the radius in it
  // is simply not applied.
  if (!reviewing && existing.geofenceRadiusMeters != null && sent !== undefined && sent !== null
    && Number(sent) !== Number(existing.geofenceRadiusMeters)) {
    fail(403, "Only a manager or admin can change the radius. You can still move the pin.");
  }
  delete data.geofenceRadiusMeters;
  // A pin added to a client that had none still needs a radius to check in against.
  if (existing.geofenceRadiusMeters == null && data.latitude != null) data.geofenceRadiusMeters = policy.defaultRadius[type];
}

export async function prepare(tx: Tx, actor: AuthContext, a: ClientAdapter, input: unknown, entityId?: string | null, bulk = false, reviewing = false) {
  const existing = entityId ? await clientTable(tx, a.type).findFirst({ where: { tenantId: actor.tenantId, id: entityId } }) : null;
  if (entityId && !existing) fail(404, "Client no longer exists.");
  const parsed = (entityId ? a.update : bulk ? a.bulkCreate ?? a.create : a.create).safeParse(input);
  if (!parsed.success) fail(400, parsed.error.issues.map((i: any) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const t = await territory(tx, actor, parsed.data, existing);
  const parsedData = { ...parsed.data } as RecordData;
  await applyRadiusPolicy(tx, actor, a.type, parsedData, existing, input, reviewing);
  const placement = await preparePlacement(tx, actor.tenantId, t.id, parsedData.orgPlacement);
  delete parsedData.orgPlacement;
  const proposed = a.clean({ ...parsedData, territoryId: t.id, territory: t.name });
  if (placement !== undefined) proposed.orgPlacement = placement;
  else if (existing && existing.territoryId !== t.id) proposed.orgPlacement = null;
  if (proposed.stockistId) {
    const stockist = await tx.stockist.findFirst({ where: { id: proposed.stockistId, tenantId: actor.tenantId, isActive: true } });
    const allowed = await writableTerritoryIds(actor);
    if (!stockist || (allowed !== null && !allowed.includes(stockist.territoryId ?? ""))) fail(400, "The linked stockist is unavailable in your Headquarters.");
  }
  return { existing, proposed, territoryId: t.id };
}
async function publish(tx: Tx, actor: AuthContext, a: ClientAdapter, proposed: RecordData, existing: RecordData | null) {
  const persisted = { ...proposed };
  let placementAudit: unknown = null;
  if (Object.prototype.hasOwnProperty.call(persisted, "orgPlacement")) {
    const materialized = await materializePlacementDetailed(
      tx,
      actor.tenantId,
      String(persisted.territoryId),
      persisted.orgPlacement,
    );
    persisted.orgUnitId = materialized.orgUnitId;
    placementAudit = materialized.audit;
    delete persisted.orgPlacement;
  }
  let row: RecordData;
  if (existing) {
    const result = await clientTable(tx, a.type).updateMany({
      where: { id: existing.id, tenantId: actor.tenantId, masterVersion: existing.masterVersion },
      data: { ...persisted, masterVersion: { increment: 1 } },
    });
    if (result.count !== 1) fail(409, "The client changed. Reload and review the latest version.");
    row = await clientTable(tx, a.type).findUnique({ where: { id: existing.id }, include: a.include });
  } else {
    const tenant = await tx.tenant.findUnique({ where: { id: actor.tenantId }, select: { settings: true } });
    const raw = String((tenant?.settings as RecordData)?.codePrefix ?? "AV").toUpperCase().replace(/[^A-Z]/g, "");
    const prefix = raw.length > 0 && raw.length <= 6 ? raw : "AV";
    const code = await tx.codeSequence.upsert({ where: { tenantId_entity: { tenantId: actor.tenantId, entity: a.type } }, create: { tenantId: actor.tenantId, entity: a.type, counter: 1 }, update: { counter: { increment: 1 } } });
    row = await clientTable(tx, a.type).create({ data: { tenantId: actor.tenantId, code: `${prefix}${({ doctor: "DT", chemist: "CT", stockist: "ST", farm: "FM" })[a.type]}${String(code.counter).padStart(6, "0")}`, ...persisted }, include: a.include });
  }
  if (placementAudit) {
    await tx.approvalStep.create({ data: {
      tenantId: actor.tenantId,
      entityType: a.type,
      entityId: row.id,
      action: "org_placement_materialized",
      actorId: actor.sub,
      comment: JSON.stringify(placementAudit),
    } });
  }
  // Publish invalidation metadata only; proposed/raw payloads never go into the shared sync ledger.
  await tx.mobileSyncChange.create({ data: { tenantId: actor.tenantId, userId: actor.sub, module: CLIENT_MODULES[a.type], entityType: a.type, entityId: row.id, operation: existing ? "PATCH" : "POST", payload: { invalidate: true } } });
  return row;
}
export async function invalidateOpenEdit(tx: Tx, tenantId: string, type: ClientType, entityId: string, actorId: string) {
  const open = await tx.clientChangeRequest.findUnique({ where: { tenantId_openKey: { tenantId, openKey: `${type}:${entityId}` } } });
  if (!open) return;
  const r = await tx.clientChangeRequest.update({ where: { id: open.id }, data: { status: "returned", resolutionReason: "The published client changed. Review the latest values and resubmit." } });
  await historyStep(tx, r, "conflict", actorId, r.resolutionReason!);
  await notify(tx, r, "returned for changes", [r.submitterId, r.currentApproverId], actorId);
}

export async function writeClient(req: FastifyRequest, a: ClientAdapter, input: unknown, entityId?: string, rowIndex?: number, idempotencyKey?: string) {
  // A row index means this came from a spreadsheet, which is the only caller
  // allowed the `bulkCreate` schema (the form's rules, minus the map pin).
  const bulk = rowIndex !== undefined;
  // The Excel import passes its own key (validation token + Excel row), so a
  // retried import returns the first result instead of creating the row again.
  const key = idempotencyKey ?? String(req.headers["x-client-mutation-id"] ?? req.headers["idempotency-key"] ?? randomUUID()) + (rowIndex === undefined ? "" : `:${rowIndex}`);
  const fingerprint = createHash("sha256").update(JSON.stringify({ type: a.type, entityId, input })).digest("hex");
  const result = await atomic(async (tx) => {
    const actor = await activeActor(tx, req.user.tenantId, req.user.sub);
    const level = await permissionFor(actor.tenantId, actor.role, CLIENT_MODULES[a.type]);
    if (!accessAtLeast(level, "write")) fail(403, "Write access is required.");
    if (level !== "full" && req.headers["x-client-approval-version"] !== "1") fail(409, "Update your app to submit client changes for approval.");
    const receipt = await tx.clientWriteReceipt.findUnique({ where: { tenantId_userId_key: { tenantId: actor.tenantId, userId: actor.sub, key } } });
    if (receipt) {
      if (receipt.fingerprint !== fingerprint) fail(409, "Submission key was already used for different changes.");
      return { statusCode: receipt.statusCode, response: receipt.response };
    }
    const { existing, proposed, territoryId } = await prepare(tx, actor, a, input, entityId, bulk);
    let statusCode: number;
    let response: unknown;
    if (level === "full") {
      const row = await publish(tx, actor, a, proposed, existing);
      if (existing) await invalidateOpenEdit(tx, actor.tenantId, a.type, existing.id, actor.sub);
      await tx.approvalStep.create({ data: { tenantId: actor.tenantId, entityType: a.type, entityId: row.id, action: "published_direct", actorId: actor.sub, comment: JSON.stringify({ original: existing, proposed }) } });
      statusCode = existing ? 200 : 201;
      response = a.serialize ? a.serialize(row) : row;
    } else {
      const currentApproverId = await managerFor(tx, actor, a.type);
      const open = existing
        ? await tx.clientChangeRequest.findUnique({
            where: { tenantId_openKey: { tenantId: actor.tenantId, openKey: `${a.type}:${existing.id}` } },
          })
        : null;
      let r: ClientChangeRequest;
      let amended = false;
      if (open) {
        if (open.submitterId !== actor.sub) {
          fail(409, `An unresolved edit (${reference(open.id)}) is already awaiting review for this client.`);
        }
        // Forms submit their full current screen. Preserve fields changed in an
        // earlier pending request unless this edit actually changes that field
        // from the published record; otherwise an unrelated radius correction
        // could silently undo a pending contact or address correction.
        const delta = Object.fromEntries(Object.entries(proposed).filter(([key, value]) =>
          JSON.stringify(existing![key] ?? null) !== JSON.stringify(value ?? null),
        ));
        const mergedProposed = open.operation === "update"
          ? { ...(open.proposed as RecordData), ...delta }
          : proposed;
        const event = open.status === "returned" ? "resubmitted" : "amended";
        r = await tx.clientChangeRequest.update({ where: { id: open.id }, data: {
          proposed: json(mergedProposed), original: json(existing),
          baseVersion: existing.masterVersion, territoryId, currentApproverId,
          revision: { increment: 1 }, status: "pending", submittedAt: new Date(),
          lastReminderAt: null,
          resolutionReason: currentApproverId ? null : "No eligible immediate reporting manager.",
        } });
        await historyStep(tx, r, event, actor.sub, "Updated before review.");
        await routingNotice(tx, r, event);
        amended = true;
      } else {
        r = await tx.clientChangeRequest.create({ data: {
          tenantId: actor.tenantId, clientType: a.type, operation: existing ? "update" : "create",
          entityId: existing?.id ?? null, submitterId: actor.sub, currentApproverId, territoryId,
          proposed: json(proposed), original: json(existing ?? {}), baseVersion: existing?.masterVersion ?? null,
          openKey: existing ? `${a.type}:${existing.id}` : null,
          resolutionReason: currentApproverId ? null : "No eligible immediate reporting manager.",
        } });
        await historyStep(tx, r, "submitted", actor.sub);
        await routingNotice(tx, r, "submitted");
      }
      statusCode = 202;
      response = { outcome: "pending_approval", requestId: r.id, reference: reference(r.id), status: r.status, currentApproverId: r.currentApproverId, resolutionReason: r.resolutionReason, amended };
    }
    await tx.clientWriteReceipt.create({ data: { tenantId: actor.tenantId, userId: actor.sub, key, fingerprint, response: json(response), statusCode } });
    return { statusCode, response };
  });
  wakeClientNotificationWorker();
  return result;
}

/** How good a rep's reading must be to set a client's first location unreviewed. */
export const FIRST_LOCATION_RULES = { maxAccuracyMetres: 50, maxAgeSeconds: 300, maxAheadSeconds: 60 } as const;

const LocationReading = z.object({
  lat: z.number().min(-90).max(90).finite(),
  lng: z.number().min(-180).max(180).finite(),
  accuracy: z.number().positive().finite(),
  capturedAt: z.string().datetime({ offset: true }),
  isMocked: z.boolean().optional(),
});

/**
 * A rep adds the location of a client that has none — typically one an admin
 * imported from Excel, which cannot carry a map pin.
 *
 * Saved immediately, without manager approval, because there is nothing to
 * overwrite and the reading itself is the evidence: it must be a real fix (not
 * mocked), precise (±50 m) and fresh (taken in the last 5 minutes), so the rep
 * has to be standing there. Moving an *existing* location still goes through
 * the normal edit, which needs approval — this refuses with 409 instead.
 *
 * `masterVersion` is deliberately not bumped: a pending edit to the same client
 * would otherwise be bounced as "the record changed" by a location it never
 * touched.
 */
export async function addMissingLocation(req: FastifyRequest, a: ClientAdapter, entityId: string) {
  const parsed = LocationReading.safeParse(req.body);
  if (!parsed.success) fail(400, "A location reading with accuracy and capture time is required.");
  const reading = parsed.data;
  if (reading.isMocked) fail(422, "This location could not be verified. Turn off any fake-location app and try again.");
  if (reading.accuracy > FIRST_LOCATION_RULES.maxAccuracyMetres) {
    fail(422, `GPS is only accurate to ±${Math.round(reading.accuracy)} m. Move outdoors and try again (±${FIRST_LOCATION_RULES.maxAccuracyMetres} m needed).`);
  }
  const age = (Date.now() - Date.parse(reading.capturedAt)) / 1000;
  if (age > FIRST_LOCATION_RULES.maxAgeSeconds || age < -FIRST_LOCATION_RULES.maxAheadSeconds) {
    fail(422, "That location reading is too old. Take a fresh one at the client's place.");
  }
  return atomic(async (tx) => {
    const actor = await activeActor(tx, req.user.tenantId, req.user.sub);
    if (!accessAtLeast(await permissionFor(actor.tenantId, actor.role, CLIENT_MODULES[a.type]), "write")) fail(403, "Write access is required.");
    const existing = await clientTable(tx, a.type).findFirst({ where: { id: entityId, tenantId: actor.tenantId } });
    if (!existing) fail(404, "Client no longer exists.");
    if (existing.latitude != null && existing.longitude != null) {
      fail(409, "This client already has a location. To change it, use Edit — the change goes for approval.");
    }
    const allowed = await writableTerritoryIds(actor);
    if (allowed !== null && !allowed.includes(existing.territoryId ?? "")) fail(403, "This client is outside your mapped Headquarters.");
    // Guarded on the location still being empty, so two reps cannot both "add" it.
    const result = await clientTable(tx, a.type).updateMany({
      where: { id: entityId, tenantId: actor.tenantId, latitude: null },
      data: { latitude: reading.lat, longitude: reading.lng },
    });
    if (result.count !== 1) fail(409, "This client already has a location. To change it, use Edit — the change goes for approval.");
    await tx.approvalStep.create({ data: {
      tenantId: actor.tenantId, entityType: a.type, entityId, action: "location_added", actorId: actor.sub,
      comment: JSON.stringify({ latitude: reading.lat, longitude: reading.lng, accuracy: reading.accuracy, capturedAt: reading.capturedAt }),
    } });
    await tx.mobileSyncChange.create({ data: { tenantId: actor.tenantId, userId: actor.sub, module: CLIENT_MODULES[a.type], entityType: a.type, entityId, operation: "PATCH", payload: { invalidate: true } } });
    const row = await clientTable(tx, a.type).findUnique({ where: { id: entityId }, include: a.include });
    return a.serialize ? a.serialize(row) : row;
  });
}

export function registerClientWrites(app: FastifyInstance, a: ClientAdapter) {
  adapters.set(a.type, a);
  app.addHook("preHandler", async (req, reply) => {
    await app.authenticate(req, reply);
    if (reply.sent) return;
    const required = req.method === "DELETE" ? "full" : "read";
    if (!accessAtLeast(await permissionFor(req.user.tenantId, req.user.role, CLIENT_MODULES[a.type]), required)) fail(403, `${required} client access is required.`);
    const id = (req.params as { id?: string })?.id;
    if (id) {
      const allowed = await writableTerritoryIds(req.user);
      const row = await clientTable(prisma, a.type).findFirst({ where: { id, tenantId: req.user.tenantId, ...(allowed === null ? {} : { territoryId: { in: allowed } }) }, select: { id: true } });
      if (!row) fail(404, "Client is not available in your mapped Headquarters.");
    }
  });
  const preHandler = app.requirePermission(CLIENT_MODULES[a.type], "write");
  registerClientImport(app, a);
  app.post("/", { preHandler }, async (req, reply) => {
    const result = await writeClient(req, a, req.body);
    return reply.code(result.statusCode).send(result.response);
  });
  app.patch("/:id", { preHandler }, async (req, reply) => {
    const result = await writeClient(req, a, req.body, (req.params as { id: string }).id);
    return reply.code(result.statusCode).send(result.response);
  });
  app.post("/:id/location", { preHandler }, async (req, reply) => {
    const result = await addMissingLocation(req, a, (req.params as { id: string }).id);
    return reply.send(result);
  });
  app.post("/bulk", { preHandler }, async (req, reply) => {
    const rows = (req.body as { rows?: unknown })?.rows;
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > 1000) fail(400, "Provide between 1 and 1000 rows.");
    if (await permissionFor(req.user.tenantId, req.user.role, CLIENT_MODULES[a.type]) !== "full" && req.headers["x-client-approval-version"] !== "1") fail(409, "Update your app to import clients for approval.");
    const results: RecordData[] = [];
    for (let i = 0; i < rows.length; i++) {
      try {
        const result = await writeClient(req, a, rows[i], undefined, i);
        results.push({ ...result.response as object, index: i, status: result.statusCode === 202 ? "submitted" : "created" });
      } catch (e) { results.push({ index: i, status: "error", error: (e as Error).message }); }
    }
    return reply.send({ created: results.filter(r => r.status === "created").length, submitted: results.filter(r => r.status === "submitted").length, failed: results.filter(r => r.status === "error").length, results });
  });
}

export async function allowedActions(tx: Tx, actor: AuthContext, r: ClientChangeRequest, reportingEligible?: boolean): Promise<string[]> {
  const type = r.clientType as ClientType;
  const level = await permissionFor(actor.tenantId, actor.role, CLIENT_MODULES[type]);
  if (!accessAtLeast(level, "read")) return [];
  if (actor.sub === r.submitterId) {
    if (r.status === "pending") return ["withdraw"];
    if (r.status === "returned") return accessAtLeast(level, "write") ? ["resubmit", "withdraw"] : ["withdraw"];
    return ["rejected", "withdrawn"].includes(r.status) && accessAtLeast(level, "write") ? ["copy"] : [];
  }
  if (r.status !== "pending") return [];
  const admin = await adminFor(actor, type);
  if (admin || (r.currentApproverId === actor.sub && await eligible(tx, actor.tenantId, actor.sub, type, r.submitterId))
    || (reportingEligible ?? await canReviewDescendant(actor.tenantId, actor.sub, r.submitterId, CLIENT_MODULES[type], tx))) return ["approve", "reject", "return", "escalate", ...(admin ? ["assign"] : [])];
  return [];
}

export async function decide(actorInput: AuthContext, id: string, action: string, input: { comment?: string; revision: number; approverId?: string; proposed?: unknown; geofenceRadiusMeters?: number }) {
  const result = await atomic(async tx => {
    const actor = await activeActor(tx, actorInput.tenantId, actorInput.sub);
    const r = await tx.clientChangeRequest.findFirst({ where: { id, tenantId: actor.tenantId } });
    if (!r) fail(404, "Request not found.");
    if (r.revision !== input.revision) fail(409, "The request changed. Reload before deciding.");
    if (!(await allowedActions(tx, actor, r)).includes(action)) fail(403, "You cannot perform this action on this request.");
    const override = actor.sub !== r.submitterId && actor.sub !== r.currentApproverId;
    const comment = input.comment?.trim() ?? "";
    const reportingDecision = await canReviewDescendant(actor.tenantId, actor.sub, r.submitterId, CLIENT_MODULES[r.clientType as ClientType], tx);
    if (action !== "approve" && (["reject", "return", "escalate", "assign"].includes(action) || override && !reportingDecision) && !comment) fail(400, "Reason or comment is required.");
    if (comment.length > 2000) fail(400, "Reason or comment must be 2,000 characters or fewer.");
    const a = adapterFor(r.clientType);
    const data: Prisma.ClientChangeRequestUpdateInput = {};
    let event = action;
    if (action === "approve" || action === "resubmit") {
      const submitter = await activeActor(tx, r.tenantId, r.submitterId);
      if (!accessAtLeast(await permissionFor(r.tenantId, submitter.role, CLIENT_MODULES[a.type]), "write")) fail(409, "Submitter no longer has write access.");
      const p = await prepare(tx, submitter, a, action === "resubmit" ? input.proposed : r.proposed, r.operation === "update" ? r.entityId : null, false, action === "approve");
      if (action === "approve" && p.existing && p.existing.masterVersion !== r.baseVersion) {
        const returned = await tx.clientChangeRequest.update({ where: { id }, data: { status: "returned", resolutionReason: "The published record changed. Review and resubmit." } });
        await historyStep(tx, returned, "conflict", actor.sub);
        await notify(tx, returned, "returned for changes", [r.submitterId], actor.sub);
        return returned;
      }
      if (action === "approve") {
        if (input.geofenceRadiusMeters !== undefined) {
          // The approver widening (or tightening) the radius while approving.
          if (!["manager", "admin", "super_admin"].includes(actor.role)) fail(403, "Only a manager or admin can set the radius.");
          if (!clientGeofenceRadius.safeParse(input.geofenceRadiusMeters).success) fail(400, `Radius must be between ${CLIENT_GEOFENCE_MIN_METERS} and ${CLIENT_GEOFENCE_MAX_METERS} m.`);
          if (p.proposed.latitude == null && p.existing?.latitude == null) fail(400, "This client has no map pin to set a radius for.");
          p.proposed.geofenceRadiusMeters = input.geofenceRadiusMeters;
        }
        const row = await publish(tx, actor, a, p.proposed, p.existing);
        Object.assign(data, { status: "approved", entityId: row.id, openKey: null, decidedAt: new Date(), resolutionReason: null });
      } else {
        const currentApproverId = await managerFor(tx, submitter, a.type);
        Object.assign(data, { proposed: json(p.proposed), original: json(p.existing ?? {}), baseVersion: p.existing?.masterVersion ?? null, territoryId: p.territoryId, revision: { increment: 1 }, status: "pending", submittedAt: new Date(), lastReminderAt: null, currentApproverId, resolutionReason: currentApproverId ? null : "No eligible immediate reporting manager." });
        event = "resubmitted";
      }
    } else if (action === "escalate" || action === "assign") {
      const holder = await tx.user.findFirst({ where: { id: r.currentApproverId ?? actor.sub, tenantId: actor.tenantId } });
      const next = action === "assign" ? input.approverId : holder?.managerId;
      if (!await eligible(tx, r.tenantId, next ?? null, a.type, r.submitterId) || next === r.currentApproverId) fail(409, "There is no eligible next approver. An administrator must assign this request.");
      const steps = await tx.approvalStep.findMany({ where: { tenantId: r.tenantId, entityType: "client_change", entityId: id, action: "escalate" } });
      if (action === "escalate" && steps.some(s => s.fromUserId === next)) fail(409, "The reporting chain contains a cycle.");
      Object.assign(data, { currentApproverId: next, resolutionReason: null, lastReminderAt: null });
    } else {
      Object.assign(data, { status: action === "return" ? "returned" : action === "reject" ? "rejected" : "withdrawn", resolutionReason: input.comment ?? null });
      if (action !== "return") Object.assign(data, { openKey: null, decidedAt: new Date() });
    }
    const updated = await tx.clientChangeRequest.update({ where: { id }, data });
    await closeApprovalNotifications(tx, actor.tenantId, "client_change", r.id, r.currentApproverId);
    await historyStep(tx, updated, event, actor.sub,
      action === "approve" && input.geofenceRadiusMeters !== undefined
        ? [input.comment?.trim(), `Radius set to ${input.geofenceRadiusMeters} m.`].filter(Boolean).join(" ")
        : input.comment, r.currentApproverId);
    if (["resubmit", "escalate", "assign"].includes(action)) {
      await routingNotice(tx, updated, event, { notifySubmitter: action === "escalate" || action === "assign" });
    }
    else await notify(tx, updated, updated.status, action === "withdraw" ? [r.currentApproverId] : [r.submitterId], actor.sub);
    return updated;
  });
  wakeClientNotificationWorker();
  return result;
}
