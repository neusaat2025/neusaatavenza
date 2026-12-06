import { cert, getApps, initializeApp, type ServiceAccount } from "firebase-admin/app";
import { getMessaging } from "firebase-admin/messaging";
import { readFileSync } from "node:fs";
import { prisma } from "../db.js";

/**
 * Sending a push notification to a user's devices.
 *
 * Modelled on the working implementation in the Arsha HRMS backend, with three
 * things it does not need and this one does:
 *
 *   - **Tenant scoping.** Every lookup is filtered by `tenantId`. A push must
 *     never cross tenants, and `FcmToken` carries the tenant so that check does
 *     not depend on a join back through `User`.
 *   - **Device-keyed tokens.** Tokens are keyed `(userId, deviceId)`, so a rep
 *     carrying a phone and a tablet gets both. The previous key was
 *     `(userId, platform)`, under which the second device overwrote the first.
 *   - **Fan-out from `Alert`.** In-app alerts already existed; push is sent from
 *     the same place, so the two can never describe different things.
 *
 * Nothing here throws. A missing key, an unreachable FCM, a dead token — none
 * of it may fail the request that triggered the notification. The alert is the
 * durable record; push is a courtesy on top of it.
 */

/** Which notification this is, for channel routing and per-category opt-out. */
export type PushCategory = "approval" | "security" | "reminder" | "general";

export type PushInput = {
  tenantId: string;
  userId: string;
  title: string;
  body: string;
  category?: PushCategory;
  /// In-app destination, delivered as data so the client can deep-link. The
  /// client re-checks it against an allowlist — see `sanitizeNotificationRoute`.
  route?: string;
  entityType?: string;
  entityId?: string;
  /// Correlation id echoed back in the payload.
  ///
  /// Lets a client match a specific message it is waiting for — the delivery
  /// diagnostic sends one and listens for exactly that id, so an unrelated
  /// notification arriving mid-check cannot be mistaken for success.
  eventId?: string;
  /** Canonical inbox row to mark read when the push is opened. */
  notificationId?: string;
};

export type PushOutcome = {
  sent: number;
  failed: number;
  /// Why nothing was sent, when nothing was.
  skipped?: "disabled" | "no_device" | "preference_off" | "quiet_hours";
  error?: string;
};

let initialized = false;
let initAttempted = false;

/**
 * Read the service account from the environment.
 *
 * Two forms are accepted because deployments differ: the JSON inline in
 * `FIREBASE_SERVICE_ACCOUNT_JSON` (what Docker Compose passes), or a path in
 * `FIREBASE_SERVICE_ACCOUNT_PATH` (a mounted file). Inline wins when both are
 * set.
 */
function readServiceAccount(): ServiceAccount | null {
  const inline = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  const path = process.env.FIREBASE_SERVICE_ACCOUNT_PATH?.trim();

  let raw: string | null = null;
  if (inline) raw = inline;
  else if (path) {
    try {
      raw = readFileSync(path, "utf8");
    } catch (error) {
      console.error("[fcm] service account file could not be read:", path, (error as Error).message);
      return null;
    }
  }
  if (!raw) return null;

  try {
    const account = JSON.parse(raw) as ServiceAccount & { private_key?: string };
    // An env-var-delivered key has its newlines escaped by whatever wrote the
    // file. Left as literal backslash-n the credential is rejected with an
    // opaque error, which is the single most common way this setup fails.
    if (typeof account.private_key === "string") {
      account.private_key = account.private_key.replace(/\\n/g, "\n");
    }
    return account;
  } catch (error) {
    console.error("[fcm] service account is not valid JSON:", (error as Error).message);
    return null;
  }
}

/**
 * Bring the Admin SDK up, once.
 *
 * Deliberately lazy rather than at import time: the API must start and serve
 * every other route whether or not push is configured, and a boot-time throw
 * here would take the whole process down over a notification feature.
 */
export function initPush(): boolean {
  if (initAttempted) return initialized;
  initAttempted = true;

  if (getApps().length > 0) {
    initialized = true;
    return true;
  }
  const account = readServiceAccount();
  if (!account) {
    // Loud in production, quiet elsewhere: a developer without the key is
    // normal, a production deploy without it is a misconfiguration.
    const message = "FCM disabled: no FIREBASE_SERVICE_ACCOUNT_JSON or _PATH configured";
    if (process.env.NODE_ENV === "production") console.error(`[fcm] ${message}`);
    else console.warn(`[fcm] ${message}`);
    return false;
  }
  try {
    initializeApp({ credential: cert(account) });
    initialized = true;
    console.info("[fcm] sender ready");
    return true;
  } catch (error) {
    console.error("[fcm] initialisation failed:", (error as Error).message);
    return false;
  }
}

/** Exposed for tests and for a health endpoint to report on. */
export function isPushConfigured(): boolean {
  return initPush();
}

/// One structured line per delivery attempt. Greppable as `fcm_delivery` in
/// production logs, and the only way to answer "did that rep actually get it?"
function logDelivery(fields: Record<string, unknown>): void {
  console.info(JSON.stringify({ event: "fcm_delivery", ...fields }));
}

const CHANNEL: Record<PushCategory, string> = {
  security: "pharmarep_security",
  approval: "pharmarep_approvals",
  reminder: "pharmarep_default",
  general: "pharmarep_default",
};

/**
 * Whether the local wall clock in `timezone` currently sits inside the window.
 *
 * Handles a window that wraps midnight (21:00–07:00), which is the normal case
 * for "do not disturb overnight" and the one a naive `start <= now < end` gets
 * wrong.
 */
export function isQuietHour(
  now: Date,
  pref: { quietHoursStart?: string | null; quietHoursEnd?: string | null; timezone?: string | null },
): boolean {
  const start = pref.quietHoursStart?.slice(0, 5);
  const end = pref.quietHoursEnd?.slice(0, 5);
  if (!start || !end) return false;

  const current = new Intl.DateTimeFormat("en-GB", {
    timeZone: pref.timezone || "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(now);

  return start <= end
    ? current >= start && current < end
    : current >= start || current < end;
}

/**
 * Whether this notification may be delivered, given the user's preferences.
 *
 * `security` overrides everything. An account lock or a fraud strike is not
 * something a rep opts out of, and withholding it until morning defeats the
 * point of raising it.
 */
export function allowedByPreference(
  now: Date,
  category: PushCategory,
  pref: {
    pushEnabled: boolean;
    categories?: unknown;
    quietHoursStart?: string | null;
    quietHoursEnd?: string | null;
    timezone?: string | null;
  } | null,
): PushOutcome["skipped"] | null {
  if (category === "security") return null;
  if (!pref) return null; // No preferences saved means everything is on.
  if (!pref.pushEnabled) return "preference_off";

  const categories = (pref.categories ?? {}) as Record<string, unknown>;
  // Only an explicit `false` switches a category off, so a category added after
  // a user saved their preferences does not arrive already disabled.
  if (categories[category] === false) return "preference_off";

  if (isQuietHour(now, pref)) return "quiet_hours";
  return null;
}

/**
 * Push one notification to every device a user has registered.
 *
 * Never throws — see the module comment.
 */
export async function sendPushToUser(input: PushInput): Promise<PushOutcome> {
  const category: PushCategory = input.category ?? "general";
  const base = { tenantId: input.tenantId, userId: input.userId, category };

  try {
    if (!initPush()) {
      logDelivery({ ...base, outcome: "disabled", sent: 0 });
      return { sent: 0, failed: 0, skipped: "disabled" };
    }

    const pref = await prisma.notificationPreference.findFirst({
      where: { userId: input.userId, tenantId: input.tenantId },
    });
    const blocked = allowedByPreference(new Date(), category, pref);
    if (blocked) {
      logDelivery({ ...base, outcome: blocked, sent: 0 });
      return { sent: 0, failed: 0, skipped: blocked };
    }

    // Tenant-scoped: a token row carries its tenant, so a user moved between
    // tenants cannot be reached through a stale device.
    const devices = await prisma.fcmToken.findMany({
      where: { userId: input.userId, tenantId: input.tenantId },
      select: { id: true, token: true },
    });
    if (devices.length === 0) {
      logDelivery({ ...base, outcome: "no_device", sent: 0 });
      return { sent: 0, failed: 0, skipped: "no_device" };
    }

    const response = await getMessaging().sendEachForMulticast({
      tokens: devices.map((d) => d.token),
      notification: { title: input.title, body: input.body },
      // Every value must be a string: FCM rejects a data payload otherwise.
      data: {
        route: input.route ?? "",
        category,
        entityType: input.entityType ?? "",
        entityId: input.entityId ?? "",
        eventId: input.eventId ?? "",
        notificationId: input.notificationId ?? input.eventId ?? "",
      },
      android: {
        // Approvals are actionable and time-sensitive. Normal-priority messages
        // may be held by Android Doze until the device next wakes.
        priority: category === "security" || category === "approval" ? "high" : "normal",
        notification: { channelId: CHANNEL[category], ...(input.eventId ? { tag: input.eventId } : {}) },
      },
    });

    // Tokens FCM says are dead are deleted rather than left to accumulate.
    // Without this the table grows forever with handsets that were reinstalled,
    // and every later send wastes a slot on them.
    const dead = response.responses.flatMap((result, i) => {
      const code = result.error?.code ?? "";
      const isDead =
        code.includes("registration-token-not-registered") ||
        code.includes("invalid-registration-token") ||
        code.includes("invalid-argument");
      return isDead && devices[i] ? [devices[i]!.id] : [];
    });
    if (dead.length > 0) {
      await prisma.fcmToken.deleteMany({ where: { id: { in: dead } } }).catch(() => {
        // Pruning is housekeeping; failing at it must not fail the send that
        // already succeeded.
      });
    }

    logDelivery({
      ...base,
      outcome: response.failureCount > 0 ? "partial_failure" : "sent",
      sent: response.successCount,
      failed: response.failureCount,
      pruned: dead.length,
    });
    return { sent: response.successCount, failed: response.failureCount };
  } catch (error) {
    console.error("[fcm] delivery failed:", JSON.stringify(base), (error as Error).message);
    return { sent: 0, failed: 1, error: (error as Error).message };
  }
}

/**
 * Push to several users, for an alert addressed to a role rather than a person.
 *
 * Sequential on purpose: the recipient list here is a handful of managers, and
 * each call already batches that user's own devices. Parallelising would buy
 * nothing and makes the rate FCM sees harder to reason about.
 */
export async function sendPushToUsers(
  userIds: string[],
  input: Omit<PushInput, "userId">,
): Promise<PushOutcome> {
  let sent = 0;
  let failed = 0;
  for (const userId of [...new Set(userIds)]) {
    const result = await sendPushToUser({ ...input, userId });
    sent += result.sent;
    failed += result.failed;
  }
  return { sent, failed };
}
