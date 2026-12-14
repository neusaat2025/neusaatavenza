import { describe, expect, it } from "vitest";
import {
  canEditRadius, checkInRefusal, ClientLocationPolicyBody, DEFAULT_CLIENT_LOCATION_POLICY,
  distanceBeyondAccuracy, readClientLocationPolicy,
} from "./client-location-policy.js";

const pin = { latitude: 12.9716, longitude: 77.5946 };
// ~0.0009 degrees of latitude is ~100 m.
const metresNorth = (m: number) => ({ latitude: pin.latitude + m / 111_195, longitude: pin.longitude });

describe("client location policy", () => {
  it("defaults to today's behaviour when the company has not set it", () => {
    expect(readClientLocationPolicy({})).toEqual(DEFAULT_CLIENT_LOCATION_POLICY);
    expect(readClientLocationPolicy(null)).toEqual(DEFAULT_CLIENT_LOCATION_POLICY);
    expect(readClientLocationPolicy({ clientLocation: "junk" })).toEqual(DEFAULT_CLIENT_LOCATION_POLICY);
  });

  it("reads a saved policy and falls back field by field on bad values", () => {
    const policy = readClientLocationPolicy({ clientLocation: {
      radiusEditBy: "managers", outsideRadius: "block", blockMaxAccuracy: 30,
      defaultRadius: { doctor: 50, chemist: 10, stockist: 300 },
    } });
    expect(policy).toEqual({
      radiusEditBy: "managers", outsideRadius: "block", blockMaxAccuracy: 30,
      defaultRadius: { doctor: 50, chemist: 100, stockist: 300, farm: 100 },
    });
  });

  it("validates a save", () => {
    const ok = { radiusEditBy: "managers", outsideRadius: "block", blockMaxAccuracy: 50, defaultRadius: { doctor: 25, chemist: 50, stockist: 200, farm: 100 } };
    expect(ClientLocationPolicyBody.safeParse(ok).success).toBe(true);
    expect(ClientLocationPolicyBody.safeParse({ ...ok, defaultRadius: { ...ok.defaultRadius, doctor: 10 } }).success).toBe(false);
    expect(ClientLocationPolicyBody.safeParse({ ...ok, blockMaxAccuracy: 500 }).success).toBe(false);
  });

  it("lets only managers and admins choose the radius when restricted", () => {
    const restricted = { ...DEFAULT_CLIENT_LOCATION_POLICY, radiusEditBy: "managers" as const };
    expect(canEditRadius("mr", DEFAULT_CLIENT_LOCATION_POLICY)).toBe(true);
    expect(canEditRadius("mr", restricted)).toBe(false);
    expect(canEditRadius("employee", restricted)).toBe(false);
    expect(canEditRadius("manager", restricted)).toBe(true);
    expect(canEditRadius("admin", restricted)).toBe(true);
    expect(canEditRadius("super_admin", restricted)).toBe(true);
  });

  it("gives the reading the benefit of its accuracy", () => {
    expect(distanceBeyondAccuracy({ ...metresNorth(100), accuracy: 0 }, pin)).toBeCloseTo(100, 0);
    expect(distanceBeyondAccuracy({ ...metresNorth(100), accuracy: 30 }, pin)).toBeCloseTo(70, 0);
    expect(distanceBeyondAccuracy({ ...metresNorth(10), accuracy: 30 }, pin)).toBe(0);
  });

  it("never refuses a check-in while the company is on warn", () => {
    expect(checkInRefusal(DEFAULT_CLIENT_LOCATION_POLICY, { ...metresNorth(5000), accuracy: 900 }, { ...pin, radiusMeters: 100 })).toBeNull();
  });

  it("refuses outside the radius, or with a poor reading, when the company blocks", () => {
    const block = { ...DEFAULT_CLIENT_LOCATION_POLICY, outsideRadius: "block" as const };
    expect(checkInRefusal(block, { ...metresNorth(60), accuracy: 10 }, { ...pin, radiusMeters: 100 })).toBeNull();
    const outside = checkInRefusal(block, { ...metresNorth(400), accuracy: 10 }, { ...pin, radiusMeters: 100 });
    expect(outside).toMatchObject({ error: "outside_client_radius", radiusMeters: 100, distanceMeters: 390 });
    const vague = checkInRefusal(block, { ...metresNorth(10), accuracy: 120 }, { ...pin, radiusMeters: 100 });
    expect(vague).toMatchObject({ error: "location_not_accurate", accuracyMeters: 120, requiredAccuracyMeters: 50 });
    expect(checkInRefusal(block, { ...metresNorth(10) }, { ...pin, radiusMeters: 100 })).toMatchObject({ error: "location_not_accurate" });
    // No saved radius: the same 300 m the visit scoring has always used.
    expect(checkInRefusal(block, { ...metresNorth(250), accuracy: 5 }, { ...pin, radiusMeters: null })).toBeNull();
  });
});
