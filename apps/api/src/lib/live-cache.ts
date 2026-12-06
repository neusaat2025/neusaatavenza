import { redis } from "../queues.js";

/**
 * Cache-busting counter for a tenant's `/tracking/live` view.
 *
 * `/live` is cached for a few seconds, and the key includes the *caller's*
 * visible-rep list — which differs per manager — so there is no single key to
 * delete when something changes. Instead every key for a tenant embeds this
 * counter, and a check-in or check-out increments it: all of that tenant's
 * cached live views become unreachable at once and the next read is a miss.
 *
 * This is what makes a rep appear on a manager's map the moment they check in
 * rather than up to a cache-TTL later, which was the most visible half of the
 * "I'm checked in but nobody can see me" complaint.
 *
 * Lives here rather than in `routes/tracking.ts` so `field-day.service.ts` can
 * bump it without importing a route module that already imports the service.
 */
export const liveVersionKey = (tenantId: string) => `tracking:live:ver:${tenantId}`;

export async function readLiveVersion(tenantId: string): Promise<string> {
  return (await redis.get(liveVersionKey(tenantId)).catch(() => null)) ?? "0";
}

/// Best-effort: a Redis blip must never fail a check-in. The worst case if this
/// throws is the pre-existing behaviour — the manager waits out the TTL.
const invalidations = new Map<string, Promise<void>>();
export async function bumpLiveVersion(tenantId: string): Promise<void> {
  const active = invalidations.get(tenantId);
  if (active) return active;
  // Keep the public best-effort contract used by check-in/out callers.
  const pending = redis.incr(liveVersionKey(tenantId)).then(() => {}).catch(() => {
    console.warn(JSON.stringify({ level: 40, event: 'live_cache_invalidation_failed' }));
  }).finally(() => { invalidations.delete(tenantId); });
  invalidations.set(tenantId, pending);
  return pending;
}
