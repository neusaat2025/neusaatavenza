import { describe, expect, it } from "vitest";
import { publicAssetUrl, requestOrigin, keyFromStoredUrl } from "./storage.js";

// The deployed .env sets S3_ENDPOINT but not S3_PUBLIC_URL, so uploadFile()
// returns `${S3_ENDPOINT}/${bucket}/${key}` — a direct, unauthenticated GET
// against a private bucket. The upload succeeds and the branding row is
// written, but the browser gets 403 and the logo never renders.
const STORED = "https://s3.medigrandpharma.com/pharmarep/branding/tenant-1/icon.png";

function req(headers: Record<string, string> = {}) {
  return { protocol: "http", hostname: "api-container", headers };
}

describe("publicAssetUrl", () => {
  it("rewrites a stored branding URL to the /files proxy", () => {
    const origin = requestOrigin(
      req({ "x-forwarded-proto": "https", "x-forwarded-host": "app.medigrandpharma.com" }),
    );
    expect(publicAssetUrl(STORED, origin)).toBe(
      "https://app.medigrandpharma.com/api/v1/files/branding/tenant-1/icon.png",
    );
  });

  it("recovers the key by bucket segment, not by prefix", () => {
    // So rows written under a different STORAGE_PUBLIC_URL still resolve.
    expect(keyFromStoredUrl("http://minio:9000/pharmarep/branding/t1/icon.png"))
      .toBe("branding/t1/icon.png");
    expect(keyFromStoredUrl("https://cdn.example.com/pharmarep/avatars/u1.png"))
      .toBe("avatars/u1.png");
  });

  it("leaves non-public keys alone", () => {
    // Receipts and learning material have their own auth-gated routes; routing
    // them through the unauthenticated /files/* proxy would expose them.
    const origin = requestOrigin(req({ "x-forwarded-host": "app.example.com" }));
    const receipt = "https://s3.example.com/pharmarep/receipts/t1/e1.png";
    expect(publicAssetUrl(receipt, origin)).toBe(receipt);
  });

  it("passes through data URIs", () => {
    // The fallback written when storage is unreachable is already loadable.
    const inline = "data:image/png;base64,AAAA";
    expect(publicAssetUrl(inline, "https://app.example.com")).toBe(inline);
  });

  it("returns the stored value unchanged when the origin is unknown", () => {
    // Better a URL that might work than a definitely-wrong absolute one.
    expect(publicAssetUrl(STORED, null)).toBe(STORED);
  });

  it("handles empty and missing values", () => {
    expect(publicAssetUrl("", "https://app.example.com")).toBeNull();
    expect(publicAssetUrl(null, "https://app.example.com")).toBeNull();
  });
});

describe("requestOrigin", () => {
  it("prefers the proxy's forwarded headers over the container's own view", () => {
    // Without this the origin would be http://api-container, which is what
    // Fastify reports behind Caddy unless trustProxy is on.
    expect(
      requestOrigin(req({ "x-forwarded-proto": "https", "x-forwarded-host": "app.example.com" })),
    ).toBe("https://app.example.com");
  });

  it("takes the first hop when headers are comma-joined", () => {
    expect(
      requestOrigin(req({ "x-forwarded-proto": "https,http", "x-forwarded-host": "a.example.com,b" })),
    ).toBe("https://a.example.com");
  });

  it("returns null with no request, so callers keep the stored value", () => {
    expect(requestOrigin(undefined)).toBeNull();
  });
});

describe("requestOrigin keeps the port", () => {
  it("uses the Host header with its port, as Fastify 5's hostname drops it", () => {
    // A logo served as http://localhost/api/v1/files/... could not load when the API ran on :4300.
    expect(requestOrigin({ protocol: "http", host: "localhost:4300", hostname: "localhost", headers: {} })).toBe("http://localhost:4300");
    expect(requestOrigin({ protocol: "https", host: "api.example.com", hostname: "api.example.com", headers: {} })).toBe("https://api.example.com");
    expect(requestOrigin({ protocol: "http", host: "internal:4300", hostname: "internal", headers: { "x-forwarded-host": "api.example.com", "x-forwarded-proto": "https" } })).toBe("https://api.example.com");
  });
});
