/**
 * The queued report path.
 *
 * Everything here existed as scaffolding and none of it worked: the `Report`
 * model, the `reports` queue, and `storageKeys.report` were all in place, while
 * the worker wrote an empty CSV to the wrong container's disk and marked the row
 * `ready`. These tests pin the parts of the completed path where a mistake is
 * silent rather than loud.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, storageMock, runReportMock } = vi.hoisted(() => ({
  prismaMock: {
    report: { create: vi.fn(), update: vi.fn() },
    user: { findFirst: vi.fn() },
    tenant: { findUnique: vi.fn() },
  },
  storageMock: { uploadFile: vi.fn(), storageKeys: { report: vi.fn() } },
  runReportMock: vi.fn(),
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../lib/storage.js", () => storageMock);
vi.mock("./runner.js", () => ({ runReport: runReportMock }));

const {
  contentTypeFor,
  createReportRow,
  failureReason,
  formatOfKey,
  processReportJob,
  reviveFilters,
  serialiseFilters,
  storageKeyOf,
} = await import("./job.js");
const { register, resetRegistry } = await import("./registry.js");
type Def = import("./types.js").ReportDefinition;

const TENANT = "t1";
const admin = { sub: "u1", tenantId: TENANT, role: "admin" as const };

const FILTERS = {
  from: new Date("2026-08-01T00:00:00.000Z"),
  to: new Date("2026-09-01T00:00:00.000Z"),
};

function def(over: Partial<Def> = {}): Def {
  return {
    id: "queued_report",
    name: "Queued Report",
    description: "",
    category: "activity",
    keywords: [],
    formats: ["xlsx", "pdf"],
    defaultFormat: "xlsx",
    filters: ["month"],
    audience: ["admin"],
    scopeBy: "rep",
    columns: [{ key: "a", header: "A" }],
    run: async () => [],
    ...over,
  };
}

const JOB = {
  reportId: "rep-row-1",
  definitionId: "queued_report",
  tenantId: TENANT,
  userId: "u1",
  format: "xlsx" as const,
  filters: serialiseFilters(FILTERS),
};

beforeEach(() => {
  vi.clearAllMocks();
  resetRegistry();
  register(def());
  prismaMock.user.findFirst.mockResolvedValue({
    id: "u1",
    name: "Asha Nair",
    role: "admin",
    tenantId: TENANT,
  });
  prismaMock.tenant.findUnique.mockResolvedValue({ name: "Neusaat Pharma" });
  prismaMock.report.create.mockResolvedValue({ id: "rep-row-1" });
  // Must resolve: the failure path chains `.catch()` onto the update, so a mock
  // returning undefined would throw a different error than the one under test.
  prismaMock.report.update.mockResolvedValue({ id: "rep-row-1" });
  runReportMock.mockResolvedValue([{ a: 1 }, { a: 2 }]);
  storageMock.storageKeys.report.mockReturnValue("reports/t1/rep-row-1.xlsx");
});

describe("filters on the wire", () => {
  it("survives the round trip through JSON", () => {
    // BullMQ payloads are JSON, so a Date becomes a string and comes back as one
    // unless it is revived — and a string `from` silently matches nothing.
    const revived = reviveFilters(serialiseFilters(FILTERS));

    expect(revived.from).toBeInstanceOf(Date);
    expect(revived.from.toISOString()).toBe(FILTERS.from.toISOString());
    expect(revived.to.toISOString()).toBe(FILTERS.to.toISOString());
  });

  it("keeps the non-date filters intact", () => {
    const revived = reviveFilters(
      serialiseFilters({ ...FILTERS, month: "2026-08", repIds: ["r1"], status: "approved" }),
    );

    expect(revived.month).toBe("2026-08");
    expect(revived.repIds).toEqual(["r1"]);
    expect(revived.status).toBe("approved");
  });
});

describe("running a queued report", () => {
  it("uploads to object storage, not to local disk", async () => {
    // The previous worker wrote to `os.tmpdir()` — the worker container's disk,
    // which the API container serving the download cannot see.
    await processReportJob(JOB);

    expect(storageMock.uploadFile).toHaveBeenCalledTimes(1);
    expect(storageMock.uploadFile.mock.calls[0]![0]).toMatchObject({
      key: "reports/t1/rep-row-1.xlsx",
    });
  });

  it("marks the row ready with the storage key and the row count", async () => {
    await processReportJob(JOB);

    expect(prismaMock.report.update.mock.calls[0]![0]).toMatchObject({
      where: { id: "rep-row-1" },
      data: { status: "ready", rowCount: 2, filePath: "reports/t1/rep-row-1.xlsx" },
    });
  });

  it("re-reads the requesting user rather than trusting a role from the payload", async () => {
    // A job can sit in the queue while somebody is demoted. A role captured at
    // enqueue time would hand them data they are no longer entitled to.
    await processReportJob(JOB);

    expect(prismaMock.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "u1", tenantId: TENANT } }),
    );
    expect(runReportMock.mock.calls[0]![0]).toMatchObject({ sub: "u1", role: "admin" });
  });

  it("fails the job when the requesting user is gone", async () => {
    prismaMock.user.findFirst.mockResolvedValue(null);

    await processReportJob(JOB);

    expect(runReportMock).not.toHaveBeenCalled();
    expect(prismaMock.report.update.mock.calls[0]![0].data.status).toBe("failed");
  });

  it("fails the job for a report id that is not in the registry", async () => {
    await processReportJob({ ...JOB, definitionId: "no_such_report" });

    expect(prismaMock.report.update.mock.calls[0]![0].data.status).toBe("failed");
    expect(storageMock.uploadFile).not.toHaveBeenCalled();
  });

  it("marks failed — never ready — when the report throws", async () => {
    // The old worker's exact bug was the opposite: it marked every job ready,
    // including the ones that had produced nothing.
    runReportMock.mockRejectedValue(new Error("column does not exist"));

    await expect(processReportJob(JOB)).rejects.toThrow("column does not exist");

    expect(prismaMock.report.update.mock.calls[0]![0].data.status).toBe("failed");
    expect(storageMock.uploadFile).not.toHaveBeenCalled();
  });

  it("keeps the failure reason so a stuck job is distinguishable from a running one", async () => {
    runReportMock.mockRejectedValue(new Error("column does not exist"));

    await expect(processReportJob(JOB)).rejects.toThrow();

    const stored = prismaMock.report.update.mock.calls[0]![0].data.filePath as string;
    expect(failureReason({ status: "failed", filePath: stored })).toBe("column does not exist");
  });
});

describe("serving a finished report", () => {
  it("gives the storage key for a ready row", () => {
    expect(storageKeyOf({ status: "ready", filePath: "reports/t1/x.xlsx" })).toBe(
      "reports/t1/x.xlsx",
    );
  });

  it("gives nothing for a row still generating", () => {
    expect(storageKeyOf({ status: "generating", filePath: null })).toBeNull();
  });

  it("never treats a stored failure reason as a storage key", () => {
    // The `Report` model has no error column, so the reason is kept in
    // `filePath`. Handing that to object storage would be a lookup for a key
    // built out of an error message.
    const failed = { status: "failed", filePath: "error: column does not exist" };

    expect(storageKeyOf(failed)).toBeNull();
    expect(failureReason(failed)).toBe("column does not exist");
  });

  it("refuses a ready row whose path is an error string", () => {
    // Defence in depth against a state that should not arise: the status check
    // above already covers a `failed` row, so this covers a row left inconsistent
    // — marked ready while still holding the reason. Without the prefix guard
    // the download endpoint would ask object storage for a key built out of an
    // error message and return a 500 instead of a clear 409.
    expect(storageKeyOf({ status: "ready", filePath: "error: column does not exist" })).toBeNull();
  });

  it("reports no failure for a healthy row", () => {
    expect(failureReason({ status: "ready", filePath: "reports/t1/x.xlsx" })).toBeNull();
  });

  it("still explains a failure whose reason was not recorded", () => {
    expect(failureReason({ status: "failed", filePath: null })).toBe("Report generation failed");
  });
});

describe("content type", () => {
  it("follows the stored key's extension", () => {
    expect(formatOfKey("reports/t1/x.pdf")).toBe("pdf");
    expect(formatOfKey("reports/t1/x.xlsx")).toBe("xlsx");
    expect(formatOfKey("reports/t1/x.csv")).toBe("csv");
  });

  it("falls back to a workbook for a key with no usable extension", () => {
    expect(formatOfKey("reports/t1/x")).toBe("xlsx");
  });

  it("maps each format to the mime type a browser will act on", () => {
    expect(contentTypeFor("pdf")).toBe("application/pdf");
    expect(contentTypeFor("xlsx")).toContain("spreadsheetml");
  });
});

describe("the tracking row", () => {
  it("records the definition id, period and requester", async () => {
    await createReportRow(admin, "queued_report", FILTERS);

    expect(prismaMock.report.create.mock.calls[0]![0].data).toMatchObject({
      tenantId: TENANT,
      type: "queued_report",
      status: "generating",
      generatedBy: "u1",
      from: FILTERS.from,
      to: FILTERS.to,
    });
  });
});
