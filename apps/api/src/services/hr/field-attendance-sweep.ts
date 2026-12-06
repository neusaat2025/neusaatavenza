import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import { tenantsForJob } from "../entitlements/entitlements.service.js";
import { calculateWorkday } from "../payroll/workday-ledger.js";
import { reconcileFieldDay, recordFieldFailure } from "./field-attendance.service.js";
import { FIELD_FEATURE, RECHECK, fieldAttendanceOn, usesExternalHrms } from "./field-policy.js";
import { dayText, tenantToday, tenantZone, toDate } from "./leave.service.js";
import { localTime } from "./attendance-rules.js";

/**
 * Keeps field attendance up to date. The HRMS connection calculated every GPS
 * day since it was set up, every five minutes. This does only what is needed:
 *
 *   every run    finished days that are new or have changed, and days marked
 *                for another check (device punches, HR edits)
 *   every night  the last 7 days, plus days up to 90 days old that are waiting
 *                or need HR. The rest of the last 45 days are checked for
 *                leave, holidays and device punches, without reading GPS data.
 *
 * Approving a DCR and confirming an activity check their day straight away.
 */

const PAGE = 100;
const before = (day: string, days: number) => toDate(dayText(new Date(toDate(day).getTime() - days * 86_400_000)));
const later = (a: Date, b: Date) => (a > b ? a : b);
// PostgreSQL would otherwise use its own time zone setting to compare these with
// a JavaScript date, which can move a day.
const onDay = (d: Date) => Prisma.sql`${dayText(d)}::date`;
const calculatedAt = Prisma.sql`(f."calculatedAt" AT TIME ZONE 'UTC')`;

/** One field day, start to finish. A failure is recorded and never stops the others. */
export async function checkFieldDay(tenantId: string, sessionId: string): Promise<boolean> {
  const startedAt = new Date();
  try {
    // Old days have only a simplified route, so their last calculation is used.
    if (!(await calculateWorkday(tenantId, sessionId))) await reconcileFieldDay(tenantId, sessionId, startedAt);
    return true;
  } catch {
    // No message: it can hold location or employee data.
    console.warn("[field-attendance] day could not be checked", sessionId);
    await recordFieldFailure(tenantId, sessionId, startedAt).catch(() => {});
    return false;
  }
}

const notLinked = Prisma.sql`NOT EXISTS (SELECT 1 FROM "HrmsPayrollEnrollment" e WHERE e."tenantId" = s."tenantId" AND e."repId" = s."mrId"
  AND e."effectiveFrom" <= s."workDate" AND (e."effectiveTo" IS NULL OR e."effectiveTo" >= s."workDate"))`;

/** Works through matching days by id, so a day that keeps failing cannot hold up the rest. */
async function each(tenantId: string, where: Prisma.Sql, work: (sessionId: string) => Promise<unknown>): Promise<number> {
  let last = "", count = 0;
  for (;;) {
    const rows = await prisma.$queryRaw<Array<{ id: string }>>`SELECT s."id" FROM "FieldDaySession" s
      LEFT JOIN "HrFieldDay" f ON f."sessionId" = s."id"
      WHERE s."tenantId" = ${tenantId} AND s."id" > ${last} AND ${notLinked} AND ${where} ORDER BY s."id" LIMIT ${PAGE}`;
    for (const { id } of rows) await work(id);
    count += rows.length;
    if (rows.length < PAGE) return count;
    last = rows.at(-1)!.id;
  }
}

async function checkChanged(tenantId: string, from: Date) {
  return each(tenantId, Prisma.sql`s."workDate" >= ${onDay(from)} AND (${calculatedAt} = ${RECHECK.toISOString()}::timestamptz OR (
    s."status" IN ('completed', 'auto_closed') AND (
      (f."id" IS NULL AND s."simplifiedTrack" IS NULL) OR ${calculatedAt} < s."updatedAt")))`,
  (id) => checkFieldDay(tenantId, id));
}

async function checkNightly(tenantId: string, from: Date, today: string) {
  const recent = later(from, before(today, 7));
  const open = later(from, before(today, 90));
  const settled = later(from, before(today, 45));
  const full = Prisma.sql`(s."workDate" >= ${onDay(recent)} OR (s."workDate" >= ${onDay(open)} AND (f."id" IS NULL OR f."outcome" IN ('waiting', 'review'))))`;
  await each(tenantId, Prisma.sql`s."workDate" < ${onDay(toDate(today))} AND ${full}`, (id) => checkFieldDay(tenantId, id));
  await each(tenantId, Prisma.sql`s."workDate" >= ${onDay(settled)} AND s."workDate" < ${onDay(recent)} AND f."outcome" IN ('counted', 'kept')`,
    (id) => reconcileFieldDay(tenantId, id).catch(() => console.warn("[field-attendance] day could not be checked", id)));
}

/** One run of the worker, for every company that has it switched on. */
export async function sweepFieldAttendance(now = new Date()) {
  for (const { id: tenantId } of await tenantsForJob(FIELD_FEATURE)) {
    try {
      const settings = await prisma.hrSettings.findUnique({ where: { tenantId }, select: { fieldAttendanceFrom: true, fieldLastRun: true } });
      const from = settings?.fieldAttendanceFrom;
      if (!from) continue;
      await checkChanged(tenantId, from);

      const today = await tenantToday(prisma, tenantId, now);
      if (settings.fieldLastRun === today || localTime(now, await tenantZone(prisma, tenantId)) < "03:00") continue;
      // Only one worker gets tonight's run.
      const claimed = await prisma.hrSettings.updateMany({
        where: { tenantId, OR: [{ fieldLastRun: null }, { fieldLastRun: { not: today } }] }, data: { fieldLastRun: today },
      });
      if (!claimed.count) continue;
      try {
        await checkNightly(tenantId, from, today);
      } catch (e) {
        await prisma.hrSettings.updateMany({ where: { tenantId, fieldLastRun: today }, data: { fieldLastRun: null } });
        throw e;
      }
    } catch {
      // One company's problem never stops the others.
      console.warn("[field-attendance] company could not be checked", tenantId);
    }
  }
}

/* ---------------------------------------------------------- checking now */

export const CheckAgain = z.object({ from: z.string().date(), to: z.string().date() }).strict()
  .refine((v) => v.to >= v.from && (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 92, { path: ["to"], message: "Choose up to 93 days" });

/** Checks up to `limit` days now, starting with the ones checked longest ago. Null user ids mean everyone. */
export async function checkRange(tenantId: string, range: { from: string; to: string }, userIds: string[] | null, limit = 100) {
  const settings = await prisma.hrSettings.findUnique({ where: { tenantId }, select: { fieldAttendanceFrom: true } });
  const start = settings?.fieldAttendanceFrom;
  if (!start || limit <= 0 || userIds?.length === 0 || !(await fieldAttendanceOn(prisma, tenantId, start))) return { checked: 0, failed: 0, more: false };
  const people = userIds ? Prisma.sql`s."mrId" IN (${Prisma.join(userIds)})` : Prisma.sql`TRUE`;
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`SELECT s."id" FROM "FieldDaySession" s
    LEFT JOIN "HrFieldDay" f ON f."sessionId" = s."id"
    WHERE s."tenantId" = ${tenantId} AND s."workDate" >= ${onDay(later(start, toDate(range.from)))} AND s."workDate" <= ${onDay(toDate(range.to))}
      AND ${people} AND ${notLinked} AND (f."id" IS NOT NULL OR s."simplifiedTrack" IS NULL)
    ORDER BY f."calculatedAt" ASC NULLS FIRST, s."id" LIMIT ${limit + 1}`;
  let failed = 0;
  for (const { id } of rows.slice(0, limit)) if (!(await checkFieldDay(tenantId, id))) failed++;
  return { checked: Math.min(rows.length, limit), failed, more: rows.length > limit };
}

/** After a DCR decision. The worker repairs it if this is missed. */
export async function checkFieldDayOf(tenantId: string, userId: string, workDate: Date) {
  if (!(await fieldAttendanceOn(prisma, tenantId, workDate)) || (await usesExternalHrms(prisma, tenantId, userId, workDate))) return false;
  const session = await prisma.fieldDaySession.findUnique({ where: { tenantId_mrId_workDate: { tenantId, mrId: userId, workDate } }, select: { id: true } });
  return !!session && checkFieldDay(tenantId, session.id);
}
