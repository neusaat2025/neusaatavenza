import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";

const { db } = vi.hoisted(() => ({ db: {
  user: { findFirst: vi.fn(), findMany: vi.fn() },
  tenant: { findUnique: vi.fn() }, rbacPermission: { findMany: vi.fn() },
  salesTarget: { findMany: vi.fn(), upsert: vi.fn() },
  territorySalesTarget: { findMany: vi.fn() },
  secondaryOrder: { groupBy: vi.fn() }, $transaction: vi.fn(),
} }));
vi.mock("../db.js", () => ({ prisma: db }));
import { downloadTargetTemplate, importTargetTemplate } from "./sales-target-import.service.js";

const actor = { sub: "admin", tenantId: "t1", role: "admin" };
const selection = { periodType: "monthly" as const, periodKey: "2026-09" };
const reps = ["r1", "r2"].map((id) => ({ id, name: id, managerId: null, territoryId: null, manager: null, territory: null, territoryAssignments: [] }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-14T00:00:00Z"));
  vi.stubEnv("JWT_SECRET", "test-signing-secret");
  db.user.findFirst.mockResolvedValue({ role: "admin", accountStatus: "ACTIVE" });
  db.user.findMany.mockResolvedValue(reps);
  db.tenant.findUnique.mockResolvedValue({ settings: {} });
  db.rbacPermission.findMany.mockResolvedValue([]);
  db.salesTarget.findMany.mockResolvedValue([]);
  db.territorySalesTarget.findMany.mockResolvedValue([]);
  db.salesTarget.upsert.mockResolvedValue({});
  db.secondaryOrder.groupBy.mockResolvedValue([]);
  db.$transaction.mockImplementation(async (fn) => fn(db));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function file(amounts: ExcelJS.CellValue[] = [100, 200]) {
  const w = new ExcelJS.Workbook();
  await w.xlsx.load(await downloadTargetTemplate(actor, selection) as unknown as ExcelJS.Buffer);
  amounts.forEach((value, i) => { w.getWorksheet("Sales Targets")!.getCell(i + 6, 5).value = value; });
  return Buffer.from(await w.xlsx.writeBuffer());
}

describe("atomic Sales Targets import", () => {
  it("writes every row inside a serializable transaction with tenant/period/actor scoping", async () => {
    const summary = await importTargetTemplate(actor, selection, await file());
    expect(summary).toMatchObject({ totalRows: 2, imported: 2, failed: 0, notImported: 0 });
    expect(db.$transaction).toHaveBeenLastCalledWith(expect.any(Function), expect.objectContaining({ isolationLevel: "Serializable" }));
    expect(db.salesTarget.upsert).toHaveBeenCalledTimes(2);
    expect(db.salesTarget.upsert.mock.calls[0]![0]).toMatchObject({
      where: { tenantId_repId_periodType_periodKey: { tenantId: "t1", repId: "r1", ...selection } },
      create: { tenantId: "t1", setById: "admin", repId: "r1", ...selection },
    });
  });
  it("validates all rows before any write, even when only the last row is bad", async () => {
    await expect(importTargetTemplate(actor, selection, await file([100, "invalid"]))).rejects.toMatchObject({ summary: { imported: 0, failed: 1, notImported: 1 } });
    expect(db.salesTarget.upsert).not.toHaveBeenCalled();
  });
  it.each(["rep-removed", "permission-revoked", "inactive-account", "target-changed", "mapping-changed", "settings-changed"])("revalidates %s after download and writes nothing", async (change) => {
    const buffer = await file();
    if (change === "rep-removed") db.user.findMany.mockResolvedValue(reps.slice(0, 1));
    if (change === "permission-revoked") db.rbacPermission.findMany.mockResolvedValue([{ role: "admin", module: "targets", access: "read" }]);
    if (change === "inactive-account") db.user.findFirst.mockResolvedValue({ role: "admin", accountStatus: "INACTIVE" });
    if (change === "target-changed") db.salesTarget.findMany.mockResolvedValue([{ id: "target1", repId: "r1", amount: 99, updatedAt: new Date() }]);
    if (change === "mapping-changed") db.user.findMany.mockResolvedValue([{ ...reps[0], managerId: "m-new", manager: { id: "m-new", name: "New manager" } }, reps[1]]);
    if (change === "settings-changed") db.tenant.findUnique.mockResolvedValue({ settings: { salesTargets: { fiscalStartMonth: 1 } } });
    await expect(importTargetTemplate(actor, selection, buffer)).rejects.toThrow();
    expect(db.salesTarget.upsert).not.toHaveBeenCalled();
  });
  it.each(["read", "write", "none"])("does not issue a template with %s permission", async (access) => {
    db.rbacPermission.findMany.mockResolvedValue([{ role: "admin", module: "targets", access }]);
    await expect(downloadTargetTemplate(actor, selection)).rejects.toMatchObject({ statusCode: 403 });
  });
  it("fails closed if the signing secret is missing", async () => {
    vi.stubEnv("JWT_SECRET", "");
    await expect(downloadTargetTemplate(actor, selection)).rejects.toMatchObject({ statusCode: 503 });
  });
  it("rejects periods no longer offered by the menu", async () => {
    await expect(downloadTargetTemplate(actor, { ...selection, periodKey: "2020-01" })).rejects.toThrow(/not currently available/);
    expect(db.salesTarget.upsert).not.toHaveBeenCalled();
  });
  it("reports a concurrent transaction conflict without claiming any successes", async () => {
    const buffer = await file();
    db.$transaction.mockRejectedValueOnce(Object.assign(new Error("conflict"), { code: "P2034" }));
    await expect(importTargetTemplate(actor, selection, buffer)).rejects.toMatchObject({ statusCode: 409, summary: { imported: 0, notImported: 2 } });
  });
  it("never returns partial success if a database write fails", async () => {
    const buffer = await file();
    const committed: unknown[] = [];
    db.$transaction.mockImplementationOnce(async (fn) => {
      const pending: unknown[] = [];
      db.salesTarget.upsert.mockImplementation(async (data) => {
        if (pending.length) throw new Error("database unavailable");
        pending.push(data);
      });
      const result = await fn(db); // Simulate transactional commit only after callback succeeds.
      committed.push(...pending);
      return result;
    });
    await expect(importTargetTemplate(actor, selection, buffer)).rejects.toThrow("database unavailable");
    expect(committed).toEqual([]);
  });
  it("uses the reporting subtree for a Full-access manager, not tenant-wide reps", async () => {
    db.user.findFirst.mockResolvedValue({ role: "manager", accountStatus: "ACTIVE" });
    db.rbacPermission.findMany.mockResolvedValue([{ role: "manager", module: "targets", access: "full" }]);
    db.user.findMany.mockImplementation(async (args) => args.where.managerId ? [] : reps);
    await downloadTargetTemplate({ ...actor, role: "manager" }, selection);
    expect(db.user.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ tenantId: "t1", role: "mr", accountStatus: "ACTIVE", id: { in: ["admin"] } }) }));
  });
});
