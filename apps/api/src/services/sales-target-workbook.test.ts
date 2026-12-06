import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import {
  createTargetWorkbook, readTargetWorkbook, validateTargetSnapshot, checkTargetArchive,
  TargetUploadError, type TargetTemplateSnapshot,
} from "./sales-target-workbook.js";

const secret = "test-only-sales-target-secret";
const now = Date.UTC(2026, 8, 14);
const identity = { tenantId: "t1", userId: "a1", periodType: "monthly", periodKey: "2026-09" };
const snapshot: TargetTemplateSnapshot = {
  tenantId: "t1", userId: "a1", settings: { periodType: "monthly", fiscalStartMonth: 4 },
  period: { type: "monthly", key: "2026-09", label: "Sep 2026", start: "2026-08-31T18:30:00.000Z", end: "2026-09-30T18:30:00.000Z" },
  rows: [
    { repId: "r1", repName: "Rep One", territoryId: "t-east", territoryName: "East", managerId: "m1", managerName: "Manager", amount: 100, version: "v1" },
    { repId: "r2", repName: "Rep Two", territoryId: null, territoryName: "Unassigned", managerId: null, managerName: "No reporting manager", amount: 0, version: null },
  ],
};
async function edited(edit: (w: ExcelJS.Workbook) => void) {
  const file = await createTargetWorkbook(snapshot, secret, now);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(file as unknown as ExcelJS.Buffer);
  edit(workbook);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
async function errorFor(edit: (w: ExcelJS.Workbook) => void) {
  try { await readTargetWorkbook(await edited(edit), secret, identity, now); }
  catch (err) { expect(err).toBeInstanceOf(TargetUploadError); return err as TargetUploadError; }
  throw new Error("Expected rejection");
}

describe("Sales Targets signed Excel template", () => {
  it("accepts the downloaded workbook directly, without opening or saving it", async () => {
    const file = await createTargetWorkbook(snapshot, secret, now);
    expect((await readTargetWorkbook(file, secret, identity, now)).entries).toEqual([
      { repId: "r1", amount: 100 }, { repId: "r2", amount: 0 },
    ]);
  });

  it.each([false, true])("accepts a saved workbook with omitted default validation attributes (targets edited: %s)", async (changeTargets) => {
    const file = await edited((w) => {
      const sheet = w.getWorksheet("Sales Targets")!;
      for (const address of ["E6", "E7"]) {
        const rule = { ...sheet.getCell(address).dataValidation };
        // XLSX permits default attributes to be omitted. ExcelJS restores
        // operator='between' on read, but leaves errorStyle undefined.
        delete rule.errorStyle;
        delete rule.operator;
        delete rule.allowBlank;
        sheet.getCell(address).dataValidation = rule;
      }
      if (changeTargets) sheet.getCell("E6").value = 250.50;
    });
    const loaded = new ExcelJS.Workbook();
    await loaded.xlsx.load(file as unknown as ExcelJS.Buffer);
    expect(loaded.getWorksheet("Sales Targets")!.getCell("E6").dataValidation.errorStyle).toBeUndefined();
    expect((await readTargetWorkbook(file, secret, identity, now)).entries).toEqual([
      { repId: "r1", amount: changeTargets ? 250.50 : 100 }, { repId: "r2", amount: 0 },
    ]);
  });

  it.each([
    { errorStyle: "warning" }, { errorStyle: "information" },
    { operator: "notBetween" }, { allowBlank: true },
    { showErrorMessage: false }, { type: "whole" },
    { formulae: [-1, 1_000_000_000] }, { formulae: [0, 1_000_000_001] },
  ] satisfies Partial<ExcelJS.DataValidation>[])("still rejects a changed validation constraint %j", async (patch) => {
    const error = await errorFor((w) => {
      const cell = w.getWorksheet("Sales Targets")!.getCell("E6");
      cell.dataValidation = { ...cell.dataValidation, ...patch };
    });
    expect(error.summary).toMatchObject({ imported: 0, failed: 1, notImported: 1 });
    expect(error.summary.errors).toContainEqual(expect.objectContaining({ row: 6, column: "Target validation" }));
  });

  it("round-trips real XLSX with numeric validation and only target cells unlocked", async () => {
    const file = await edited((w) => {
      const sheet = w.getWorksheet("Sales Targets")!;
      expect(sheet.getCell("E6").protection.locked).toBe(false);
      // Locked is the XLSX default, so ExcelJS may omit the explicit style.
      expect(sheet.getCell("D6").protection?.locked ?? true).toBe(true);
      expect(sheet.getCell("E6").dataValidation).toMatchObject({ type: "decimal", showErrorMessage: true, errorStyle: "stop" });
      expect(w.getWorksheet("_Template")!.state).toBe("veryHidden");
      sheet.getCell("E6").value = 1250.75;
      sheet.getCell("E7").value = 1_000_000_000;
    });
    expect((await readTargetWorkbook(file, secret, identity, now)).entries).toEqual([{ repId: "r1", amount: 1250.75 }, { repId: "r2", amount: 1_000_000_000 }]);
  });

  it.each([null, "100", "abc", -1, 1_000_000_001, 0.001, true, new Date(), { formula: "1+1", result: 2 }, { error: "#VALUE!" }])("rejects an invalid target %j with its Excel row and field", async (value) => {
    const error = await errorFor((w) => { w.getWorksheet("Sales Targets")!.getCell("E6").value = value as ExcelJS.CellValue; });
    expect(error.summary).toMatchObject({ totalRows: 2, imported: 0, failed: 1, notImported: 1 });
    expect(error.summary.errors).toContainEqual(expect.objectContaining({ row: 6, column: "Target (INR)", repName: "Rep One" }));
  });

  it("reports all row errors, not only the first", async () => {
    const error = await errorFor((w) => { w.getWorksheet("Sales Targets")!.getCell("E6").value = "bad"; w.getWorksheet("Sales Targets")!.getCell("E7").value = -10; });
    expect(error.summary.failed).toBe(2);
    expect(error.summary.errors.map((e) => e.row)).toEqual([6, 7]);
  });

  it.each(["A6", "B6", "C6", "D6", "A1", "A2", "A3", "A4", "A5", "E5"])("rejects changes to read-only cell %s", async (address) => {
    expect((await errorFor((w) => { w.getWorksheet("Sales Targets")!.getCell(address).value = "changed"; })).summary.imported).toBe(0);
  });

  it.each(["delete-row", "extra-row", "extra-column", "extra-sheet", "missing-sheet", "renamed-sheet", "duplicate-rep", "removed-validation", "merged-data"])("rejects template changes: %s", async (kind) => {
    await errorFor((w) => {
      const s = w.getWorksheet("Sales Targets")!;
      if (kind === "delete-row") s.spliceRows(7, 1);
      if (kind === "extra-row") s.addRow(["Bad"]);
      if (kind === "extra-column") s.getCell("F6").value = "Bad";
      if (kind === "extra-sheet") w.addWorksheet("Other menu");
      if (kind === "missing-sheet") w.removeWorksheet("_Template");
      if (kind === "renamed-sheet") s.name = "Doctors";
      if (kind === "duplicate-rep") s.getCell("D7").value = "r1";
      if (kind === "removed-validation") s.getCell("E6").dataValidation = {} as ExcelJS.DataValidation;
      if (kind === "merged-data") s.mergeCells("A6:B6");
    });
  });

  it("rejects forged metadata, another signing key, other tenants/users/periods and expired files", async () => {
    await errorFor((w) => { const c = w.getWorksheet("_Template")!.getCell("A3"); c.value = String(c.value).replace('"t1"', '"t2"'); });
    const file = await createTargetWorkbook(snapshot, secret, now);
    await expect(readTargetWorkbook(file, "different", identity, now)).rejects.toThrow(/identification/);
    for (const wrong of [{ tenantId: "t2" }, { userId: "a2" }, { periodType: "quarterly" }, { periodKey: "2026-08" }]) {
      await expect(readTargetWorkbook(file, secret, { ...identity, ...wrong }, now)).rejects.toThrow();
    }
    await expect(readTargetWorkbook(file, secret, identity, now + 8 * 86400_000)).rejects.toThrow(/expired/);
  });

  it("rejects renamed CSV and oversized/invalid archives before parsing", () => {
    for (const file of [Buffer.from("Rep,Target\na,3"), Buffer.alloc(6 * 1024 * 1024), Buffer.from("PKtruncated")]) {
      expect(() => checkTargetArchive(file)).toThrow(TargetUploadError);
    }
  });

  it("supports rosters longer than Excel's single-cell character limit", async () => {
    const large = { ...snapshot, rows: Array.from({ length: 500 }, (_, i) => ({ ...snapshot.rows[0]!, repId: `r${i}`, repName: `Rep ${i}` })) };
    const file = await createTargetWorkbook(large, secret, now);
    expect((await readTargetWorkbook(file, secret, identity, now)).entries).toHaveLength(500);
  });
});

describe("current Sales Targets structure and options", () => {
  it("accepts unchanged current state", () => expect(() => validateTargetSnapshot(snapshot, structuredClone(snapshot))).not.toThrow());
  it.each(["version", "amount", "territory", "manager", "name", "missing-rep", "added-rep", "settings", "period"])("rejects a stale %s without a partial import", (kind) => {
    const current = structuredClone(snapshot);
    if (kind === "version") current.rows[0]!.version = "v2";
    if (kind === "amount") current.rows[0]!.amount = 200;
    if (kind === "territory") current.rows[0]!.territoryId = "west";
    if (kind === "manager") current.rows[0]!.managerId = "m2";
    if (kind === "name") current.rows[0]!.repName = "New name";
    if (kind === "missing-rep") current.rows.pop();
    if (kind === "added-rep") current.rows.push({ ...current.rows[0]!, repId: "r3" });
    if (kind === "settings") current.settings.fiscalStartMonth = 1;
    if (kind === "period") current.period.start = "2026-09-01T00:00:00.000Z";
    expect(() => validateTargetSnapshot(snapshot, current)).toThrow(TargetUploadError);
  });
});
