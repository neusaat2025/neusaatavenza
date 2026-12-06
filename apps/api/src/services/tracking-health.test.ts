import { describe, expect, it } from "vitest";
import { deriveTrackingHealth } from "./tracking-health.js";

const now = new Date("2026-09-29T12:00:00.000Z");
const secondsAgo = (seconds: number) => new Date(now.getTime() - seconds * 1000);

describe("deriveTrackingHealth", () => {
  it("keeps work state separate from location/upload health", () => {
    expect(deriveTrackingHealth({
      checkedIn: false,
      lastEvidenceAt: secondsAgo(20),
      lastTrustedEvidenceAt: secondsAgo(20),
      lastEvidenceReceivedAt: secondsAgo(20),
      now: now.getTime(),
    })).toBe("inactive");
  });

  it("reports healthy for fresh trusted capture and receipt", () => {
    expect(deriveTrackingHealth({
      checkedIn: true,
      lastEvidenceAt: secondsAgo(30),
      lastTrustedEvidenceAt: secondsAgo(30),
      lastEvidenceReceivedAt: secondsAgo(10),
      now: now.getTime(),
    })).toBe("healthy");
  });

  it("distinguishes poor GPS from a delayed upload", () => {
    expect(deriveTrackingHealth({
      checkedIn: true,
      lastEvidenceAt: secondsAgo(20),
      lastTrustedEvidenceAt: secondsAgo(600),
      lastEvidenceReceivedAt: secondsAgo(10),
      now: now.getTime(),
    })).toBe("poor_accuracy");

    expect(deriveTrackingHealth({
      checkedIn: true,
      lastEvidenceAt: secondsAgo(20),
      lastTrustedEvidenceAt: secondsAgo(20),
      lastEvidenceReceivedAt: secondsAgo(301),
      now: now.getTime(),
    })).toBe("upload_delayed");
  });

  it("reports a newly received weak fix immediately even if an older trusted fix is still fresh", () => {
    expect(deriveTrackingHealth({
      checkedIn: true,
      lastEvidenceAt: secondsAgo(10),
      lastTrustedEvidenceAt: secondsAgo(120),
      lastEvidenceReceivedAt: secondsAgo(5),
      now: now.getTime(),
    })).toBe("poor_accuracy");
  });
});

it('uses a 20 minute receipt window without calling old captures live', () => {
  const input={checkedIn:true,lastEvidenceAt:secondsAgo(900),lastTrustedEvidenceAt:secondsAgo(900),lastEvidenceReceivedAt:secondsAgo(900),now:now.getTime(),transportPolicy:{mode:'batch_15m'}};
  expect(deriveTrackingHealth(input)).toBe('scheduled');
  expect(deriveTrackingHealth({...input,lastEvidenceReceivedAt:secondsAgo(1201)})).toBe('upload_delayed');
  expect(deriveTrackingHealth({...input,transportPolicy:null})).toBe('upload_delayed');
  expect(deriveTrackingHealth({...input,lastEvidenceAt:secondsAgo(7200),lastTrustedEvidenceAt:secondsAgo(7200),lastEvidenceReceivedAt:secondsAgo(1)})).toBe('stale');
});
