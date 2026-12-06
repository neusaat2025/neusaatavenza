import type { HrLeaveType, Prisma } from "@prisma/client";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import { subtreeUserIds } from "../../lib/hierarchy.js";
import { isModuleEnabled } from "../entitlements/entitlements.service.js";
import { expectedFor, type AttendanceStatus } from "./attendance-rules.js";
import { actsForCompany, atLeast } from "./custom-roles.js";
import { permissionForUser } from "../../routes/rbac.js";
import { getLeaveSettings } from "./leave-setup.service.js";
import { dayText, getBalances, tenantToday, toDate } from "./leave.service.js";
import { licencesNeedingRenewal } from "./licences.service.js";

/**
 * The HR dashboard (HRMS dashboard), in three parts:
 *
 *   me        everybody with an employee record: their month, leave, holidays, team
 *   team      people who manage somebody: their reporting line today
 *   company   company-wide HR, per module (an admin, or a custom HR role)
 *
 * Each part shows only what the person could already see on the screen it comes
 * from, and nothing is cached across people or companies (HRMS cached by role).
 *
 * Fixed from HRMS: headcount counted full-time staff only, so "absent" could go
 * negative; "today" was the database server's date; anybody not yet marked was
 * counted absent; work from home counted as leave; holidays ignored location;
 * and every employee saw everyone's full date of birth. Birthdays here show the
 * day and month only.
 */

type Person = { id: string; name: string; designation: string | null; workLocationId: string | null; departmentName: string | null };

const PEOPLE = {
  id: true, name: true, designation: true,
  employeeProfile: { select: { workLocationId: true, department: { select: { name: true } }, status: true, employmentType: true, joiningDate: true, exitDate: true, dateOfBirth: true } },
} satisfies Prisma.UserSelect;

const toPerson = (u: Prisma.UserGetPayload<{ select: typeof PEOPLE }>): Person => ({
  id: u.id, name: u.name, designation: u.designation, workLocationId: u.employeeProfile?.workLocationId ?? null, departmentName: u.employeeProfile?.department?.name ?? null,
});

/** What each person is doing on one day: marked status, else approved leave, holiday or weekly off, else not marked. */
export function dayCounts(
  people: Person[], day: string,
  ctx: { workingDays: number[]; holidays: Array<{ date: string; name: string; workLocationId: string | null }>; records: Map<string, AttendanceStatus>; leave: Map<string, { halfDay: boolean; wfh: boolean }>; },
) {
  const c = { present: 0, halfDay: 0, absent: 0, onLeave: 0, workFromHome: 0, dayOff: 0, notMarked: 0 };
  for (const p of people) {
    const record = ctx.records.get(p.id);
    const leave = ctx.leave.get(p.id);
    if (record) {
      if (record === "present") c.present++;
      else if (record === "half_day") c.halfDay++;
      else if (record === "absent") c.absent++;
      else if (record === "on_leave") c.onLeave++;
      else c.dayOff++;
      continue;
    }
    if (leave?.wfh) { c.workFromHome++; continue; }
    const holidays = new Map(ctx.holidays.filter((h) => h.date === day && (!h.workLocationId || h.workLocationId === p.workLocationId)).map((h) => [h.date, h.name]));
    const e = expectedFor(day, { workingDays: ctx.workingDays, holidays, leave: leave ? new Map([[day, leave.halfDay]]) : new Map() });
    if (e?.kind === "leave") c.onLeave++;
    else if (e) c.dayOff++;
    else c.notMarked++;
  }
  return c;
}

/** Birthdays this month by day and month only; the year is never sent. */
export function birthdaysIn(month: string, people: Array<{ id: string; name: string; designation: string | null; dateOfBirth: Date | null }>) {
  return people
    .filter((p) => p.dateOfBirth && dayText(p.dateOfBirth).slice(5, 7) === month.slice(5, 7))
    .map((p) => ({ id: p.id, name: p.name, designation: p.designation, day: Number(dayText(p.dateOfBirth!).slice(8, 10)) }))
    .sort((a, b) => a.day - b.day || a.name.localeCompare(b.name));
}

async function todayFor(tenantId: string, people: Person[], today: string) {
  const ids = people.map((p) => p.id);
  const [settings, holidays, records, leave] = await Promise.all([
    getLeaveSettings(tenantId),
    prisma.hrHoliday.findMany({ where: { tenantId, date: toDate(today) }, select: { date: true, name: true, workLocationId: true } }),
    prisma.hrAttendance.findMany({ where: { tenantId, date: toDate(today), userId: { in: ids } }, select: { userId: true, status: true } }),
    prisma.hrLeaveRequest.findMany({
      where: { tenantId, userId: { in: ids }, status: "approved", startDate: { lte: toDate(today) }, endDate: { gte: toDate(today) } },
      select: { userId: true, halfDay: true, leaveType: true },
    }),
  ]);
  const leaveMap = new Map<string, { halfDay: boolean; wfh: boolean }>();
  for (const l of leave) {
    const prev = leaveMap.get(l.userId);
    // Real leave wins over work from home on the same day, a full day over a half.
    const wfh = l.leaveType === "WFH";
    if (!prev || (prev.wfh && !wfh) || (prev.halfDay && !l.halfDay && prev.wfh === wfh)) leaveMap.set(l.userId, { halfDay: !!l.halfDay, wfh });
  }
  return dayCounts(people, today, {
    workingDays: settings.workingDays,
    holidays: holidays.map((h) => ({ date: dayText(h.date), name: h.name, workLocationId: h.workLocationId })),
    records: new Map(records.map((r) => [r.userId, r.status as AttendanceStatus])),
    leave: leaveMap,
  });
}

/** Working now: active or on long leave. */
const working = { status: { in: ["active", "on_leave"] as Array<"active" | "on_leave"> } };

async function upcomingHolidays(tenantId: string, workLocationId: string | null, today: string, take = 5) {
  const rows = await prisma.hrHoliday.findMany({
    where: { tenantId, date: { gte: toDate(today) }, OR: [{ workLocationId: null }, ...(workLocationId ? [{ workLocationId }] : [])] },
    select: { date: true, name: true, type: true }, orderBy: [{ date: "asc" }, { name: "asc" }], take,
  });
  return rows.map((h) => ({ date: dayText(h.date), name: h.name, type: h.type }));
}

/* --------------------------------------------------------------------- me */

async function mePart(actor: AuthContext, today: string, modules: { leave: boolean; attendance: boolean }) {
  const { tenantId, sub } = actor;
  const user = await prisma.user.findFirst({
    where: { id: sub, tenantId, employeeProfile: { isNot: null } },
    select: { ...PEOPLE, managerId: true, manager: { select: { id: true, name: true, designation: true } } },
  });
  if (!user) return null;
  const me = toPerson(user);
  const month = today.slice(0, 7);
  const [attendance, balances, waiting, reports, holidays, colleagues] = await Promise.all([
    modules.attendance
      ? prisma.hrAttendance.groupBy({ by: ["status"], where: { tenantId, userId: sub, date: { gte: toDate(`${month}-01`), lte: toDate(today) } }, _count: { _all: true } })
      : Promise.resolve(null),
    modules.leave ? getBalances(tenantId, sub).catch(() => null) : Promise.resolve(null),
    modules.leave ? prisma.hrLeaveRequest.count({ where: { tenantId, userId: sub, status: "pending" } }) : Promise.resolve(0),
    prisma.user.findMany({ where: { tenantId, managerId: sub, employeeProfile: { is: working } }, select: { id: true, name: true, designation: true }, orderBy: { name: "asc" }, take: 20 }),
    upcomingHolidays(tenantId, me.workLocationId, today),
    prisma.user.findMany({ where: { tenantId, employeeProfile: { is: { ...working, dateOfBirth: { not: null } } } }, select: { id: true, name: true, designation: true, employeeProfile: { select: { dateOfBirth: true } } } }),
  ]);
  const counts = attendance && Object.fromEntries(attendance.map((a) => [a.status, a._count._all]));
  return {
    name: me.name,
    attendance: counts && { present: counts.present ?? 0, halfDays: counts.half_day ?? 0, absent: counts.absent ?? 0, onLeave: counts.on_leave ?? 0 },
    leave: balances && {
      waiting,
      balances: balances.balances
        .filter((b) => b.available && b.leaveType !== "LWP")
        .map((b) => ({ leaveType: b.leaveType as HrLeaveType, remaining: b.remaining, entitlement: b.entitlement })),
    },
    manager: user.manager,
    reports,
    holidays,
    birthdays: birthdaysIn(month, colleagues.map((c) => ({ id: c.id, name: c.name, designation: c.designation, dateOfBirth: c.employeeProfile!.dateOfBirth }))),
  };
}

/* ------------------------------------------------------------------- team */

async function teamPart(actor: AuthContext, today: string, modules: { leave: boolean; attendance: boolean }) {
  const { tenantId, sub } = actor;
  const ids = await subtreeUserIds(tenantId, sub, { includeSelf: false });
  if (!ids.length) return null;
  const people = (await prisma.user.findMany({ where: { tenantId, id: { in: ids }, employeeProfile: { is: working } }, select: PEOPLE })).map(toPerson);
  if (!people.length) return null;
  const pendingForMe = modules.leave
    ? (await prisma.hrLeaveRequest.findMany({ where: { tenantId, status: "pending", userId: { in: ids } }, select: { userId: true } })).length
    : 0;
  return { people: people.length, today: modules.attendance || modules.leave ? await todayFor(tenantId, people, today) : null, leaveWaiting: pendingForMe };
}

/* ---------------------------------------------------------------- company */

async function companyPart(actor: AuthContext, today: string, access: { employees: boolean; leave: boolean; attendance: boolean }) {
  const { tenantId } = actor;
  if (!access.employees && !access.leave && !access.attendance) return null;
  const month = today.slice(0, 7);
  const monthStart = toDate(`${month}-01`);
  const rows = await prisma.user.findMany({ where: { tenantId, employeeProfile: { is: working } }, select: PEOPLE });
  const people = rows.map(toPerson);
  const out: Record<string, unknown> = { people: people.length };

  if (access.employees) {
    const byType: Record<string, number> = {};
    const byDept = new Map<string, number>();
    for (const r of rows) {
      byType[r.employeeProfile!.employmentType] = (byType[r.employeeProfile!.employmentType] ?? 0) + 1;
      const d = r.employeeProfile!.department?.name ?? "No department";
      byDept.set(d, (byDept.get(d) ?? 0) + 1);
    }
    const [joined, left, reactivations, unverified, expiring] = await Promise.all([
      prisma.employeeProfile.count({ where: { tenantId, joiningDate: { gte: monthStart, lte: toDate(today) } } }),
      prisma.employeeProfile.count({ where: { tenantId, status: { in: ["inactive", "terminated"] }, exitDate: { gte: monthStart, lte: toDate(today) } } }),
      prisma.hrReactivationRequest.count({ where: { tenantId, status: "pending" } }),
      prisma.hrDocument.count({ where: { tenantId, isVerified: false } }),
      prisma.hrDocument.count({ where: { tenantId, expiresAt: { not: null, lte: new Date(Date.parse(`${today}T00:00:00Z`) + 30 * 86_400_000) } } }),
    ]);
    Object.assign(out, {
      onLongLeave: rows.filter((r) => r.employeeProfile!.status === "on_leave").length,
      byType, joinedThisMonth: joined, leftThisMonth: left,
      departments: [...byDept.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
      waiting: { reactivations, unverifiedDocuments: unverified, expiringDocuments: expiring },
      birthdays: birthdaysIn(month, rows.map((r) => ({ id: r.id, name: r.name, designation: r.designation, dateOfBirth: r.employeeProfile!.dateOfBirth }))),
    });
  }
  if (access.attendance || access.leave) out.today = await todayFor(tenantId, people, today);
  if (access.attendance) {
    // The last seven days, oldest first, counted the same way as today.
    const days: string[] = [];
    for (let d = new Date(Date.parse(`${today}T00:00:00Z`) - 6 * 86_400_000); dayText(d) <= today; d = new Date(d.getTime() + 86_400_000)) days.push(dayText(d));
    const records = await prisma.hrAttendance.groupBy({ by: ["date", "status"], where: { tenantId, date: { gte: toDate(days[0]!), lte: toDate(today) } }, _count: { _all: true } });
    out.week = days.map((day) => {
      const c = Object.fromEntries(records.filter((r) => dayText(r.date) === day).map((r) => [r.status, r._count._all]));
      return { day, present: c.present ?? 0, halfDay: c.half_day ?? 0, absent: c.absent ?? 0, onLeave: c.on_leave ?? 0 };
    });
  }
  if (access.leave) {
    const [leaveWaiting, compOffWaiting, recent] = await Promise.all([
      prisma.hrLeaveRequest.count({ where: { tenantId, status: "pending" } }),
      prisma.hrCompOff.count({ where: { tenantId, status: "pending" } }),
      // No reason: it can be medical, and a dashboard is often on a shared screen.
      prisma.hrLeaveRequest.findMany({
        where: { tenantId }, orderBy: { createdAt: "desc" }, take: 8,
        select: { id: true, leaveType: true, startDate: true, endDate: true, days: true, status: true, user: { select: { id: true, name: true } } },
      }),
    ]);
    out.leaveWaiting = leaveWaiting;
    out.compOffWaiting = compOffWaiting;
    out.recentLeave = recent.map((r) => ({ ...r, startDate: dayText(r.startDate), endDate: dayText(r.endDate), days: Number(r.days) }));
  }
  out.holidays = await upcomingHolidays(tenantId, null, today);
  return out;
}

export async function hrDashboard(actor: AuthContext) {
  const { tenantId } = actor;
  const today = await tenantToday(prisma, tenantId);
  // Company-wide, and allowed to open that screen: the same two checks as the screens themselves
  // (a warehouse user given an HR role has the first but not the second).
  const wide = async (m: "hr_employees" | "hr_leave" | "hr_attendance" | "hr_licences") =>
    (await actsForCompany(actor, m)) && atLeast(await permissionForUser(actor, m), "read");
  const [leaveOn, attendanceOn, licencesOn, employees, leave, attendance, licences] = await Promise.all([
    isModuleEnabled(tenantId, "hr_leave"), isModuleEnabled(tenantId, "hr_attendance"), isModuleEnabled(tenantId, "hr_licences"),
    wide("hr_employees"), wide("hr_leave"), wide("hr_attendance"), wide("hr_licences"),
  ]);
  const modules = { leave: leaveOn, attendance: attendanceOn };
  const [me, team, company] = await Promise.all([
    mePart(actor, today, modules),
    teamPart(actor, today, modules),
    companyPart(actor, today, { employees, leave: leave && leaveOn, attendance: attendance && attendanceOn }),
  ]);
  // HRMS's dashboard count of licences to renew, for those who can open Licences.
  const licencesToRenew = licencesOn && licences ? await licencesNeedingRenewal(tenantId, today) : null;
  return { today, me, team, company, licencesToRenew };
}

