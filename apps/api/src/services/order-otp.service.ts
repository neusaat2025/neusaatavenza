import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "../db.js";
import { enqueueAudit } from "../queues.js";
import { isMsg91Configured, sendOtpSms } from "./msg91.service.js";
import {
  OTP_POLICY,
  canResend,
  challengeStatus,
  generateOtpCode,
  hashOtpCode,
  maskMobile,
  statusMessage,
  toMsg91Identifier,
  verifyOtpAttempt,
  type VerifyOutcome,
} from "./order-otp.js";

/**
 * Orders leaving draft only once the customer says so.
 *
 * The rules live in `order-otp.ts` (pure) and the transport in
 * `msg91.service.ts`. This is the part that touches the database: it resolves
 * whose phone the code goes to, records the challenge, and decides whether a
 * submitted code lets a transition through.
 *
 * ## Which transitions are gated
 *
 * Only the ones that take an order *out of draft and forward*. Cancelling a
 * draft is deliberately not gated: needing a customer's permission to abandon an
 * order you have not placed yet would be absurd, and it would leave a rep unable
 * to tidy up a mistake whenever a stockist did not pick up the phone.
 *
 * Nothing after draft is gated either. The customer commits once, at the point
 * the order becomes real; billing and dispatch are the company's own workflow and
 * asking the customer to re-authorise each step would train everybody to read
 * codes out without listening.
 *
 * ## What is deliberately absent
 *
 * There is no way to learn the code through this module. Nothing returns it, no
 * function takes it as a return value, and `sendOtpSms` is the only place it is
 * passed anywhere. The rep is the person this control exists to constrain, so a
 * "for debugging" echo would be the whole feature undone.
 */

/** Which order table, matching the `OrderOtpKind` enum. */
export type OrderKind = "primary" | "secondary";

/**
 * Transitions that need the customer's code, per order kind.
 *
 * Read against the order's *current* status too: a gate is only applied when
 * leaving `draft`.
 */
const GATED_TRANSITIONS: Record<OrderKind, readonly string[]> = {
  // `PRIMARY_STATUS_MACHINE` allows draft -> submitted | confirmed | cancelled.
  primary: ["submitted", "confirmed"],
  // `STATUS_MACHINE` allows draft -> submitted | booked | cancelled.
  secondary: ["submitted", "booked"],
};

/** Whether this specific transition is one the customer has to authorise. */
export function isGatedTransition(
  kind: OrderKind,
  from: string,
  to: string,
): boolean {
  if (from !== "draft") return false;
  return GATED_TRANSITIONS[kind].includes(to);
}

/* ── The tenant setting ───────────────────────────────────────────────────── */

/**
 * Whether this tenant requires a customer code to advance an order from draft.
 *
 * Opt-in (`=== true`), following the convention the rest of `Tenant.settings`
 * uses for a feature that changes behaviour. Default-on would be worse than
 * unhelpful here: a deployment that has not configured MSG91 yet would find
 * every order stuck in draft on the morning of the upgrade, with no way out
 * except a settings change nobody knew they needed.
 */
export async function orderOtpEnabled(tenantId: string): Promise<boolean> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { settings: true },
  });
  return readOrderOtpSetting(tenant?.settings);
}

/** The same read, from a settings blob already in hand. */
export function readOrderOtpSetting(settings: Prisma.JsonValue | null | undefined): boolean {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return false;
  const section = (settings as Record<string, unknown>).orderOtp;
  if (!section || typeof section !== "object" || Array.isArray(section)) return false;
  return (section as Record<string, unknown>).enabled === true;
}

/* ── Secrets ──────────────────────────────────────────────────────────────── */

/**
 * The key the code hashes are built with.
 *
 * Falls back to `ENCRYPTION_KEY`, which every deployment already sets for the
 * WhatsApp credential store, so this feature does not need a new secret in
 * production before it can be switched on. Rotating it invalidates every
 * outstanding code, which is a survivable inconvenience — they last ten minutes.
 */
function otpSecret(): string {
  return process.env.ORDER_OTP_SECRET?.trim() || process.env.ENCRYPTION_KEY?.trim() || "";
}

/** Why a confirmation cannot be started at all, or null when it can. */
export function otpPrerequisiteError(): string | null {
  if (!otpSecret()) {
    return "Confirmation codes are switched on but the server has no ORDER_OTP_SECRET or ENCRYPTION_KEY configured.";
  }
  if (!isMsg91Configured()) {
    return "Confirmation codes are switched on but the SMS provider is not configured.";
  }
  return null;
}

/* ── Sending ──────────────────────────────────────────────────────────────── */

export interface OtpTarget {
  /** Stockist for a primary order, chemist for a secondary one. */
  customerName: string;
  /** From the customer master record — never from a request body. */
  phone: string | null;
  /** Secondary number, tried when the primary one is unusable. */
  phone2?: string | null;
}

export interface ChallengeView {
  /** Enough to say which phone to check, not enough to redirect the code. */
  maskedPhone: string;
  customerName: string;
  expiresAt: Date;
  attemptsRemaining: number;
  resendsRemaining: number;
  /** Seconds until another send is allowed. Zero when one is allowed now. */
  resendAfterSeconds: number;
}

export type SendResult =
  | { ok: true; challenge: ChallengeView }
  | { ok: false; code: SendFailure; message: string; retryAfterSeconds?: number };

export type SendFailure =
  | "not_configured"
  | "no_phone"
  | "cooldown"
  | "resend_limit"
  | "provider_failed"
  | "already_confirmed";

/**
 * Send (or resend) the code that authorises one transition on one order.
 *
 * A resend keeps the same challenge row and the same destination, but carries a
 * **new** code — the stored hash is one-way, so the old digits cannot be
 * recovered to send again. That is worth being explicit about, because it means
 * a late-arriving first SMS stops working the moment a resend goes out; the
 * cooldown exists partly so those two messages cannot be in flight together.
 *
 * Each resend restores the full attempt allowance and a fresh expiry: the new
 * code deserves its own run, and inheriting the guesses spent on a code that may
 * never have arrived would lock out the customer for the provider's failure.
 */
export async function sendOrderOtp(args: {
  tenantId: string;
  requestedById: string;
  kind: OrderKind;
  orderId: string;
  orderReference: string;
  targetStatus: string;
  target: OtpTarget;
  companyName: string;
}): Promise<SendResult> {
  const configError = otpPrerequisiteError();
  if (configError) {
    return { ok: false, code: "not_configured", message: configError };
  }

  const identifier =
    toMsg91Identifier(args.target.phone) ?? toMsg91Identifier(args.target.phone2);
  if (!identifier) {
    // Named explicitly, because the fix is in the customer master and not
    // anything the rep can do on this screen.
    return {
      ok: false,
      code: "no_phone",
      message:
        `${args.target.customerName} has no valid mobile number on record, so a confirmation code cannot be sent. ` +
        "Add one to the customer's details first.",
    };
  }

  const existing = await liveChallenge(args.tenantId, args.kind, args.orderId, args.targetStatus);

  if (existing) {
    const gate = canResend({ resends: existing.resends, lastSentAt: existing.lastSentAt });
    if (!gate.ok) {
      return {
        ok: false,
        code: gate.retryAfterSeconds > 0 ? "cooldown" : "resend_limit",
        message: gate.message,
        retryAfterSeconds: gate.retryAfterSeconds,
      };
    }
  }

  // The code exists as a value in this process only, for as long as the send
  // takes. What is stored is its HMAC, and the identifier it went to.
  const now = new Date();
  const code = generateOtpCode();
  const codeHash = hashOtpCode(code, args.orderId, otpSecret());
  const expiresAt = new Date(now.getTime() + OTP_POLICY.ttlSeconds * 1000);

  let working = existing
    ? await prisma.orderOtpChallenge.update({
        where: { id: existing.id },
        data: { codeHash, expiresAt, attempts: 0, resends: { increment: 1 }, lastSentAt: now },
      })
    : await prisma.orderOtpChallenge.create({
        data: {
          tenantId: args.tenantId,
          orderKind: args.kind,
          orderId: args.orderId,
          targetStatus: args.targetStatus,
          codeHash,
          identifier,
          expiresAt,
          requestedById: args.requestedById,
          lastSentAt: now,
        },
      });

  const sent = await sendOtpSms({
    identifier,
    code,
    orderReference: args.orderReference,
    companyName: args.companyName,
  });

  if (!sent.ok) {
    // Cancelled rather than left lying around: a challenge whose SMS never left
    // is a code nobody can supply, and leaving it live would burn the rep's
    // resend allowance on a message that does not exist.
    await prisma.orderOtpChallenge.update({
      where: { id: working.id },
      data: { cancelledAt: new Date() },
    });
    void audit(args, "order_otp.send_failed", { reason: sent.error });
    return { ok: false, code: "provider_failed", message: sent.error };
  }

  if (sent.providerMessageId) {
    working = await prisma.orderOtpChallenge.update({
      where: { id: working.id },
      data: { providerMessageId: sent.providerMessageId },
    });
  }

  void audit(args, "order_otp.sent", {
    // The masked form only. An audit log is read by more people than the order.
    to: maskMobile(identifier),
    targetStatus: args.targetStatus,
    resend: existing !== null,
  });

  return { ok: true, challenge: view(working, args.target.customerName) };
}

/* ── Verifying ────────────────────────────────────────────────────────────── */

export type CheckResult =
  | { ok: true; challengeId: string }
  | { ok: false; message: string; attemptsRemaining: number };

/**
 * Check a submitted code, recording the attempt.
 *
 * Returns the challenge id rather than consuming it, so the caller can spend it
 * inside the same transaction as the status change — see [consume]. A code that
 * were marked used before the order moved would leave a customer's approval
 * spent on a transition that then failed its own validation.
 */
export async function checkOrderOtp(args: {
  tenantId: string;
  kind: OrderKind;
  orderId: string;
  targetStatus: string;
  submitted: string;
  actorId: string;
}): Promise<CheckResult> {
  const challenge = await liveChallenge(args.tenantId, args.kind, args.orderId, args.targetStatus);
  if (!challenge) {
    return {
      ok: false,
      message: "No confirmation code is waiting for this order. Send one first.",
      attemptsRemaining: 0,
    };
  }

  const outcome: VerifyOutcome = verifyOtpAttempt({
    challenge: {
      ...challenge,
      orderId: args.orderId,
    },
    submitted: args.submitted,
    secret: otpSecret(),
  });

  if (outcome.ok) return { ok: true, challengeId: challenge.id };

  // Only a wrong guess costs an attempt. A dead challenge is not the rep's fault
  // and burning the counter on it would turn a stale screen into a lockout.
  if (outcome.reason === "incorrect") {
    await prisma.orderOtpChallenge.update({
      where: { id: challenge.id },
      data: { attempts: { increment: 1 } },
    });
    void enqueueAudit({
      tenantId: args.tenantId,
      userId: args.actorId,
      action: "order_otp.incorrect",
      entityType: `${args.kind}_order`,
      entityId: args.orderId,
      diff: { attemptsRemaining: outcome.remaining },
    });
  }

  return { ok: false, message: outcome.message, attemptsRemaining: outcome.remaining };
}

/**
 * Spend a verified challenge, inside the caller's transaction.
 *
 * Conditional on it still being unspent, so two requests racing the same code
 * cannot both advance an order: the second `updateMany` matches zero rows and the
 * caller aborts.
 */
export async function consumeOrderOtp(
  tx: Prisma.TransactionClient,
  challengeId: string,
): Promise<boolean> {
  const result = await tx.orderOtpChallenge.updateMany({
    where: { id: challengeId, consumedAt: null, cancelledAt: null },
    data: { consumedAt: new Date() },
  });
  return result.count === 1;
}

/* ── Reading ──────────────────────────────────────────────────────────────── */

/** The challenge a rep is currently working against, if any. */
export async function liveChallenge(
  tenantId: string,
  kind: OrderKind,
  orderId: string,
  targetStatus: string,
) {
  const rows = await prisma.orderOtpChallenge.findMany({
    where: { tenantId, orderKind: kind, orderId, targetStatus, consumedAt: null, cancelledAt: null },
    orderBy: { createdAt: "desc" },
    take: 1,
  });
  const row = rows[0];
  if (!row) return null;
  // Expired and exhausted challenges are still "live" for reading — the rep needs
  // to be told which it is — but `verifyOtpAttempt` refuses them.
  return row;
}

/** What a challenge looks like to a client. Never includes the code. */
export function view(
  challenge: {
    identifier: string;
    expiresAt: Date;
    attempts: number;
    resends: number;
    lastSentAt: Date;
    consumedAt?: Date | null;
    cancelledAt?: Date | null;
  },
  customerName: string,
): ChallengeView {
  const elapsed = Math.floor((Date.now() - challenge.lastSentAt.getTime()) / 1000);
  return {
    maskedPhone: maskMobile(challenge.identifier),
    customerName,
    expiresAt: challenge.expiresAt,
    attemptsRemaining: Math.max(0, OTP_POLICY.maxAttempts - challenge.attempts),
    resendsRemaining: Math.max(0, OTP_POLICY.maxResends - challenge.resends),
    resendAfterSeconds: Math.max(0, OTP_POLICY.resendCooldownSeconds - elapsed),
  };
}

/** The sentence a rep sees when a challenge is no longer usable. */
export function challengeMessage(challenge: {
  expiresAt: Date;
  attempts: number;
  consumedAt?: Date | null;
  cancelledAt?: Date | null;
}): string {
  return statusMessage(challengeStatus(challenge));
}

/**
 * Abandon any live challenge for an order.
 *
 * Called when the order's contents change: a customer approved a particular
 * order, and a code obtained for six line items must not confirm the eight it
 * has now.
 */
export async function cancelOrderOtps(
  tx: Prisma.TransactionClient | PrismaClient,
  tenantId: string,
  kind: OrderKind,
  orderId: string,
): Promise<void> {
  await tx.orderOtpChallenge.updateMany({
    where: { tenantId, orderKind: kind, orderId, consumedAt: null, cancelledAt: null },
    data: { cancelledAt: new Date() },
  });
}

function audit(
  args: { tenantId: string; requestedById: string; kind: OrderKind; orderId: string },
  action: string,
  diff: Record<string, unknown>,
): void {
  void enqueueAudit({
    tenantId: args.tenantId,
    userId: args.requestedById,
    action,
    entityType: `${args.kind}_order`,
    entityId: args.orderId,
    diff,
  });
}
