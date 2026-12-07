// A platform admin's "Neusaat Support" session lives in one browser tab
// (sessionStorage): it survives reloads, never renews, and ends after an hour.
import { describe, expect, it } from "vitest";
import { clearSupportSession, isSupportTab, parseSupportHandoff, readSupportSession, saveSupportSession, supportHandoffUrl } from "./supportSession";

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

const session = { token: "tok", expiresAt: "2026-12-07T11:00:00.000Z", tenantName: "Acme Pharma" };

describe("support session storage", () => {
  it("saves, reads back until it expires, and clears", () => {
    const s = memory();
    expect(isSupportTab(s)).toBe(false);
    saveSupportSession(session, s);
    expect(isSupportTab(s)).toBe(true);
    expect(readSupportSession(s, Date.parse("2026-12-07T10:59:00Z"))).toEqual(session);
    expect(readSupportSession(s, Date.parse("2026-12-07T11:00:01Z"))).toBeNull();
    expect(isSupportTab(s)).toBe(true); // still a support tab: it must not fall back to a normal sign-in
    clearSupportSession(s);
    expect(isSupportTab(s)).toBe(false);
  });

  it("ignores damaged data", () => {
    const s = memory();
    s.setItem("pr_support", "{not json");
    expect(readSupportSession(s, 0)).toBeNull();
  });
});

describe("handoff from the platform console", () => {
  it("round-trips through the URL fragment, which never reaches a server", () => {
    const url = supportHandoffUrl(session);
    expect(url.startsWith("/support-session#")).toBe(true);
    expect(url).not.toContain("?");
    expect(parseSupportHandoff(url.slice(url.indexOf("#")))).toEqual(session);
  });

  it("rejects an incomplete fragment", () => {
    expect(parseSupportHandoff("#token=abc")).toBeNull();
    expect(parseSupportHandoff("")).toBeNull();
  });
});
