import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, createInboxNotification, resolveNotificationRecipients } = vi.hoisted(() => ({
  db: {
    $transaction: vi.fn(),
    fieldDayAlert: { upsert: vi.fn() },
    fieldDaySession: { findFirst: vi.fn().mockResolvedValue(null) },
    user: { findFirst: vi.fn() },
  },
  createInboxNotification: vi.fn(),
  resolveNotificationRecipients: vi.fn().mockResolvedValue(["manager"]),
}));
vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("../lib/live-cache.js", () => ({ bumpLiveVersion: vi.fn() }));
vi.mock("./daily-dcr.service.js", () => ({ openDayDcr: vi.fn() }));
vi.mock("./notification-inbox.service.js", () => ({ createInboxNotification }));
vi.mock("./notification-recipients.service.js", () => ({ resolveNotificationRecipients }));

const { warnIfDeveloperMode, createAlert } = await import("./field-day.service.js");

beforeEach(() => {
  vi.clearAllMocks();
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
  db.fieldDayAlert.upsert.mockResolvedValue({ id: "alert-1" });
  db.user.findFirst.mockResolvedValue({ id: "rep" });
  db.fieldDaySession.findFirst.mockResolvedValue(null);
  resolveNotificationRecipients.mockResolvedValue(["manager"]);
});

it('keeps adopted technical incidents in administrator diagnostics without a push', async () => {
  db.fieldDaySession.findFirst.mockResolvedValue({transportPolicy:{mode:'batch_15m'}});
  resolveNotificationRecipients.mockResolvedValue(['admin']);
  await createAlert({tenantId:'t1',sessionId:'day-1',mrId:'rep',dedupeKey:'gap:1:5',type:'tracking_gap',severity:'warning',title:'Gap',body:'Delayed evidence',confidence:1,evidence:{}});
  expect(resolveNotificationRecipients).toHaveBeenCalledWith(expect.objectContaining({includeDirectManager:false,administrators:'always'}));
  expect(createInboxNotification).toHaveBeenCalledWith(expect.objectContaining({userId:'admin',category:'system',pushRequired:false,dedupeKey:'field-day-alert:alert-1'}),db);
});

it('preserves genuine integrity notifications for adopted sessions', async () => {
  db.fieldDaySession.findFirst.mockResolvedValue({transportPolicy:{mode:'batch_15m'}});
  await createAlert({tenantId:'t1',sessionId:'day-1',mrId:'rep',dedupeKey:'mock:1',type:'mock_location',severity:'critical',title:'Integrity',body:'Explicit integrity evidence',confidence:1,evidence:{}});
  expect(resolveNotificationRecipients).toHaveBeenCalledWith(expect.objectContaining({includeDirectManager:true}));
  expect(createInboxNotification).toHaveBeenCalledWith(expect.objectContaining({pushRequired:true}),db);
});

/**
 * Developer options were sent at day start and stored, but nothing read them,
 * and a visit's +30 fraud points alone sit below every action band — so the
 * manager was never told.
 */
describe("developer options on the rep's phone", () => {
  const day = { tenantId: "t1", mrId: "rep", sessionId: "day-1" };

  it("puts one warning in the manager's queue", async () => {
    await warnIfDeveloperMode({ ...day, evidence: { deviceEvidence: { devModeEnabled: true, platform: "android" } } });
    const alert = db.fieldDayAlert.upsert.mock.calls[0]![0];
    expect(alert.where).toEqual({ sessionId_dedupeKey: { sessionId: "day-1", dedupeKey: "developer_mode" } });
    expect(alert.create).toMatchObject({ type: "device_integrity", severity: "warning", title: "Developer options are on" });
    expect(createInboxNotification).toHaveBeenCalledWith(expect.objectContaining({ userId: "manager", type: "field_day_alert" }), db);
  });

  it("is a warning only — no push, so it never escalates", async () => {
    await warnIfDeveloperMode({ ...day, evidence: { deviceEvidence: { devModeEnabled: true } } });
    expect(createInboxNotification.mock.calls[0]![0].pushRequired).toBe(false);
  });

  it.each([
    { deviceEvidence: { devModeEnabled: false } },
    { deviceEvidence: {} },
    { deviceEvidence: null },
    {},
    // Only a real `true` counts; a string from a confused client does not.
    { deviceEvidence: { devModeEnabled: "true" } },
  ])("stays quiet when it is off or unknown: %j", async (evidence) => {
    expect(await warnIfDeveloperMode({ ...day, evidence })).toBeNull();
    expect(db.fieldDayAlert.upsert).not.toHaveBeenCalled();
  });
});
