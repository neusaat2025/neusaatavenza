// Reading MSG91's replies, including the ones it is inconsistent about.
//
// The reference implementation this was modelled on had four defects on this
// path, each pinned here: no timeout, an unguarded `.json()`, the HTTP status
// ignored in favour of the body alone, and the provider's own payload returned
// to the caller as `debug`.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isMsg91Configured, msg91Config, readSendResponse, resetMsg91Client } from "./msg91.service.js";

const ENV = { ...process.env };

beforeEach(() => {
  resetMsg91Client();
  process.env.MSG91_AUTH_KEY = "test-key";
  process.env.MSG91_OTP_TEMPLATE_ID = "template-1";
  delete process.env.MSG91_SENDER_ID;
});

afterEach(() => {
  process.env = { ...ENV };
  resetMsg91Client();
});

describe("configuration", () => {
  it("needs both a key and a template before it will claim to be ready", () => {
    expect(isMsg91Configured()).toBe(true);

    delete process.env.MSG91_OTP_TEMPLATE_ID;
    expect(isMsg91Configured()).toBe(false);

    process.env.MSG91_OTP_TEMPLATE_ID = "template-1";
    delete process.env.MSG91_AUTH_KEY;
    expect(isMsg91Configured()).toBe(false);
  });

  it("treats whitespace as unset, which is what a half-filled .env looks like", () => {
    process.env.MSG91_AUTH_KEY = "   ";
    expect(isMsg91Configured()).toBe(false);
  });

  it("carries an optional sender id only when one is set", () => {
    expect(msg91Config()?.senderId).toBeUndefined();
    process.env.MSG91_SENDER_ID = "ACMEPH";
    expect(msg91Config()?.senderId).toBe("ACMEPH");
  });
});

describe("readSendResponse", () => {
  it("accepts the documented success shape", () => {
    expect(readSendResponse(200, { type: "success", message: "req-123" })).toEqual({
      ok: true,
      providerMessageId: "req-123",
    });
  });

  it("accepts `status` as well as `type`", () => {
    // MSG91's v5 endpoints disagree about which key carries the verdict, which
    // is why the reference checked both. Dropping either half would silently
    // turn successes into failures on one endpoint.
    expect(readSendResponse(200, { status: "success", message: "req-9" })).toMatchObject({ ok: true });
  });

  it("requires a 2xx as well as a success body", () => {
    // The reference ignored the status code entirely and read only the body, so a
    // 500 carrying a cached success body would have read as sent.
    const result = readSendResponse(500, { type: "success" });
    expect(result.ok).toBe(false);
  });

  it("survives a gateway's HTML error page", () => {
    // An unguarded `.json()` on this threw inside the handler and surfaced as a
    // generic 500 — "the app is broken" rather than "the provider is down".
    for (const body of ["<html>502 Bad Gateway</html>", null, undefined, 42]) {
      const result = readSendResponse(502, body);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.retryable).toBe(true);
    }
  });

  it("separates a bad configuration from a bad moment", () => {
    // A wrong template id will fail identically forever; a 429 or a 503 will not.
    // Retrying the first wastes an SMS allowance and delays the real diagnosis.
    const unauthorized = readSendResponse(401, { type: "error", message: "invalid authkey" });
    expect(unauthorized).toMatchObject({ ok: false, retryable: false });

    for (const status of [429, 500, 503]) {
      expect(readSendResponse(status, { type: "error" })).toMatchObject({ ok: false, retryable: true });
    }
  });

  it("never passes the provider's own words to the caller", () => {
    // The reference returned `debug: msg91Data`. Provider messages are written
    // for an integrator, and have been observed echoing request details.
    const result = readSendResponse(400, {
      type: "error",
      message: "authkey 123456-secret-key invalid for template xyz",
      debug: { authkey: "123456-secret-key" },
    });

    expect(result.ok).toBe(false);
    const serialised = JSON.stringify(result);
    expect(serialised).not.toContain("123456-secret-key");
    expect(serialised).not.toContain("authkey");
    expect(serialised).not.toContain("template xyz");
  });

  it("has no message id when the provider sent nothing usable", () => {
    expect(readSendResponse(200, { type: "success" })).toEqual({
      ok: true,
      providerMessageId: null,
    });
  });
});

describe("the request cannot hang", () => {
  it("passes a timeout to the HTTP client", () => {
    // Source-level, because the alternative is standing up a server that never
    // answers to prove axios honours its own option. The rule being pinned is
    // that a timeout is configured at all: the reference's `fetch` had none, so a
    // hung MSG91 connection hung the request waiting on it, and there was no
    // symptom beyond a request that never came back.
    const source = readFileSync("src/services/msg91.service.ts", "utf8");
    expect(source).toMatch(/axios\.create\(\{[\s\S]*?timeout:/);
    // And the body is inspected rather than thrown on, so a 4xx carrying a useful
    // provider message reaches `readSendResponse` instead of becoming an
    // exception.
    expect(source).toContain("validateStatus: () => true");
  });
});
