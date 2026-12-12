import type { PrismaClient, User } from "@prisma/client";
import { sourceHash } from "../payroll/source-contract.js";
import { saveFieldSettings } from "../hr/field-attendance.service.js";
import { checkFieldDay } from "../hr/field-attendance-sweep.js";

/**
 * Field days for the demo company: last month's approved tour plans get their
 * signed snapshot, and two reps get completed field days with DCRs (one still
 * waiting for the manager), so field attendance and the DCR flow have data.
 * Ported from the local demo's seed-field script, with dates relative to today.
 */
const iso = (d: Date) => d.toISOString().slice(0, 10);

export async function seedDemoField(prisma: PrismaClient, tenantId: string, people: { owner: User; manager: User; reps: User[] }, today: string) {
  const [ravi, priya] = people.reps as [User, User];
  const manager = people.manager;
  const doctor = await prisma.doctor.findFirstOrThrow({ where: { tenantId } });
  const first = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  first.setUTCMonth(first.getUTCMonth() - 1);
  const month = iso(first).slice(0, 7);
  const daysInMonth = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();

  for (const rep of [ravi, priya]) {
    const days = Array.from({ length: daysInMonth }, (_, i) => ({ date: `${month}-${String(i + 1).padStart(2, "0")}`, workType: "field" }));
    const snapshot = { protocolVersion: 1, days };
    const plan = await prisma.tourPlan.findFirstOrThrow({ where: { tenantId, repId: rep.id, month } });
    await prisma.tourPlan.update({ where: { id: plan.id }, data: { status: "approved", approvedRevision: 1, approverId: manager.id, approvedAt: new Date(), currentApproverId: null } });
    await prisma.approvedTourPlanRevision.create({
      data: { tenantId, tourPlanId: plan.id, repId: rep.id, month, revision: 1, planVersion: plan.version, approvedById: manager.id, approvedAt: new Date(), snapshot, payloadHash: sourceHash(snapshot) },
    });
  }

  const days: string[] = [];
  async function day(rep: User, date: string, approved: boolean) {
    const key = `demo-${rep.id}-${date}`;
    const start = new Date(`${date}T03:45:00Z`), end = new Date(`${date}T11:40:00Z`);
    const here = { startLat: 13.0827, startLng: 80.2707, startAccuracy: 12 };
    const session = await prisma.fieldDaySession.create({
      data: {
        tenantId, mrId: rep.id, workDate: new Date(date), status: "completed", routeSnapshot: {}, trackingPolicy: {}, startedAt: start, endedAt: end, distanceKm: 9.6, ...here,
        startClientMutationId: key,
        segments: { create: { tenantId, mrId: rep.id, sequence: 1, status: "completed", startedAt: start, endedAt: end, effectiveEndAt: end, ...here, startClientMutationId: `${key}-s` } },
      },
      include: { segments: true },
    });
    days.push(session.id);
    await prisma.fieldDayTrackingPoint.createMany({
      data: Array.from({ length: 9 }, (_, n) => {
        const point = new Date(start.getTime() + 60_000 + n * 120_000);
        return { sessionId: session.id, segmentId: session.segments[0]!.id, sequence: n + 1, lat: 13.0827 + n * 0.0108, lng: 80.2707, accuracy: 12, isMocked: false, capturedAt: point, receivedAt: point };
      }),
    });
    const visit = await prisma.visit.create({
      data: { tenantId, repId: rep.id, doctorId: doctor.id, visitType: "doctor", status: "completed", scheduledAt: new Date(`${date}T05:30:00Z`), completedAt: new Date(`${date}T05:50:00Z`) },
    });
    const when = new Date(date);
    const state = approved
      ? { status: "approved" as const, approvedById: manager.id, approvedAt: new Date(), currentApproverId: null }
      : { status: "submitted" as const, approvedById: null, approvedAt: null, currentApproverId: manager.id };
    const dcr = await prisma.dcr.upsert({
      where: { tenantId_repId_date: { tenantId, repId: rep.id, date: when } },
      create: { tenantId, repId: rep.id, date: when, revision: 1, visitsCount: 1, ...state }, update: { revision: 1, ...state },
    });
    await prisma.dcrRevision.deleteMany({ where: { dcrId: dcr.id } });
    await prisma.dcrRevision.create({
      data: {
        tenantId, dcrId: dcr.id, revision: 1, status: approved ? "approved" : "submitted", snapshot: {}, visitIds: [visit.id], submittedById: rep.id, submittedAt: new Date(),
        ...(approved ? { decidedById: manager.id, decidedAt: new Date() } : { currentApproverId: manager.id }),
      },
    });
  }

  // Weekdays near the end of last month.
  const weekdays: string[] = [];
  for (let d = daysInMonth; d >= 1 && weekdays.length < 4; d--) {
    const date = `${month}-${String(d).padStart(2, "0")}`;
    if (![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay())) weekdays.push(date);
  }
  await day(priya, weekdays[0]!, true);   // counted
  await day(priya, weekdays[1]!, false);  // waiting for its DCR to be approved
  await day(ravi, weekdays[1]!, true);
  await day(ravi, weekdays[3]!, true);

  // Field attendance, switched on as an HR admin would: a shift for the hours,
  // and a first day no more than 31 days back. From the first of this month,
  // so last month's paid payroll is worked out exactly as before.
  const shift = await prisma.hrShift.create({
    data: { tenantId, name: "Field day", code: "FIELD", startTime: "09:00", endTime: "18:00", actualHours: 9, minHours: 6, graceMinutes: 15 },
  });
  const thisMonth = today.slice(0, 7);
  await saveFieldSettings({ sub: people.owner.id, tenantId, role: "super_admin" } as never, { enabled: true, from: `${thisMonth}-01`, shiftId: shift.id });

  // This month's finished working days, latest first. Day 7, 14... are office days on the plan.
  const holidays = new Set((await prisma.hrHoliday.findMany({ where: { tenantId } })).map((h) => iso(h.date)));
  const recent: string[] = [];
  for (let d = Number(today.slice(8)) - 1; d >= 1 && recent.length < 2; d--) {
    const date = `${thisMonth}-${String(d).padStart(2, "0")}`;
    if (![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay()) && d % 7 !== 0 && !holidays.has(date)) recent.push(date);
  }
  const checkFrom = days.length;
  if (recent[0]) {
    // Ravi's plan is approved: with no HR entry, his day counts.
    await prisma.hrAttendance.deleteMany({ where: { tenantId, userId: ravi.id, date: new Date(recent[0]) } });
    await day(ravi, recent[0], true);
    // Priya's plan still waits for the manager, so her day waits too.
    await prisma.hrAttendance.deleteMany({ where: { tenantId, userId: priya.id, date: new Date(recent[0]) } });
    await day(priya, recent[0], true);
  }
  if (recent[1]) {
    // HR marked Ravi absent, but the field day passes: HR decides.
    await prisma.hrAttendance.upsert({
      where: { tenantId_userId_date: { tenantId, userId: ravi.id, date: new Date(recent[1]) } },
      create: { tenantId, userId: ravi.id, date: new Date(recent[1]), status: "absent", source: "manual", notes: "Did not inform" },
      update: { status: "absent", checkIn: null, checkOut: null, workedHours: null, source: "manual", notes: "Did not inform" },
    });
    await day(ravi, recent[1], true);
  }
  for (const id of days.slice(checkFrom)) await checkFieldDay(tenantId, id);
  return { month, fieldDays: days.length };
}
