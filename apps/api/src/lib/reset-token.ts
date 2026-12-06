import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Self-contained, HMAC-signed password tokens: `<userId>.<expiryEpochMs>.<hmac>`,
 * base64url encoded. No database row is needed to verify one.
 *
 * Used for "forgot password" (1 hour) and for invitations (7 days), where the
 * person follows an emailed link to choose their first password. Emailing a
 * plaintext temporary password is deliberately not done.
 */

export const RESET_TTL_MS = 60 * 60 * 1000;
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function secret(): string {
  return process.env.JWT_SECRET ?? "dev-secret";
}

export function makeResetToken(userId: string, ttlMs: number = RESET_TTL_MS, now = Date.now()): string {
  const payload = `${userId}.${now + ttlMs}`;
  const sig = createHmac("sha256", secret()).update(payload).digest("base64url");
  return Buffer.from(`${payload}.${sig}`).toString("base64url");
}

export function verifyResetToken(token: string, now = Date.now()): { userId: string } | null {
  try {
    const raw = Buffer.from(token, "base64url").toString();
    const parts = raw.split(".");
    if (parts.length !== 3) return null;
    const [userId, expStr, sig] = parts as [string, string, string];
    const expected = createHmac("sha256", secret()).update(`${userId}.${expStr}`).digest("base64url");
    const sigBuf = Buffer.from(sig, "base64url");
    const expBuf = Buffer.from(expected, "base64url");
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) return null;
    if (Number(expStr) < now) return null;
    return { userId };
  } catch {
    return null;
  }
}

export function webUrl(): string {
  return process.env.WEB_URL ?? "http://localhost:3000";
}

/** Link an invited person follows to choose their password. */
export function inviteLink(userId: string): string {
  return `${webUrl()}/reset-password?invite=1&token=${makeResetToken(userId, INVITE_TTL_MS)}`;
}
