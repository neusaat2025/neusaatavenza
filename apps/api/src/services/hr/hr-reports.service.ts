import { HrLeaveStatus, type HrFieldOutcome, type Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import type { ReportColumn, ReportDefinition, ReportFilters, ReportRow } from "../../reports/types.js";
import { isModuleEnabled } from "../entitlements/entitlements.service.js";
import { localTime, monthDays } from "./attendance-rules.js";
import { monthSummary } from "./attendance.service.js";
import { actsForCompany, atLeast, type GrantableModule } from "./custom-roles.js";
import { HrError } from "./employees.service.js";
import { dayText, getBalances, tenantToday, tenantZone, toDate } from "./leave.service.js";

/**
 * HR reports (Phase 4 part 5).
 *
 * Kept apart from the field reports under /reports on purpose: those are gated
 * by field role (rep, manager, admin) and sit behind the office-staff boundary,
 * while HR work may be done by an office employee with a custom HR role. Each
 * report names the People module it belongs to, and the person must handle that
 * module for the whole company (`actsForCompany`) as well as hold `hr_reports`.
 *
 * Files are rendered by the same Excel and PDF code as the field reports.
 * Leave reasons are never included: they can be medical.
 */

export type HrFilter = "month" | "range" | "year" | "status" | "department";
export interface HrFilters { from: string; to: string; month?: string; year: number; status?: string; departmentId?: string }
interface HrReport {
  id: string; name: string; description: string; group: "Employees" | "Leave" | "Attendance";
  module: GrantableModule; filters: HrFilter[]; statusOptions?: Array<{ value: string; label: string }>;
  columns: ReportColumn[];
  run(actor: AuthContext, f: HrFilters): Promise<ReportRow[]>;
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => { const d = toDate(v); return !Number.isNaN(d.getTime()) && dayText(d) === v; }, "Not a valid date");
export const ReportQuery = z
  .object({
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
    from: day.optional(), to: day.optional(),
    year: z.coerce.number().int().min(2000).max(2100).optional(),
    status: z.string().max(30).optional(),
    departmentId: z.string().max(64).optional(),
    format: z.enum(["xlsx", "pdf"]).optional(),
  })
  .refine((v) => !v.from || !v.to || (v.to >= v.from && (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 366), { path: ["to"], message: "Choose up to a year" });

const STATUS = {
  employee: [{ value: "active", label: "Active" }, { value: "on_leave", label: "On long leave" }, { value: "inactive", label: "Inactive" }, { value: "terminated", label: "Terminated" }],
  request: (Object.values(HrLeaveStatus) as string[]).map((v) => ({ value: v, label: v[0]!.toUpperCase() + v.slice(1) })),
};
const LABEL: Record<string, string> = { full_time: "Full time", part_time: "Part time", contract: "Contract", intern: "Intern", active: "Active", on_leave: "On long leave", inactive: "Inactive", terminated: "Terminated" };

const dept = (f: HrFilters) => (f.departmentId ? { departmentId: f.departmentId } : {});
const range = (f: HrFilters) => ({ gte: toDate(f.from), lte: toDate(f.to) });
const nameOf = async (ids: Array<string | null | undefined>) =>
  new Map((await prisma.user.findMany({ where: { id: { in: ids.filter((x): x is string => !!x) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));

const REPORTS: HrReport[] = [
  {
    id: "employee_master", name: "Employee master", group: "Employees", module: "hr_employees",
    description: "Everyone with an employee record and their work details. No identity or bank numbers.",
    filters: ["status", "department"], statusOptions: STATUS.employee,
    columns: [
      { key: "code", header: "Code", width: 12 }, { key: "name", header: "Name", width: 24 }, { key: "email", header: "Email", width: 28 },
      { key: "phone", header: "Phone", width: 14 }, { key: "designation", header: "Designation", width: 22 }, { key: "department", header: "Department", width: 18 },
      { key: "division", header: "Division", width: 14 }, { key: "grade", header: "Grade", width: 10 }, { key: "location", header: "Work location", width: 16 },
      { key: "manager", header: "Reports to", width: 22 }, { key: "type", header: "Type", width: 12 }, { key: "status", header: "Status", width: 14 },
      { key: "joined", header: "Joined", type: "date", width: 12 }, { key: "confirmed", header: "Confirmed", type: "date", width: 12 }, { key: "left", header: "Last day", type: "date", width: 12 },
    ],
    async run(actor, f) {
      const rows = await prisma.employeeProfile.findMany({
        where: { tenantId: actor.tenantId, ...(f.status ? { status: f.status as never } : {}), ...dept(f) },
        include: {
          user: { select: { name: true, email: true, phone: true, designation: true, manager: { select: { name: true } } } },
          department: { select: { name: true } }, division: { select: { name: true } }, grade: { select: { name: true } }, workLocation: { select: { name: true } },
        },
        orderBy: { employeeCode: "asc" },
      });
      return rows.map((p) => ({
        code: p.employeeCode, name: p.user.name, email: p.user.email, phone: p.user.phone, designation: p.user.designation,
        department: p.department?.name, division: p.division?.name, grade: p.grade?.name, location: p.workLocation?.name, manager: p.user.manager?.name,
        type: LABEL[p.employmentType], status: LABEL[p.status], joined: dayText(p.joiningDate), confirmed: p.confirmationDate && dayText(p.confirmationDate), left: p.exitDate && dayText(p.exitDate),
      }));
    },
  },
  {
    id: "joiners_leavers", name: "Joiners and leavers", group: "Employees", module: "hr_employees",
    description: "Who joined, and who left (inactive or terminated), in the period.", filters: ["month", "range", "department"],
    columns: [
      { key: "event", header: "Joined or left", width: 14 }, { key: "date", header: "Date", type: "date", width: 12 }, { key: "code", header: "Code", width: 12 },
      { key: "name", header: "Name", width: 24 }, { key: "designation", header: "Designation", width: 22 }, { key: "department", header: "Department", width: 18 },
      { key: "status", header: "Status now", width: 14 }, { key: "reason", header: "Reason for leaving", width: 30 },
    ],
    async run(actor, f) {
      const include = { user: { select: { name: true, designation: true } }, department: { select: { name: true } } } as const;
      const [joined, left] = await Promise.all([
        prisma.employeeProfile.findMany({ where: { tenantId: actor.tenantId, joiningDate: range(f), ...dept(f) }, include }),
        prisma.employeeProfile.findMany({ where: { tenantId: actor.tenantId, status: { in: ["inactive", "terminated"] }, exitDate: range(f), ...dept(f) }, include }),
      ]);
      const row = (p: (typeof joined)[number], event: string, date: Date, reason: string | null) => ({
        event, date: dayText(date), code: p.employeeCode, name: p.user.name, designation: p.user.designation, department: p.department?.name, status: LABEL[p.status], reason,
      });
      return [...joined.map((p) => row(p, "Joined", p.joiningDate, null)), ...left.map((p) => row(p, "Left", p.exitDate!, p.statusReason))]
        .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
    },
  },
  {
    id: "headcount_by_department", name: "Headcount by department", group: "Employees", module: "hr_employees",
    description: "People working now (active or on long leave) in each department, by employment type.", filters: [],
    columns: [
      { key: "department", header: "Department", width: 24 }, { key: "total", header: "Total", type: "number", width: 10 },
      { key: "full_time", header: "Full time", type: "number" }, { key: "part_time", header: "Part time", type: "number" }, { key: "contract", header: "Contract", type: "number" },
      { key: "intern", header: "Intern", type: "number" }, { key: "on_leave", header: "On long leave", type: "number" },
    ],
    async run(actor) {
      const rows = await prisma.employeeProfile.findMany({
        where: { tenantId: actor.tenantId, status: { in: ["active", "on_leave"] } }, select: { employmentType: true, status: true, department: { select: { name: true } } },
      });
      const by = new Map<string, Record<string, number>>();
      for (const r of rows) {
        const k = r.department?.name ?? "No department";
        const c = by.get(k) ?? { total: 0, full_time: 0, part_time: 0, contract: 0, intern: 0, on_leave: 0 };
        c.total!++; c[r.employmentType]!++; if (r.status === "on_leave") c.on_leave!++;
        by.set(k, c);
      }
      const out = [...by.entries()].map(([department, c]) => ({ department, ...c }) as { department: string; total: number } & Record<string, number | string>)
        .sort((a, b) => b.total - a.total || a.department.localeCompare(b.department));
      const sum = (k: string) => out.reduce((n, r) => n + ((r as Record<string, unknown>)[k] as number), 0);
      return out.length ? [...out, { department: "All", total: sum("total"), full_time: sum("full_time"), part_time: sum("part_time"), contract: sum("contract"), intern: sum("intern"), on_leave: sum("on_leave") }] : [];
    },
  },
  {
    id: "birthdays_anniversaries", name: "Birthdays and work anniversaries", group: "Employees", module: "hr_employees",
    description: "Birthdays (day and month only) and joining anniversaries in a month, for people working now.", filters: ["month", "department"],
    columns: [
      { key: "day", header: "Day", type: "number", width: 8 }, { key: "event", header: "Occasion", width: 22 }, { key: "name", header: "Name", width: 24 },
      { key: "code", header: "Code", width: 12 }, { key: "department", header: "Department", width: 18 }, { key: "years", header: "Years", type: "number", width: 8 },
    ],
    async run(actor, f) {
      const month = f.month ?? f.from.slice(0, 7);
      const rows = await prisma.employeeProfile.findMany({
        where: { tenantId: actor.tenantId, status: { in: ["active", "on_leave"] }, ...dept(f) },
        select: { employeeCode: true, dateOfBirth: true, joiningDate: true, user: { select: { name: true } }, department: { select: { name: true } } },
      });
      const out: ReportRow[] = [];
      for (const p of rows) {
        const base = { name: p.user.name, code: p.employeeCode, department: p.department?.name };
        if (p.dateOfBirth && dayText(p.dateOfBirth).slice(5, 7) === month.slice(5, 7)) out.push({ ...base, day: Number(dayText(p.dateOfBirth).slice(8)), event: "Birthday", years: null });
        const joined = dayText(p.joiningDate);
        const years = Number(month.slice(0, 4)) - Number(joined.slice(0, 4));
        if (years > 0 && joined.slice(5, 7) === month.slice(5, 7)) out.push({ ...base, day: Number(joined.slice(8)), event: "Work anniversary", years });
      }
      return out.sort((a, b) => (a.day as number) - (b.day as number) || String(a.name).localeCompare(String(b.name)));
    },
  },
  {
    id: "document_expiry", name: "Document expiry", group: "Employees", module: "hr_employees",
    description: "Documents that have expired or expire by the end of the period, and whether HR has checked them.", filters: ["month", "range", "department"],
    columns: [
      { key: "expires", header: "Expires", type: "date", width: 12 }, { key: "state", header: "State", width: 10 }, { key: "name", header: "Name", width: 24 },
      { key: "code", header: "Code", width: 12 }, { key: "title", header: "Document", width: 28 }, { key: "category", header: "Type", width: 14 }, { key: "verified", header: "Checked by HR", width: 14 },
    ],
    async run(actor, f) {
      const today = await tenantToday(prisma, actor.tenantId);
      const rows = await prisma.hrDocument.findMany({
        where: { tenantId: actor.tenantId, expiresAt: { not: null, lte: toDate(f.to) }, ...(f.departmentId ? { user: { employeeProfile: { is: { departmentId: f.departmentId } } } } : {}) },
        select: { expiresAt: true, title: true, category: true, isVerified: true, user: { select: { name: true, employeeProfile: { select: { employeeCode: true } } } } },
        orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
      });
      return rows.map((d) => ({
        expires: dayText(d.expiresAt!), state: dayText(d.expiresAt!) < today ? "Expired" : "Expiring", name: d.user.name, code: d.user.employeeProfile?.employeeCode,
        title: d.title, category: d.category, verified: d.isVerified ? "Yes" : "No",
      }));
    },
  },
  {
    id: "leave_register", name: "Leave register", group: "Leave", module: "hr_leave",
    description: "Leave requests that fall in the period, with who decided them. Reasons are left out.", filters: ["month", "range", "status", "department"], statusOptions: STATUS.request,
    columns: [
      { key: "code", header: "Code", width: 12 }, { key: "name", header: "Name", width: 24 }, { key: "department", header: "Department", width: 18 },
      { key: "type", header: "Leave", width: 10 }, { key: "from", header: "From", type: "date", width: 12 }, { key: "to", header: "To", type: "date", width: 12 },
      { key: "half", header: "Half day", width: 12 }, { key: "days", header: "Days", type: "number", width: 8 }, { key: "status", header: "Status", width: 12 },
      { key: "applied", header: "Applied on", type: "date", width: 12 }, { key: "decidedBy", header: "Decided by", width: 22 }, { key: "decided", header: "Decided on", type: "date", width: 12 },
    ],
    async run(actor, f) {
      const rows = await prisma.hrLeaveRequest.findMany({
        where: {
          tenantId: actor.tenantId, startDate: { lte: toDate(f.to) }, endDate: { gte: toDate(f.from) },
          ...(f.status ? { status: f.status as HrLeaveStatus } : {}), ...(f.departmentId ? { user: { employeeProfile: { is: { departmentId: f.departmentId } } } } : {}),
        },
        select: {
          leaveType: true, startDate: true, endDate: true, halfDay: true, days: true, status: true, createdAt: true, decidedAt: true, decidedById: true,
          user: { select: { name: true, employeeProfile: { select: { employeeCode: true, department: { select: { name: true } } } } } },
        },
        orderBy: [{ startDate: "asc" }, { id: "asc" }],
      });
      const names = await nameOf(rows.map((r) => r.decidedById));
      return rows.map((r) => ({
        code: r.user.employeeProfile?.employeeCode, name: r.user.name, department: r.user.employeeProfile?.department?.name, type: r.leaveType,
        from: dayText(r.startDate), to: dayText(r.endDate), half: r.halfDay === "first_half" ? "First half" : r.halfDay === "second_half" ? "Second half" : "", days: Number(r.days),
        status: r.status, applied: dayText(r.createdAt), decidedBy: r.decidedById ? names.get(r.decidedById) : "", decided: r.decidedAt && dayText(r.decidedAt),
      }));
    },
  },
  {
    id: "leave_balances", name: "Leave balances", group: "Leave", module: "hr_leave",
    description: "Each person's balance for every leave type they have, for a year, worked out as on today.", filters: ["year", "department"],
    columns: [
      { key: "code", header: "Code", width: 12 }, { key: "name", header: "Name", width: 24 }, { key: "type", header: "Leave", width: 10 },
      { key: "entitlement", header: "For the year", type: "number" }, { key: "accrued", header: "Available so far", type: "number" }, { key: "credited", header: "Comp-off earned", type: "number" },
      { key: "adjusted", header: "Adjusted", type: "number" }, { key: "waiting", header: "Waiting", type: "number" }, { key: "used", header: "Approved", type: "number" }, { key: "remaining", header: "Left", type: "number" },
    ],
    async run(actor, f) {
      const people = await prisma.employeeProfile.findMany({
        where: { tenantId: actor.tenantId, status: { in: ["active", "on_leave"] }, ...dept(f) }, select: { userId: true, employeeCode: true, user: { select: { name: true } } }, orderBy: { employeeCode: "asc" },
      });
      const out: ReportRow[] = [];
      for (const p of people) {
        const sheet = await getBalances(actor.tenantId, p.userId, f.year).catch(() => null);
        for (const b of sheet?.balances ?? []) {
          if (!b.available || b.leaveType === "LWP") continue;
          out.push({ code: p.employeeCode, name: p.user.name, type: b.leaveType, entitlement: b.entitlement, accrued: b.accrued, credited: b.credited, adjusted: b.adjustment, waiting: b.pending, used: b.used, remaining: b.remaining });
        }
      }
      return out;
    },
  },
  {
    id: "comp_off_register", name: "Comp-off register", group: "Leave", module: "hr_leave",
    description: "Comp-off claimed for days worked in the period.", filters: ["month", "range", "status", "department"], statusOptions: STATUS.request.filter((s) => s.value !== "cancelled"),
    columns: [
      { key: "worked", header: "Day worked", type: "date", width: 12 }, { key: "code", header: "Code", width: 12 }, { key: "name", header: "Name", width: 24 },
      { key: "kind", header: "Kind of day", width: 16 }, { key: "hours", header: "Hours", type: "number", width: 8 }, { key: "days", header: "Days earned", type: "number", width: 10 },
      { key: "expires", header: "Use by", type: "date", width: 12 }, { key: "status", header: "Status", width: 12 },
    ],
    async run(actor, f) {
      const rows = await prisma.hrCompOff.findMany({
        where: { tenantId: actor.tenantId, workedDate: range(f), ...(f.status ? { status: f.status as HrLeaveStatus } : {}), ...(f.departmentId ? { user: { employeeProfile: { is: { departmentId: f.departmentId } } } } : {}) },
        select: { workedDate: true, workType: true, hoursWorked: true, days: true, expiresAt: true, status: true, user: { select: { name: true, employeeProfile: { select: { employeeCode: true } } } } },
        orderBy: [{ workedDate: "asc" }, { id: "asc" }],
      });
      const KIND: Record<string, string> = { extra_day: "Extra work", holiday: "Holiday", off_day: "Weekly off" };
      return rows.map((r) => ({
        worked: dayText(r.workedDate), code: r.user.employeeProfile?.employeeCode, name: r.user.name, kind: KIND[r.workType], hours: Number(r.hoursWorked),
        days: Number(r.days), expires: dayText(r.expiresAt), status: r.status,
      }));
    },
  },
  {
    id: "attendance_summary", name: "Attendance summary", group: "Attendance", module: "hr_attendance",
    description: "Each person's month: present, half days, absent, leave, holidays, hours and working days not marked.", filters: ["month", "department"],
    columns: [
      { key: "code", header: "Code", width: 12 }, { key: "name", header: "Name", width: 24 }, { key: "present", header: "Present", type: "number" },
      { key: "halfDays", header: "Half days", type: "number" }, { key: "absent", header: "Absent", type: "number" }, { key: "onLeave", header: "On leave", type: "number" },
      { key: "holidays", header: "Holidays", type: "number" }, { key: "hours", header: "Hours", type: "number" }, { key: "notMarked", header: "Not marked", type: "number" },
    ],
    async run(actor, f) {
      const month = f.month ?? f.from.slice(0, 7);
      const { items } = await monthSummary(actor, { month, page: 1, pageSize: 100_000 });
      const inDept = f.departmentId
        ? new Set((await prisma.employeeProfile.findMany({ where: { tenantId: actor.tenantId, departmentId: f.departmentId }, select: { userId: true } })).map((p) => p.userId))
        : null;
      return items.filter((r) => !inDept || inDept.has(r.user.id)).map(({ user, ...c }) => ({ code: user.employeeCode, name: user.name, ...c }));
    },
  },
  {
    id: "attendance_register", name: "Attendance register", group: "Attendance", module: "hr_attendance",
    description: "Every marked day in the period, with times on the company's clock and how it was entered.", filters: ["month", "range", "department"],
    columns: [
      { key: "date", header: "Date", type: "date", width: 12 }, { key: "code", header: "Code", width: 12 }, { key: "name", header: "Name", width: 24 },
      { key: "status", header: "Status", width: 12 }, { key: "in", header: "In", width: 8 }, { key: "out", header: "Out", width: 8 }, { key: "hours", header: "Hours", type: "number", width: 8 },
      { key: "shift", header: "Shift", width: 14 }, { key: "late", header: "Late (min)", type: "number", width: 10 }, { key: "short", header: "Short hours", width: 11 }, { key: "beyond", header: "Beyond shift (h)", type: "number", width: 14 },
      { key: "source", header: "Entered by", width: 12 }, { key: "notes", header: "Note", width: 30 },
    ],
    async run(actor, f) {
      const zone = await tenantZone(prisma, actor.tenantId);
      const rows = await prisma.hrAttendance.findMany({
        where: { tenantId: actor.tenantId, date: range(f), ...(f.departmentId ? { user: { employeeProfile: { is: { departmentId: f.departmentId } } } } : {}) },
        select: {
          shift: { select: { name: true } }, lateMinutes: true, isLessHours: true, beyondShiftHours: true,
          date: true, status: true, checkIn: true, checkOut: true, workedHours: true, source: true, notes: true, user: { select: { name: true, employeeProfile: { select: { employeeCode: true } } } },
        },
        orderBy: [{ date: "asc" }, { user: { name: "asc" } }],
        take: 50_000,
      });
      return rows.map((r) => ({
        date: dayText(r.date), code: r.user.employeeProfile?.employeeCode, name: r.user.name, status: r.status.replace("_", " "),
        in: r.checkIn && localTime(r.checkIn, zone), out: r.checkOut && localTime(r.checkOut, zone), hours: r.workedHours === null ? null : Number(r.workedHours),
        // Blank, not 0, when no shift was found.
        shift: r.shift?.name, late: r.shift && r.lateMinutes, short: r.isLessHours ? "Yes" : null, beyond: r.shift && Number(r.beyondShiftHours),
        source: r.source === "field" ? "Field day" : r.source === "biometric" ? "Device" : r.source === "excel_upload" ? "Excel upload" : "Manual", notes: r.notes,
      }));
    },
  },
  {
    id: "overtime_register", name: "Overtime register", group: "Attendance", module: "hr_shifts",
    description: "Overtime claims for days worked in the period, with the rate each was claimed at and where its hours came from.",
    filters: ["month", "range", "status", "department"], statusOptions: STATUS.request.filter((s) => s.value !== "cancelled"),
    columns: [
      { key: "date", header: "Date worked", type: "date", width: 12 }, { key: "code", header: "Code", width: 12 }, { key: "name", header: "Name", width: 24 },
      { key: "total", header: "Hours worked", type: "number" }, { key: "threshold", header: "Starts after", type: "number" }, { key: "overtime", header: "Overtime hours", type: "number" },
      { key: "rate", header: "Rate (times)", type: "number" }, { key: "from", header: "Hours from", width: 14 }, { key: "status", header: "Status", width: 12 },
      { key: "decided", header: "Last decided by", width: 22 }, { key: "notes", header: "Note", width: 30 },
    ],
    async run(actor, f) {
      const rows = await prisma.hrOvertime.findMany({
        where: {
          tenantId: actor.tenantId, workedDate: range(f), ...(f.status ? { status: f.status as HrLeaveStatus } : {}),
          ...(f.departmentId ? { user: { employeeProfile: { is: { departmentId: f.departmentId } } } } : {}),
        },
        include: {
          user: { select: { name: true, employeeProfile: { select: { employeeCode: true } } } },
          steps: { where: { decidedById: { not: null } }, orderBy: { level: "desc" }, take: 1 },
        },
        orderBy: [{ workedDate: "asc" }, { user: { name: "asc" } }, { id: "asc" }],
        take: 50_000,
      });
      const names = await nameOf(rows.map((r) => r.steps[0]?.decidedById));
      return rows.map((r) => ({
        date: dayText(r.workedDate), code: r.user.employeeProfile?.employeeCode, name: r.user.name, total: Number(r.totalHours), threshold: Number(r.thresholdHours),
        overtime: Number(r.overtimeHours), rate: Number(r.rate), from: r.hoursVerified ? "Attendance" : "Employee", status: r.status,
        decided: names.get(r.steps[0]?.decidedById ?? ""), notes: r.notes,
      }));
    },
  },
  {
    id: "field_attendance_register", name: "Field attendance register", group: "Attendance", module: "hr_field_attendance",
    description: "Each field day in the period and whether it counted, with the time and distance recorded. No locations.",
    filters: ["month", "range", "status", "department"],
    statusOptions: [{ value: "counted", label: "Counted" }, { value: "waiting", label: "Waiting" }, { value: "review", label: "HR to check" }, { value: "kept", label: "Other record kept" }],
    columns: [
      { key: "date", header: "Date", type: "date", width: 12 }, { key: "code", header: "Code", width: 12 }, { key: "name", header: "Name", width: 24 },
      { key: "work", header: "Work", width: 12 }, { key: "result", header: "Result", width: 18 }, { key: "hours", header: "Attendance hours", type: "number" },
      { key: "recorded", header: "Recorded hours", type: "number" }, { key: "km", header: "Verified km", type: "number" }, { key: "visits", header: "Visits", type: "number" },
      { key: "decided", header: "Decided by", width: 22 }, { key: "note", header: "Decision note", width: 30 },
    ],
    async run(actor, f) {
      const { tenantId } = actor;
      const rows = await prisma.hrFieldDay.findMany({
        where: {
          tenantId, date: range(f), ...(f.status ? { outcome: f.status as HrFieldOutcome } : {}),
          ...(f.departmentId ? { user: { employeeProfile: { is: { departmentId: f.departmentId } } } } : {}),
        },
        include: { user: { select: { name: true, employeeProfile: { select: { employeeCode: true } } } } },
        orderBy: [{ date: "asc" }, { user: { name: "asc" } }, { id: "asc" }],
        take: 50_000,
      });
      const counted = await prisma.hrAttendance.findMany({
        where: { tenantId, date: range(f), source: "field" }, select: { userId: true, date: true, workedHours: true },
      });
      const hoursOf = new Map(counted.map((a) => [`${a.userId}:${dayText(a.date)}`, Number(a.workedHours)]));
      const names = await nameOf(rows.map((r) => r.decidedById));
      const RESULT = { counted: "Counted", waiting: "Waiting", review: "HR to check", kept: "Other record kept" };
      return rows.map((r) => ({
        date: dayText(r.date), code: r.user.employeeProfile?.employeeCode, name: r.user.name, work: r.workType, result: RESULT[r.outcome],
        hours: hoursOf.get(`${r.userId}:${dayText(r.date)}`), recorded: Math.round((r.actualMinutes / 60) * 100) / 100,
        km: Math.floor(r.verifiedMetres / 10) / 100, visits: r.completedCalls, decided: names.get(r.decidedById ?? ""), note: r.decisionNote,
      }));
    },
  },
];

const notFound = () => new HrError(404, "NOT_FOUND", "That report was not found.");

/** Reports this person may run: the plan has the module, and they handle it for the whole company. */
export async function hrReportCatalogue(actor: AuthContext, reportsLevel: string) {
  if (!atLeast(reportsLevel, "read")) return [];
  const out = [];
  for (const r of REPORTS) {
    if ((await isModuleEnabled(actor.tenantId, r.module)) && (await actsForCompany(actor, r.module, "read"))) {
      const { run: _run, ...entry } = r;
      out.push(entry);
    }
  }
  return out;
}

/** The period, as the dates and the year the report runs for. Defaults to this month. */
export async function periodOf(tenantId: string, q: z.infer<typeof ReportQuery>): Promise<HrFilters> {
  const today = await tenantToday(prisma, tenantId);
  let from: string, to: string, month: string | undefined;
  if (q.from || q.to) {
    from = q.from ?? q.to!; to = q.to ?? q.from!;
  } else {
    month = q.month ?? today.slice(0, 7);
    const days = monthDays(month);
    from = days[0]!; to = days.at(-1)!;
  }
  return { from, to, month, year: q.year ?? Number((month ?? from).slice(0, 4)), status: q.status || undefined, departmentId: q.departmentId || undefined };
}

export async function runHrReport(actor: AuthContext, reportsLevel: string, id: string, q: z.infer<typeof ReportQuery>) {
  const report = (await hrReportCatalogue(actor, reportsLevel)).find((r) => r.id === id);
  if (!report) throw notFound(); // not one of theirs, or no such report: the same answer
  const def = REPORTS.find((r) => r.id === id)!;
  if (q.status && report.statusOptions && !report.statusOptions.some((s) => s.value === q.status)) {
    throw new HrError(400, "INVALID_INPUT", "status: Choose one of the listed statuses.", { field: "status" });
  }
  const filters = await periodOf(actor.tenantId, q);
  const rows = await def.run(actor, filters);
  // The shape the field-report renderers take; they read the name, description and columns.
  const definition = { ...report, category: "masters", keywords: [], formats: ["xlsx", "pdf"], defaultFormat: "xlsx", audience: ["admin"], scopeBy: "rep", run: def.run } as unknown as ReportDefinition;
  const reportFilters: ReportFilters = {
    from: toDate(filters.from), to: new Date(toDate(filters.to).getTime() + 86_400_000), ...(filters.month ? { month: filters.month } : {}),
  };
  return { report, definition, filters, reportFilters, rows };
}
