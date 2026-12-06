import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import { actsForCompany } from "./custom-roles.js";
import { subtreeUserIds } from "../../lib/hierarchy.js";
import { HrError } from "./employees.service.js";
import {
  STATUSES, WORKED, countMonth, expectedFor, isProblem, leaveDays, localTime, monthDays, shapeDay,
  type AttendanceStatus, type Expected,
} from "./attendance-rules.js";
import { getLeaveSettings } from "./leave-setup.service.js";
import { dayText, tenantToday, tenantZone, toDate } from "./leave.service.js";
import { recheckFieldDay } from "./field-policy.js";
import { assertPayOpen, payLockedMessage } from "./payroll/pay-lock.js";
import { shiftFinder } from "./shifts.service.js";

/**
 * Basic attendance: one status per person per day, with optional times.
 *
 * Who can see whom: company admins see everyone; anyone else with the module sees
 * the people below them in the reporting line. Marking follows the same scope,
 * and nobody marks their own day except the company owner (HRMS let only its
 * system admin do that). Editing or deleting a saved day needs full access.
 */

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

/* ------------------------------------------------------------------ input */

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD")
  .refine((v) => {
    const d = toDate(v);
    return !Number.isNaN(d.getTime()) && dayText(d) === v;
  }, "Not a valid date");
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use the format YYYY-MM");
const time = z.string().trim().max(8).nullable().optional();
const status = z.enum(STATUSES);
const notes = z.string().trim().max(500).transform((v) => v || null).nullable().optional();
const paging = { q: z.string().trim().max(100).optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) };

export const MarkDay = z.object({ userId: z.string().min(1).max(64), date: day, status, checkIn: time, checkOut: time, notes }).strict();
export const EditDay = z.object({ status, checkIn: time, checkOut: time, notes }).strict();
export const UploadDays = z
  .object({
    records: z.array(z.object({ userId: z.string().min(1).max(64), date: day, status, checkIn: time, checkOut: time }).strict()).min(1).max(10000),
    preview: z.boolean().default(false),
  })
  .strict();
export const DayQuery = z.object({ date: day, ...paging });
export const MonthQuery = z.object({ month, ...paging });
export const MyMonthQuery = z.object({ month: month.optional() });
export const RangeQuery = z
  .object({ from: day, to: day })
  .refine((v) => v.to >= v.from && (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 < 31, { path: ["to"], message: "Choose up to 31 days" });

/* ---------------------------------------------------------------- helpers */

const PERSON = {
  id: true, name: true,
  employeeProfile: { select: { employeeCode: true, joiningDate: true, exitDate: true, status: true, workLocationId: true } },
} satisfies Prisma.UserSelect;
type PersonRow = Prisma.UserGetPayload<{ select: typeof PERSON }>;
type Person = { id: string; name: string; employeeCode: string; joiningDate: string; exitDate: string | null; current: boolean; workLocationId: string | null };

const toPerson = (u: PersonRow): Person => {
  const p = u.employeeProfile!;
  return {
    id: u.id, name: u.name, employeeCode: p.employeeCode, joiningDate: dayText(p.joiningDate), exitDate: p.exitDate && dayText(p.exitDate),
    current: p.status === "active" || p.status === "on_leave", workLocationId: p.workLocationId,
  };
};
const employedOn = (p: Person, d: string) => d >= p.joiningDate && (!p.exitDate || d <= p.exitDate);
/** Working now, or left on a known date (so they still show for the days before it). */
const listed = (p: Person) => p.current || !!p.exitDate;

/** Null means the whole company. */
async function scopeOf(db: Db, actor: AuthContext): Promise<string[] | null> {
  return (await actsForCompany(actor, "hr_attendance")) ? null : subtreeUserIds(actor.tenantId, actor.sub, { includeSelf: false, db: db as Tx });
}

async function peopleInScope(db: Db, actor: AuthContext, q?: string): Promise<Person[]> {
  const scope = await scopeOf(db, actor);
  const contains = q ? { contains: q, mode: "insensitive" as const } : undefined;
  const rows = await db.user.findMany({
    where: {
      tenantId: actor.tenantId,
      employeeProfile: { isNot: null },
      ...(scope ? { id: { in: scope } } : {}),
      ...(contains ? { OR: [{ name: contains }, { employeeProfile: { is: { employeeCode: contains } } }] } : {}),
    },
    select: PERSON,
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  return rows.map(toPerson);
}

const INCLUDE = { shift: { select: { id: true, code: true, name: true } } } satisfies Prisma.HrAttendanceInclude;
type Row = Prisma.HrAttendanceGetPayload<{ include: typeof INCLUDE }>;

const present = (r: Row, zone: string) => ({
  id: r.id, userId: r.userId, date: dayText(r.date), status: r.status as AttendanceStatus,
  checkIn: r.checkIn && localTime(r.checkIn, zone), checkOut: r.checkOut && localTime(r.checkOut, zone),
  workedHours: r.workedHours === null ? null : Number(r.workedHours), source: r.source, notes: r.notes, updatedAt: r.updatedAt,
  shift: r.shift, lateMinutes: r.lateMinutes, isLessHours: r.isLessHours, beyondShiftHours: Number(r.beyondShiftHours),
});
export type DayRecord = ReturnType<typeof present>;

/** Holidays and approved leave for a range, so each person's expected day can be told. */
async function calendar(db: Db, tenantId: string, userIds: string[], from: string, to: string) {
  const [settings, holidays, leave] = await Promise.all([
    getLeaveSettings(tenantId, db),
    db.hrHoliday.findMany({ where: { tenantId, date: { gte: toDate(from), lte: toDate(to) } }, select: { date: true, name: true, workLocationId: true } }),
    db.hrLeaveRequest.findMany({
      // Working from home is work, not time off.
      where: { tenantId, userId: { in: userIds }, status: "approved", leaveType: { not: "WFH" }, startDate: { lte: toDate(to) }, endDate: { gte: toDate(from) } },
      select: { userId: true, startDate: true, endDate: true, halfDay: true },
    }),
  ]);
  const leaveOf = new Map<string, Array<{ startDate: string; endDate: string; halfDay: unknown }>>();
  for (const l of leave) {
    const list = leaveOf.get(l.userId) ?? [];
    list.push({ startDate: dayText(l.startDate), endDate: dayText(l.endDate), halfDay: l.halfDay });
    leaveOf.set(l.userId, list);
  }
  return (p: Person) => {
    const own = new Map<string, string>();
    for (const h of holidays) {
      if (h.workLocationId && h.workLocationId !== p.workLocationId) continue;
      const d = dayText(h.date);
      own.set(d, own.has(d) ? `${own.get(d)}, ${h.name}` : h.name);
    }
    const ctx = { workingDays: settings.workingDays, holidays: own, leave: leaveDays(leaveOf.get(p.id) ?? [], from, to) };
    return (d: string) => expectedFor(d, ctx);
  };
}

/** Worked on a holiday or a weekly off: worth showing, and a comp-off candidate. */
const offDayWork = (r: { status: AttendanceStatus } | null, e: Expected) => !!r && WORKED.includes(r.status) && (e?.kind === "holiday" || e?.kind === "weekly_off");

function page<T>(items: T[], q: { page: number; pageSize: number }) {
  return { total: items.length, page: q.page, pageSize: q.pageSize, items: items.slice((q.page - 1) * q.pageSize, q.page * q.pageSize) };
}

/* ------------------------------------------------------------------ views */

/** Everybody in scope on one day, marked or not, with the day's totals. */
export async function dayRegister(actor: AuthContext, query: z.infer<typeof DayQuery>) {
  const { tenantId } = actor;
  const [zone, today, everyone] = await Promise.all([tenantZone(prisma, tenantId), tenantToday(prisma, tenantId), peopleInScope(prisma, actor, query.q)]);
  const records = new Map(
    (await prisma.hrAttendance.findMany({ where: { tenantId, date: toDate(query.date), userId: { in: everyone.map((p) => p.id) } }, include: INCLUDE }))
      .map((r) => [r.userId, present(r, zone)]),
  );
  // Former staff appear only on days they were employed, or if a day was saved for them.
  const people = everyone.filter((p) => records.has(p.id) || (employedOn(p, query.date) && listed(p)));
  const expectedOf = await calendar(prisma, tenantId, people.map((p) => p.id), query.date, query.date);

  const rows = people.map((p) => {
    const record = records.get(p.id) ?? null;
    const expected = expectedOf(p)(query.date);
    return { user: { id: p.id, name: p.name, employeeCode: p.employeeCode }, record, expected, offDayWork: offDayWork(record, expected) };
  });
  const totals = { people: rows.length, present: 0, half_day: 0, absent: 0, on_leave: 0, holiday: 0, notMarked: 0, offToday: 0 };
  for (const r of rows) {
    if (r.record) totals[r.record.status]++;
    else if (r.expected) totals.offToday++;
    else totals.notMarked++;
  }
  return { date: query.date, today, totals, ...page(rows, query) };
}

/** Each person's month in numbers. Days still to come are not counted. */
export async function monthSummary(actor: AuthContext, query: z.infer<typeof MonthQuery>) {
  const { tenantId } = actor;
  const days = monthDays(query.month);
  const from = days[0]!, to = days.at(-1)!;
  const [today, everyone] = await Promise.all([tenantToday(prisma, tenantId), peopleInScope(prisma, actor, query.q)]);
  const records = await prisma.hrAttendance.findMany({
    where: { tenantId, date: { gte: toDate(from), lte: toDate(to) }, userId: { in: everyone.map((p) => p.id) } },
    select: { userId: true, date: true, status: true, workedHours: true },
  });
  const byPerson = new Map<string, Map<string, { status: AttendanceStatus; workedHours: number | null }>>();
  for (const r of records) {
    const own = byPerson.get(r.userId) ?? new Map();
    own.set(dayText(r.date), { status: r.status, workedHours: r.workedHours === null ? null : Number(r.workedHours) });
    byPerson.set(r.userId, own);
  }
  const people = everyone.filter((p) => byPerson.has(p.id) || (listed(p) && p.joiningDate <= to && (!p.exitDate || p.exitDate >= from)));
  const expectedOf = await calendar(prisma, tenantId, people.map((p) => p.id), from, to);
  const rows = people.map((p) => {
    const own = byPerson.get(p.id) ?? new Map();
    const expected = expectedOf(p);
    const counts = countMonth(days.map((d) => {
      const r = own.get(d) ?? null;
      return { status: r?.status ?? null, workedHours: r?.workedHours ?? null, expected: expected(d), counted: !!r || (d <= today && employedOn(p, d)) };
    }));
    return { user: { id: p.id, name: p.name, employeeCode: p.employeeCode }, ...counts };
  });
  return { month: query.month, today, ...page(rows, query) };
}

/** The signed-in person's own month, day by day. */
export async function myMonth(actor: AuthContext, query: z.infer<typeof MyMonthQuery>) {
  const { tenantId, sub } = actor;
  const [zone, today, user] = await Promise.all([
    tenantZone(prisma, tenantId), tenantToday(prisma, tenantId),
    prisma.user.findFirst({ where: { id: sub, tenantId, employeeProfile: { isNot: null } }, select: PERSON }),
  ]);
  if (!user) throw new HrError(404, "NO_EMPLOYEE_RECORD", "There is no employee record for you yet. Ask your HR team to add it.");
  const me = toPerson(user);
  const days = monthDays(query.month ?? today.slice(0, 7));
  const from = days[0]!, to = days.at(-1)!;
  const records = new Map(
    (await prisma.hrAttendance.findMany({ where: { tenantId, userId: sub, date: { gte: toDate(from), lte: toDate(to) } }, include: INCLUDE })).map((r) => [dayText(r.date), present(r, zone)]),
  );
  const expected = (await calendar(prisma, tenantId, [sub], from, to))(me);
  const list = days
    .filter((d) => records.has(d) || (d <= today && employedOn(me, d)))
    .map((d) => {
      const record = records.get(d) ?? null;
      const e = expected(d);
      return { date: d, record, expected: e, offDayWork: offDayWork(record, e) };
    });
  const counts = countMonth(list.map((d) => ({ status: d.record?.status ?? null, workedHours: d.record?.workedHours ?? null, expected: d.expected, counted: true })));
  return { month: from.slice(0, 7), today, joiningDate: me.joiningDate, summary: counts, days: list.reverse() };
}

/* ---------------------------------------------------------------- writing */

/** The person, if the actor may mark their days. Otherwise the same answer as an unknown id. */
async function markable(db: Db, actor: AuthContext, userId: string): Promise<Person> {
  if (userId === actor.sub && actor.role !== "super_admin") {
    throw new HrError(403, "OWN_ATTENDANCE", "You cannot mark your own attendance. Ask your manager or HR.");
  }
  const scope = await scopeOf(db, actor);
  const user = (scope === null || scope.includes(userId) || userId === actor.sub)
    ? await db.user.findFirst({ where: { id: userId, tenantId: actor.tenantId }, select: PERSON })
    : null;
  if (!user) throw new HrError(404, "NOT_FOUND", "That person was not found.", { field: "userId" });
  if (!user.employeeProfile) throw new HrError(404, "NO_EMPLOYEE_RECORD", "This person has no employee record yet.", { field: "userId" });
  return toPerson(user);
}

function dateProblem(p: Person, d: string, today: string): string | null {
  if (d > today) return "Attendance cannot be marked for a day still to come.";
  if (d < p.joiningDate) return `That is before ${p.name} joined.`;
  if (p.exitDate && d > p.exitDate) return `That is after ${p.name} left.`;
  return null;
}

type Entry = { status: AttendanceStatus; checkIn?: string | null; checkOut?: string | null; notes?: string | null };

function shaped(p: Person, d: string, entry: Entry, zone: string, today: string, needCheckIn: boolean) {
  const wrongDate = dateProblem(p, d, today);
  if (wrongDate) throw new HrError(400, "BAD_DATE", wrongDate, { field: "date" });
  const result = shapeDay({ day: d, ...entry }, zone, { needCheckIn });
  if (isProblem(result)) throw new HrError(400, result.code, result.message, { field: result.field });
  return result;
}

export async function markDay(actor: AuthContext, input: z.infer<typeof MarkDay>) {
  const { tenantId, sub } = actor;
  return prisma.$transaction(async (tx) => {
    const person = await markable(tx, actor, input.userId);
    const [zone, today] = await Promise.all([tenantZone(tx, tenantId), tenantToday(tx, tenantId)]);
    const times = shaped(person, input.date, input, zone, today, true);
    const shift = (await shiftFinder(tx, tenantId, zone))(input.date, input.status, times);
    const key = { tenantId_userId_date: { tenantId, userId: input.userId, date: toDate(input.date) } };
    await recheckFieldDay(tx, tenantId, input.userId, toDate(input.date));
    await assertPayOpen(tx, tenantId, input.userId, toDate(input.date));
    const before = await tx.hrAttendance.findUnique({ where: key, select: { id: true } });
    const data = { status: input.status, ...times, ...shift, notes: input.notes ?? null, source: "manual" as const, markedById: sub };
    const row = await tx.hrAttendance.upsert({ where: key, create: { tenantId, userId: input.userId, date: toDate(input.date), ...data }, update: data, include: INCLUDE });
    return { record: present(row, zone), replaced: !!before };
  });
}

async function ownedRecord(tx: Tx, actor: AuthContext, id: string) {
  const row = await tx.hrAttendance.findFirst({ where: { id, tenantId: actor.tenantId } });
  if (!row) throw new HrError(404, "NOT_FOUND", "That day was not found.");
  try {
    return { row, person: await markable(tx, actor, row.userId) };
  } catch (e) {
    // Out of scope looks the same as missing, so other people's days cannot be found.
    if (e instanceof HrError && e.statusCode === 404) throw new HrError(404, "NOT_FOUND", "That day was not found.");
    throw e;
  }
}

export async function editDay(actor: AuthContext, id: string, input: z.infer<typeof EditDay>) {
  const { tenantId, sub } = actor;
  return prisma.$transaction(async (tx) => {
    const { row, person } = await ownedRecord(tx, actor, id);
    const [zone, today] = await Promise.all([tenantZone(tx, tenantId), tenantToday(tx, tenantId)]);
    const times = shaped(person, dayText(row.date), input, zone, today, true);
    const shift = (await shiftFinder(tx, tenantId, zone))(dayText(row.date), input.status, times);
    await recheckFieldDay(tx, tenantId, row.userId, row.date);
    await assertPayOpen(tx, tenantId, row.userId, row.date);
    const saved = await tx.hrAttendance.update({
      where: { id }, data: { status: input.status, ...times, ...shift, notes: input.notes === undefined ? row.notes : input.notes, source: "manual", markedById: sub },
      include: INCLUDE,
    });
    return present(saved, zone);
  });
}

export async function deleteDay(actor: AuthContext, id: string) {
  return prisma.$transaction(async (tx) => {
    const { row } = await ownedRecord(tx, actor, id);
    // It would only be counted again at the next check.
    if (row.source === "field") throw new HrError(409, "FROM_FIELD_DAY", "This day comes from a field day, so it cannot be deleted. Change it instead.");
    await recheckFieldDay(tx, actor.tenantId, row.userId, row.date);
    await assertPayOpen(tx, actor.tenantId, row.userId, row.date);
    await tx.hrAttendance.delete({ where: { id } });
    return { userId: row.userId, date: dayText(row.date) };
  });
}

/** For the Excel template: who the actor may mark, and what is already saved. */
export async function templateData(actor: AuthContext, query: z.infer<typeof RangeQuery>) {
  const { tenantId } = actor;
  const [zone, everyone] = await Promise.all([tenantZone(prisma, tenantId), peopleInScope(prisma, actor)]);
  const people = everyone.filter((p) =>
    listed(p) && p.joiningDate <= query.to && (!p.exitDate || p.exitDate >= query.from) && (p.id !== actor.sub || actor.role === "super_admin"));
  const records = await prisma.hrAttendance.findMany({
    where: { tenantId, userId: { in: people.map((p) => p.id) }, date: { gte: toDate(query.from), lte: toDate(query.to) } },
    include: INCLUDE,
  });
  return {
    people: people.map(({ id, name, employeeCode, joiningDate, exitDate }) => ({ id, name, employeeCode, joiningDate, exitDate })),
    records: records.map((r) => present(r, zone)),
  };
}

export type UploadProblem = { row: number; message: string };

/**
 * Many days at once, from the Excel template. Every row is checked on the
 * server, whatever the file says, and nothing is saved unless every row is
 * right. HRMS saved row by row, so a bad row halfway left half a file behind.
 */
export async function uploadDays(actor: AuthContext, input: z.infer<typeof UploadDays>) {
  const { tenantId, sub } = actor;
  return prisma.$transaction(async (tx) => {
    const [zone, today, scope] = await Promise.all([tenantZone(tx, tenantId), tenantToday(tx, tenantId), scopeOf(tx, actor)]);
    const ids = [...new Set(input.records.map((r) => r.userId))];
    const users = await tx.user.findMany({ where: { tenantId, id: { in: ids } }, select: PERSON });
    const people = new Map(users.filter((u) => u.employeeProfile).map((u) => [u.id, toPerson(u)]));
    const existing = new Map(
      (await tx.hrAttendance.findMany({ where: { tenantId, userId: { in: ids }, date: { in: [...new Set(input.records.map((r) => toDate(r.date)))] } } }))
        .map((r) => [`${r.userId}:${dayText(r.date)}`, r]),
    );

    // Shown row by row. Each one is checked again, with the lock, as it is saved.
    const approved = await tx.hrPayroll.findMany({
      where: { tenantId, userId: { in: ids }, status: { in: ["processed", "paid"] } },
      select: { userId: true, month: true, year: true, periodStart: true, periodEnd: true },
    });
    const problems: UploadProblem[] = [];
    const seen = new Set<string>();
    const ready: Array<{ userId: string; date: string; status: AttendanceStatus; checkIn: Date | null; checkOut: Date | null; workedHours: number | null }> = [];
    let added = 0, updated = 0, unchanged = 0;
    input.records.forEach((r, row) => {
      const fail = (message: string) => problems.push({ row, message });
      const p = people.get(r.userId);
      const allowed = scope === null || scope.includes(r.userId) || r.userId === sub;
      if (!p || !allowed) return fail("This person is not one you can mark.");
      if (r.userId === sub && actor.role !== "super_admin") return fail("You cannot mark your own attendance.");
      const key = `${r.userId}:${r.date}`;
      if (seen.has(key)) return fail(`${p.name} is in the file twice for ${r.date}.`);
      seen.add(key);
      const wrongDate = dateProblem(p, r.date, today);
      if (wrongDate) return fail(wrongDate);
      const result = shapeDay({ day: r.date, ...r }, zone, { needCheckIn: false });
      if (isProblem(result)) return fail(result.message);
      const before = existing.get(key);
      if (!before) added++;
      else if (before.status === r.status && sameInstant(before.checkIn, result.checkIn) && sameInstant(before.checkOut, result.checkOut)) { unchanged++; return; }
      else updated++;
      const paid = approved.find((a) => a.userId === r.userId && dayText(a.periodStart) <= r.date && r.date <= dayText(a.periodEnd));
      if (paid) return fail(payLockedMessage(paid));
      ready.push({ userId: r.userId, date: r.date, status: r.status, ...result });
    });

    if (problems.length && !input.preview) {
      throw new HrError(400, "UPLOAD_HAS_ERRORS", `${problems.length} ${problems.length === 1 ? "row needs" : "rows need"} fixing. Nothing was saved.`, { problems: problems.slice(0, 200) });
    }
    if (!input.preview) {
      const findShift = await shiftFinder(tx, tenantId, zone);
      // In a fixed order, so two uploads cannot block each other.
      for (const r of [...ready].sort((a, b) => a.userId.localeCompare(b.userId) || a.date.localeCompare(b.date))) {
        await recheckFieldDay(tx, tenantId, r.userId, toDate(r.date));
        await assertPayOpen(tx, tenantId, r.userId, toDate(r.date));
        const key = { tenantId_userId_date: { tenantId, userId: r.userId, date: toDate(r.date) } };
        const data = { status: r.status, checkIn: r.checkIn, checkOut: r.checkOut, workedHours: r.workedHours, ...findShift(r.date, r.status, r), source: "excel_upload" as const, markedById: sub };
        await tx.hrAttendance.upsert({ where: key, create: { tenantId, userId: r.userId, date: toDate(r.date), ...data, notes: null }, update: data });
      }
    }
    return { added, updated, unchanged, problems: problems.slice(0, 200), problemCount: problems.length };
  }, { timeout: 120_000 });
}

const sameInstant = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);

/* --------------------------------------------------------------- comp-off */

/**
 * Days the person worked on a holiday or weekly off that could still be claimed
 * as comp-off (HRMS listed these from attendance). Days already claimed, as
 * comp-off or overtime, days before joining and days already past the comp-off expiry are left out.
 */
export async function compOffCandidates(db: Db, tenantId: string, userId: string, since: string) {
  const zone = await tenantZone(db, tenantId);
  const user = await db.user.findFirst({ where: { id: userId, tenantId }, select: PERSON });
  if (!user?.employeeProfile) return [];
  const me = toPerson(user);
  const from = since > me.joiningDate ? since : me.joiningDate;
  const [worked, claimed, overtime] = await Promise.all([
    db.hrAttendance.findMany({ where: { tenantId, userId, status: { in: [...WORKED] }, date: { gte: toDate(from) } }, orderBy: { date: "desc" }, take: 200, include: INCLUDE }),
    db.hrCompOff.findMany({ where: { tenantId, userId, status: { in: ["pending", "approved"] }, workedDate: { gte: toDate(from) } }, select: { workedDate: true } }),
    db.hrOvertime.findMany({ where: { tenantId, userId, status: { in: ["pending", "approved"] }, workedDate: { gte: toDate(from) } }, select: { workedDate: true } }),
  ]);
  if (!worked.length) return [];
  const taken = new Set([...claimed, ...overtime].map((c) => dayText(c.workedDate)));
  const expected = (await calendar(db, tenantId, [userId], from, dayText(worked[0]!.date)))(me);
  return worked
    .map((r) => ({ r: present(r, zone), e: expected(dayText(r.date)) }))
    .filter(({ r, e }) => !taken.has(r.date) && offDayWork(r, e))
    // A field day's hours are the shift's, not the time worked, so they are not suggested.
    .map(({ r, e }) => ({ date: r.date, workedHours: r.source === "field" ? null : r.workedHours, reason: e!.kind === "holiday" ? e!.name : "Weekly off" }));
}
