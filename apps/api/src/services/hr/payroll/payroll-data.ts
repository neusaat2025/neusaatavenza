import { createHash } from "node:crypto";
import type { EmploymentType, Prisma, Role } from "@prisma/client";
import { prisma } from "../../../db.js";
import { nextDay } from "../attendance-rules.js";
import { fieldAttendanceOn, RECHECK, usesExternalHrms } from "../field-policy.js";
import { dayText, findHolidays, toDate } from "../leave.service.js";
import { countPayDays, leaveOn, type PayDay } from "./pay-days.js";

/** Collects what one payslip needs. Amounts are worked out in payroll-calculation.ts. */

type Db = Prisma.TransactionClient | typeof prisma;

export const PAY_PERSON = {
  userId: true, employeeCode: true, status: true, employmentType: true, workLocationId: true, user: { select: { name: true, role: true } },
  payBasis: true, minimumMonthlyWage: true,
} satisfies Prisma.EmployeeProfileSelect;
export interface PayPerson {
  userId: string; employeeCode: string; status: string; employmentType: EmploymentType; workLocationId: string | null; user: { name: string; role: Role };
  payBasis?: "salaried" | "commission" | "agent"; minimumMonthlyWage?: Prisma.Decimal | null;
}
export interface PayPeriod { month: number; year: number; from: string; to: string }

/** Two periods with the same text pay the same days. */
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export async function loadPayData(db: Db, tenantId: string, person: PayPerson, period: PayPeriod, workingDays: number[]) {
  const { userId } = person;
  const from = toDate(period.from), to = toDate(period.to);
  const range = { gte: from, lte: to };
  // As in HRMS, overtime and comp-off go by the calendar month, even with a custom pay cycle.
  const inMonth = { gte: new Date(Date.UTC(period.year, period.month - 1, 1)), lt: new Date(Date.UTC(period.year, period.month, 1)) };
  const own = { tenantId, userId };

  const [marks, leave, holidays, fieldDays, reviews, claims, compOff, fieldOn, elsewhere] = await Promise.all([
    db.hrAttendance.findMany({ where: { ...own, date: range }, select: { date: true, status: true } }),
    db.hrLeaveRequest.findMany({
      where: { ...own, status: "approved", startDate: { lte: to }, endDate: { gte: from } }, select: { startDate: true, endDate: true, halfDay: true, leaveType: true },
    }),
    findHolidays(db, tenantId, person.workLocationId, range),
    db.hrFieldDay.findMany({ where: { ...own, date: range }, select: { date: true, outcome: true, reason: true, calculatedAt: true } }),
    db.hrBiometricReview.findMany({ where: { ...own, date: range }, select: { date: true } }),
    db.hrOvertime.findMany({
      where: { ...own, status: "approved", workedDate: inMonth }, select: { id: true, overtimeHours: true, rate: true }, orderBy: [{ workedDate: "asc" }, { id: "asc" }],
    }),
    db.hrCompOff.aggregate({ where: { ...own, status: "approved", workedDate: inMonth }, _sum: { days: true } }),
    fieldAttendanceOn(db, tenantId, to),
    usesExternalHrms(db, tenantId, userId, to),
  ]);

  const markOf = new Map(marks.map((m) => [dayText(m.date), m.status]));
  const fieldOf = new Map(fieldDays.map((f) => [dayText(f.date), f]));
  const reviewed = new Set(reviews.map((r) => dayText(r.date)));
  const holidayCount = new Map<string, number>();
  for (const h of holidays) holidayCount.set(dayText(h.date), (holidayCount.get(dayText(h.date)) ?? 0) + 1);
  const requests = leave.map((l) => ({ ...l, startDate: dayText(l.startDate), endDate: dayText(l.endDate) }));

  const days: PayDay[] = [];
  for (let date = period.from; date <= period.to; date = nextDay(date)) {
    const f = fieldOf.get(date);
    days.push({
      date, status: markOf.get(date) ?? null, ...leaveOn(date, requests), holidays: holidayCount.get(date) ?? 0,
      field: f ? { outcome: f.outcome, reason: f.reason, stale: f.calculatedAt.getTime() === RECHECK.getTime() } : null,
      deviceReview: reviewed.has(date),
    });
  }

  // HRMS listed these people by hand. Here they are full-time field reps, and
  // anybody else who has field days in the period.
  const fieldStaff = fieldOn && !elsewhere && (fieldDays.length > 0 || (person.user.role === "mr" && person.employmentType === "full_time"));
  const overtime = claims.map((c) => ({ id: c.id, hours: Number(c.overtimeHours), rate: Number(c.rate) }));
  const compOffDays = Number(compOff._sum.days ?? 0);
  return {
    ...countPayDays(days, workingDays, fieldStaff), fieldStaff, overtime, compOffDays,
    /** Not the salary: a rise that starts later must not stop this payslip. */
    sourceHash: fingerprint({
      from: period.from, to: period.to, workingDays, fieldStaff, overtime, compOffDays,
      days: days.map((d) => [d.date, d.status, d.paidLeave, d.unpaidLeave, d.holidays]),
    }),
  };
}
export type PayData = Awaited<ReturnType<typeof loadPayData>>;
