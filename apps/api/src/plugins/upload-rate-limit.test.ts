/**
 * Upload routes have their own, tighter bucket. Built on the full app, so a
 * renamed upload route that no longer matches its pattern fails here.
 */
import { describe, expect, it } from "vitest";

process.env.API_EMBEDDED = "1";
process.env.LOG_LEVEL = "silent";
process.env.REDIS_URL = "redis://127.0.0.1:1";
process.env.JWT_SECRET ??= "upload-limit-test-secret-0123456789";
process.env.PLATFORM_JWT_SECRET ??= "upload-limit-platform-secret-0123456789";
process.env.DATABASE_URL ??= "postgresql://nobody:nobody@127.0.0.1:1/none";

const { app, registeredRoutes } = await import("../index.js");
const { UPLOAD_ROUTES, rateLimitPresets } = await import("./rate-limit.js");

describe("upload rate limit", () => {
  it("names only routes that exist", async () => {
    await app.ready();
    for (const pattern of UPLOAD_ROUTES) {
      expect(registeredRoutes.some((r) => r.method === "POST" && pattern.test(r.url)), String(pattern)).toBe(true);
    }
  });

  it("refuses the 21st upload in a minute from one caller", async () => {
    const statuses: number[] = [];
    for (let i = 0; i <= rateLimitPresets.uploads.max; i++) {
      statuses.push((await app.inject({ method: "POST", url: "/api/v1/users/me/avatar", remoteAddress: "10.9.8.7" })).statusCode);
    }
    expect(statuses.slice(0, -1).every((s) => s !== 429)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });

  // The per-route limits were once registered after the plugin and silently
  // ignored, which left sign-in at the general 100 a minute.
  it("refuses the 6th sign-in attempt in a minute, for company and console logins", async () => {
    for (const [url, ip] of [["/api/v1/auth/login", "10.9.8.1"], ["/api/v1/platform/auth/login", "10.9.8.2"]] as const) {
      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) statuses.push((await app.inject({ method: "POST", url, remoteAddress: ip, payload: {} })).statusCode);
      expect(statuses.slice(0, 5).includes(429), url).toBe(false);
      expect(statuses[5], url).toBe(429);
    }
    await app.close();
  });
});
