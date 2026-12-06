import Fastify from "fastify";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/storage.js", () => ({
  storageConfig: { bucket: "b" },
  isPublicKey: (k: string) => k.startsWith("branding/"),
  getObjectStream: vi.fn(async () => ({ body: Readable.from(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>']), contentType: "image/svg+xml", contentLength: 0 })),
}));

const { fileRoutes } = await import("./files.js");

describe("public file route", () => {
  it("serves an uploaded SVG sandboxed, so a script inside it cannot run on the API origin", async () => {
    const app = Fastify();
    await app.register(fileRoutes, { prefix: "/files" });
    const res = await app.inject({ method: "GET", url: "/files/b/branding/t1/icon.svg" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/svg+xml");
    expect(String(res.headers["content-security-policy"])).toMatch(/default-src 'none'.*sandbox/);
    expect((await app.inject({ method: "GET", url: "/files/b/receipts/t1/r.pdf" })).statusCode).toBe(404);
  });
});
