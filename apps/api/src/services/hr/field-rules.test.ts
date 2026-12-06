import { describe, expect, it } from "vitest";
import { evaluateFieldDay, type FieldFacts } from "./field-rules.js";

const at = (hour: number) => new Date(Date.UTC(2027, 2, 1, hour));
const base: FieldFacts = {
  qualified: true, status: "ready", reasons: [], employed: true, fullTime: true, leave: false, holiday: false, shiftReady: true,
  attendance: null, devicePunches: false, payApproved: false, previous: null,
};
const run = (over: Partial<FieldFacts> = {}) => evaluateFieldDay({ ...base, ...over });
const field = { source: "field", status: "present", changedAt: at(9) } as const;
const previous = { qualifiedAt: at(8), decision: null, decidedReason: null };

describe("a field day that passes the checks", () => {
  it("is counted when nothing conflicts, and only written once", () => {
    expect(run()).toEqual({ outcome: "counted", reason: null, write: true });
    expect(run({ attendance: field, previous })).toEqual({ outcome: "counted", reason: null, write: false });
  });

  it("never adds a day to a month whose payroll is approved", () => {
    expect(run({ payApproved: true })).toEqual({ outcome: "review", reason: "payroll_approved", write: false });
    expect(run({ payApproved: true, previous: { ...previous, decision: "keep", decidedReason: "payroll_approved" } })).toMatchObject({ outcome: "kept", write: false });
    // Already counted before the approval, so nothing has changed.
    expect(run({ payApproved: true, attendance: field, previous })).toEqual({ outcome: "counted", reason: null, write: false });
    // Reopening the payslip lets it count.
    expect(run({ previous: { ...previous, decision: "keep", decidedReason: "payroll_approved" } })).toMatchObject({ outcome: "counted", write: true });
  });

  it("goes to HR when something conflicts, in order of importance, and changes nothing", () => {
    const all = { employed: false, fullTime: false, leave: true, holiday: true, devicePunches: true, shiftReady: false };
    const review = (reason: string, over: Partial<FieldFacts>) => expect(run(over)).toEqual({ outcome: "review", reason, write: false });
    review("not_employed", all);
    review("not_full_time", { ...all, employed: true });
    review("leave", { ...all, employed: true, fullTime: true });
    review("holiday", { ...all, employed: true, fullTime: true, leave: false });
    review("device_record", { devicePunches: true, shiftReady: false });
    review("shift_missing", { shiftReady: false });
  });

  it("finds a device conflict whichever record came first", () => {
    for (const attendance of [null, field, { source: "biometric", status: "present", changedAt: at(9) } as const]) {
      expect(run({ attendance, devicePunches: true })).toEqual({ outcome: "review", reason: "device_record", write: false });
    }
  });

  it("checks a counted day again for leave and holidays added later, but not for a later contract or shift change", () => {
    expect(run({ attendance: field, previous, leave: true }).reason).toBe("leave");
    expect(run({ attendance: field, previous, holiday: true }).reason).toBe("holiday");
    expect(run({ attendance: field, previous, fullTime: false, shiftReady: false }).outcome).toBe("counted");
  });
});

describe("a day HR entered", () => {
  const entry = (status: "present" | "absent" | "half_day", hour: number, source: "manual" | "excel_upload" = "manual") => ({ source, status, changedAt: at(hour) });

  it("is kept when it says present, or was entered after the field day passed", () => {
    expect(run({ attendance: entry("present", 1) })).toEqual({ outcome: "kept", reason: "hr_entry", write: false });
    expect(run({ attendance: entry("absent", 9), previous })).toEqual({ outcome: "kept", reason: "hr_entry", write: false });
    // Nothing else is worth asking about once HR has entered the day.
    expect(run({ attendance: entry("absent", 9), previous, leave: true, devicePunches: true }).outcome).toBe("kept");
  });

  it("goes to HR when it says something else and was entered before the field day passed", () => {
    for (const source of ["manual", "excel_upload"] as const) {
      expect(run({ attendance: entry("absent", 7, source), previous })).toEqual({ outcome: "review", reason: "different_entry", write: false });
    }
    expect(run({ attendance: entry("half_day", 7) }).reason).toBe("different_entry"); // passed just now, so the entry came first
  });

  it("does not matter while the field day has never passed", () => {
    expect(run({ qualified: false, status: "waiting_dcr", attendance: entry("absent", 7) })).toEqual({ outcome: "waiting", reason: "waiting_dcr", write: false });
    expect(run({ qualified: false, status: "waiting_dcr", attendance: entry("absent", 9), previous }).outcome).toBe("kept");
  });
});

describe("a field day that does not pass", () => {
  it("waits, and says why", () => {
    for (const status of ["in_progress", "waiting_dcr", "waiting_data", "requirements_not_met", "compliance_hold", "hrms_calendar"]) {
      expect(run({ qualified: false, status })).toEqual({ outcome: "waiting", reason: status, write: false });
    }
  });

  const counted = (status: string, reasons: string[] = []) => run({ qualified: false, status, reasons, attendance: field, previous });

  it("keeps a counted day while a plan is revised or a DCR is approved again", () => {
    const stays = { outcome: "counted", reason: null, write: false };
    expect(counted("requirements_not_met", ["plan_not_approved"])).toEqual(stays);
    expect(counted("waiting_dcr", ["dcr_approval_required"])).toEqual(stays);
    expect(counted("waiting_data", ["work_session_required"])).toEqual(stays);
    expect(counted("in_progress")).toEqual(stays);
  });

  it("asks HR about a counted day with a lasting problem, and never removes it", () => {
    const asks = { outcome: "review", reason: "no_longer_qualifies", write: false };
    expect(counted("waiting_dcr", ["dcr_rejected"])).toEqual(asks);
    expect(counted("requirements_not_met", ["minimum_distance_required"])).toEqual(asks);
    expect(counted("requirements_not_met", ["approved_workday_required"])).toEqual(asks);
    expect(counted("compliance_hold")).toEqual(asks);
    expect(counted("hrms_calendar")).toEqual(asks);
  });

  it("still notices leave, a holiday or a device on a counted day while its plan is revised", () => {
    const revising = { qualified: false, status: "requirements_not_met", reasons: ["plan_not_approved"], attendance: field, previous };
    expect(run({ ...revising, leave: true }).reason).toBe("leave");
    expect(run({ ...revising, devicePunches: true }).reason).toBe("device_record");
  });
});

describe("HR's decision", () => {
  const decided = (decision: "use_field" | "keep", decidedReason: string) => ({ ...previous, decision, decidedReason });

  it("settles that question, so it is not asked again", () => {
    expect(run({ holiday: true, previous: decided("keep", "holiday") })).toEqual({ outcome: "kept", reason: "holiday", write: false });
    expect(run({ holiday: true, attendance: field, previous: decided("use_field", "holiday") })).toEqual({ outcome: "counted", reason: "holiday", write: false });
    const device = { source: "biometric", status: "present", changedAt: at(9) } as const;
    expect(run({ devicePunches: true, attendance: device, previous: decided("keep", "device_record") }).outcome).toBe("kept");
  });

  it("shows a counted day HR kept as counted", () => {
    expect(run({ qualified: false, status: "compliance_hold", attendance: field, previous: decided("keep", "no_longer_qualifies") }))
      .toEqual({ outcome: "counted", reason: "no_longer_qualifies", write: false });
  });

  it("does not settle a different question", () => {
    expect(run({ leave: true, previous: decided("use_field", "holiday") })).toEqual({ outcome: "review", reason: "leave", write: false });
    expect(run({ previous: decided("keep", "holiday") })).toEqual({ outcome: "counted", reason: null, write: true }); // the holiday was removed
  });

  it("asks again if the field attendance it chose has gone", () => {
    expect(run({ holiday: true, attendance: null, previous: decided("use_field", "holiday") }).outcome).toBe("review");
  });
});
