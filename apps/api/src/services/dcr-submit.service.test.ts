/**
 * Draft DCRs a rep never submitted are submitted the next morning.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, audit, notify } = vi.hoisted(() => ({
  db: {
    tenant: { findMany: vi.fn() },
    dcr: { findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
    dcrRevision: { create: vi.fn() },
    approvalStep: { create: vi.fn() },
    user: { findFirst: vi.fn() },
    fieldDaySession: { findMany: vi.fn() },
    fieldDaySegment: { findFirst: vi.fn() },
    visit: { findFirst: vi.fn() },
    alert: { create: vi.fn() },
    $transaction: vi.fn(),
  } as Record<string, any>,
  audit: vi.fn(),
  notify: vi.fn(),
}));
vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("../queues.js", () => ({ enqueueAudit: audit }));
vi.mock("../routes/notifications.js", () => ({ appendNotification: notify }));
vi.mock("./notification-recipients.service.js", () => ({
  resolveNotificationRecipients: vi.fn(async ({ explicitUserIds }: any) => explicitUserIds.filter(Boolean)),
}));
vi.mock("./dcr-workflow.service.js", () => ({ eligibleDcrReviewer: vi.fn(async () => "manager-1") }));
vi.mock("./approval-routing.service.js", () => ({ recordApprovalStep: vi.fn(async () => undefined) }));
vi.mock("./dcr-day.service.js", () => ({
  buildDcrDay: vi.fn(async () => ({ visits: [], plannedCount: 0, completedCount: 0, missedCount: 0 })),
}));

const { autoSubmitDrafts, submitDcr } = await import("./dcr-submit.service.js");

type Draft = { id: string; repId: string; date: Date; status: string; submissionDueAt?: Date | null; autoSubmittedAt?: Date | null; currentApproverId?: string | null };
let drafts: Draft[];

beforeEach(() => {
  vi.clearAllMocks();
  drafts = [
    { id: "d-yesterday", repId: "rep-1", date: new Date("2026-10-01T00:00:00Z"), status: "draft", submissionDueAt: new Date("2026-10-02T00:30:00Z") },
    { id: "d-open", repId: "rep-2", date: new Date("2026-10-01T00:00:00Z"), status: "draft", submissionDueAt: new Date("2026-10-02T00:30:00Z") },
  ];
  db.tenant.findMany.mockResolvedValue([{ id: "t1", settings: {} }]);
  db.dcr.findMany.mockImplementation(async ({ where }: any) =>
    drafts.filter((d) => d.status === where.status && d.submissionDueAt != null && d.submissionDueAt <= where.submissionDueAt.lte));
  db.dcr.findFirst.mockImplementation(async ({ where }: any) => {
    const d = drafts.find((x) => x.id === where.id && (!where.repId || x.repId === where.repId));
    return d ? { revision: 0, ...d, rep: { name: "Arun" } } : null;
  });
  db.dcr.updateMany.mockImplementation(async ({ where, data }: any) => {
    const d = drafts.find((x) => x.id === where.id && x.status === where.status);
    if (!d) return { count: 0 };
    Object.assign(d, data);
    return { count: 1 };
  });
  db.fieldDaySession.findMany.mockResolvedValue([{ mrId: "rep-2", workDate: new Date("2026-10-01T00:00:00Z") }]);
  db.fieldDaySegment.findFirst.mockResolvedValue(null);
  db.visit.findFirst.mockResolvedValue(null);
  db.dcrRevision.create.mockResolvedValue({ id: "revision-1" });
  db.dcrRevision.findMany = vi.fn().mockResolvedValue([]);
  db.approvalStep.create.mockResolvedValue({});
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
  db.alert.create.mockResolvedValue({});
});

// 2026-10-02 07:00 IST
const morning = new Date("2026-10-02T01:30:00Z");

describe("the morning DCR sweep", () => {
  it("submits yesterday's draft to the manager, marked as auto-submitted", async () => {
    const result = await autoSubmitDrafts(morning);
    expect(result).toEqual({ submitted: 1, skippedOpen: 1 });
    expect(drafts[0]).toMatchObject({ status: "submitted", currentApproverId: "manager-1" });
    expect(drafts[0]!.autoSubmittedAt).toBeInstanceOf(Date);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "auto_submit", entityId: "d-yesterday", userId: undefined }));
  });

  it("leaves a day whose field-day session is still open", async () => {
    await autoSubmitDrafts(morning);
    expect(drafts[1]!.status).toBe("draft");
  });

  it("does nothing before 6 AM local time", async () => {
    expect(await autoSubmitDrafts(new Date("2026-10-01T23:30:00Z"))).toEqual({ submitted: 0, skippedOpen: 0 }); // 05:00 IST
  });

  it("never touches today's draft, and a second run changes nothing", async () => {
    drafts.push({ id: "d-today", repId: "rep-1", date: new Date("2026-10-02T00:00:00Z"), status: "draft", submissionDueAt: new Date("2026-10-03T00:30:00Z") });
    await autoSubmitDrafts(morning);
    expect(await autoSubmitDrafts(morning)).toEqual({ submitted: 0, skippedOpen: 1 });
    expect(drafts.find((d) => d.id === "d-today")!.status).toBe("draft");
  });

  it("never submits a report on hold or sent back for correction", async () => {
    drafts = [{ id: "d-rejected", repId: "rep-1", date: new Date("2026-09-30T00:00:00Z"), status: "rejected" }];
    expect(await submitDcr({ tenantId: "t1", dcrId: "d-rejected", actor: "system" })).toEqual({ ok: false, reason: "already_submitted" });
  });
});

describe("a rep submitting their own report", () => {
  it("resubmits a rejected day and clears the auto-submitted mark", async () => {
    drafts = [{ id: "d1", repId: "rep-1", date: new Date("2026-09-30T00:00:00Z"), status: "rejected" }];
    const result = await submitDcr({ tenantId: "t1", dcrId: "d1", actor: { userId: "rep-1" } });
    expect(result).toMatchObject({ ok: true, resubmitted: true, autoSubmitted: false });
    expect(drafts[0]).toMatchObject({ status: "submitted", autoSubmittedAt: null });
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "resubmit", userId: "rep-1" }));
  });

  it("cannot submit someone else's report", async () => {
    expect(await submitDcr({ tenantId: "t1", dcrId: "d-yesterday", actor: { userId: "rep-9" } })).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("who hears about an auto-submitted DCR", () => {
  it("gets one summary push per approver and per rep, and per-report rows without a push", async () => {
    drafts.push({ id: "d-older", repId: "rep-1", date: new Date("2026-09-30T00:00:00Z"), status: "draft", submissionDueAt: new Date("2026-10-01T00:30:00Z") });
    await autoSubmitDrafts(morning);
    const calls = notify.mock.calls.map((c: any[]) => c[0]);
    const perReport = calls.filter((c: any) => c.type === "dcr.submitted");
    expect(perReport).toHaveLength(2);
    expect(perReport.every((c: any) => c.userId === "manager-1" && c.pushRequired === false)).toBe(true);
    const digests = calls.filter((c: any) => c.type === "dcr.auto_submitted");
    expect(digests).toHaveLength(2);
    expect(digests.find((c: any) => c.userId === "manager-1")).toMatchObject({ pushRequired: true, title: "2 DCRs were auto-submitted for your approval" });
    expect(digests.find((c: any) => c.userId === "rep-1")).toMatchObject({ pushRequired: true, title: "2 of your DCRs were submitted automatically" });
  });

  it("still writes the inbox row when the legacy alert cannot be written", async () => {
    db.alert.create.mockRejectedValue(new Error("db hiccup"));
    await submitDcr({ tenantId: "t1", dcrId: "d-yesterday", actor: { userId: "rep-1" } });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ userId: "manager-1", pushRequired: true }));
  });
});
