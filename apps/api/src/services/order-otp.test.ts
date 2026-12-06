// An OTP the requester can obtain is not a control.
//
// This gates an order leaving draft: the code goes to the *customer's* phone and
// the rep needs it read back. So the tests that matter are the ones about the
// ways that guarantee can be lost — a guessable code, unlimited guesses, a code
// that outlives the conversation, a code replayed onto a second order, or a
// destination number the rep can influence.
//
// The reference implementation this was modelled on failed three of those: no
// attempt ceiling anywhere, no per-number limit, and `'+91' + mobile` applied to
// any number that did not already start with `91`.
import { describe, expect, it } from "vitest";
import {
  OTP_POLICY,
  canResend,
  challengeStatus,
  generateOtpCode,
  hashOtpCode,
  hashesMatch,
  maskMobile,
  toMsg91Identifier,
  verifyOtpAttempt,
} from "./order-otp.js";

const SECRET = "test-otp-secret";
const ORDER = "order_1";

function challenge(over: Partial<Parameters<typeof verifyOtpAttempt>[0]["challenge"]> = {}) {
  return {
    orderId: ORDER,
    codeHash: hashOtpCode("123456", ORDER, SECRET),
    expiresAt: new Date(Date.now() + 60_000),
    attempts: 0,
    consumedAt: null,
    cancelledAt: null,
    ...over,
  };
}

describe("generateOtpCode", () => {
  it("is the full keyspace, leading zeros included", () => {
    // Generating in [100000, 999999] to avoid awkward-looking codes throws away
    // a tenth of the space. Padding keeps `000123` a legitimate code.
    const codes = Array.from({ length: 4000 }, () => generateOtpCode());
    for (const code of codes) {
      expect(code).toMatch(/^\d{6}$/);
    }
    // With 4000 draws from 10^6, a generator that skipped the first tenth would
    // show no code below 100000 — this would have caught that.
    expect(codes.some((c) => Number(c) < 100_000)).toBe(true);
  });

  it("does not repeat itself", () => {
    // Not a randomness test — a smoke test against a constant or a seeded
    // sequence, which is how a "temporary" placeholder ships.
    const codes = new Set(Array.from({ length: 500 }, () => generateOtpCode()));
    expect(codes.size).toBeGreaterThan(450);
  });

  it("honours a different length", () => {
    expect(generateOtpCode(4)).toMatch(/^\d{4}$/);
  });
});

describe("hashOtpCode", () => {
  it("never stores the code itself", () => {
    const hash = hashOtpCode("123456", ORDER, SECRET);
    expect(hash).not.toContain("123456");
  });

  it("is bound to the order, so a hash cannot be replayed onto another", () => {
    // The reason the order id is mixed in. Without it, a row lifted from a
    // cancelled order would confirm a live one.
    expect(hashOtpCode("123456", "order_1", SECRET)).not.toBe(
      hashOtpCode("123456", "order_2", SECRET),
    );
  });

  it("is keyed, so the rows alone are not enough", () => {
    expect(hashOtpCode("123456", ORDER, SECRET)).not.toBe(
      hashOtpCode("123456", ORDER, "another-secret"),
    );
  });

  it("refuses to run unconfigured rather than hashing with an empty key", () => {
    // An empty secret still produces a valid-looking HMAC, so this has to be an
    // explicit refusal or a misconfigured deployment would quietly accept codes
    // anybody could compute.
    expect(() => hashOtpCode("123456", ORDER, "")).toThrow(/OTP_SECRET/);
  });
});

describe("hashesMatch", () => {
  it("matches a hash with itself and nothing else", () => {
    const hash = hashOtpCode("123456", ORDER, SECRET);
    expect(hashesMatch(hash, hash)).toBe(true);
    expect(hashesMatch(hash, hashOtpCode("123457", ORDER, SECRET))).toBe(false);
  });

  it("survives a length mismatch instead of throwing", () => {
    // `timingSafeEqual` throws on unequal lengths, and a thrown error inside a
    // verify path is itself a signal — as well as a 500 for the rep.
    expect(hashesMatch("short", hashOtpCode("123456", ORDER, SECRET))).toBe(false);
    expect(hashesMatch("", "")).toBe(true);
  });
});

describe("challengeStatus", () => {
  it("is active while it has time and attempts left", () => {
    expect(challengeStatus(challenge())).toBe("active");
  });

  it("expires on time", () => {
    const c = challenge({ expiresAt: new Date(Date.now() - 1) });
    expect(challengeStatus(c)).toBe("expired");
  });

  it("reports exhausted rather than expired when both are true", () => {
    // The recoveries differ — expired wants a resend, exhausted wants a fresh
    // challenge — so the more specific fact wins.
    const c = challenge({
      attempts: OTP_POLICY.maxAttempts,
      expiresAt: new Date(Date.now() - 60_000),
    });
    expect(challengeStatus(c)).toBe("exhausted");
  });

  it("is consumed once used, whatever else is true of it", () => {
    const c = challenge({ consumedAt: new Date(), attempts: OTP_POLICY.maxAttempts });
    expect(challengeStatus(c)).toBe("consumed");
  });

  it("is cancelled when abandoned", () => {
    expect(challengeStatus(challenge({ cancelledAt: new Date() }))).toBe("cancelled");
  });
});

describe("verifyOtpAttempt", () => {
  it("accepts the right code", () => {
    expect(verifyOtpAttempt({ challenge: challenge(), submitted: "123456", secret: SECRET }))
      .toEqual({ ok: true });
  });

  it("ignores spacing a customer reads out", () => {
    const result = verifyOtpAttempt({
      challenge: challenge(),
      submitted: " 123 456 ",
      secret: SECRET,
    });
    expect(result).toEqual({ ok: true });
  });

  it("counts down the attempts left", () => {
    const result = verifyOtpAttempt({ challenge: challenge(), submitted: "000000", secret: SECRET });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("incorrect");
    expect(result.remaining).toBe(OTP_POLICY.maxAttempts - 1);
  });

  it("runs out, and says so", () => {
    const result = verifyOtpAttempt({
      challenge: challenge({ attempts: OTP_POLICY.maxAttempts - 1 }),
      submitted: "000000",
      secret: SECRET,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.remaining).toBe(0);
    expect(result.message).toContain("no attempts left");
  });

  it("refuses an exhausted challenge without consulting the code", () => {
    // Order of checks. If the code were compared first, a correct guess on a
    // dead challenge would still return ok — and a wrong one would confirm the
    // challenge existed.
    const result = verifyOtpAttempt({
      challenge: challenge({ attempts: OTP_POLICY.maxAttempts }),
      submitted: "123456",
      secret: SECRET,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("exhausted");
  });

  it("refuses an expired challenge even with the right code", () => {
    const result = verifyOtpAttempt({
      challenge: challenge({ expiresAt: new Date(Date.now() - 1) }),
      submitted: "123456",
      secret: SECRET,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("expired");
  });

  it("refuses to accept the same code twice", () => {
    // Single use. Otherwise one shared code confirms every future transition on
    // the order.
    const result = verifyOtpAttempt({
      challenge: challenge({ consumedAt: new Date() }),
      submitted: "123456",
      secret: SECRET,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("consumed");
  });

  it("will not accept another order's code", () => {
    const result = verifyOtpAttempt({
      // The stored hash belongs to order_2; this challenge is order_1's.
      challenge: challenge({ codeHash: hashOtpCode("123456", "order_2", SECRET) }),
      submitted: "123456",
      secret: SECRET,
    });
    expect(result.ok).toBe(false);
  });

  it("never puts the code or the number in what it returns", () => {
    const result = verifyOtpAttempt({ challenge: challenge(), submitted: "000000", secret: SECRET });
    expect(JSON.stringify(result)).not.toContain("123456");
  });
});

describe("canResend", () => {
  it("allows one after the cooldown", () => {
    const lastSentAt = new Date(Date.now() - (OTP_POLICY.resendCooldownSeconds + 1) * 1000);
    expect(canResend({ resends: 0, lastSentAt })).toEqual({ ok: true });
  });

  it("holds the line during the cooldown, and says how long", () => {
    const result = canResend({ resends: 0, lastSentAt: new Date(Date.now() - 10_000) });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.retryAfterSeconds).toBeGreaterThan(0);
    expect(result.retryAfterSeconds).toBeLessThanOrEqual(OTP_POLICY.resendCooldownSeconds);
  });

  it("stops at the ceiling — every resend is a paid SMS to a real customer", () => {
    const lastSentAt = new Date(Date.now() - 3_600_000);
    const result = canResend({ resends: OTP_POLICY.maxResends, lastSentAt });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.retryAfterSeconds).toBe(0);
  });
});

describe("toMsg91Identifier", () => {
  it("takes a plain ten-digit mobile", () => {
    expect(toMsg91Identifier("9876543210")).toBe("919876543210");
  });

  it("takes the shapes people actually type", () => {
    for (const input of [
      "+91 98765 43210",
      "+919876543210",
      "919876543210",
      "098765 43210",
      "98765-43210",
      "(0)9876543210",
    ]) {
      expect(toMsg91Identifier(input), input).toBe("919876543210");
    }
  });

  it("refuses a number it cannot send to, rather than inventing one", () => {
    // The reference prefixed `+91` onto anything without a `91`, so a US number
    // became an Indian one and the SMS went to a stranger. Returning null makes
    // the master record the thing that gets fixed.
    for (const input of [
      "12125550123", // 11 digits, not Indian
      "5551234", // too short
      "1234567890", // ten digits, but Indian mobiles start 6-9
      "5876543210",
      "98765432101234", // too long
      "abcdefghij",
      "",
      null,
      undefined,
    ]) {
      expect(toMsg91Identifier(input as string | null), String(input)).toBeNull();
    }
  });

  it("rejects a twelve-digit number that is not Indian", () => {
    // Starts with 91 and is twelve long, but the remainder is not a mobile.
    expect(toMsg91Identifier("911234567890")).toBeNull();
  });
});

describe("maskMobile", () => {
  it("shows only enough to name the phone", () => {
    // Not "XXXXXX3210": four digits plus a known operator prefix is most of a
    // mobile number, and the rep only needs to say which phone to check.
    expect(maskMobile("919876543210")).toBe("••10");
  });

  it("has something to say about nothing", () => {
    expect(maskMobile(null)).toBe("—");
    expect(maskMobile("")).toBe("—");
    expect(maskMobile("9")).toBe("—");
  });
});
