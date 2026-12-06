import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  tenant: { findUnique: vi.fn(), delete: vi.fn() },
  user: { findMany: vi.fn() },
  platformAuditLog: { create: vi.fn() },
  $executeRawUnsafe: vi.fn(),
  $transaction: vi.fn(),
}));
const deletePrefix = vi.hoisted(() => vi.fn());
const rm = vi.hoisted(() => vi.fn());
const steps = vi.hoisted(() => [] as string[]);

vi.mock("../../db.js", () => ({ prisma: db }));
vi.mock("../../lib/storage.js", () => ({ deletePrefix }));
vi.mock("node:fs", async (orig) => ({ ...(await orig<typeof import("node:fs")>()), promises: { rm } }));

const { deleteCompany, COMPANY_FILE_KINDS } = await import("./company-delete.service.js");

const tenant = (over: Record<string, unknown> = {}) => ({ id: "t1", name: "Acme", slug: "acme", status: "suspended", validUntil: null, ...over });

beforeEach(() => {
  vi.clearAllMocks();
  steps.length = 0;
  db.tenant.findUnique.mockResolvedValue(tenant());
  db.user.findMany.mockResolvedValue([{ id: "u1" }, { id: "u2" }]);
  db.$executeRawUnsafe.mockImplementation(async (sql: string) => { steps.push(sql); });
  db.tenant.delete.mockImplementation(async () => { steps.push("delete tenant"); });
  db.platformAuditLog.create.mockImplementation(async ({ data }: { data: { action: string } }) => { steps.push(`audit ${data.action}`); });
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => Promise<unknown>) => { steps.push("begin"); const r = await fn(db); steps.push("commit"); return r; });
  deletePrefix.mockImplementation(async (p: string) => { steps.push(`files ${p}`); return 1; });
  rm.mockResolvedValue(undefined);
});

const ok = { confirm: "acme", reason: "Contract ended" };

describe("deleting a company", () => {
  it("refuses an unknown company, a wrong code, a company still in use, and no reason", async () => {
    db.tenant.findUnique.mockResolvedValueOnce(null);
    await expect(deleteCompany("a1", "t1", ok)).rejects.toMatchObject({ status: 404 });
    await expect(deleteCompany("a1", "t1", { ...ok, confirm: "acme-x" })).rejects.toMatchObject({ status: 400, code: "CONFIRM_MISMATCH" });
    for (const status of ["active", "trial"]) {
      db.tenant.findUnique.mockResolvedValueOnce(tenant({ status }));
      await expect(deleteCompany("a1", "t1", ok)).rejects.toMatchObject({ status: 409, code: "COMPANY_IN_USE" });
    }
    await expect(deleteCompany("a1", "t1", { ...ok, reason: "  " })).rejects.toMatchObject({ code: "REASON_REQUIRED" });
    expect(db.tenant.delete).not.toHaveBeenCalled();
    expect(deletePrefix).not.toHaveBeenCalled();
  });

  it("accepts a company whose paid period has run out", async () => {
    db.tenant.findUnique.mockResolvedValueOnce(tenant({ status: "active", validUntil: new Date("2020-01-01") }));
    await expect(deleteCompany("a1", "t1", ok)).resolves.toMatchObject({ people: 2 });
  });

  it("defers the keys, deletes and audits in one transaction, then removes the files", async () => {
    const result = await deleteCompany("a1", "t1", ok);
    expect(steps.slice(0, 5)).toEqual(["begin", "SET CONSTRAINTS ALL DEFERRED", "delete tenant", "audit tenant.delete", "commit"]);
    const prefixes = steps.filter((s) => s.startsWith("files ")).map((s) => s.slice(6));
    expect(prefixes).toEqual([...COMPANY_FILE_KINDS.map((k) => `${k}/t1/`), "avatars/u1.", "avatars/u2."]);
    expect(rm).toHaveBeenCalledWith(expect.stringMatching(/selfies.t1$/), { recursive: true, force: true });
    expect(rm).toHaveBeenCalledWith(expect.stringMatching(/hr-reports.t1$/), { recursive: true, force: true });
    expect(result).toEqual({ tenantId: "t1", name: "Acme", people: 2, files: 10, leftovers: [] });
    const audit = db.platformAuditLog.create.mock.calls[0]![0].data;
    expect(audit).toMatchObject({ adminId: "a1", tenantId: "t1", reason: "Contract ended", before: { slug: "acme", userIds: ["u1", "u2"] } });
  });

  it("reports files it could not remove instead of failing after the rows are gone", async () => {
    deletePrefix.mockImplementation(async (p: string) => { if (p.startsWith("receipts/")) throw new Error("down"); return 0; });
    rm.mockRejectedValueOnce(new Error("busy"));
    const result = await deleteCompany("a1", "t1", ok);
    expect(result.leftovers).toEqual(["storage:receipts/t1/", expect.stringMatching(/^disk:.*selfies/)]);
    expect(db.platformAuditLog.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({ action: "tenant.delete.files" }) });
  });

  it("removes no files when the database delete fails", async () => {
    db.tenant.delete.mockRejectedValueOnce(new Error("fk"));
    await expect(deleteCompany("a1", "t1", ok)).rejects.toThrow("fk");
    expect(deletePrefix).not.toHaveBeenCalled();
    expect(rm).not.toHaveBeenCalled();
  });
});
