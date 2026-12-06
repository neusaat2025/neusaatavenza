import { redis } from "../queues.js";

/**
 * Best-effort Redis-backed key/value helpers for small, ephemeral state that
 * must survive process restarts and stay consistent across multiple API
 * instances (e.g. day-plan reordering, WhatsApp confirmation tokens).
 *
 * Every call degrades gracefully when Redis is unavailable: reads return null
 * and writes are silently dropped, matching the existing cache helpers in
 * analytics.ts / dashboard.ts. Never use this for data that must be durable —
 * use Postgres for that.
 */
export async function kvGetJson<T>(key: string): Promise<T | null> {
  try {
    const raw = await redis.get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export async function kvSetJson(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
  try {
    const payload = JSON.stringify(value);
    if (ttlSeconds && ttlSeconds > 0) {
      await redis.setex(key, ttlSeconds, payload);
    } else {
      await redis.set(key, payload);
    }
  } catch {
    /* best-effort */
  }
}

export async function kvDel(key: string): Promise<void> {
  try {
    await redis.del(key);
  } catch {
    /* best-effort */
  }
}
