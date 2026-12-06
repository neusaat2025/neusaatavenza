// A product image must be readable by the browser that asks for it.
//
// Reported from the web app: upload succeeded, then
//
//   GET https://s3.medigrandpharma.com/mgsales/products/<tenant>/<id>.png
//   403 Forbidden
//
// `imageUrl` is stored as the object-storage URL, and storage is private — in
// this deployment MinIO answers a direct GET with 403, and on the server it is
// only reachable on the internal Docker network anyway. Readable assets have to
// be rewritten to `GET /api/v1/files/<key>`, which proxies through the API.
// Branding and avatars already did that; products never did.
import { describe, expect, it } from "vitest";

// The bucket has to be set before `storage.ts` loads: it reads the config once
// at module scope, and `keyFromStoredUrl` matches on the bucket segment. With
// the wrong bucket the rewrite silently returns the stored URL unchanged —
// which is the 403 all over again, so this is worth pinning.
process.env.STORAGE_BUCKET = "mgsales";
process.env.STORAGE_ENDPOINT ??= "http://minio:9000";

const { publicAssetUrl, isPublicKey, PUBLIC_KEY_PREFIXES } = await import("../lib/storage.js");

const STORED = "https://s3.medigrandpharma.com/mgsales/products/tenant-1/prod-1.png";
const ORIGIN = "https://api.avenza.medigrandpharma.com";

describe("the reported URL", () => {
  it("is rewritten to the proxy route the browser can reach", () => {
    expect(publicAssetUrl(STORED, ORIGIN)).toBe(
      `${ORIGIN}/api/v1/files/products/tenant-1/prod-1.png`,
    );
  });

  it("no longer points at object storage", () => {
    expect(publicAssetUrl(STORED, ORIGIN)).not.toContain("s3.medigrandpharma.com");
  });

  it("recognises products as a readable prefix", () => {
    // If this were false the URL would be handed back untouched, which is
    // exactly the 403.
    expect(isPublicKey("products/tenant-1/prod-1.png")).toBe(true);
    expect(PUBLIC_KEY_PREFIXES).toContain("products/");
  });
});

describe("what the rewrite leaves alone", () => {
  it("an inline data URI, which is already loadable", () => {
    const inline = "data:image/png;base64,AAAA";
    expect(publicAssetUrl(inline, ORIGIN)).toBe(inline);
  });

  it("a key outside the readable prefixes", () => {
    // Receipts and selfies are served by their own auth-gated routes; handing
    // them a public proxy URL would widen access.
    const receipt = "https://s3.medigrandpharma.com/mgsales/receipts/tenant-1/r1.pdf";
    expect(publicAssetUrl(receipt, ORIGIN)).toBe(receipt);
  });

  it("a missing value stays missing rather than becoming a broken link", () => {
    expect(publicAssetUrl(null, ORIGIN)).toBeNull();
    expect(publicAssetUrl("", ORIGIN)).toBeNull();
  });

  it("anything, when the origin cannot be determined", () => {
    // Better the original URL than one pointing at nowhere.
    expect(publicAssetUrl(STORED, null)).toBe(STORED);
  });
});

// The first fix covered `products.ts` and the 403 persisted, because the
// Samples inventory grid reads a different endpoint. Scanning for the pattern
// is the only way to know every leak is closed.
describe("no route hands a raw storage URL to a client", () => {
  it("every imageUrl returned goes through publicAssetUrl", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const dir = new URL(".", import.meta.url);
    const offenders: string[] = [];

    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
      const src = readFileSync(new URL(file, dir), "utf8");
      src.split(/\r?\n/).forEach((line, i) => {
        // A response field, not a Zod schema or a Prisma write.
        if (!/^\s*imageUrl:/.test(line)) return;
        if (line.includes("publicAssetUrl")) return;
        if (line.includes("z.string") || line.includes("d.imageUrl")) return;
        offenders.push(file + ":" + (i + 1) + "  " + line.trim());
      });
    }

    expect(offenders, "these return a stored URL the browser cannot load")
      .toEqual([]);
  });
});

describe("the product route applies it", () => {
  it("rewrites on read and on upload", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("./products.ts", import.meta.url), "utf8");
    // Every path that hands an imageUrl to a client.
    expect(src).toContain("imageUrl: publicAssetUrl(p.imageUrl, origin)");
    // The upload response is rendered immediately by the caller.
    expect(src).toContain("imageUrl: publicAssetUrl(imageUrl, requestOrigin(req))");
    // And the raw passthrough is gone.
    expect(src).not.toContain("imageUrl: p.imageUrl ?? null");
  });

  it("passes the request origin to every serialisation", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("./products.ts", import.meta.url), "utf8");
    // A call without it would silently return the unusable stored URL.
    expect(src).not.toMatch(/productRow\(product\)/);
    expect(src).not.toMatch(/items\.map\(productRow\)/);
  });
});
