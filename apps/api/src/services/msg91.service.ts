import axios, { type AxiosInstance } from "axios";

/**
 * Sending an SMS through MSG91.
 *
 * Transport only: it knows nothing about orders or OTPs, and it never generates
 * or checks a code. That belongs in `order-otp.ts`, which is why this file has no
 * `verify` call — the code is ours, so verification is a local hash comparison
 * and a MSG91 outage cannot block a confirmation whose SMS already went out.
 *
 * Modelled on MSG91's v5 Flow API (template-driven, which DLT makes mandatory
 * for transactional SMS in India) rather than the SendOTP *widget* API the
 * reference project used. The widget API has MSG91 generate and hold the code,
 * which means the code is bound to a phone number and not to an order — so one
 * code shared by a stockist with two open drafts could confirm either of them.
 * A template also lets the message name what is being approved, and "share this
 * code" is not consent if the customer cannot see what they are consenting to.
 *
 * Four things the reference got wrong are fixed here deliberately, because each
 * of them is a production incident waiting to happen:
 *
 *  1. **A timeout.** Its `fetch` had none, so a hung MSG91 connection hung the
 *     request that was waiting on it.
 *  2. **A guarded parse.** It called `.json()` unconditionally; a gateway's HTML
 *     error page threw inside the handler and surfaced as a generic 500 rather
 *     than "the SMS provider is unavailable".
 *  3. **No provider payload reaching the client.** It returned `debug: msg91Data`
 *     on failure, handing the caller whatever the provider said.
 *  4. **Both the status code and the body are checked.** It ignored the HTTP
 *     status entirely and read only the body.
 */

const BASE_URL = process.env.MSG91_BASE_URL ?? "https://control.msg91.com/api/v5";

/** Ten seconds: long enough for a slow gateway, short enough to fail a request. */
const TIMEOUT_MS = Number(process.env.MSG91_TIMEOUT_MS ?? 10_000);

let _client: AxiosInstance | null = null;

function client(): AxiosInstance {
  if (_client) return _client;
  _client = axios.create({
    baseURL: BASE_URL,
    timeout: TIMEOUT_MS,
    // Never throw on a status code — every response is inspected below, so a 4xx
    // carrying a useful provider message is more informative than an exception.
    validateStatus: () => true,
  });
  return _client;
}

/** Reset the memoised client. Tests only. */
export function resetMsg91Client(): void {
  _client = null;
}

export interface Msg91Config {
  authKey: string;
  /** DLT-approved template the OTP message is sent through. */
  templateId: string;
  /** Optional DLT sender/header id, when the account requires it per-request. */
  senderId?: string;
}

/**
 * Credentials, or null when the provider has not been set up.
 *
 * Read per call rather than captured at import, so a deployment that fills these
 * in does not need a restart to be noticed — and so tests can set them.
 */
export function msg91Config(): Msg91Config | null {
  const authKey = process.env.MSG91_AUTH_KEY?.trim();
  const templateId = process.env.MSG91_OTP_TEMPLATE_ID?.trim();
  if (!authKey || !templateId) return null;
  return {
    authKey,
    templateId,
    senderId: process.env.MSG91_SENDER_ID?.trim() || undefined,
  };
}

export const isMsg91Configured = (): boolean => msg91Config() !== null;

export type SmsResult =
  | { ok: true; providerMessageId: string | null }
  /**
   * `retryable` separates "the provider is having a moment" from "this will fail
   * every time" — a bad template id or an unregistered sender is not worth a
   * second SMS attempt, and a timeout is.
   */
  | { ok: false; retryable: boolean; error: string };

/**
 * Send the OTP for an order confirmation.
 *
 * [variables] are the template's placeholders. The code is one of them, so this
 * is the only function in the codebase that receives a live OTP — it must not log
 * its arguments, and it does not.
 */
export async function sendOtpSms(args: {
  /** `91XXXXXXXXXX`, already validated by `toMsg91Identifier`. */
  identifier: string;
  code: string;
  /** Shown in the message so the customer knows what they are approving. */
  orderReference: string;
  /** Whose order it is, for the same reason. */
  companyName: string;
}): Promise<SmsResult> {
  const config = msg91Config();
  if (!config) {
    // Not retryable: no amount of waiting configures a provider. Callers turn
    // this into a refusal to advance the order, which is the safe direction — the
    // alternative is silently skipping a control an admin switched on.
    return {
      ok: false,
      retryable: false,
      error: "SMS provider is not configured, so confirmation codes cannot be sent.",
    };
  }

  try {
    const response = await client().post(
      "/flow",
      {
        template_id: config.templateId,
        // No link shortening: a shortened link in an OTP message is what
        // phishing looks like, and there is no link in this message anyway.
        short_url: 0,
        // Ask MSG91 to report the per-recipient outcome in this response rather
        // than only on a webhook, so a rejected number is known now — while the
        // rep is still on the screen — instead of after the order has moved.
        realTimeResponse: 1,
        recipients: [
          {
            mobiles: args.identifier,
            // Template variable names. MSG91 matches these case-insensitively
            // against the approved template's placeholders.
            OTP: args.code,
            ORDER: args.orderReference,
            COMPANY: args.companyName,
            ...(config.senderId ? { sender: config.senderId } : {}),
          },
        ],
      },
      {
        headers: {
          authkey: config.authKey,
          "Content-Type": "application/json",
          accept: "application/json",
        },
      },
    );

    return readSendResponse(response.status, response.data);
  } catch (error) {
    // Timeouts, DNS failures, resets. Retryable, and deliberately not surfaced
    // verbatim: an axios message can carry the request config, headers included.
    const timedOut =
      typeof error === "object" && error !== null && (error as { code?: string }).code === "ECONNABORTED";
    return {
      ok: false,
      retryable: true,
      error: timedOut
        ? "The SMS provider did not respond in time."
        : "Could not reach the SMS provider.",
    };
  }
}

/**
 * Decide what a MSG91 reply means.
 *
 * Exported for tests: this is the part with the provider's inconsistencies in it,
 * and the part that must never let a provider string through to a caller.
 */
export function readSendResponse(status: number, body: unknown): SmsResult {
  // A non-object body is a gateway error page, not a MSG91 reply.
  if (typeof body !== "object" || body === null) {
    return { ok: false, retryable: true, error: "The SMS provider returned an unreadable response." };
  }
  const payload = body as Record<string, unknown>;

  // MSG91 is not consistent about which key carries the verdict — v5 endpoints
  // variously use `type` and `status`, which is why the reference checked both.
  const verdict = String(payload.type ?? payload.status ?? "").toLowerCase();
  const succeeded = status >= 200 && status < 300 && verdict === "success";

  if (succeeded) {
    // The request id lives in `message` on the Flow endpoint. Kept for support
    // ("we sent it, here is MSG91's reference"), and it is not a secret.
    const id = typeof payload.message === "string" ? payload.message : null;
    return { ok: true, providerMessageId: id };
  }

  // 401/403 mean the key or template is wrong; 5xx and 429 are worth retrying.
  const retryable = status === 429 || status >= 500;
  return {
    ok: false,
    retryable,
    // The provider's own wording is deliberately dropped. It is written for an
    // integrator, not a rep, and it has been observed to echo request details.
    error: retryable
      ? "The SMS provider is temporarily unavailable."
      : "The SMS provider rejected the message.",
  };
}
