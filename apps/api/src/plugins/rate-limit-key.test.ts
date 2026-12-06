import { describe, expect, it } from "vitest";
import { rateLimitKeyGenerator } from "./rate-limit.js";

function req(over: Partial<{ user: { sub: string }; headers: Record<string, string>; ip: string }> = {}) {
  return {
    headers: over.headers ?? {},
    ip: over.ip ?? "10.0.0.1",
    ...(over.user ? { user: over.user } : {}),
  } as never;
}

describe("rateLimitKeyGenerator", () => {
  it("separates callers by bearer token when req.user is not yet populated", () => {
    // @fastify/rate-limit generates the key on `onRequest`, but `authenticate`
    // is a preHandler — so `req.user` is always undefined at this point. Every
    // authenticated request used to fall through to the IP bucket, which
    // behind a proxy is one bucket for the entire user base.
    const a = rateLimitKeyGenerator(req({ headers: { authorization: "Bearer token-a" }, ip: "10.0.0.1" }));
    const b = rateLimitKeyGenerator(req({ headers: { authorization: "Bearer token-b" }, ip: "10.0.0.1" }));

    expect(a).not.toBe(b);
    expect(a.startsWith("t:")).toBe(true);
  });

  it("gives the same token the same bucket", () => {
    expect(rateLimitKeyGenerator(req({ headers: { authorization: "Bearer same" } })))
      .toBe(rateLimitKeyGenerator(req({ headers: { authorization: "Bearer same" } })));
  });

  it("never puts the raw token in the key", () => {
    const key = rateLimitKeyGenerator(req({ headers: { authorization: "Bearer super-secret" } }));
    expect(key).not.toContain("super-secret");
  });

  it("prefers a verified user id when one is available", () => {
    expect(rateLimitKeyGenerator(req({ user: { sub: "user-1" }, headers: { authorization: "Bearer x" } })))
      .toBe("u:user-1");
  });

  it("falls back to IP for unauthenticated traffic", () => {
    // /auth/branding and /auth/login have no token; these share per-IP.
    expect(rateLimitKeyGenerator(req({ ip: "203.0.113.7" }))).toBe("ip:203.0.113.7");
  });

  it("ignores a malformed authorization header", () => {
    expect(rateLimitKeyGenerator(req({ headers: { authorization: "Bearer " }, ip: "203.0.113.7" })))
      .toBe("ip:203.0.113.7");
    expect(rateLimitKeyGenerator(req({ headers: { authorization: "Basic abc" }, ip: "203.0.113.7" })))
      .toBe("ip:203.0.113.7");
  });
});
