import { Prisma, type HrBiometricConnection } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import { localTime } from "./attendance-rules.js";
import { LONG, hashKey, lockBiometric, newKey, remapCodes, reviewText } from "./biometric-sync.service.js";
import { HrError } from "./employees.service.js";
import { dayText, tenantToday, tenantZone, toDate } from "./leave.service.js";
import { localDay } from "./punch-rules.js";

/**
 * Setting up biometric connections, their keys and who each device code is, and
 * what HR sees of the syncs. The sync itself is in biometric-sync.service.ts.
 *
 * As in HRMS, a connection starts as pending. It needs at least one reviewed
 * mapping before it can be switched on, and only then can it have a key.
 */

type Tx = Prisma.TransactionClient;

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD")
  .refine((v) => {
    const d = toDate(v);
    return !Number.isNaN(d.getTime()) && dayText(d) === v;
  }, "Not a valid date");
const id = z.string().min(1).max(64);
const text = (max: number) => z.string().trim().min(1).max(max).refine((v) => !v.includes("\u0000"), "Contains a character that cannot be saved");
const name = text(100).pipe(z.string().min(2, "Give it a name"));
const location = text(200).or(z.literal("").transform(() => null)).nullable();

export const CreateConnection = z
  .object({ code: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, "Use letters, numbers, dots, - or _"), name, location: location.optional() })
  .strict();
export const UpdateConnection = z.object({ name, location, status: z.enum(["active", "paused", "revoked"]) }).partial().strict();
export const CreateKey = z.object({ name, expiresOn: day.nullable().optional() }).strict();
export const SaveMappings = z
  .object({
    // Codes are text: "0007" and "7" are different people.
    mappings: z.array(z.object({ code: text(100), employeeCode: text(100).optional(), userId: id.optional(), fromDate: day, toDate: day.nullable().optional() }).strict()).min(1).max(1000),
    preview: z.boolean().default(false),
  })
  .strict();
export const EndMapping = z.object({ toDate: day }).strict();
export const UsePunches = z.object({ userId: id, date: day }).strict();
const paging = { page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) };
export const PageQuery = z.object(paging);
export const BatchQuery = z.object({ ...paging, status: z.enum(["success", "partial", "failed"]).optional() });

const taken = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

async function load(tx: Tx, tenantId: string, connectionId: string) {
  const c = await tx.hrBiometricConnection.findFirst({ where: { id: connectionId, tenantId } });
  if (!c) throw new HrError(404, "NOT_FOUND", "That connection was not found.");
  return c;
}

/* ------------------------------------------------------------ connections */

const present = (c: HrBiometricConnection) => ({
  id: c.id, code: c.code, name: c.name, location: c.location, status: c.status, activatedAt: c.activatedAt,
  lastSeenAt: c.lastSeenAt, lastPunchAt: c.lastPunchAt, hostName: c.hostName, agentVersion: c.agentVersion,
});

export async function listConnections(tenantId: string) {
  const [rows, unmapped] = await Promise.all([
    prisma.hrBiometricConnection.findMany({
      where: { tenantId }, orderBy: [{ name: "asc" }, { id: "asc" }],
      include: { _count: { select: { mappings: true } }, keys: { orderBy: { createdAt: "desc" } } },
    }),
    prisma.hrBiometricPunch.findMany({ where: { tenantId, userId: null }, distinct: ["connectionId", "code"], select: { connectionId: true } }),
  ]);
  return rows.map((c) => ({
    ...present(c), mappings: c._count.mappings, unmappedCodes: unmapped.filter((u) => u.connectionId === c.id).length,
    keys: c.keys.map((k) => ({ id: k.id, name: k.name, prefix: k.keyPrefix, expiresAt: k.expiresAt, lastUsedAt: k.lastUsedAt, revokedAt: k.revokedAt, createdAt: k.createdAt })),
  }));
}

export async function createConnection(tenantId: string, input: z.output<typeof CreateConnection>) {
  try {
    return present(await prisma.hrBiometricConnection.create({ data: { tenantId, ...input } }));
  } catch (e) {
    if (taken(e)) throw new HrError(409, "DUPLICATE", "Another connection already uses that code.", { field: "code" });
    throw e;
  }
}

export async function updateConnection(actor: AuthContext, connectionId: string, input: z.output<typeof UpdateConnection>) {
  const { tenantId, sub } = actor;
  return prisma.$transaction(async (tx) => {
    await lockBiometric(tx, tenantId);
    const current = await load(tx, tenantId, connectionId);
    const { status } = input;
    // HRMS could switch a revoked connection back on, and its old keys worked again.
    if (status && current.status === "revoked") throw new HrError(409, "REVOKED", "A revoked connection cannot be used again. Add a new one.");
    if (status === "active") {
      const today = toDate(await tenantToday(tx, tenantId));
      const ready = await tx.hrBiometricMapping.count({ where: { connectionId, OR: [{ toDate: null }, { toDate: { gte: today } }] } });
      if (!ready) throw new HrError(409, "NO_MAPPINGS", "Add at least one person's device code before switching this on.");
    }
    if (status === "paused" && current.status === "pending") throw new HrError(409, "NOT_ACTIVE", "This connection has not been switched on yet.");
    if (status === "revoked") await tx.hrBiometricKey.updateMany({ where: { connectionId, revokedAt: null }, data: { revokedAt: new Date() } });
    return present(await tx.hrBiometricConnection.update({
      where: { id: connectionId }, data: { ...input, ...(status === "active" && current.status !== "active" ? { activatedAt: new Date(), activatedById: sub } : {}) },
    }));
  }, LONG);
}

/** The only time the key is shown. */
export async function createKey(actor: AuthContext, connectionId: string, input: z.output<typeof CreateKey>) {
  const { tenantId, sub } = actor;
  return prisma.$transaction(async (tx) => {
    await lockBiometric(tx, tenantId);
    const connection = await load(tx, tenantId, connectionId);
    if (connection.status !== "active") throw new HrError(409, "CONNECTION_NOT_ACTIVE", "Switch the connection on before making a key for it.");
    if (input.expiresOn && input.expiresOn <= (await tenantToday(tx, tenantId))) {
      throw new HrError(400, "BAD_DATE", "Choose an expiry date after today.", { field: "expiresOn" });
    }
    const key = newKey();
    const row = await tx.hrBiometricKey.create({
      data: {
        tenantId, connectionId, name: input.name, keyHash: hashKey(key), keyPrefix: key.slice(0, 13),
        expiresAt: input.expiresOn ? toDate(input.expiresOn) : null, createdById: sub,
      },
    });
    return { id: row.id, connectionId, name: row.name, key };
  }, LONG);
}

export async function revokeKey(tenantId: string, keyId: string) {
  const row = await prisma.hrBiometricKey.findFirst({ where: { id: keyId, tenantId }, select: { id: true, name: true } });
  if (!row) throw new HrError(404, "NOT_FOUND", "That key was not found.");
  await prisma.hrBiometricKey.updateMany({ where: { id: keyId, revokedAt: null }, data: { revokedAt: new Date() } });
  return row;
}

/* --------------------------------------------------------------- mappings */

export async function listMappings(tenantId: string, connectionId: string) {
  return prisma.$transaction(async (tx) => {
    await load(tx, tenantId, connectionId);
    const [rows, unmapped] = [
      await tx.hrBiometricMapping.findMany({
        where: { tenantId, connectionId }, orderBy: [{ code: "asc" }, { fromDate: "desc" }],
        include: { user: { select: { id: true, name: true, employeeProfile: { select: { employeeCode: true } } } } },
      }),
      await tx.hrBiometricPunch.groupBy({
        by: ["code"], where: { tenantId, connectionId, userId: null }, _count: { _all: true }, _min: { punchedAt: true }, _max: { punchedAt: true },
        orderBy: { _max: { punchedAt: "desc" } }, take: 500,
      }),
    ];
    const zone = await tenantZone(tx, tenantId);
    return {
      items: rows.map((m) => ({
        id: m.id, code: m.code, user: { id: m.user.id, name: m.user.name, employeeCode: m.user.employeeProfile?.employeeCode ?? null },
        fromDate: dayText(m.fromDate), toDate: m.toDate && dayText(m.toDate),
      })),
      unmapped: unmapped.map((u) => ({ code: u.code, punches: u._count._all, firstDay: localDay(u._min.punchedAt!, zone), lastDay: localDay(u._max.punchedAt!, zone) })),
    };
  });
}

/** People who can be mapped: anybody with an employee record, including leavers with older punches. */
export async function mappablePeople(tenantId: string) {
  const rows = await prisma.user.findMany({
    where: { tenantId, employeeProfile: { isNot: null } },
    select: { id: true, name: true, employeeProfile: { select: { employeeCode: true } } }, orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  return rows.map((u) => ({ id: u.id, name: u.name, employeeCode: u.employeeProfile!.employeeCode }));
}

/** A mapping decides whose attendance the punches become, so nobody sets their own. */
function assertNotOwn(actor: AuthContext, userId: string) {
  if (userId === actor.sub && actor.role !== "super_admin") {
    throw new HrError(403, "OWN_MAPPING", "You cannot change your own device code. Ask another admin.");
  }
}

/** Saves every row or none. HRMS imported row by row, so a bad row left half a file behind. */
export async function saveMappings(actor: AuthContext, connectionId: string, input: z.output<typeof SaveMappings>) {
  const { tenantId, sub } = actor;
  return prisma.$transaction(async (tx) => {
    await lockBiometric(tx, tenantId);
    const connection = await load(tx, tenantId, connectionId);
    if (connection.status === "revoked") throw new HrError(409, "REVOKED", "This connection was revoked.");
    const codes = [...new Set(input.mappings.map((m) => m.code))];
    const [existing, people] = await Promise.all([
      tx.hrBiometricMapping.findMany({ where: { connectionId, code: { in: codes } } }),
      tx.employeeProfile.findMany({ where: { tenantId }, select: { userId: true, employeeCode: true } }),
    ]);
    const byId = new Set(people.map((p) => p.userId));
    const byCode = new Map(people.map((p) => [p.employeeCode, p.userId]));
    const spans = new Map<string, Array<{ from: string; to: string }>>();
    const span = (code: string, from: string, to: string | null) => {
      const list = spans.get(code) ?? [];
      spans.set(code, list);
      return { list, value: { from, to: to ?? "9999-12-31" } };
    };
    for (const m of existing) {
      const { list, value } = span(m.code, dayText(m.fromDate), m.toDate && dayText(m.toDate));
      list.push(value);
    }

    const problems: Array<{ row: number; message: string }> = [];
    const ready: Prisma.HrBiometricMappingCreateManyInput[] = [];
    input.mappings.forEach((m, row) => {
      const fail = (message: string) => void problems.push({ row, message });
      const userId = m.userId ? (byId.has(m.userId) ? m.userId : null) : byCode.get(m.employeeCode ?? "") ?? null;
      if (!userId) return fail(m.userId || !m.employeeCode ? "That person was not found." : `No employee has the code ${m.employeeCode}.`);
      if (userId === sub && actor.role !== "super_admin") return fail("You cannot set your own device code. Ask another admin.");
      if (m.toDate && m.toDate < m.fromDate) return fail("The last day cannot be before the first day.");
      const { list, value } = span(m.code, m.fromDate, m.toDate ?? null);
      if (list.some((o) => value.from <= o.to && o.from <= value.to)) return fail(`The code ${m.code} already belongs to somebody on some of those dates. End that first.`);
      list.push(value);
      ready.push({ tenantId, connectionId, code: m.code, userId, fromDate: toDate(m.fromDate), toDate: m.toDate ? toDate(m.toDate) : null, createdById: sub, updatedById: sub });
    });
    if (input.preview) return { saved: 0, ready: ready.length, problems, applied: null };
    if (problems.length) {
      const message = input.mappings.length === 1 ? problems[0]!.message : `${problems.length} of ${input.mappings.length} rows need fixing. Nothing was saved.`;
      throw new HrError(400, "MAPPING_HAS_ERRORS", message, { problems: problems.slice(0, 200) });
    }
    await tx.hrBiometricMapping.createMany({ data: ready });
    return { saved: ready.length, ready: ready.length, problems, applied: await remapCodes(tx, tenantId, connectionId, codes) };
  }, LONG);
}

async function ownedMapping(tx: Tx, actor: AuthContext, mappingId: string) {
  const m = await tx.hrBiometricMapping.findFirst({ where: { id: mappingId, tenantId: actor.tenantId } });
  if (!m) throw new HrError(404, "NOT_FOUND", "That device code was not found.");
  assertNotOwn(actor, m.userId);
  return m;
}

/** The last day the code belongs to this person. It can then go to somebody else from the next day. */
export async function endMapping(actor: AuthContext, mappingId: string, input: z.output<typeof EndMapping>) {
  const { tenantId, sub } = actor;
  return prisma.$transaction(async (tx) => {
    await lockBiometric(tx, tenantId);
    const m = await ownedMapping(tx, actor, mappingId);
    if (input.toDate < dayText(m.fromDate)) throw new HrError(400, "BAD_DATE", "The last day cannot be before the first day. Delete it if it was a mistake.", { field: "toDate" });
    // Only ever shorter, so it can never overlap whoever has the code next.
    if (m.toDate && input.toDate > dayText(m.toDate)) throw new HrError(409, "ALREADY_ENDED", "This has already ended. Add the code again for the later dates.", { field: "toDate" });
    await tx.hrBiometricMapping.update({ where: { id: m.id }, data: { toDate: toDate(input.toDate), updatedById: sub } });
    return { userId: m.userId, code: m.code, applied: await remapCodes(tx, tenantId, m.connectionId, [m.code]) };
  }, LONG);
}

/** For a mistake: the punches are taken back from this person, with the attendance they made. */
export async function deleteMapping(actor: AuthContext, mappingId: string) {
  const { tenantId } = actor;
  return prisma.$transaction(async (tx) => {
    await lockBiometric(tx, tenantId);
    const m = await ownedMapping(tx, actor, mappingId);
    await tx.hrBiometricMapping.delete({ where: { id: m.id } });
    return { userId: m.userId, code: m.code, applied: await remapCodes(tx, tenantId, m.connectionId, [m.code]) };
  }, LONG);
}

/* ---------------------------------------------------------------- history */

export async function listBatches(tenantId: string, query: z.infer<typeof BatchQuery>) {
  const where = { tenantId, ...(query.status ? { status: query.status } : {}) };
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [total, rows, recent] = await Promise.all([
    prisma.hrBiometricBatch.count({ where }),
    prisma.hrBiometricBatch.findMany({
      where, include: { connection: { select: { name: true } } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (query.page - 1) * query.pageSize, take: query.pageSize,
    }),
    prisma.hrBiometricBatch.groupBy({ by: ["status"], where: { tenantId, createdAt: { gte: since } }, _count: { _all: true } }),
  ]);
  const count = (status: string) => recent.find((r) => r.status === status)?._count._all ?? 0;
  return {
    total, page: query.page, pageSize: query.pageSize,
    last30Days: { success: count("success"), partial: count("partial"), failed: count("failed") },
    items: rows.map(({ tenantId: _t, connection, ...b }) => ({ ...b, connectionName: connection.name })),
  };
}

/** A batch, and the punches it was the last to add or change. */
export async function getBatch(tenantId: string, batchId: string) {
  const batch = await prisma.hrBiometricBatch.findFirst({ where: { id: batchId, tenantId }, include: { connection: { select: { name: true } } } });
  if (!batch) throw new HrError(404, "NOT_FOUND", "That sync was not found.");
  const [zone, punches] = await Promise.all([
    tenantZone(prisma, tenantId),
    prisma.hrBiometricPunch.findMany({
      where: { tenantId, lastBatchId: batch.id }, orderBy: [{ punchedAt: "asc" }, { id: "asc" }], take: 500,
      include: { user: { select: { name: true } }, _count: { select: { revisions: true } } },
    }),
  ]);
  const { tenantId: _t, connection, ...rest } = batch;
  return {
    batch: { ...rest, connectionName: connection.name },
    punches: punches.map((p) => ({
      id: p.id, code: p.code, person: p.user?.name ?? null, date: localDay(p.punchedAt, zone), time: localTime(p.punchedAt, zone),
      day: dayText(p.day), direction: p.direction, deviceName: p.deviceName, corrections: p._count.revisions,
    })),
  };
}

/** Days HR must check. A day marked by hand is settled, so it leaves the list. */
export async function listReviews(tenantId: string, query: z.infer<typeof PageQuery>) {
  const open = Prisma.sql`FROM "HrBiometricReview" r WHERE r."tenantId" = ${tenantId} AND NOT EXISTS (
    SELECT 1 FROM "HrAttendance" a WHERE a."tenantId" = r."tenantId" AND a."userId" = r."userId" AND a."date" = r."date")`;
  const [[{ count }], found, zone] = await Promise.all([
    prisma.$queryRaw<[{ count: number }]>`SELECT count(*)::int AS count ${open}`,
    prisma.$queryRaw<Array<{ id: string }>>`SELECT r."id" ${open} ORDER BY r."date" DESC, r."id" LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`,
    tenantZone(prisma, tenantId),
  ]);
  const rows = await prisma.hrBiometricReview.findMany({
    where: { id: { in: found.map((r) => r.id) } }, orderBy: [{ date: "desc" }, { id: "asc" }],
    include: { user: { select: { id: true, name: true, employeeProfile: { select: { employeeCode: true } } } } },
  });
  const punches = rows.length
    ? await prisma.hrBiometricPunch.findMany({
      where: { tenantId, OR: rows.map((r) => ({ userId: r.userId, day: r.date })) }, orderBy: [{ punchedAt: "asc" }, { id: "asc" }],
      select: { userId: true, day: true, punchedAt: true, direction: true },
    })
    : [];
  return {
    total: count, page: query.page, pageSize: query.pageSize,
    items: rows.map((r) => ({
      id: r.id, date: dayText(r.date), reason: reviewText(r.reason),
      user: { id: r.user.id, name: r.user.name, employeeCode: r.user.employeeProfile?.employeeCode ?? "" },
      punches: punches.filter((p) => p.userId === r.userId && dayText(p.day) === dayText(r.date))
        .map((p) => ({ date: localDay(p.punchedAt, zone), time: localTime(p.punchedAt, zone), direction: p.direction })),
    })),
  };
}
