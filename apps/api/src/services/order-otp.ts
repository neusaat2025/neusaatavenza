import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

/**
 * The rules of an order-confirmation OTP, with no database and no provider.
 *
 * A rep raises an order as a draft; moving it out of draft sends a code to the
 * *customer's* phone, and the order only advances once the customer reads that
 * code back. The control is worth exactly as much as the guarantee that the
 * person who benefits from confirming cannot obtain the code themselves, so
 * every decision here is about keeping the code away from the requester:
 *
 *  - The code is generated **here**, on the server, never on the device. The
 *    reference implementation this feature was modelled on ran the whole OTP
 *    exchange from the Flutter client (MSG91's SendOTP widget SDK), which is
 *    correct when the person typing the number is the person being
 *    authenticated, and useless here: the device chose the destination number
 *    and read the verification result, so a rep could send the code to their own
 *    phone and confirm their own order.
 *  - The destination number comes from the customer master record, never from
 *    the request body. A number a rep can type is a number a rep can own.
 *  - The code appears in exactly one place: the SMS. It is never in a response,
 *    a log line, a push payload or an audit row.
 *
 * Everything in this file is pure — plain values in, decisions out — so the
 * rules can be tested without a provider, a clock or a database.
 */

/** How a code is sized and how long it lives. */
export const OTP_POLICY = {
  /** Six digits is the MSG91 default and what customers expect from an SMS. */
  digits: 6,
  /**
   * Long enough for an SMS to arrive and be read back over a phone call, short
   * enough that a code overheard this morning is useless this afternoon.
   */
  ttlSeconds: 10 * 60,
  /**
   * Wrong guesses allowed before the challenge dies.
   *
   * This is the load-bearing protection, not the hashing. A six-digit code is
   * one in a million; with unlimited guesses that is minutes of scripted
   * traffic, which is precisely what the reference implementation allowed — it
   * counted attempts nowhere and rate-limited only by IP. Five is generous for
   * someone reading digits over a phone line and hopeless as an attack.
   */
  maxAttempts: 5,
  /**
   * Resends allowed per challenge, and the wait between them.
   *
   * Each one is a paid SMS to a real customer, so the ceiling protects both the
   * bill and the customer's patience.
   */
  maxResends: 3,
  resendCooldownSeconds: 60,
} as const;

/** What a stored challenge has to tell us to make a decision about it. */
export interface OtpChallengeState {
  /** When the code stops being accepted. */
  expiresAt: Date;
  /** Wrong guesses so far. */
  attempts: number;
  /** Set once the code has been accepted; a code is good for one order, once. */
  consumedAt?: Date | null;
  /** Set when the challenge was abandoned — superseded, or the order changed. */
  cancelledAt?: Date | null;
}

export type OtpChallengeStatus = "active" | "expired" | "exhausted" | "consumed" | "cancelled";

/**
 * Why a challenge can no longer be used, or that it can.
 *
 * Separate states rather than one boolean because the rep needs to know which
 * it is: an expired code needs a resend, an exhausted one needs a new challenge,
 * and a consumed one means the order already moved and the screen is stale.
 */
export function challengeStatus(
  challenge: OtpChallengeState,
  now: Date = new Date(),
): OtpChallengeStatus {
  if (challenge.consumedAt) return "consumed";
  if (challenge.cancelledAt) return "cancelled";
  // Attempts before expiry: a challenge that ran out of guesses is exhausted
  // even after it would also have expired, because the recovery differs and the
  // more specific fact is the more useful one.
  if (challenge.attempts >= OTP_POLICY.maxAttempts) return "exhausted";
  if (challenge.expiresAt.getTime() <= now.getTime()) return "expired";
  return "active";
}

/** What to tell the rep, per state. Never mentions the code or the number. */
export function statusMessage(status: OtpChallengeStatus): string {
  return switchStatus(status, {
    active: "Waiting for the code sent to the customer.",
    expired: "That code has expired. Send a new one.",
    exhausted: "Too many incorrect attempts. Send a new code to try again.",
    consumed: "This order has already been confirmed.",
    cancelled: "This confirmation was cancelled. Send a new code.",
  });
}

function switchStatus<T>(status: OtpChallengeStatus, map: Record<OtpChallengeStatus, T>): T {
  return map[status];
}

/**
 * A fresh code.
 *
 * `randomInt` rather than `Math.random`: the code is a credential. It is also
 * drawn from the full range rather than assembled digit by digit with a modulo,
 * which is where OTP generators usually acquire a bias.
 *
 * Zero-padded, so `000123` is a legitimate code and the space really is 10^6.
 * Trimming leading zeros — or generating in `[100000, 999999]` to avoid them —
 * silently throws away a tenth of the keyspace.
 */
export function generateOtpCode(digits: number = OTP_POLICY.digits): string {
  const max = 10 ** digits;
  return String(randomInt(0, max)).padStart(digits, "0");
}

/**
 * The stored form of a code.
 *
 * Keyed with a server secret, so a database dump on its own yields nothing. That
 * is the whole benefit and it is worth being honest about the limit: six digits
 * is a keyspace of a million, so an attacker holding *both* the rows and the
 * secret recovers every code instantly. Hashing is not what protects an OTP —
 * the TTL, the attempt ceiling and single use are. This keeps casual readers of
 * the table out, and nothing more.
 *
 * The order id is mixed in, so a hash lifted from one order's row cannot be
 * replayed into another's.
 */
export function hashOtpCode(code: string, orderId: string, secret: string): string {
  if (!secret) throw new Error("OTP_SECRET is not configured");
  return createHmac("sha256", secret).update(`${orderId}:${code}`).digest("base64url");
}

/** Compare two stored hashes without leaking how far they matched. */
export function hashesMatch(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  // `timingSafeEqual` throws on a length mismatch, which would itself be a
  // signal, so the lengths are compared first and the result folded in.
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export type VerifyOutcome =
  /** Correct: the caller should consume the challenge and advance the order. */
  | { ok: true }
  /** Wrong code, and the challenge survives. `remaining` is what is left. */
  | { ok: false; reason: "incorrect"; remaining: number; message: string }
  /** The challenge itself is no longer usable. */
  | { ok: false; reason: OtpChallengeStatus; remaining: 0; message: string };

/**
 * Decide a verification attempt.
 *
 * Deliberately pure: the caller loads the challenge, calls this, and writes the
 * consequence. That keeps the order of checks — state before code — testable,
 * which matters because getting it the other way round would let an expired
 * challenge still report "incorrect" and leak whether a guess was right.
 */
export function verifyOtpAttempt(args: {
  challenge: OtpChallengeState & { codeHash: string; orderId: string };
  submitted: string;
  secret: string;
  now?: Date;
}): VerifyOutcome {
  const { challenge, submitted, secret } = args;
  const now = args.now ?? new Date();

  const status = challengeStatus(challenge, now);
  if (status !== "active") {
    return { ok: false, reason: status, remaining: 0, message: statusMessage(status) };
  }

  const cleaned = submitted.replace(/\D/g, "");
  const expected = hashOtpCode(cleaned, challenge.orderId, secret);
  if (hashesMatch(expected, challenge.codeHash)) return { ok: true };

  const attempts = challenge.attempts + 1;
  const remaining = Math.max(0, OTP_POLICY.maxAttempts - attempts);
  return {
    ok: false,
    reason: "incorrect",
    remaining,
    message: remaining === 0
      ? "That code is not correct, and there are no attempts left. Send a new code."
      : `That code is not correct. ${remaining} attempt${remaining === 1 ? "" : "s"} left.`,
  };
}

/** Whether a resend is allowed yet, and why not. */
export function canResend(args: {
  resends: number;
  lastSentAt: Date;
  now?: Date;
}): { ok: true } | { ok: false; message: string; retryAfterSeconds: number } {
  const now = args.now ?? new Date();
  if (args.resends >= OTP_POLICY.maxResends) {
    return {
      ok: false,
      message: "The code has been resent the maximum number of times. Start the confirmation again.",
      retryAfterSeconds: 0,
    };
  }
  const elapsed = Math.floor((now.getTime() - args.lastSentAt.getTime()) / 1000);
  const wait = OTP_POLICY.resendCooldownSeconds - elapsed;
  if (wait > 0) {
    return {
      ok: false,
      message: `Wait ${wait} second${wait === 1 ? "" : "s"} before sending another code.`,
      retryAfterSeconds: wait,
    };
  }
  return { ok: true };
}

/* ── Phone numbers ────────────────────────────────────────────────────────── */

/**
 * A customer's number in the form MSG91 wants: country code, no `+`.
 *
 * Returns null rather than guessing. An unsendable number has to surface as
 * "this stockist has no usable phone number, fix the master record" at the
 * moment the rep tries to confirm — silently mangling it into something
 * plausible sends a real SMS to a real stranger, and leaves the order
 * unconfirmable with no explanation.
 *
 * India only, matching the rest of the platform (`Asia/Kolkata` timezones, ₹
 * formatting, DLT-registered senders). A non-Indian number is rejected rather
 * than prefixed, which is the bug in the reference implementation: it applied
 * `'+91' + mobile` to anything that did not already start with `91`.
 */
export function toMsg91Identifier(raw: string | null | undefined): string | null {
  if (!raw) return null;
  // Strip everything the eye ignores: spaces, dashes, brackets, a leading plus,
  // and the `0` trunk prefix people still write in front of mobile numbers.
  let digits = raw.replace(/[^\d]/g, "");
  if (digits.startsWith("0")) digits = digits.replace(/^0+/, "");

  // 91 + 10 digits, already country-coded.
  if (digits.length === 12 && digits.startsWith("91")) {
    return isIndianMobile(digits.slice(2)) ? digits : null;
  }
  if (digits.length === 10) {
    return isIndianMobile(digits) ? `91${digits}` : null;
  }
  return null;
}

/**
 * Indian mobile numbers begin 6–9. Landlines and service codes do not, and an
 * SMS to one is a message nobody receives — which would read as the customer
 * refusing to confirm.
 */
function isIndianMobile(tenDigits: string): boolean {
  return /^[6-9]\d{9}$/.test(tenDigits);
}

/**
 * The number as it is safe to show a rep: last two digits only.
 *
 * Shown so they can tell the customer which phone to check, without handing
 * them a number to redirect the code to. Deliberately not the usual
 * "XXXXXX1234" — four digits plus a known operator prefix is most of a mobile
 * number, and the rep does not need it to say "the code went to the number
 * ending 41".
 */
export function maskMobile(identifier: string | null | undefined): string {
  if (!identifier) return "—";
  const digits = identifier.replace(/\D/g, "");
  if (digits.length < 2) return "—";
  return `••${digits.slice(-2)}`;
}
