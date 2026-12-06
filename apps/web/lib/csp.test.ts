import { describe, expect, it } from "vitest";
import { buildCsp } from "./csp";

const directive = (csp: string, name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `));

describe("content security policy", () => {
  it("lets a production build call only its own API and the address search", () => {
    const csp = buildCsp({ isDev: false, apiUrl: "https://api.example.com/api/v1" });
    expect(directive(csp, "connect-src")).toBe("connect-src 'self' https://api.example.com https://nominatim.openstreetmap.org");
    expect(directive(csp, "media-src")).toBe("media-src 'self' blob: https://api.example.com");
    expect(directive(csp, "script-src")).toBe("script-src 'self' 'unsafe-inline'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("upgrade-insecure-requests");
  });

  it("stays open in development for hot reload and a local API", () => {
    const csp = buildCsp({ isDev: true, apiUrl: undefined });
    expect(directive(csp, "connect-src")).toBe("connect-src 'self' https: wss: http: ws:");
    expect(directive(csp, "script-src")).toContain("'unsafe-eval'");
    expect(directive(csp, "media-src")).toBe("media-src 'self' blob: http://localhost:4000");
    expect(csp).not.toContain("upgrade-insecure-requests");
  });
});

describe("content security policy on a local production build", () => {
  it("does not force https when the API itself is plain http", () => {
    const csp = buildCsp({ isDev: false, apiUrl: "http://localhost:4300/api/v1" });
    expect(csp).toContain("connect-src 'self' http://localhost:4300 https://nominatim.openstreetmap.org");
    expect(csp).not.toContain("upgrade-insecure-requests");
  });
});

describe("images served by the API", () => {
  it("allows the API's own address, so uploaded logos load even when the API is plain http", () => {
    expect(directive(buildCsp({ isDev: true, apiUrl: "http://localhost:4300/api/v1" }), "img-src")).toBe("img-src 'self' data: blob: https: http://localhost:4300");
    expect(directive(buildCsp({ isDev: false, apiUrl: "https://api.example.com/api/v1" }), "img-src")).toBe("img-src 'self' data: blob: https: https://api.example.com");
  });
});
