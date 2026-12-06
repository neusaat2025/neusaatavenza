import { Prisma, type HrShift } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import { isModuleEnabled } from "../entitlements/entitlements.service.js";
import { TIME } from "./attendance-rules.js";
import { HrError } from "./employees.service.js";
import { detectShift, isNightShift, type ShiftMatch, type ShiftRule } from "./shift-rules.js";

/** Shifts (Enterprise, HRMS "shift masters"), and finding the one a day was worked in. */

type Db = Prisma.TransactionClient | typeof prisma;

const time = z.string().trim().regex(TIME, "Use HH:mm, for example 09:00");
const hours = z.number().min(0).max(24).multipleOf(0.25, "Use quarter hours, for example 8.5");
const fields = {
  name: z.string().trim().min(2, "Give the shift a name").max(100),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{0,19}$/, "Use up to 20 letters, numbers, - or _"),
  startTime: time,
  endTime: time,
  actualHours: hours.min(0.25, "Enter the length of the shift"),
  minHours: hours,
  graceMinutes: z.number().int().min(0).max(240),
};
export const CreateShift = z
  .object({ ...fields, actualHours: fields.actualHours.default(9), minHours: fields.minHours.default(8), graceMinutes: fields.graceMinutes.default(15) })
  .strict();
export const UpdateShift = z.object({ ...fields, isActive: z.boolean() }).partial().strict();

const toRule = (s: HrShift): ShiftRule => ({
  id: s.id, code: s.code, startTime: s.startTime, endTime: s.endTime,
  actualHours: Number(s.actualHours), minHours: Number(s.minHours), graceMinutes: s.graceMinutes,
});
const present = (s: HrShift) => ({ ...toRule(s), name: s.name, isActive: s.isActive, nightShift: isNightShift(s) });

function assertSensible(s: { startTime: string; endTime: string; actualHours: number; minHours: number }) {
  const bad = (message: string, field: string) => new HrError(400, "BAD_SHIFT", message, { field });
  if (s.startTime === s.endTime) throw bad("The start and end times are the same.", "endTime");
  if (s.minHours > s.actualHours) throw bad("The minimum hours cannot be more than the length of the shift.", "minHours");
}

/** A clear message for a code that is taken. The unique index is the real guarantee. */
async function saving<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      throw new HrError(409, "DUPLICATE", "Another shift already uses that code.", { field: "code" });
    }
    throw e;
  }
}

async function load(tenantId: string, id: string) {
  const shift = await prisma.hrShift.findFirst({ where: { id, tenantId } });
  if (!shift) throw new HrError(404, "NOT_FOUND", "That shift was not found.");
  return shift;
}

export async function listShifts(tenantId: string) {
  return (await prisma.hrShift.findMany({ where: { tenantId }, orderBy: [{ startTime: "asc" }, { code: "asc" }] })).map(present);
}

export async function createShift(tenantId: string, input: z.output<typeof CreateShift>) {
  assertSensible(input);
  return present(await saving(() => prisma.hrShift.create({ data: { tenantId, ...input } })));
}

/** Days already saved keep what was worked out then, as in HRMS. */
export async function updateShift(tenantId: string, id: string, input: z.output<typeof UpdateShift>) {
  const current = await load(tenantId, id);
  assertSensible({ ...toRule(current), ...input });
  return present(await saving(() => prisma.hrShift.update({ where: { id }, data: input })));
}

export async function deleteShift(tenantId: string, id: string) {
  await load(tenantId, id);
  // The link from attendance stops the delete, even for a day saved a moment ago.
  try {
    await prisma.hrShift.delete({ where: { id } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003") {
      throw new HrError(409, "LINKED_RECORDS", "Attendance or the field attendance settings use this shift. Switch it off instead.");
    }
    throw e;
  }
}

/** What attendance stores about the shift. */
export interface ShiftColumns { shiftId: string | null; lateMinutes: number; isLessHours: boolean; beyondShiftHours: number }
const NONE: ShiftColumns = { shiftId: null, lateMinutes: 0, isLessHours: false, beyondShiftHours: 0 };

type Worked = { checkIn: Date | null; checkOut: Date | null };
export type FindShift = (day: string, status: string, times: Worked) => ShiftColumns;

/** The shifts in use. None when the plan has no shifts. */
export async function activeShiftRules(db: Db, tenantId: string): Promise<ShiftRule[]> {
  if (!(await isModuleEnabled(tenantId, "hr_shifts"))) return [];
  return (await db.hrShift.findMany({ where: { tenantId, isActive: true }, orderBy: { code: "asc" } })).map(toRule);
}

export const findShift = (day: string, status: string, { checkIn, checkOut }: Worked, zone: string, shifts: readonly ShiftRule[]): ShiftMatch | null =>
  checkIn && checkOut ? detectShift(day, checkIn, checkOut, status, zone, shifts) : null;

/**
 * Finds the shift for a saved day. Always "none" when the plan has no shifts,
 * so basic attendance works exactly as before.
 */
export async function shiftFinder(db: Db, tenantId: string, zone: string): Promise<FindShift> {
  const shifts = await activeShiftRules(db, tenantId);
  return (day, status, times) => {
    const match = findShift(day, status, times, zone, shifts);
    return match
      ? { shiftId: match.shift.id, lateMinutes: match.lateMinutes, isLessHours: match.isLessHours, beyondShiftHours: match.beyondShiftHours }
      : NONE;
  };
}
