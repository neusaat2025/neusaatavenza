/**
 * Excel upload for attendance: one row per person per day, as in HRMS.
 *
 * The file is only a convenience. The server checks every row again (who may be
 * marked, dates, times) and saves nothing unless all of them are right.
 */
import { downloadExcelTemplate, readExcelTemplate } from "./excel";
import { parseHolidayDate } from "./holidayExcel";
import { ATTENDANCE_STATUSES, type AttendanceStatus, type DayRecord, type TemplatePerson, type UploadRow } from "./attendance";

export const HEADERS = ["Employee code", "Name", "Date", "Day", "Status", "Check in", "Check out"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Includes the dates, so a file made for another range is refused. */
const signature = (from: string, to: string) => `NEUSAAT_AVENZA_ATTENDANCE_V1:${from}:${to}`;

export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
}

export function downloadAttendanceTemplate(from: string, to: string, people: TemplatePerson[], records: DayRecord[]) {
  const saved = new Map(records.map((r) => [`${r.userId}:${r.date}`, r]));
  const rows: string[][] = [];
  for (const date of datesBetween(from, to)) {
    for (const p of people) {
      if (date < p.joiningDate || (p.exitDate && date > p.exitDate)) continue;
      const r = saved.get(`${p.id}:${date}`);
      rows.push([p.employeeCode, p.name, date, DAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]!, r?.status ?? "", r?.checkIn ?? "", r?.checkOut ?? ""]);
    }
  }
  downloadExcelTemplate({
    signature: signature(from, to),
    filename: `attendance-${from}-to-${to}.xlsx`,
    dataSheet: { name: "Attendance", headers: HEADERS, rows, columnWidths: [16, 26, 12, 12, 12, 10, 10] },
    instructions: {
      title: `Attendance from ${from} to ${to}`,
      rules: [
        "Fill in Status, and the times for present or half day. Leave Status empty to skip a row.",
        "Rows that already have attendance show it. Changing them replaces what is saved.",
        "Do not change the employee code or the date. Rows you add for other dates are refused.",
        "Times are 24-hour, for example 09:30 or 18:00. A check-out earlier than the check-in is the next morning.",
        "Hours are worked out by the system. If any row is wrong, nothing is saved and you see which rows to fix.",
      ],
      columns: [
        { column: "Employee code", required: true, type: "Text", description: "Leave as downloaded", example: "EMP-0001" },
        { column: "Date", required: true, type: "Date", description: "Leave as downloaded", example: from },
        { column: "Status", required: false, type: "Choice", description: ATTENDANCE_STATUSES.join(", "), example: "present" },
        { column: "Check in", required: false, type: "Time", description: "For present or half day", example: "09:30" },
        { column: "Check out", required: false, type: "Time", description: "For present or half day", example: "18:00" },
      ],
    },
  });
}

/** 09:30, 9:30, 0930, 9.30, 09:30:00 and 9:30 AM all become "09:30". Anything else is returned as typed. */
export function normaliseTime(value: string): string {
  const v = value.trim().toUpperCase();
  if (!v) return "";
  const ampm = /^(\d{1,2})[:.](\d{2})(?::\d{2})?\s*(AM|PM)$/.exec(v);
  if (ampm) {
    let h = Number(ampm[1]);
    if (h < 1 || h > 12) return value.trim();
    if (ampm[3] === "PM" && h !== 12) h += 12;
    if (ampm[3] === "AM" && h === 12) h = 0;
    return `${String(h).padStart(2, "0")}:${ampm[2]}`;
  }
  const plain = /^(\d{1,2})[:.](\d{2})(?::\d{2})?$/.exec(v) ?? /^(\d{1,2})(\d{2})$/.exec(v);
  if (plain && Number(plain[1]) <= 23 && Number(plain[2]) <= 59) return `${plain[1]!.padStart(2, "0")}:${plain[2]}`;
  return value.trim();
}

export function parseStatus(value: string): AttendanceStatus | null {
  const v = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return (ATTENDANCE_STATUSES as string[]).includes(v) ? (v as AttendanceStatus) : null;
}

export interface ParsedUpload { rows: UploadRow[]; rowNumbers: number[]; errors: string[] }

export function toUploadRows(sheet: Array<Record<string, string>>, sheetRows: number[], people: TemplatePerson[], from: string, to: string): ParsedUpload {
  const byCode = new Map(people.map((p) => [p.employeeCode.toLowerCase(), p]));
  const out: ParsedUpload = { rows: [], rowNumbers: [], errors: [] };
  sheet.forEach((row, i) => {
    const [code, , date, , status, checkIn, checkOut] = HEADERS.map((h) => String(row[h] ?? "").trim());
    if (!status) return; // nothing to save on this row
    const where = `Row ${sheetRows[i] ?? i + 2}`;
    const person = byCode.get(code!.toLowerCase());
    const day = parseHolidayDate(date!);
    const kind = parseStatus(status);
    const problems: string[] = [];
    if (!person) problems.push(`employee code "${code}" is not one you can mark`);
    if (!day || day < from || day > to) problems.push(`the date must be between ${from} and ${to}`);
    if (!kind) problems.push(`the status must be one of ${ATTENDANCE_STATUSES.join(", ")}`);
    if (problems.length) {
      out.errors.push(`${where}: ${problems.join("; ")}.`);
      return;
    }
    out.rows.push({ userId: person!.id, date: day!, status: kind!, checkIn: normaliseTime(checkIn!) || null, checkOut: normaliseTime(checkOut!) || null });
    out.rowNumbers.push(sheetRows[i] ?? i + 2);
  });
  if (!out.errors.length && !out.rows.length) out.errors.push("No row has a status. Fill in the Status column, then upload again.");
  return out;
}

export async function readAttendanceFile(file: File, from: string, to: string, people: TemplatePerson[]): Promise<ParsedUpload> {
  const result = await readExcelTemplate(file, signature(from, to), HEADERS);
  if (!result.ok) return { rows: [], rowNumbers: [], errors: [result.error, "Check that this file was downloaded for the same dates."] };
  return toUploadRows(result.rows, result.rowNumbers, people, from, to);
}
