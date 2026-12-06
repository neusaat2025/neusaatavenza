import { describe, expect, it } from "vitest";
import { INVITE_TTL_MS, RESET_TTL_MS, inviteLink, makeResetToken, verifyResetToken } from "./reset-token.js";

describe("reset tokens", () => {
  const now = 1_800_000_000_000;

  it("round-trips a user id", () => {
    expect(verifyResetToken(makeResetToken("u1", RESET_TTL_MS, now), now + 1000)).toEqual({ userId: "u1" });
  });

  it("expires", () => {
    const t = makeResetToken("u1", RESET_TTL_MS, now);
    expect(verifyResetToken(t, now + RESET_TTL_MS + 1)).toBeNull();
  });

  it("lets an invite live for a week", () => {
    const t = makeResetToken("u1", INVITE_TTL_MS, now);
    expect(verifyResetToken(t, now + 6 * 86_400_000)).toEqual({ userId: "u1" });
    expect(verifyResetToken(t, now + 8 * 86_400_000)).toBeNull();
  });

  it("rejects a tampered token", () => {
    const raw = Buffer.from(makeResetToken("u1", RESET_TTL_MS, now), "base64url").toString().replace("u1", "u2");
    expect(verifyResetToken(Buffer.from(raw).toString("base64url"), now + 1)).toBeNull();
    expect(verifyResetToken("garbage")).toBeNull();
  });

  it("builds an invite link that carries a valid token", () => {
    const url = new URL(inviteLink("u9"));
    expect(url.pathname).toBe("/reset-password");
    expect(url.searchParams.get("invite")).toBe("1");
    expect(verifyResetToken(url.searchParams.get("token")!)).toEqual({ userId: "u9" });
  });
});
