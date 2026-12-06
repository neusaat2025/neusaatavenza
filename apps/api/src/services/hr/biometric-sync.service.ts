import { createHash, randomBytes } from "node:crypto";
import type { HrBiometricBatch, HrPunchDirection, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import { getTenantEntitlements } from "../entitlements/entitlements.service.js";
import { HrError } from "./employees.service.js";
import { keepDeviceRecord } from "./field-attendance.service.js";
import { recheckFieldDay } from "./field-policy.js";
import { approvedPayslip, assertPayOpen } from "./payroll/pay-lock.js";
import { dayText, tenantZone, toDate } from "./leave.service.js";
import { FUTURE_ALLOWED, OLDEST_ACCEPTED, REVIEW_TEXT, assignDays, buildDay, localDay, syncStart, type ReviewReason } from "./punch-rules.js";
import { activeShiftRules, findShift } from "./shifts.service.js";

/**
 * Biometric punches in, attendance out (Enterprise).
 *
 * Everything that changes punches, mappings or the attendance built from them
 * takes one lock per company, so two sites can never build the same day from
 * half of its punches. A batch is saved completely or not at all.
 *
 * A day HR marked by hand or uploaded is never changed. HRMS overwrote it.
 */

type Tx = Prisma.TransactionClient;

export const lockBiometric = (tx: Tx, tenantId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:hr-biometric`}))`;
export const LONG = { timeout: 120_000, maxWait: 30_000 };

/* ------------------------------------------------------------------- keys */

const KEY_PREFIX = "avzbio_";
export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");
export const newKey = () => `${KEY_PREFIX}${randomBytes(32).toString("hex")}`;

export interface SyncCaller { tenantId: string; connectionId: string; code: string; keyId: string; keyName: string }

/** There is no signed-in user here, so the plan and subscription are checked from the key. */
export async function authenticateKey(key: unknown, connectionCode: unknown): Promise<SyncCaller> {
  const refuse = (message: string) => new HrError(401, "INVALID_KEY", message);
  if (typeof key !== "string" || !key.startsWith(KEY_PREFIX) || key.length > 200) throw refuse("A valid X-API-Key header is needed.");
  const row = await prisma.hrBiometricKey.findUnique({ where: { keyHash: hashKey(key) }, include: { connection: true } });
  if (!row) throw refuse("A valid X-API-Key header is needed.");
  if (row.revokedAt) throw refuse("This key was revoked.");
  if (row.expiresAt && row.expiresAt <= new Date()) throw refuse("This key has expired.");

  const plan = await getTenantEntitlements(row.tenantId);
  if (!plan || plan.status === "suspended" || plan.status === "expired") {
    throw new HrError(403, "TENANT_INACTIVE", "The organisation's subscription is not active.");
  }
  if (plan.blockedModules.has("hr_biometric")) throw new HrError(403, "FEATURE_NOT_ENABLED", "Biometric devices are not included in the organisation's plan.");
  if (row.connection.status !== "active") throw new HrError(403, "CONNECTION_NOT_ACTIVE", "This connection is not active in Avenza.");
  if (connectionCode !== row.connection.code) throw new HrError(403, "WRONG_CONNECTION", "This key belongs to a different connection.");

  const now = new Date();
  await Promise.all([
    prisma.hrBiometricKey.updateMany({ where: { id: row.id }, data: { lastUsedAt: now } }),
    prisma.hrBiometricConnection.updateMany({ where: { id: row.connectionId }, data: { lastSeenAt: now } }),
  ]);
  return { tenantId: row.tenantId, connectionId: row.connectionId, code: row.connection.code, keyId: row.id, keyName: row.name };
}

/** Where the agent should start reading. */
export async function watermark(caller: SyncCaller) {
  const now = new Date();
  const [connection, mappings] = await Promise.all([
    prisma.hrBiometricConnection.findUniqueOrThrow({ where: { id: caller.connectionId }, select: { lastPunchAt: true, lastFullCheckAt: true } }),
    prisma.hrBiometricMapping.count({ where: { connectionId: caller.connectionId, toDate: null } }),
  ]);
  const { from, full } = syncStart(connection, now);
  return { watermark: from.toISOString(), fullCheck: full, lastPunchAt: connection.lastPunchAt, activeMappingCount: mappings, serverTime: now.toISOString() };
}

/* ------------------------------------------------------------------ input */

// The database cannot store this character, and one bad row must not stop a batch.
const clean = (max: number) => z.string().trim().max(max).refine((v) => !v.includes("\u0000"), "Contains a character that cannot be saved");
const instant = z.string().datetime({ offset: true, message: "Needs a time zone, for example +05:30" }).transform((v) => new Date(v));
const optional = (max: number) => clean(max).nullish().transform((v) => v || null);

const Punch = z.object({
  sourceRecordId: clean(200).pipe(z.string().min(1, "Missing")),
  sourceUpdatedAt: instant.nullish().transform((v) => v ?? null),
  employeeCode: clean(100).pipe(z.string().min(1, "Missing")),
  punchTime: instant,
  direction: z.enum(["in", "out", "unknown"]).nullish().transform((v) => v ?? "unknown"),
  deviceId: optional(100),
  deviceLocation: optional(200),
  verifyMode: optional(50),
});
type PunchInput = z.output<typeof Punch>;

export const SyncBatch = z.object({
  connectionCode: z.string(),
  batchId: clean(100).pipe(z.string().min(1)),
  cursor: optional(500),
  hostName: optional(200),
  agentVersion: optional(50),
  syncFrom: instant.nullish(),
  syncTo: instant.nullish(),
  /** True on the last batch of a run, so a full check counts only when it finished. */
  lastBatch: z.boolean().default(false),
  /** Each punch is checked on its own, so one bad row cannot block the rest for ever. */
  punches: z.array(z.unknown()).min(1).max(500),
});

type Rejection = { sourceRecordId: string | null; reason: string };

function sortPunches(raw: unknown[], now: number): { accepted: PunchInput[]; rejected: Rejection[] } {
  const accepted = new Map<string, PunchInput>();
  const rejected: Rejection[] = [];
  for (const item of raw) {
    const result = Punch.safeParse(item);
    if (!result.success) {
      const id = (item as { sourceRecordId?: unknown } | null)?.sourceRecordId;
      const issue = result.error.issues[0]!;
      rejected.push({ sourceRecordId: typeof id === "string" ? id.replaceAll("\u0000", "").slice(0, 200) : null, reason: `${issue.path.join(".")}: ${issue.message}`.slice(0, 200) });
      continue;
    }
    const p = result.data, at = p.punchTime.getTime();
    if (at > now + FUTURE_ALLOWED || at < now - OLDEST_ACCEPTED) {
      rejected.push({ sourceRecordId: p.sourceRecordId, reason: at > now ? "The time is in the future. Check the device's clock." : "The punch is more than 90 days old." });
      continue;
    }
    const same = accepted.get(p.sourceRecordId);
    if (!same || !isOlder(p, same)) accepted.set(p.sourceRecordId, p);
  }
  return { accepted: [...accepted.values()], rejected };
}

/** Both have an update time, and `a` was updated first. */
const isOlder = (a: { sourceUpdatedAt: Date | null }, b: { sourceUpdatedAt: Date | null }) =>
  !!a.sourceUpdatedAt && !!b.sourceUpdatedAt && a.sourceUpdatedAt < b.sourceUpdatedAt;

/* ------------------------------------------------------------ attendance */

/** What changed: whose punches, around when, and the days they were on. */
export class Changes {
  readonly people = new Map<string, { from: number; to: number; days: Set<string> }>();
  add(userId: string | null, at: Date, day: string) {
    if (!userId) return;
    const time = at.getTime();
    const p = this.people.get(userId) ?? { from: time, to: time, days: new Set<string>() };
    p.from = Math.min(p.from, time);
    p.to = Math.max(p.to, time);
    p.days.add(day);
    this.people.set(userId, p);
  }
}

export interface Applied { daysSaved: number; daysForReview: number; daysKept: number }
const DAY = 86_400_000;

/**
 * Works out the days again around what changed, then builds attendance for
 * every day that gained, lost or changed a punch.
 */
export async function applyChanges(tx: Tx, tenantId: string, changes: Changes): Promise<Applied> {
  const zone = await tenantZone(tx, tenantId);
  for (const [userId, change] of changes.people) {
    // Two extra days before, so each stretch of work is read from its start.
    const punches = await tx.hrBiometricPunch.findMany({
      where: { tenantId, userId, punchedAt: { gte: new Date(change.from - 3 * DAY), lte: new Date(change.to + 2 * DAY) } },
      orderBy: [{ punchedAt: "asc" }, { id: "asc" }],
      select: { id: true, punchedAt: true, direction: true, day: true },
    });
    const days = assignDays(punches.map((p) => ({ at: p.punchedAt, direction: p.direction })), zone);
    for (const [i, p] of punches.entries()) {
      const before = dayText(p.day), after = days[i]!;
      if (before === after || p.punchedAt.getTime() < change.from - DAY) continue;
      await tx.hrBiometricPunch.update({ where: { id: p.id }, data: { day: toDate(after) } });
      change.days.add(before).add(after);
    }
  }
  return buildDays(tx, tenantId, zone, changes);
}

type Built =
  | { kind: "empty" }
  | { kind: "review"; reason: string }
  | { kind: "day"; data: Omit<Prisma.HrAttendanceUncheckedCreateInput, "tenantId" | "userId" | "date"> };

async function buildDays(tx: Tx, tenantId: string, zone: string, changes: Changes, replaceManual = false): Promise<Applied> {
  const result: Applied = { daysSaved: 0, daysForReview: 0, daysKept: 0 };
  const userIds = [...changes.people.keys()];
  if (!userIds.length) return result;
  const allDays = [...new Set([...changes.people.values()].flatMap((p) => [...p.days]))].map(toDate);
  const [shifts, profiles, punches] = await Promise.all([
    activeShiftRules(tx, tenantId),
    tx.employeeProfile.findMany({ where: { tenantId, userId: { in: userIds } }, select: { userId: true, joiningDate: true, exitDate: true, status: true } }),
    tx.hrBiometricPunch.findMany({
      where: { tenantId, userId: { in: userIds }, day: { in: allDays } }, orderBy: [{ punchedAt: "asc" }, { id: "asc" }],
      select: { userId: true, day: true, punchedAt: true, direction: true },
    }),
  ]);
  const profileOf = new Map(profiles.map((p) => [p.userId, p]));
  const punchesOf = new Map<string, Array<{ at: Date; direction: HrPunchDirection }>>();
  for (const p of punches) {
    const key = `${p.userId}:${dayText(p.day)}`;
    punchesOf.set(key, [...(punchesOf.get(key) ?? []), { at: p.punchedAt, direction: p.direction }]);
  }

  const build = (userId: string, day: string): Built => {
    const own = punchesOf.get(`${userId}:${day}`);
    if (!own) return { kind: "empty" };
    const profile = profileOf.get(userId);
    const working = profile && (profile.status === "active" || profile.status === "on_leave" || profile.exitDate);
    if (!working || day < dayText(profile.joiningDate) || (profile.exitDate && day > dayText(profile.exitDate))) return { kind: "review", reason: "not_employed" };
    const times = buildDay(own, zone, shifts);
    if ("review" in times) return { kind: "review", reason: times.review };
    const { checkIn, checkOut } = times;
    const workedHours = checkOut ? Math.round(((checkOut.getTime() - checkIn.getTime()) / 3_600_000) * 100) / 100 : null;
    // As in HRMS: less than half of the shift's minimum hours is a half day.
    const match = findShift(day, "present", { checkIn, checkOut }, zone, shifts);
    const half = workedHours !== null && !!match && workedHours < match.shift.minHours / 2;
    return {
      kind: "day",
      data: {
        status: half ? "half_day" : "present", checkIn, checkOut, workedHours, source: "biometric", notes: null, markedById: null,
        shiftId: match?.shift.id ?? null, lateMinutes: match?.lateMinutes ?? 0,
        isLessHours: !half && !!match?.isLessHours, beyondShiftHours: match?.beyondShiftHours ?? 0,
      },
    };
  };

  // In a fixed order, and before the attendance, see recheckFieldDay.
  for (const [userId, { days }] of [...changes.people].sort(([a], [b]) => a.localeCompare(b))) {
    for (const day of [...days].sort()) {
      const date = toDate(day);
      await recheckFieldDay(tx, tenantId, userId, date);
      const built = build(userId, day);
      if (replaceManual) await assertPayOpen(tx, tenantId, userId, date);
      else if (await approvedPayslip(tx, tenantId, userId, date)) {
        // The punches are kept. The paid day stays as it is, and HR is told if they disagree.
        const saved = await tx.hrAttendance.findUnique({ where: { tenantId_userId_date: { tenantId, userId, date } } });
        const agrees = saved
          ? saved.source !== "biometric" || (built.kind === "day" && saved.status === built.data.status
            && saved.checkIn?.getTime() === (built.data.checkIn as Date | null)?.getTime() && saved.checkOut?.getTime() === (built.data.checkOut as Date | null)?.getTime())
          : built.kind === "empty";
        if (agrees) {
          if (saved) result.daysKept++;
          await tx.hrBiometricReview.deleteMany({ where: { tenantId, userId, date, reason: "payroll_approved" } });
        } else {
          await tx.hrBiometricReview.upsert({
            where: { tenantId_userId_date: { tenantId, userId, date } },
            create: { tenantId, userId, date, reason: "payroll_approved" }, update: { reason: "payroll_approved" },
          });
          result.daysForReview++;
        }
        continue;
      }
      if (replaceManual && built.kind !== "day") {
        throw built.kind === "empty"
          ? new HrError(404, "NO_PUNCHES", "There are no device punches for that day.")
          : new HrError(409, "NEEDS_REVIEW", `${reviewText(built.reason)} Enter the day by hand instead.`);
      }
      if (built.kind === "day") {
        // Both steps are safe if HR marks the same day at this moment: their entry stays.
        const added = await tx.hrAttendance.createMany({ data: [{ tenantId, userId, date, ...built.data }], skipDuplicates: true });
        const saved = added.count || (await tx.hrAttendance.updateMany({
          where: { tenantId, userId, date, ...(replaceManual ? {} : { source: "biometric" as const }) }, data: built.data,
        })).count;
        if (saved) result.daysSaved++;
        else result.daysKept++;
      } else {
        // Nothing built by a device stays behind when its punches have gone or are unclear.
        await tx.hrAttendance.deleteMany({ where: { tenantId, userId, date, source: "biometric" } });
      }
      const byHand = built.kind === "review" && (await tx.hrAttendance.count({ where: { tenantId, userId, date } })) > 0;
      if (built.kind === "review" && !byHand) {
        await tx.hrBiometricReview.upsert({
          where: { tenantId_userId_date: { tenantId, userId, date } },
          create: { tenantId, userId, date, reason: built.reason }, update: { reason: built.reason },
        });
        result.daysForReview++;
      } else {
        if (byHand) result.daysKept++;
        await tx.hrBiometricReview.deleteMany({ where: { tenantId, userId, date } });
      }
    }
  }
  return result;
}

export const reviewText = (reason: string) =>
  reason === "not_employed" ? "This person was not employed on that date."
  : reason === "payroll_approved" ? "Payroll for this day is already approved, so the punches were not used."
  : REVIEW_TEXT[reason as ReviewReason] ?? "The punches are not clear.";

/** HR chose the device's times for a day, in place of what is saved. */
export async function usePunches(actor: AuthContext, userId: string, date: string) {
  const { tenantId, sub } = actor;
  if (userId === sub && actor.role !== "super_admin") throw new HrError(403, "OWN_ATTENDANCE", "You cannot change your own attendance. Ask another admin.");
  return prisma.$transaction(async (tx) => {
    await lockBiometric(tx, tenantId);
    const user = await tx.user.findFirst({ where: { id: userId, tenantId }, select: { id: true } });
    if (!user) throw new HrError(404, "NOT_FOUND", "That person was not found.");
    const changes = new Changes();
    changes.add(userId, toDate(date), date);
    await keepDeviceRecord(tx, actor, userId, toDate(date));
    return buildDays(tx, tenantId, await tenantZone(tx, tenantId), changes, true);
  }, LONG);
}

/* ---------------------------------------------------------------- mapping */

type MappingRow = { code: string; userId: string; fromDate: Date; toDate: Date | null };

export function mappingLookup(mappings: MappingRow[]) {
  const byCode = new Map<string, MappingRow[]>();
  for (const m of mappings) byCode.set(m.code, [...(byCode.get(m.code) ?? []), m]);
  return (code: string, day: string) =>
    byCode.get(code)?.find((m) => dayText(m.fromDate) <= day && (!m.toDate || day <= dayText(m.toDate)))?.userId ?? null;
}

/**
 * After a mapping changes, gives the punches already received to the right
 * person and corrects both people's attendance. HRMS left them as they were,
 * so punches from before a code was mapped never became attendance.
 */
export async function remapCodes(tx: Tx, tenantId: string, connectionId: string, codes: string[]): Promise<Applied & { punches: number }> {
  const zone = await tenantZone(tx, tenantId);
  const where = { tenantId, connectionId, code: { in: codes } };
  const [mappings, punches] = await Promise.all([
    tx.hrBiometricMapping.findMany({ where, select: { code: true, userId: true, fromDate: true, toDate: true } }),
    tx.hrBiometricPunch.findMany({ where, select: { id: true, code: true, punchedAt: true, userId: true, day: true } }),
  ]);
  const ownerOf = mappingLookup(mappings);
  const changes = new Changes();
  const moved = new Map<string | null, string[]>();
  for (const p of punches) {
    const owner = ownerOf(p.code, localDay(p.punchedAt, zone));
    if (owner === p.userId) continue;
    changes.add(p.userId, p.punchedAt, dayText(p.day));
    changes.add(owner, p.punchedAt, dayText(p.day));
    moved.set(owner, [...(moved.get(owner) ?? []), p.id]);
  }
  let count = 0;
  for (const [userId, ids] of moved) {
    for (let i = 0; i < ids.length; i += 5000) {
      count += (await tx.hrBiometricPunch.updateMany({ where: { id: { in: ids.slice(i, i + 5000) } }, data: { userId } })).count;
    }
  }
  return { punches: count, ...(await applyChanges(tx, tenantId, changes)) };
}

/* ------------------------------------------------------------------- sync */

const receipt = (b: HrBiometricBatch, duplicateBatch: boolean) => ({
  status: b.status, duplicateBatch, acknowledgedCursor: b.cursor,
  added: b.added, updated: b.updated, unchanged: b.unchanged,
  daysSaved: b.daysSaved, daysForReview: b.daysForReview, daysKept: b.daysKept,
  unmappedCodes: b.unmappedCodes, rejected: b.rejected as Rejection[],
});

export async function saveBatch(caller: SyncCaller, input: z.output<typeof SyncBatch>) {
  try {
    return await prisma.$transaction((tx) => saveBatchTx(tx, caller, input), LONG);
  } catch (e) {
    if (e instanceof HrError) throw e;
    // Nothing was saved. Kept for HR to see, without the error's own text, which
    // can hold punch data. The same batch can be sent again: HRMS refused it for
    // ever, and the agent then sent nothing else.
    const { connectionId, tenantId } = caller;
    const data = { status: "failed" as const, error: "The batch could not be saved. The agent will send it again.", received: input.punches.length };
    const at = { connectionId, batchId: input.batchId };
    const added = await prisma.hrBiometricBatch.createMany({
      data: [{ tenantId, ...at, ...data, hostName: input.hostName, agentVersion: input.agentVersion }], skipDuplicates: true,
    }).catch(() => null);
    // Never turns a batch that another request just saved into a failed one.
    if (added?.count === 0) await prisma.hrBiometricBatch.updateMany({ where: { ...at, status: "failed" }, data }).catch(() => null);
    throw e;
  }
}

async function saveBatchTx(tx: Tx, caller: SyncCaller, input: z.output<typeof SyncBatch>) {
  const { tenantId, connectionId } = caller;
  await lockBiometric(tx, tenantId);
  // Checked again under the lock: it may have been paused while this waited.
  const connection = await tx.hrBiometricConnection.findUniqueOrThrow({ where: { id: connectionId } });
  if (connection.status !== "active") throw new HrError(403, "CONNECTION_NOT_ACTIVE", "This connection is not active in Avenza.");
  const key = { connectionId_batchId: { connectionId, batchId: input.batchId } };
  const previous = await tx.hrBiometricBatch.findUnique({ where: key });
  if (previous && previous.status !== "failed") return receipt(previous, true);

  const now = new Date();
  const { accepted, rejected } = sortPunches(input.punches, now.getTime());
  const zone = await tenantZone(tx, tenantId);
  const [stored, mappings] = await Promise.all([
    tx.hrBiometricPunch.findMany({ where: { connectionId, sourceId: { in: accepted.map((p) => p.sourceRecordId) } } }),
    tx.hrBiometricMapping.findMany({ where: { connectionId, code: { in: [...new Set(accepted.map((p) => p.employeeCode))] } } }),
  ]);
  const before = new Map(stored.map((p) => [p.sourceId, p]));
  const ownerOf = mappingLookup(mappings);

  const about = { cursor: input.cursor, hostName: input.hostName, agentVersion: input.agentVersion, syncFrom: input.syncFrom ?? null, syncTo: input.syncTo ?? null, received: input.punches.length, error: null };
  const batch = await tx.hrBiometricBatch.upsert({
    where: key, create: { tenantId, connectionId, batchId: input.batchId, status: "success", ...about }, update: { status: "success", ...about },
  });

  const changes = new Changes();
  const fresh: Prisma.HrBiometricPunchCreateManyInput[] = [];
  const unmapped = new Set<string>();
  let updated = 0, unchanged = 0, newest = connection.lastPunchAt?.getTime() ?? 0;
  for (const p of accepted) {
    newest = Math.max(newest, p.punchTime.getTime());
    const old = before.get(p.sourceRecordId);
    const same = old && old.code === p.employeeCode && old.punchedAt.getTime() === p.punchTime.getTime() && old.direction === p.direction;
    // A late resend of an older version must not undo a correction.
    if (old && (same || isOlder(p, old))) { unchanged++; continue; }

    const day = localDay(p.punchTime, zone);
    const userId = ownerOf(p.employeeCode, day);
    if (!userId) unmapped.add(p.employeeCode);
    const data = {
      sourceUpdatedAt: p.sourceUpdatedAt, code: p.employeeCode, punchedAt: p.punchTime, direction: p.direction, deviceName: p.deviceId,
      location: p.deviceLocation, verifyMode: p.verifyMode, userId, day: toDate(day), lastBatchId: batch.id,
    };
    changes.add(userId, p.punchTime, day);
    if (!old) { fresh.push({ tenantId, connectionId, sourceId: p.sourceRecordId, ...data }); continue; }
    updated++;
    changes.add(old.userId, old.punchedAt, dayText(old.day));
    await tx.hrBiometricRevision.create({ data: { tenantId, punchId: old.id, code: old.code, punchedAt: old.punchedAt, direction: old.direction } });
    await tx.hrBiometricPunch.update({ where: { id: old.id }, data });
  }
  await tx.hrBiometricPunch.createMany({ data: fresh });
  const applied = await applyChanges(tx, tenantId, changes);

  const finishedFullCheck = input.lastBatch && !!input.syncFrom && now.getTime() - input.syncFrom.getTime() >= 6.5 * DAY;
  await tx.hrBiometricConnection.update({
    where: { id: connectionId },
    data: {
      hostName: input.hostName, agentVersion: input.agentVersion,
      ...(newest ? { lastPunchAt: new Date(newest) } : {}), ...(finishedFullCheck ? { lastFullCheckAt: now } : {}),
    },
  });
  const attention = rejected.length || unmapped.size || applied.daysForReview;
  const done = {
    ...batch, added: fresh.length, updated, unchanged, ...applied, unmappedCodes: [...unmapped], rejected,
    status: attention ? ("partial" as const) : ("success" as const),
  };
  // Re-reading the same hours every 10 minutes would otherwise fill the list.
  if (!fresh.length && !updated && !rejected.length) await tx.hrBiometricBatch.delete({ where: { id: batch.id } });
  else {
    const { status, added, daysSaved, daysForReview, daysKept, unmappedCodes } = done;
    await tx.hrBiometricBatch.update({ where: { id: batch.id }, data: { status, added, updated, unchanged, daysSaved, daysForReview, daysKept, unmappedCodes, rejected } });
  }
  return receipt(done as unknown as HrBiometricBatch, false);
}
