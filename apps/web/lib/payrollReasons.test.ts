import { describe, expect, it } from "vitest";
import { reasonGuide } from "./payrollReasons";

const row = (lastErrorCode: string | null, receiptId: string | null = null, sourceType = "expense", status = "held") =>
  ({ lastErrorCode, receiptId, sourceType, status });

describe("held payroll items say who acts", () => {
  it("offers a re-check only where HRMS setup can change the answer", () => {
    expect(reasonGuide(row("category_mapping_required", "r1"))).toMatchObject({ owner: "HRMS setup", action: "recheck" });
    expect(reasonGuide(row("workday_evidence_review_required", "r1", "workday")).action).toBeNull();
    expect(reasonGuide(row("shadow_mode", "r1")).action).toBeNull();
  });

  it("sends evidence holds to the manager's review, not to HRMS", () => {
    const guide = reasonGuide(row("workday_evidence_review_required", null, "workday"));
    expect(guide).toMatchObject({ owner: "Avenza", link: { href: "/travel-attendance" } });
  });

  it("asks for a journey review here", () => {
    expect(reasonGuide(row("journey_overlap_review_required"))).toMatchObject({ owner: "Avenza", action: "review" });
  });

  it("tells a local category hold apart from an HRMS mapping hold", () => {
    expect(reasonGuide(row("category_mapping_required")).owner).toBe("Avenza");
    expect(reasonGuide(row("category_mapping_required", "r1")).owner).toBe("HRMS setup");
  });

  it("retries transport problems by itself", () => {
    expect(reasonGuide(row("hrms_http_503", null, "workday", "retry"))).toMatchObject({ owner: "Nothing to do", action: "retry" });
  });

  it("explains superseded rows", () => {
    expect(reasonGuide(row("workday_evidence_review_required", "r1", "workday", "superseded")).text).toMatch(/newer revision/);
  });

  it("does not call a connection mismatch self-healing", () => {
    const guide = reasonGuide(row("hrms_connection_identity_mismatch", "r1", "expense", "held"));
    expect(guide.owner).toBe("HRMS setup");
    expect(guide.text).not.toMatch(/retried automatically/);
    expect(guide.text).toMatch(/Import the HRMS configuration/);
  });
});
