import Fastify from "fastify";
import multipart from "@fastify/multipart";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ download: vi.fn(), upload: vi.fn(), permission: vi.fn(), audit: vi.fn() }));
vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("../queues.js", () => ({ enqueueAudit: mocks.audit }));
vi.mock("./rbac.js", () => ({ permissionFor: mocks.permission, accessAtLeast: (permission: string) => permission === "full" }));
vi.mock("../services/sales-target-import.service.js", () => ({ downloadTargetTemplate: mocks.download, importTargetTemplate: mocks.upload }));
import { salesTargetRoutes } from "./sales-targets.js";
import { TargetUploadError } from "../services/sales-target-workbook.js";

const actor = { tenantId: "t1", sub: "admin", role: "admin" };
const summary = { totalRows: 2, imported: 2, failed: 0, notImported: 0, errors: [] };
const apps: ReturnType<typeof Fastify>[] = [];
async function app() {
  const server = Fastify();
  server.decorate("authenticate", async (req: any) => { req.user = actor; });
  server.decorate("requireRole", () => async () => {});
  await server.register(multipart);
  await server.register(salesTargetRoutes, { prefix: "/sales-targets" });
  apps.push(server);
  return server;
}
const url = "/sales-targets/bulk-upload?periodType=monthly&periodKey=2026-09";
function body(files: Array<{ filename: string; field?: string; content?: Buffer }> = [{ filename: "sales-targets.xlsx" }]) {
  const buffers = files.flatMap((file) => [Buffer.from(`--testboundary\r\nContent-Disposition: form-data; name="${file.field ?? "file"}"; filename="${file.filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`), file.content ?? Buffer.from("xlsx-test-data"), Buffer.from("\r\n")]);
  return { headers: { "content-type": "multipart/form-data; boundary=testboundary" }, payload: Buffer.concat([...buffers, Buffer.from("--testboundary--\r\n")]) };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.permission.mockResolvedValue("full");
  mocks.download.mockResolvedValue(Buffer.from("test-xlsx"));
  mocks.upload.mockResolvedValue(summary);
  mocks.audit.mockResolvedValue(undefined);
});
afterEach(async () => { await Promise.all(apps.splice(0).map((a) => a.close())); });

describe("Sales Targets Excel endpoints", () => {
  it("serves an authenticated, non-cacheable Excel download for the selected period", async () => {
    const result = await (await app()).inject({ method: "GET", url: "/sales-targets/template?periodType=monthly&periodKey=2026-09" });
    expect(result.statusCode).toBe(200);
    expect(result.headers["content-type"]).toContain("spreadsheetml.sheet");
    expect(result.headers["cache-control"]).toBe("no-store");
    expect(result.headers["content-disposition"]).toContain("sales-targets-2026-09.xlsx");
    expect(mocks.download).toHaveBeenCalledWith(actor, { periodType: "monthly", periodKey: "2026-09" });
  });
  it("parses multipart once and returns the complete import summary", async () => {
    const result = await (await app()).inject({ method: "POST", url, ...body() });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({ summary });
    expect(mocks.upload).toHaveBeenCalledWith(actor, { periodType: "monthly", periodKey: "2026-09" }, Buffer.from("xlsx-test-data"));
    expect(mocks.audit).toHaveBeenCalledOnce();
  });
  it.each(["read", "write", "none"])("rejects %s access before reading/importing", async (level) => {
    mocks.permission.mockResolvedValue(level);
    const result = await (await app()).inject({ method: "POST", url, ...body() });
    expect(result.statusCode).toBe(403);
    expect(mocks.upload).not.toHaveBeenCalled();
  });
  it.each(["targets.csv", "targets.xls", "targets.xlsm"])("rejects unsupported file %s", async (filename) => {
    const result = await (await app()).inject({ method: "POST", url, ...body([{ filename }]) });
    expect(result.statusCode).toBe(422);
    expect(mocks.upload).not.toHaveBeenCalled();
  });
  it("rejects multiple files before any import happens", async () => {
    const result = await (await app()).inject({ method: "POST", url, ...body([{ filename: "a.xlsx" }, { filename: "b.xlsx" }]) });
    expect(result.statusCode).toBe(400);
    expect(mocks.upload).not.toHaveBeenCalled();
  });
  it("rejects an oversized file with a clear message", async () => {
    const result = await (await app()).inject({ method: "POST", url, ...body([{ filename: "a.xlsx", content: Buffer.alloc(5 * 1024 * 1024 + 1) }]) });
    expect(result.statusCode).toBe(400);
    expect(result.json().error).toContain("5 MB");
    expect(mocks.upload).not.toHaveBeenCalled();
  });
  it("preserves every validation failure and does not audit a successful import", async () => {
    const rejected = { totalRows: 2, imported: 0, failed: 1, notImported: 1, errors: [{ row: 7, column: "Target (INR)", reason: "Enter a number." }] };
    mocks.upload.mockRejectedValue(new TargetUploadError("Nothing imported.", rejected));
    const result = await (await app()).inject({ method: "POST", url, ...body() });
    expect(result.statusCode).toBe(422);
    expect(result.json().summary).toEqual(rejected);
    expect(mocks.audit).not.toHaveBeenCalled();
  });
  it("rejects requests without a selected period", async () => {
    const result = await (await app()).inject({ method: "POST", url: "/sales-targets/bulk-upload", ...body() });
    expect(result.statusCode).toBe(400);
    expect(mocks.upload).not.toHaveBeenCalled();
  });
});
