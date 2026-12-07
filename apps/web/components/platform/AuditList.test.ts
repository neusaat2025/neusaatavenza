import { describe, expect, it } from "vitest";
import { auditSummary } from "./AuditList";

describe("support entries in the platform audit log", () => {
  it("summarise a change by method, path and result", () => {
    expect(auditSummary({ action: "support_session.request", after: { method: "POST", path: "/api/v1/hr-leave/requests/r1/decision", status: 200 }, entityId: "s1", reason: null }))
      .toBe("POST /api/v1/hr-leave/requests/r1/decision → 200");
  });

  it("show when a visit ends", () => {
    expect(auditSummary({ action: "support_session.start", after: { expiresAt: "2026-12-07T11:00:00.000Z" }, entityId: "t1", reason: null })).toMatch(/^One hour, until /);
  });
});
