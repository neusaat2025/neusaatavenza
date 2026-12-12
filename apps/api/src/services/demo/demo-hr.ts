import type { PrismaClient, User } from "@prisma/client";
import { encryptPii } from "../../lib/pii.js";

/**
 * HR demo data for the demo company: departments, employee records, leave
 * policies, holidays, leave requests and two months of attendance, all dated
 * around today. Ported from the local demo's seed-hr script.
 */
export interface HrPeople { owner: User; hr: User; manager: User; reps: User[]; staff: User[] }

const IST = 330 * 60_000;
const D = (day: string) => new Date(`${day}T00:00:00.000Z`);
const at = (day: string, hhmm: string) => new Date(Date.parse(`${day}T${hhmm}:00Z`) - IST);
const iso = (d: Date) => d.toISOString().slice(0, 10);
export const istToday = (now = Date.now()) => new Date(now + IST).toISOString().slice(0, 10);
function addDays(day: string, n: number) { const d = D(day); d.setUTCDate(d.getUTCDate() + n); return iso(d); }
function daysBetween(from: string, to: string) { const out: string[] = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; }
/** The nearest weekday on or before `day` (Mon–Fri). */
function weekdayOnOrBefore(day: string) { let d = day; while ([0, 6].includes(D(d).getUTCDay())) d = addDays(d, -1); return d; }
function weekdayOnOrAfter(day: string) { let d = day; while ([0, 6].includes(D(d).getUTCDay())) d = addDays(d, 1); return d; }

export async function seedDemoHr(prisma: PrismaClient, tenantId: string, p: HrPeople, today = istToday()) {
  let seed = 7;
  const rand = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  const t = tenantId;
  const [ravi, priya, amit] = p.reps as [User, User, User];
  const [anand, meena] = p.staff as [User, User];

  await prisma.user.update({ where: { id: p.manager.id }, data: { managerId: p.owner.id, designation: "Area Manager" } });
  for (const r of p.reps) await prisma.user.update({ where: { id: r.id }, data: { managerId: p.manager.id, designation: "Medical Representative" } });

  const dept = (name: string, code: string) => prisma.hrDepartment.create({ data: { tenantId: t, name, code } });
  const sales = await dept("Sales", "SAL"), accounts = await dept("Accounts", "ACC"), people = await dept("Human Resources", "HR");
  const loc = await prisma.hrWorkLocation.create({ data: { tenantId: t, name: "Chennai", code: "CHN" } });

  // Joining dates well in the past, so every month shown is a full month.
  const staff: Array<[User, string, { id: string }, string]> = [
    [p.owner, "EMP-0001", people, "2022-04-01"], [p.hr, "EMP-0002", people, "2023-06-12"], [p.manager, "EMP-0003", sales, "2023-01-09"],
    [ravi, "EMP-0004", sales, "2024-02-01"], [priya, "EMP-0005", sales, "2024-05-20"], [amit, "EMP-0006", sales, "2024-07-14"],
    [anand, "EMP-0007", sales, "2024-09-02"], [meena, "EMP-0008", accounts, "2024-11-03"],
  ];
  // A date of birth and bank details for everyone, so the bank transfer sheet
  // and the locked payslip PDF (code + date of birth) can be shown. Made-up
  // accounts, encrypted as the employee screen does.
  const births = ["1978-03-14", "1988-07-02", "1984-11-21", "1993-05-09", "1995-12-17", "1996-08-30", "1990-02-11", "1997-10-05"];
  const banks: Array<[string, string, string]> = [["HDFC Bank", "HDFC0001234", "Anna Nagar"], ["State Bank of India", "SBIN0000456", "T Nagar"], ["ICICI Bank", "ICIC0002345", "Adyar"], ["Axis Bank", "UTIB0000789", "Velachery"]];
  for (const [i, [u, code, d, joined]] of staff.entries()) {
    const [bankName, bankIfsc, bankBranch] = banks[i % banks.length]!;
    const account = `5010${String(1000000 + i * 7919).padStart(8, "0")}`;
    await prisma.employeeProfile.create({
      data: {
        tenantId: t, userId: u.id, employeeCode: code, departmentId: d.id, workLocationId: loc.id, joiningDate: D(joined), wfhLeaveEligible: u.id === meena.id,
        dateOfBirth: D(births[i]!), bankName, bankIfsc, bankBranch,
        bankAccountEnc: encryptPii(account, { tenantId: t, userId: u.id, field: "bankAccount" }), bankAccountLast4: account.slice(-4),
      },
    });
  }

  await prisma.hrLeaveSettings.create({ data: { tenantId: t } });
  for (const [name, code, leaveType, annualQuota, extra] of [
    ["Casual leave", "CL", "CL", 12, { maxDays: 3 }], ["Sick leave", "SL", "SL", 10, {}], ["Earned leave", "EL", "EL", 18, { accrual: "monthly", minDays: 1 }],
    ["Work from home", "WFH", "WFH", 24, {}],
  ] as const) {
    await prisma.hrLeavePolicy.create({ data: { tenantId: t, name, code, leaveType, annualQuota, ...extra } });
  }

  // National holidays for this year and next, and a company day about two weeks ago.
  const year = Number(today.slice(0, 4));
  const companyDay = weekdayOnOrBefore(addDays(today, -14));
  const holidays: Array<[string, string, "public" | "company"]> = [];
  for (const y of [year, year + 1]) holidays.push([`${y}-01-26`, "Republic Day", "public"], [`${y}-08-15`, "Independence Day", "public"], [`${y}-10-02`, "Gandhi Jayanti", "public"], [`${y}-12-25`, "Christmas", "public"]);
  holidays.push([companyDay, "Company Foundation Day", "company"]);
  for (const [date, name, type] of holidays) {
    if (!(await prisma.hrHoliday.findFirst({ where: { tenantId: t, date: D(date) } }))) await prisma.hrHoliday.create({ data: { tenantId: t, date: D(date), name, type } });
  }

  // Leave: two approved in the past, two waiting for a decision.
  const meenaSick = weekdayOnOrBefore(addDays(today, -20));
  const raviCl = weekdayOnOrBefore(addDays(today, -9));
  const raviCl2 = addDays(raviCl, 1);
  const anandCl = weekdayOnOrAfter(addDays(today, 3));
  const priyaEl = weekdayOnOrAfter(addDays(today, 8));
  const leave = (u: User, leaveType: "CL" | "SL" | "EL", s: string, e: string, n: number, status: "approved" | "pending", reason: string) => prisma.hrLeaveRequest.create({
    data: { tenantId: t, userId: u.id, leaveType, startDate: D(s), endDate: D(e), days: n, reason, status, ...(status === "approved" ? { decidedById: p.manager.id, decidedAt: new Date() } : {}) },
  });
  await leave(meena, "SL", meenaSick, meenaSick, 1, "approved", "Fever");
  if (D(raviCl2).getUTCDay() !== 6) await leave(ravi, "CL", raviCl, raviCl2, 2, "approved", "Family function");
  await leave(anand, "CL", anandCl, addDays(anandCl, 1), 2, "pending", "Cousin's wedding");
  await leave(priya, "EL", priyaEl, addDays(priyaEl, 4), 5, "pending", "Trip home");

  // Attendance marked by HR for last month and this month; today and some recent days still open.
  const settings = await prisma.hrLeaveSettings.findUniqueOrThrow({ where: { tenantId: t } });
  const holidaySet = new Set(holidays.map(([d]) => d));
  const onLeave = new Set([`${meena.id}:${meenaSick}`, `${ravi.id}:${raviCl}`, `${ravi.id}:${raviCl2}`]);
  const prev = D(`${today.slice(0, 7)}-01`); prev.setUTCMonth(prev.getUTCMonth() - 1);
  const rows: Array<Record<string, unknown>> = [];
  for (const day of daysBetween(iso(prev), today)) {
    if (!settings.workingDays.includes(D(day).getUTCDay()) || holidaySet.has(day)) continue;
    for (const [u, , , joined] of staff) {
      if (day < joined || u.id === p.owner.id || onLeave.has(`${u.id}:${day}`)) continue;
      if (day === today || (day > addDays(today, -4) && rand() < 0.5)) continue;
      const r = rand();
      const status = r < 0.05 ? "absent" : r < 0.09 ? "half_day" : "present";
      const inAt = `09:${String(Math.floor(rand() * 40)).padStart(2, "0")}`;
      const outAt = status === "half_day" ? "13:30" : `18:${String(Math.floor(rand() * 45)).padStart(2, "0")}`;
      const timed = status !== "absent";
      const checkIn = timed ? at(day, inAt) : null, checkOut = timed ? at(day, outAt) : null;
      rows.push({ tenantId: t, userId: u.id, date: D(day), status, checkIn, checkOut, workedHours: checkIn && checkOut ? Math.round((checkOut.getTime() - checkIn.getTime()) / 36e3) / 100 : null, source: "manual", markedById: p.hr.id, notes: status === "absent" ? "Did not inform" : null });
    }
  }
  // Worked on days off: Anand on a recent Saturday, Priya on the company day (comp-off examples).
  let sat = addDays(today, -3); while (D(sat).getUTCDay() !== 6) sat = addDays(sat, -1);
  rows.push({ tenantId: t, userId: anand.id, date: D(sat), status: "present", checkIn: at(sat, "10:00"), checkOut: at(sat, "16:30"), workedHours: 6.5, source: "manual", markedById: p.hr.id, notes: "Stock audit" });
  rows.push({ tenantId: t, userId: priya.id, date: D(companyDay), status: "present", checkIn: at(companyDay, "09:30"), checkOut: at(companyDay, "17:30"), workedHours: 8, source: "manual", markedById: p.hr.id, notes: "Doctor conference" });
  await prisma.hrAttendance.createMany({ data: rows as never });
  return { employees: staff.length, attendanceDays: rows.length };
}
