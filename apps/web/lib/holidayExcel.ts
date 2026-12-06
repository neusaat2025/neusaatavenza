/** Excel upload for holidays: one file holds one year's whole list for one place. */
import { downloadExcelTemplate, readExcelTemplate } from "./excel";
import { HOLIDAY_TYPES, type Holiday, type HolidayInput, type HolidayType } from "./leave";

const HEADERS = ["Date", "Holiday", "Type", "Notes"];
const BLANK_ROWS = 30;

/** Includes the year and place, so a file made for another list is refused. */
const signature = (year: number, locationId: string) => `NEUSAAT_AVENZA_HOLIDAYS_V1:${year}:${locationId || "all"}`;

export function downloadHolidayTemplate(year: number, locationId: string, locationName: string, holidays: Holiday[]) {
  const rows = holidays
    .filter((h) => (h.workLocation?.id ?? "") === locationId)
    .map((h) => [h.date, h.name, h.type, h.description ?? ""]);
  downloadExcelTemplate({
    signature: signature(year, locationId),
    filename: `holidays-${year}-${locationName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.xlsx`,
    dataSheet: { name: "Holidays", headers: HEADERS, rows: [...rows, ...Array.from({ length: BLANK_ROWS }, () => ["", "", "", ""])], columnWidths: [14, 32, 14, 40] },
    instructions: {
      title: `Holidays in ${year} for ${locationName}`,
      rules: [
        "This file is the whole list. A holiday you delete here is removed when you upload it.",
        "Other years and other places are not changed.",
        "You see every change before it is saved.",
      ],
      columns: [
        { column: "Date", required: true, type: "Date", description: "Year, month, day", example: `${year}-01-26` },
        { column: "Holiday", required: true, type: "Text", description: "Name of the holiday", example: "Republic Day" },
        { column: "Type", required: false, type: "Choice", description: `${HOLIDAY_TYPES.join(", ")}. Empty means public`, example: "public" },
        { column: "Notes", required: false, type: "Text", description: "Anything people should know", example: "" },
      ],
    },
  });
}

/** Accepts 2027-01-26, and 26/01/2027 or 26-01-2027 (day first, as in India). */
export function parseHolidayDate(value: string): string | null {
  const v = value.trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v);
  const local = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(v);
  const parts = iso ? [iso[1], iso[2], iso[3]] : local ? [local[3], local[2], local[1]] : null;
  if (!parts) return null;
  const day = `${parts[0]}-${parts[1]!.padStart(2, "0")}-${parts[2]!.padStart(2, "0")}`;
  const d = new Date(`${day}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(day) ? day : null;
}

export function toHolidays(rows: Array<Record<string, string>>, rowNumbers: number[]): { holidays: HolidayInput[]; errors: string[] } {
  const holidays: HolidayInput[] = [];
  const errors: string[] = [];
  rows.forEach((row, i) => {
    const [date, name, type, notes] = HEADERS.map((h) => String(row[h] ?? "").trim());
    if (!date && !name && !type && !notes) return;
    const where = `Row ${rowNumbers[i] ?? i + 2}`;
    const day = parseHolidayDate(date!);
    const kind = (type!.toLowerCase() || "public") as HolidayType;
    if (!day) errors.push(`${where}: enter the date like 2027-01-26.`);
    if (name!.length < 2) errors.push(`${where}: enter the holiday name.`);
    if (!HOLIDAY_TYPES.includes(kind)) errors.push(`${where}: the type must be ${HOLIDAY_TYPES.join(", ")}.`);
    if (day) holidays.push({ date: day, name: name!, type: kind, description: notes || null });
  });
  return { holidays, errors };
}

export async function readHolidayFile(file: File, year: number, locationId: string) {
  const result = await readExcelTemplate(file, signature(year, locationId), HEADERS);
  if (!result.ok) return { holidays: [], errors: [result.error, "Check that this file was downloaded for the same year and work location."] };
  return toHolidays(result.rows, result.rowNumbers);
}
