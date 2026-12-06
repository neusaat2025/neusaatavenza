import { describe, expect, it } from "vitest";
import { hrmsDelivery } from "./travelAttendance";

describe("whether a workday goes to HRMS", () => {
  it('distinguishes qualified automatic evidence from confirmed delivery', () => {
    const day = { attendancePolicyVersion: 1, reasons: [], attendanceStatus: 'eligible', attendanceReview: null };
    expect(hrmsDelivery({ ...day, attendanceState: 'ready' })).toMatchObject({ sent: false });
    expect(hrmsDelivery({ ...day, attendanceState: 'shadow' })).toMatchObject({ sent: true, text: expect.stringContaining('shadow preview') });
    expect(hrmsDelivery({ ...day, attendanceState: 'waiting_dcr' }).text).toContain('No separate attendance approval');
  });
  it("is not sent without an approved tour plan day, and says so", () => {
    expect(hrmsDelivery({ reasons: ["plan_not_approved"], attendanceStatus: "review", attendanceReview: null }))
      .toMatchObject({ sent: false, text: expect.stringMatching(/no approved tour plan day/) });
  });
  it("is sent once eligible or approved by the manager", () => {
    expect(hrmsDelivery({ reasons: [], attendanceStatus: "eligible", attendanceReview: null }).sent).toBe(true);
    expect(hrmsDelivery({ reasons: ["minimum_distance_required"], attendanceStatus: "review", attendanceReview: { status: "approved" } }).sent).toBe(true);
  });
  it("waits for the manager while a review is open", () => {
    expect(hrmsDelivery({ reasons: ["minimum_distance_required"], attendanceStatus: "review", attendanceReview: { status: "pending" } }).text)
      .toMatch(/manager reviews/);
  });
});
